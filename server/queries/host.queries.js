const redis = require("../redis");
const utils = require("../utils");
const knex = require("../knex");
const env = require("../env");

function isPlainScalarMatch(match) {
  if (!match || typeof match !== "object") return false;
  return Object.entries(match).every(([k, v]) => {
    if (k.includes(".")) return false;
    if (v === undefined) return false;
    if (v === null) return true;
    return typeof v === "string" || typeof v === "number" || typeof v === "boolean";
  });
}

function matchesCachedRecord(cached, match) {
  return Object.entries(match).every(([k, v]) => {
    if (typeof v === "boolean") return Boolean(cached[k]) === v;
    if (v === null) return cached[k] === null || cached[k] === undefined;
    if (typeof v === "number") {
      return cached[k] !== null && cached[k] !== undefined && Number(cached[k]) === v;
    }
    if (typeof cached[k] === "number" && typeof v === "string" && v !== "") {
      return Number(v) === cached[k];
    }
    return cached[k] === v;
  });
}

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
}
