const { isPlainScalarMatch, matchesCachedRecord } = require("./helpers");
const redis = require("../redis");
const utils = require("../utils");
const knex = require("../knex");
const env = require("../env");

async function find(match) {
  const normalizedMatch = { ...match };
  if (typeof normalizedMatch.address === "string") {
    normalizedMatch.address = normalizedMatch.address.toLowerCase();
  }

  if (
    env.REDIS_ENABLED &&
    normalizedMatch.address &&
    typeof normalizedMatch.address === "string" &&
    isPlainScalarMatch(normalizedMatch)
  ) {
    const cachedHost = await redis.safeGetJSON(redis.key.host(normalizedMatch.address));
    if (cachedHost) {
      return matchesCachedRecord(cachedHost, normalizedMatch) ? cachedHost : null;
    }
  }

  const host = await knex("hosts")
    .where(normalizedMatch)
    .first();

  if (host && env.REDIS_ENABLED) {
    const key = redis.key.host(host.address);
    redis.safeSet(key, host, 60 * 15);
  }

  return host;
}

async function findBanned(addresses) {
  const unique = Array.from(
    new Set(
      (Array.isArray(addresses) ? addresses : [])
        .map((a) => String(a || "").trim().toLowerCase())
        .filter(Boolean)
    )
  );
  if (unique.length === 0) return null;

  let uncached = unique;

  if (env.REDIS_ENABLED && typeof redis.client?.mget === "function") {
    uncached = [];
    for (let i = 0; i < unique.length; i += 200) {
      const chunk = unique.slice(i, i + 200);
      let values = null;
      try {
        values = await redis.client.mget(...chunk.map((addr) => redis.key.host(addr)));
      } catch (err) {
        console.error("Redis mget error:", err?.message || err);
      }

      if (!Array.isArray(values)) {
        uncached.push(...chunk);
        continue;
      }

      for (let j = 0; j < chunk.length; j++) {
        const raw = values[j];
        if (!raw) {
          uncached.push(chunk[j]);
          continue;
        }
        try {
          const cachedHost = typeof raw === "string" ? JSON.parse(raw) : raw;
          if (!cachedHost) {
            uncached.push(chunk[j]);
          } else if (Boolean(cachedHost.banned)) {
            return cachedHost;
          }
        } catch {
          uncached.push(chunk[j]);
        }
      }
    }
  }

  for (let i = 0; i < uncached.length; i += 200) {
    const chunk = uncached.slice(i, i + 200);
    const banned = await knex("hosts")
      .where({ banned: true })
      .whereIn("address", chunk)
      .first();
    if (banned) {
      if (env.REDIS_ENABLED) {
        redis.safeSet(redis.key.host(banned.address), banned, 60 * 15);
      }
      return banned;
    }
  }

  return null;
}

async function add(params) {
  const address = String(params.address || "").toLowerCase();

  const existingHost = await knex("hosts").where("address", address).first();

  let id = existingHost?.id;

  const newHost = {
    address,
    banned: !!params.banned,
    banned_by_id: params.banned_by_id,
  };

  if (id) {
    await knex("hosts").where("id", id).update({
      ...newHost,
      updated_at: params.updated_at || utils.dateToUTC(new Date())
    });
  } else {
    try {
      // Mysql and sqlite don't support returning but return the inserted id by default
      const [createdHost] = await knex("hosts").insert(newHost, "*");
      id = typeof createdHost === "number" ? createdHost : createdHost.id;
    } catch (err) {
      if (!utils.isUniqueConstraintError(err)) {
        throw err;
      }
      const racedHost = await knex("hosts").where("address", address).first();
      if (!racedHost) {
        throw err;
      }
      id = racedHost.id;
      await knex("hosts").where("id", id).update({
        ...newHost,
        updated_at: params.updated_at || utils.dateToUTC(new Date())
      });
    }
  }

  // Query domain instead of using returning as sqlite and mysql don't support it
  const host = await knex("hosts").where("id", id).first();

  if (env.REDIS_ENABLED && host) {
    await redis.remove.host(host);
  }

  return host;
}

module.exports = {
  add,
  find,
  findBanned,
}
