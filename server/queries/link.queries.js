const { CHUNK_SIZE, chunkArray, isPlainScalarMatch, matchesCachedRecord, normalizeMatchColumns, parsePositiveInt32 } = require("./helpers");
const bcrypt = require("bcryptjs");

const knexUtils = require("../utils/knex");
const utils = require("../utils");
const redis = require("../redis");
const knex = require("../knex");
const env = require("../env");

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
  return normalizeMatchColumns(match, "links", LINK_PREFIXED_COLUMNS);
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

  query.andWhere("domains.address", normalized);
  return true;
}

function applyLinkSearchFilter(query, search, { includeDomain = false } = {}) {
  if (!search) return;
  const driver = query?.client?.driverName || knex.client.driverName;
  const isMySQL = driver === "mysql" || driver === "mysql2";
  const isSQLite = driver === "sqlite3" || driver === "better-sqlite3";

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

  if (isSQLite) {
    const expr = includeDomain
      ? knex.raw("COALESCE(description, '') || ' ' || COALESCE(links.address, '') || ' ' || COALESCE(target, '') || ' ' || COALESCE(domains.address, '')")
      : knex.raw("COALESCE(description, '') || ' ' || COALESCE(links.address, '') || ' ' || COALESCE(target, '')");
    knexUtils.whereLikeEscaped(query, expr, search);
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
    .andWhere("links.user_id", user_id)
    .andWhere("links.banned", false)
    .andWhere(function () {
      this.whereNull("links.expire_in").orWhere("links.expire_in", ">", nowUTC);
    })
    .andWhere(function () {
      this.whereNull("links.max_clicks").orWhere("links.visit_count", "<", knex.ref("links.max_clicks"));
    })
    .orderBy("links.id", "desc");

  if (knex.isMySQL) {
    query.andWhereRaw(
      "CONVERT(links.target USING utf8mb4) COLLATE utf8mb4_bin = CONVERT(? USING utf8mb4) COLLATE utf8mb4_bin",
      [target]
    );
  } else {
    query.andWhere("links.target", target);
  }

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
  // so we need to fetch the link ourselves (matching PG/SQLite row shape)
  if (typeof link === "number") {
    link = await knex("links").where("id", link).first();
  }

  return link;
}

async function remove(match) {
  const normalized = normalizeMatch(match);
  const hasDomainFilter = Object.keys(normalized).some((k) => k.startsWith("domains."));

  const { deletedLink, link } = await knex.transaction(async (trx) => {
    const lockQuery = trx("links").select("links.id");
    if (hasDomainFilter) {
      lockQuery.innerJoin("domains", "links.domain_id", "domains.id");
    }
    applyMatch(lockQuery, match);
    if (!knex.isSQLite && !hasDomainFilter) {
      lockQuery.forUpdate();
    }

    const found = await lockQuery.first();
    if (!found) {
      return { deletedLink: 0, link: null };
    }

    const fetchedLink = await trx("links")
      .select(...selectable)
      .leftJoin("domains", "links.domain_id", "domains.id")
      .where("links.id", found.id)
      .first();

    const deleteQuery = trx("links").where("links.id", found.id);
    if (!hasDomainFilter) {
      applyMatch(deleteQuery, match);
    }
    const count = await deleteQuery.delete();
    return { deletedLink: count, link: fetchedLink };
  });

  if (!link || !deletedLink) {
    return { isRemoved: false, error: "Could not find the link.", link: null };
  }

  if (env.REDIS_ENABLED) {
    await redis.safeDelMany(collectLinkAndStatsKeys([link]));
  }

  return { isRemoved: true, link };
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
  while (true) {
    const { deletedCount, links, hasMore } = await knex.transaction(async (trx) => {
      const selectQuery = trx("links")
        .select("links.id", "links.address", "links.domain_id")
        .limit(CHUNK_SIZE);
      applyMatch(selectQuery, match);
      if (!knex.isSQLite) {
        selectQuery.forUpdate();
      }
      const rows = await selectQuery;
      if (!rows.length) {
        return { deletedCount: 0, links: [], hasMore: false };
      }

      const ids = rows.map((link) => link.id);
      const deleteQuery = trx("links").whereIn("links.id", ids);
      applyMatch(deleteQuery, match);
      const count = await deleteQuery.delete();
      return {
        deletedCount: count,
        links: rows,
        hasMore: rows.length === CHUNK_SIZE && count > 0,
      };
    });

    if (env.REDIS_ENABLED && links.length && deletedCount > 0) {
      await redis.safeDelMany(collectLinkAndStatsKeys(links));
    }

    if (!hasMore) break;
  }
}

async function batchRemoveFiltered(match, params) {
  let totalCount = 0;

  // When explicit UUIDs exceed CHUNK_SIZE, process them in bounded slices so
  // IN (...) clauses stay well below driver parameter limits.
  const uuidBatches = Array.isArray(params?.uuids)
    ? chunkArray(params.uuids, CHUNK_SIZE)
    : [null];

  for (const uuidChunk of uuidBatches) {
    const batchParams = uuidChunk ? { ...params, uuids: uuidChunk } : params;

    while (true) {
      const { deletedCount, deletedLinks, hasMore } = await knex.transaction(async (trx) => {
        const candidateQuery = trx("links")
          .select("links.id")
          .limit(CHUNK_SIZE);
        applyUserLinkFilters(candidateQuery, match, batchParams, { alwaysJoinDomains: false });

        const candidates = await candidateQuery;
        if (!candidates.length) {
          return { deletedCount: 0, deletedLinks: [], hasMore: false };
        }

        const candidateIds = candidates.map((row) => row.id);
        const lockQuery = trx("links")
          .select("links.id", "links.address", "links.domain_id")
          .whereIn("links.id", candidateIds);
        applyMatch(lockQuery, match);
        if (!knex.isSQLite) {
          lockQuery.forUpdate();
        }
        const rows = await lockQuery;
        if (!rows.length) {
          return { deletedCount: 0, deletedLinks: [], hasMore: false };
        }

        const ids = rows.map((row) => row.id);
        const deleteQuery = trx("links").whereIn("links.id", ids);
        applyMatch(deleteQuery, match);
        const count = await deleteQuery.delete();

        return {
          deletedCount: count,
          deletedLinks: rows,
          hasMore: candidates.length === CHUNK_SIZE && count > 0,
        };
      });

      totalCount += deletedCount;
      if (env.REDIS_ENABLED && deletedLinks.length && deletedCount > 0) {
        await redis.safeDelMany(collectLinkAndStatsKeys(deletedLinks));
      }

      if (!hasMore) break;
    }
  }

  return { count: totalCount };
}

async function update(match, update) {
  const updateData = { ...update };
  if (updateData.password) {
    const salt = await bcrypt.genSalt(12);
    updateData.password = await bcrypt.hash(updateData.password, salt);
  }

  const { existingLinks, updatedLinks } = await knex.transaction(async (trx) => {
    const selectQuery = trx("links").select("links.id", "links.address", "links.domain_id");
    applyMatch(selectQuery, match);
    if (!knex.isSQLite) {
      selectQuery.forUpdate();
    }
    const existingLinks = await selectQuery;

    if (!existingLinks.length) {
      return { existingLinks: [], updatedLinks: [] };
    }

    const ids = existingLinks.map(link => link.id);
    const now = utils.dateToUTC(new Date());

    for (const chunk of chunkArray(ids)) {
      const updateQuery = trx("links").whereIn("links.id", chunk);
      applyMatch(updateQuery, match);
      await updateQuery.update({ ...updateData, updated_at: now });
    }

    const updatedLinks = [];
    for (const chunk of chunkArray(ids)) {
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
  batchRemove,
  batchRemoveFiltered,
  claimClick,
  create,
  find,
  findReusable,
  get,
  getAdmin,
  isClickLimitReached,
  remove,
  total,
  totalAdmin,
  update,
}
