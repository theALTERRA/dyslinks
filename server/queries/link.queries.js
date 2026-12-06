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
  if (!domain) return;
  const normalized = String(domain).trim().toLowerCase();
  if (!normalized) return;

  if (utils.normalizeHostname(normalized) === utils.normalizeHostname(env.DEFAULT_DOMAIN)) {
    query.whereNull("links.domain_id");
  } else {
    query.andWhereRaw("LOWER(domains.address) = ?", [normalized]);
  }
}

function applyUserLinkFilters(query, match, params) {
  applyMatch(query, match);

  if (Array.isArray(params?.uuids)) {
    query.whereIn("links.uuid", params.uuids);
  }

  if (params?.domain) {
    applyDomainFilter(query, params.domain);
  }

  if (params?.search) {
    knexUtils.whereLikeEscaped(
      query,
      knex.raw("concat_ws(' ', description, links.address, target, domains.address)"),
      params.search
    );
  }

  query.leftJoin("domains", "links.domain_id", "domains.id");
}

async function total(match, params) {
  const query = knex("links");

  applyUserLinkFilters(query, match, params);
  query.count("* as count");
  
  const [{ count }] = await query;

  return typeof count === "number" ? count : parseInt(count);
}

async function totalAdmin(match, params) {
  const query = knex("links");

  applyMatch(query, match);
  
  if (params?.user) {
    const parsedUserId = parsePositiveInt32(params.user);
    if (parsedUserId === null) {
      knexUtils.whereLikeEscaped(query, "users.email", params.user);
    } else {
      query.andWhere("links.user_id", parsedUserId);
    }
  }

  if (params?.search) {
    knexUtils.whereLikeEscaped(
      query,
      knex.raw("concat_ws(' ', description, links.address, target)"),
      params.search
    );
  }

  if (params?.domain) {
    knexUtils.whereLikeEscaped(query, "domains.address", params.domain);
  }
  
  query.leftJoin("domains", "links.domain_id", "domains.id");
  query.leftJoin("users", "links.user_id", "users.id");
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
    knexUtils.whereLikeEscaped(
      query,
      knex.raw("concat_ws(' ', description, links.address, target)"),
      params.search
    );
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

module.exports = {
  normalizeMatch,
  batchRemove,
  batchRemoveFiltered,
  create,
  find,
  get,
  getAdmin,
  incrementVisit,
  remove,
  total,
  totalAdmin,
  update,
}
