const { chunkArray, isPlainScalarMatch, matchesCachedRecord, normalizeMatchColumns, parsePositiveInt32 } = require("./helpers");
const redis = require("../redis");
const knexUtils = require("../utils/knex");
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

  let [domain] = await knex("domains").insert(newDomain, "*");
  if (typeof domain === "number") {
    domain = await knex("domains").where("id", domain).first();
  }

  if (env.REDIS_ENABLED && domain) {
    await redis.remove.domain(domain);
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
    const selectQuery = trx("domains")
      .select("id", "address")
      .where(normalizedMatch);
    if (!knex.isSQLite) {
      selectQuery.forUpdate();
    }
    const existingDomains = await selectQuery;

    if (!existingDomains.length) {
      return { existingDomains: [], updatedDomains: [] };
    }

    const ids = existingDomains.map(d => d.id);
    const now = utils.dateToUTC(new Date());

    for (const chunk of chunkArray(ids)) {
      await trx("domains")
        .whereIn("id", chunk)
        .andWhere(normalizedMatch)
        .update({ ...updateData, updated_at: now });
    }

    const updatedDomains = [];
    for (const chunk of chunkArray(ids)) {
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
  return normalizeMatchColumns(match, "domains", DOMAIN_PREFIXED_COLUMNS);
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
  "users.email as email"
];

function applyAdminFilters(query, match, params) {
  const normalizedMatch = normalizeMatch(match);

  Object.entries(normalizedMatch).forEach(([key, value]) => {
    if (value === null) {
      query.whereNull(key);
    } else {
      query.andWhere(key, ...(Array.isArray(value) ? value : [value]));
    }
  });

  let needsUsersJoin = Object.keys(normalizedMatch).some((k) => k.startsWith("users."));

  if (params?.user) {
    const parsedUserId = parsePositiveInt32(params.user);
    if (parsedUserId === null) {
      needsUsersJoin = true;
      knexUtils.whereLikeEscaped(query, "users.email", params.user);
    } else {
      query.andWhere("domains.user_id", parsedUserId);
    }
  }

  if (params?.search) {
    const driver = query?.client?.driverName || knex.client.driverName;
    const isSQLite = driver === "sqlite3" || driver === "better-sqlite3";
    const expr = isSQLite
      ? knex.raw("COALESCE(domains.address, '') || ' ' || COALESCE(domains.homepage, '')")
      : knex.raw("concat_ws(' ', domains.address, domains.homepage)");
    knexUtils.whereLikeEscaped(query, expr, params.search);
  }

  if (params?.links !== undefined) {
    const linksSubquery = function () {
      this.select(1).from("links").whereRaw("links.domain_id = domains.id");
    };
    if (params.links) {
      query.whereExists(linksSubquery);
    } else {
      query.whereNotExists(linksSubquery);
    }
  }

  return { needsUsersJoin };
}

async function getAdmin(match, params) {
  const query = knex("domains")
    .select(...selectable_admin)
    .leftJoin("users", "domains.user_id", "users.id")
    .orderBy("domains.id", "desc")
    .offset(params.skip)
    .limit(params.limit);

  applyAdminFilters(query, match, params);

  const domains = await query;
  if (domains.length === 0) {
    return [];
  }

  if (params?.links !== undefined && !params.links) {
    return domains.map((domain) => ({ ...domain, links_count: null }));
  }

  const countsByDomainId = new Map();
  const domainIds = domains.map((d) => d.id);
  for (const chunk of chunkArray(domainIds)) {
    const countRows = await knex("links")
      .select("domain_id")
      .count("* as links_count")
      .whereIn("domain_id", chunk)
      .groupBy("domain_id");
    for (const row of countRows) {
      countsByDomainId.set(row.domain_id, row.links_count);
    }
  }

  return domains.map((domain) => ({
    ...domain,
    links_count: countsByDomainId.get(domain.id) ?? null
  }));
}

async function totalAdmin(match, params) {
  const query = knex("domains");

  const { needsUsersJoin } = applyAdminFilters(query, match, params);
  if (needsUsersJoin) {
    query.leftJoin("users", "domains.user_id", "users.id");
  }
  query.count("* as count");

  const [{ count }] = await query;

  return typeof count === "number" ? count : parseInt(count);
}

module.exports = {
  create,
  find,
  findBanned,
  get,
  getAdmin,
  getForUser,
  getUsedByUser,
  totalAdmin,
  update,
};