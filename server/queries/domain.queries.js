const redis = require("../redis");
const knexUtils = require("../utils/knex");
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

function parsePositiveInt32(value) {
  const trimmed = String(value).trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 2_147_483_647 ? parsed : null;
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
    const cachedDomain = await redis.safeGetJSON(redis.key.domain(normalizedMatch.address));
    if (cachedDomain) {
      return matchesCachedRecord(cachedDomain, normalizedMatch) ? cachedDomain : null;
    }
  }

  const domain = await knex("domains").where(normalizedMatch).first();

  if (domain && env.REDIS_ENABLED) {
    const key = redis.key.domain(domain.address);
    redis.safeSet(key, domain, 60 * 15);
  }

  return domain;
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

  for (let i = 0; i < unique.length; i += 200) {
    const chunk = unique.slice(i, i + 200);
    const banned = await knex("domains")
      .where({ banned: true })
      .whereIn("address", chunk)
      .first();
    if (banned) return banned;
  }

  return null;
}

function get(match) {
  return knex("domains").where(match);
}

function getForUser(user_id, { includeOwn = true } = {}) {
  return knex("domains")
    .where("banned", false)
    .andWhere(function () {
      this.where("shared", true);
      if (includeOwn && user_id) {
        this.orWhere("user_id", user_id);
      }
    })
    .orderBy("shared", "desc")
    .orderBy("address", "asc");
}

function getUsedByUser(user_id) {
  return knex("domains")
    .distinct("domains.address")
    .innerJoin("links", "links.domain_id", "domains.id")
    .where("links.user_id", user_id)
    .orderBy("domains.address", "asc");
}

async function create(params) {
  const address = String(params.address || "").toLowerCase();
  const newDomain = {
    address,
    homepage: params.homepage ?? null,
    user_id: params.user_id ?? null,
    banned: !!params.banned,
    banned_by_id: params.banned_by_id ?? null,
    shared: !params.banned && !!params.shared
  };

  const [createdDomain] = await knex("domains").insert(newDomain, "*");
  const id = typeof createdDomain === "number" ? createdDomain : createdDomain.id;
  const domain = await knex("domains").where("id", id).first();

  if (env.REDIS_ENABLED && domain) {
    await redis.remove.domain(domain);
  }

  return domain;
}

async function add(params) {
  const address = String(params.address || "").toLowerCase();

  const existingDomain = await knex("domains").where("address", address).first();

  let id = existingDomain?.id;

  const newDomain = {
    address,
    homepage: params.homepage,
    user_id: params.user_id,
    banned: !!params.banned,
    banned_by_id: params.banned_by_id,
    shared: !params.banned && !!params.shared
  };

  if (id) {
    await knex("domains").where("id", id).update({
      ...newDomain,
      updated_at: params.updated_at || utils.dateToUTC(new Date())
    });
  } else {
    try {
      // Mysql and sqlite don't support returning but return the inserted id by default
      const [createdDomain] = await knex("domains").insert(newDomain, "*");
      id = typeof createdDomain === "number" ? createdDomain : createdDomain.id;
    } catch (err) {
      if (!utils.isUniqueConstraintError(err)) {
        throw err;
      }
      const racedDomain = await knex("domains").where("address", address).first();
      if (!racedDomain) {
        throw err;
      }
      id = racedDomain.id;
      await knex("domains").where("id", id).update({
        ...newDomain,
        updated_at: params.updated_at || utils.dateToUTC(new Date())
      });
    }
  }

  // Query domain instead of using returning as sqlite and mysql don't support it
  const domain = await knex("domains").where("id", id).first();

  if (env.REDIS_ENABLED) {
    await Promise.all([
      redis.remove.domain(existingDomain),
      redis.remove.domain(domain),
    ]);
  }

  return domain;
}

async function update(match, update) {
  const normalizedMatch = { ...match };
  if (typeof normalizedMatch.address === "string") {
    normalizedMatch.address = normalizedMatch.address.toLowerCase();
  }

  const updateData = { ...update };
  if (typeof updateData.address === "string") {
    updateData.address = updateData.address.toLowerCase();
  }

  const { existingDomains, updatedDomains } = await knex.transaction(async (trx) => {
    const existingDomains = await trx("domains")
      .select("id", "address")
      .where(normalizedMatch);

    if (!existingDomains.length) {
      return { existingDomains: [], updatedDomains: [] };
    }

    const ids = existingDomains.map(d => d.id);
    const CHUNK_SIZE = 500;
    const now = utils.dateToUTC(new Date());

    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE);
      await trx("domains")
        .whereIn("id", chunk)
        .update({ ...updateData, updated_at: now });
    }

    const updatedDomains = [];
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE);
      const rows = await trx("domains").select("*").whereIn("id", chunk);
      updatedDomains.push(...rows);
    }

    return { existingDomains, updatedDomains };
  });

  if (env.REDIS_ENABLED && (existingDomains.length || updatedDomains.length)) {
    const cacheKeys = [
      ...existingDomains.map(d => d.address && redis.key.domain(d.address)),
      ...updatedDomains.map(d => d.address && redis.key.domain(d.address)),
    ].filter(Boolean);
    await redis.safeDelMany(cacheKeys);
  }

  return updatedDomains;
}

const DOMAIN_PREFIXED_COLUMNS = [
  "id",
  "address",
  "user_id",
  "uuid",
  "banned",
  "banned_by_id",
  "shared",
  "created_at",
  "updated_at",
];

function normalizeMatch(match) {
  const newMatch = { ...match };

  for (const col of DOMAIN_PREFIXED_COLUMNS) {
    if (Object.hasOwn(newMatch, col) && newMatch[col] !== undefined) {
      newMatch[`domains.${col}`] = newMatch[col];
      delete newMatch[col];
    }
  }

  return newMatch;
}


const selectable_admin = [
  "domains.id",
  "domains.address",
  "domains.homepage",
  "domains.banned",
  "domains.shared",
  "domains.created_at",
  "domains.updated_at",
  "domains.user_id",
  "domains.uuid",
  "users.email as email",
  "links_count"
];


async function getAdmin(match, params) {
  const query = knex("domains").select(...selectable_admin);

  Object.entries(normalizeMatch(match)).forEach(([key, value]) => {
    if (value === null) {
      query.whereNull(key);
    } else {
      query.andWhere(key, ...(Array.isArray(value) ? value : [value]));
    }
  });

  query
    .offset(params.skip)
    .limit(params.limit)
    .fromRaw("domains")
    .orderBy("domains.id", "desc")
    .groupBy(1)
    .groupBy("l.links_count")
    .groupBy("users.email");

  if (params?.user) {
    const parsedUserId = parsePositiveInt32(params.user);
    if (parsedUserId === null) {
      knexUtils.whereLikeEscaped(query, "users.email", params.user);
    } else {
      query.andWhere("domains.user_id", parsedUserId);
    }
  }

  if (params?.search) {
    knexUtils.whereLikeEscaped(
      query,
      knex.raw("concat_ws(' ', domains.address, domains.homepage)"),
      params.search
    );
  }

  if (params?.links !== undefined) {
    query.andWhere("links_count", params?.links ? "is not" : "is", null);
  }

  query.leftJoin(
    knex("links").select("domain_id").count("* as links_count").groupBy("domain_id").as("l"),
    "domains.id",
    "l.domain_id"
  );

  query.leftJoin("users", "domains.user_id", "users.id");

  return query;
}

async function totalAdmin(match, params) {
  const query = knex("domains");

  Object.entries(normalizeMatch(match)).forEach(([key, value]) => {
    if (value === null) {
      query.whereNull(key);
    } else {
      query.andWhere(key, ...(Array.isArray(value) ? value : [value]));
    }
  });
  
  if (params?.user) {
    const parsedUserId = parsePositiveInt32(params.user);
    if (parsedUserId === null) {
      knexUtils.whereLikeEscaped(query, "users.email", params.user);
    } else {
      query.andWhere("domains.user_id", parsedUserId);
    }
  }

  if (params?.search) {
    knexUtils.whereLikeEscaped(
      query,
      knex.raw("concat_ws(' ', domains.address, domains.homepage)"),
      params.search
    );
  }

  if (params?.links !== undefined) {
    query.leftJoin(
      knex("links").select("domain_id").count("* as links_count").groupBy("domain_id").as("l"),
      "domains.id",
      "l.domain_id"
    );
    query.andWhere("links_count", params?.links ? "is not" : "is", null);
  }

  query.leftJoin("users", "domains.user_id", "users.id");
  query.count("* as count");

  const [{ count }] = await query;

  return typeof count === "number" ? count : parseInt(count);
}

async function remove(domain) {
  const deletedDomain = await knex("domains").where("id", domain.id).delete();
  
  if (env.REDIS_ENABLED && deletedDomain) {
    await redis.remove.domain(domain);
  }
  
  return !!deletedDomain;
}

module.exports = {
  add,
  create,
  find,
  findBanned,
  get,
  getAdmin,
  getForUser,
  getUsedByUser,
  remove,
  totalAdmin,
  update,
};