const { isPlainScalarMatch, matchesCachedRecord, parsePositiveInt32 } = require("./helpers");
const bcrypt = require("bcryptjs");

const knexUtils = require("../utils/knex");
const utils = require("../utils");
const redis = require("../redis");
const knex = require("../knex");
const env = require("../env");

const CustomError = utils.CustomError;

const selectable = [
  "links.id",
  "links.address",
  "links.banned",
  "links.created_at",
  "links.domain_id",
  "links.updated_at",
  "links.password",
  "links.description",
  "links.expire_in",
  "links.max_clicks",
  "links.target",
  "links.visit_count",
  "links.user_id",
  "links.uuid",
  "domains.address as domain"
];

const selectable_admin = [
  ...selectable,
  "users.email as email"
];

const LINK_PREFIXED_COLUMNS = [
  "id",
  "address",
  "user_id",
  "uuid",
  "banned",
  "banned_by_id",
  "domain_id",
];

function normalizeMatch(match) {
  const newMatch = { ...match };

  for (const col of LINK_PREFIXED_COLUMNS) {
    if (Object.hasOwn(newMatch, col) && newMatch[col] !== undefined) {
      newMatch[`links.${col}`] = newMatch[col];
      delete newMatch[col];
    }
  }

  return newMatch;
}

function applyMatch(query, match) {
  const normalizedMatch = normalizeMatch(match);
  Object.entries(normalizedMatch).forEach(([key, value]) => {
    if (value === null) {
      query.whereNull(key);
    } else if (Array.isArray(value)) {
      query.andWhere(key, ...value);
    } else {
      query.andWhere(key, value);
    }
  });
}

function applyDomainFilter(query, domain) {
  if (!domain) return false;
  const normalized = String(domain).trim().toLowerCase();
  if (!normalized) return false;

  if (utils.normalizeHostname(normalized) === utils.normalizeHostname(env.DEFAULT_DOMAIN)) {
    query.whereNull("links.domain_id");
    return false;
  }

  query.andWhereRaw("LOWER(domains.address) = ?", [normalized]);
  return true;
}

function applyLinkSearchFilter(query, search, { includeDomain = false } = {}) {
  if (!search) return;
  const driver = query?.client?.driverName || knex.client.driverName;
  const isMySQL = driver === "mysql" || driver === "mysql2";

  if (isMySQL) {
    const cols = includeDomain
      ? "CONVERT(description USING utf8mb4), CONVERT(links.address USING utf8mb4), CONVERT(target USING utf8mb4), CONVERT(domains.address USING utf8mb4)"
      : "CONVERT(description USING utf8mb4), CONVERT(links.address USING utf8mb4), CONVERT(target USING utf8mb4)";
    knexUtils.whereLikeEscaped(
      query,
      knex.raw(`LOWER(concat_ws(' ', ${cols}))`),
      String(search).toLowerCase()
    );
    return;
  }

  const expr = includeDomain
    ? knex.raw("concat_ws(' ', description, links.address, target, domains.address)")
    : knex.raw("concat_ws(' ', description, links.address, target)");
  knexUtils.whereLikeEscaped(query, expr, search);
}

function applyUserLinkFilters(query, match, params, { alwaysJoinDomains = true } = {}) {
  applyMatch(query, match);

  if (Array.isArray(params?.uuids)) {
    query.whereIn("links.uuid", params.uuids);
  }

  const usedDomainTable = params?.domain ? applyDomainFilter(query, params.domain) : false;

  if (params?.search) {
    applyLinkSearchFilter(query, params.search, { includeDomain: true });
  }

  if (
    alwaysJoinDomains ||
    usedDomainTable ||
    Boolean(params?.search) ||
    Object.keys(normalizeMatch(match)).some((k) => k.startsWith("domains."))
  ) {
    query.leftJoin("domains", "links.domain_id", "domains.id");
  }
}

async function total(match, params) {
  const query = knex("links");

  applyUserLinkFilters(query, match, params, { alwaysJoinDomains: false });
  query.count("* as count");
  
  const [{ count }] = await query;

  return typeof count === "number" ? count : parseInt(count);
}

async function totalAdmin(match, params) {
  const query = knex("links");

  applyMatch(query, match);

  const normalizedKeys = Object.keys(normalizeMatch(match));
  let needsUsersJoin = normalizedKeys.some((k) => k.startsWith("users."));
  let needsDomainsJoin = normalizedKeys.some((k) => k.startsWith("domains."));

  if (params?.user) {
    const parsedUserId = parsePositiveInt32(params.user);
    if (parsedUserId === null) {
      needsUsersJoin = true;
      knexUtils.whereLikeEscaped(query, "users.email", params.user);
    } else {
      query.andWhere("links.user_id", parsedUserId);
    }
  }

  if (params?.search) {
    applyLinkSearchFilter(query, params.search);
  }

  if (params?.domain) {
    needsDomainsJoin = true;
    knexUtils.whereLikeEscaped(query, "domains.address", params.domain);
  }

  if (needsDomainsJoin) {
    query.leftJoin("domains", "links.domain_id", "domains.id");
  }
  if (needsUsersJoin) {
    query.leftJoin("users", "links.user_id", "users.id");
  }
  query.count("* as count");

  const [{ count }] = await query;

  return typeof count === "number" ? count : parseInt(count);
}

const SORT_COLUMNS = {
  target: "links.target",
  short_link: "links.address",
  views: "links.visit_count",
  created_at: "links.id",
};

function applyLinkSort(query, params) {
  const sortKey = typeof params?.sort === "string" && Object.hasOwn(SORT_COLUMNS, params.sort)
    ? params.sort
    : "created_at";
  const order = params?.order === "asc" ? "asc" : "desc";
  const column = SORT_COLUMNS[sortKey];

  query.orderBy(column, order);
  if (column !== "links.id") {
    query.orderBy("links.id", "desc");
  }
}

async function get(match, params) {
  const query = knex("links")
    .select(...selectable)
    .offset(params.skip)
    .limit(params.limit);

  applyLinkSort(query, params);
  applyUserLinkFilters(query, match, params);

  return query;
}

async function getAdmin(match, params) {
  const query = knex("links").select(...selectable_admin);

  applyMatch(query, match);

  query
    .orderBy("links.id", "desc")
    .offset(params.skip)
    .limit(params.limit);
  
  if (params?.user) {
    const parsedUserId = parsePositiveInt32(params.user);
    if (parsedUserId === null) {
      knexUtils.whereLikeEscaped(query, "users.email", params.user);
    } else {
      query.andWhere("links.user_id", parsedUserId);
    }
  }

  if (params?.search) {
    applyLinkSearchFilter(query, params.search);
  }

  if (params?.domain) {
    knexUtils.whereLikeEscaped(query, "domains.address", params.domain);
  }
  
  query.leftJoin("domains", "links.domain_id", "domains.id");
  query.leftJoin("users", "links.user_id", "users.id");

  return query;
}

async function find(match) {
  if (
    env.REDIS_ENABLED &&
    match.address &&
    typeof match.address === "string" &&
    match.domain_id !== undefined &&
    isPlainScalarMatch(match)
  ) {
    const key = redis.key.link(match.address, match.domain_id);
    const cachedLink = await redis.safeGetJSON(key);
    if (cachedLink) {
      return matchesCachedRecord(cachedLink, match) ? cachedLink : null;
    }
  }
  
  const query = knex("links")
    .select(...selectable)
    .leftJoin("domains", "links.domain_id", "domains.id");
  applyMatch(query, match);
  const link = await query.first();
  
  if (link && env.REDIS_ENABLED) {
    const key = redis.key.link(link.address, link.domain_id);
    redis.safeSet(key, link, 60 * 15);
  }
  
  return link;
}

async function findReusable({ target, user_id, domain_id }) {
  const nowUTC = utils.dateToUTC(new Date());
  const query = knex("links")
    .select(...selectable)
    .leftJoin("domains", "links.domain_id", "domains.id")
    .where("links.target", target)
    .andWhere("links.user_id", user_id)
    .andWhere("links.banned", false)
    .andWhere(function () {
      this.whereNull("links.expire_in").orWhere("links.expire_in", ">", nowUTC);
    })
    .andWhere(function () {
      this.whereNull("links.max_clicks").orWhere("links.visit_count", "<", knex.ref("links.max_clicks"));
    })
    .orderBy("links.id", "desc");

  if (domain_id === null || domain_id === undefined) {
    query.whereNull("links.domain_id");
  } else {
    query.andWhere("links.domain_id", domain_id);
  }

  return query.first();
}

async function create(params) {
  let encryptedPassword = null;
  
  if (params.password) {
    const salt = await bcrypt.genSalt(12);
    encryptedPassword = await bcrypt.hash(params.password, salt);
  }
  
  let [link] = await knex(
    "links"
  ).insert(
    {
      password: encryptedPassword,
      domain_id: params.domain_id || null,
      user_id: params.user_id || null,
      address: params.address,
      description: params.description || null,
      expire_in: params.expire_in || null,
      max_clicks: params.max_clicks || null,
      target: params.target
    },
    "*"
  );

  // mysql doesn't return the whole link, but rather the id number only
  // so we need to fetch the link ourselves
  if (typeof link === "number") {
    link = await knex("links")
      .select(...selectable)
      .leftJoin("domains", "links.domain_id", "domains.id")
      .where("links.id", link)
      .first();
  }

  return link;
}

async function remove(match) {
  const query = knex("links")
    .select(...selectable)
    .leftJoin("domains", "links.domain_id", "domains.id");
  applyMatch(query, match);
  const link = await query.first();
  
  if (!link) {
    return { isRemoved: false, error: "Could not find the link.", link: null };
  }

  const deletedLink = await knex("links").where("id", link.id).delete();

  if (env.REDIS_ENABLED && deletedLink) {
    await Promise.all([
      redis.remove.link(link),
      redis.remove.stats(link.id),
    ]);
  }
  
  return { isRemoved: !!deletedLink, link };
}

function collectLinkAndStatsKeys(links) {
  const cacheKeys = [];
  for (const link of links) {
    if (link.address) {
      cacheKeys.push(redis.key.link(link.address, link.domain_id));
    }
    if (link.id !== undefined && link.id !== null) {
      cacheKeys.push(redis.key.stats(link.id));
    }
  }
  return cacheKeys;
}

async function batchRemove(match) {
  if (!env.REDIS_ENABLED) {
    const query = knex("links");
    applyMatch(query, match);
    await query.delete();
    return;
  }

  const links = await knex.transaction(async (trx) => {
    const selectQuery = trx("links").select("id", "address", "domain_id");
    applyMatch(selectQuery, match);
    const rows = await selectQuery;
    if (!rows.length) return [];

    const ids = rows.map((link) => link.id);
    const CHUNK_SIZE = 500;
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE);
      await trx("links").whereIn("id", chunk).delete();
    }
    return rows;
  });

  if (links.length) {
    await redis.safeDelMany(collectLinkAndStatsKeys(links));
  }
}

async function batchRemoveFiltered(match, params) {
  const { count, links } = await knex.transaction(async (trx) => {
    const query = trx("links").select("links.id", "links.address", "links.domain_id");
    applyUserLinkFilters(query, match, params);

    const rows = await query;
    if (!rows.length) {
      return { count: 0, links: [] };
    }

    const ids = rows.map(link => link.id);
    const CHUNK_SIZE = 500;
    let deletedCount = 0;

    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE);
      deletedCount += await trx("links").whereIn("id", chunk).delete();
    }

    return { count: deletedCount, links: rows };
  });

  if (env.REDIS_ENABLED && links.length) {
    await redis.safeDelMany(collectLinkAndStatsKeys(links));
  }

  return { count, links };
}

async function update(match, update) {
  const updateData = { ...update };
  if (updateData.password) {
    const salt = await bcrypt.genSalt(12);
    updateData.password = await bcrypt.hash(updateData.password, salt);
  }

  const { existingLinks, updatedLinks } = await knex.transaction(async (trx) => {
    const selectQuery = trx("links").select("id", "address", "domain_id");
    applyMatch(selectQuery, match);
    const existingLinks = await selectQuery;

    if (!existingLinks.length) {
      return { existingLinks: [], updatedLinks: [] };
    }

    const ids = existingLinks.map(link => link.id);
    const CHUNK_SIZE = 500;
    const now = utils.dateToUTC(new Date());

    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE);
      await trx("links")
        .whereIn("id", chunk)
        .update({ ...updateData, updated_at: now });
    }

    const updatedLinks = [];
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE);
      const rows = await trx("links")
        .select(...selectable_admin)
        .whereIn("links.id", chunk)
        .leftJoin("domains", "links.domain_id", "domains.id")
        .leftJoin("users", "links.user_id", "users.id");
      updatedLinks.push(...rows);
    }

    return { existingLinks, updatedLinks };
  });

  if (env.REDIS_ENABLED && (existingLinks.length || updatedLinks.length)) {
    const cacheKeys = [
      ...existingLinks.map(l => l.address && redis.key.link(l.address, l.domain_id)),
      ...updatedLinks.map(l => l.address && redis.key.link(l.address, l.domain_id)),
    ].filter(Boolean);
    await redis.safeDelMany(cacheKeys);
  }

  return updatedLinks;
}

function incrementVisit(match) {
  return knex("links").where(match).increment("visit_count", 1);
}

async function claimClick(id) {
  const updated = await knex("links")
    .where("id", id)
    .whereNotNull("max_clicks")
    .andWhereRaw("visit_count < max_clicks")
    .increment("visit_count", 1);
  return updated > 0;
}

async function isClickLimitReached(id) {
  const row = await knex("links")
    .select("visit_count", "max_clicks")
    .where("id", id)
    .first();
  if (!row || row.max_clicks === null || row.max_clicks === undefined) {
    return false;
  }
  return Number(row.visit_count ?? 0) >= Number(row.max_clicks);
}

module.exports = {
  applyLinkSearchFilter,
  normalizeMatch,
  batchRemove,
  batchRemoveFiltered,
  claimClick,
  create,
  find,
  findReusable,
  get,
  getAdmin,
  incrementVisit,
  isClickLimitReached,
  remove,
  total,
  totalAdmin,
  update,
}
