const { chunkArray, normalizeMatchColumns, parsePositiveInt32 } = require("./helpers");
const { addMinutes } = require("date-fns");
const { randomUUID } = require("node:crypto");

const { ROLES } = require("../consts");
const knexUtils = require("../utils/knex");
const utils = require("../utils");
const redis = require("../redis");
const knex = require("../knex");
const env = require("../env");

const ALLOWED_QUERY_OPERATORS = new Set(["=", "!=", "<", ">", "<=", ">=", "is", "is not"]);

function applyMatchConditions(queryBuilder, match) {
  Object.entries(match).forEach(([key, value]) => {
    if (Array.isArray(value)) {
      if (value.length === 2 && ALLOWED_QUERY_OPERATORS.has(String(value[0]).toLowerCase())) {
        queryBuilder.andWhere(key, value[0], value[1]);
      } else {
        throw new Error(`Invalid query condition for ${key}`);
      }
    } else if (value === null) {
      queryBuilder.whereNull(key);
    } else {
      queryBuilder.andWhere(key, value);
    }
  });
}

function normalizeEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : email;
}

async function find(match) {
  const matchKeys = Object.keys(match);
  const isPureIdLookup = matchKeys.length === 1 && matchKeys[0] === "id" && match.id !== undefined && match.id !== null;
  const isPureApiKeyLookup =
    matchKeys.length === 1 &&
    matchKeys[0] === "apikey" &&
    typeof match.apikey === "string" &&
    match.apikey.length > 0;

  if (env.REDIS_ENABLED && (isPureIdLookup || isPureApiKeyLookup)) {
    const cacheKey = isPureIdLookup
      ? redis.key.userById(match.id)
      : redis.key.userByApiKey(match.apikey);
    const cachedUser = await redis.safeGetJSON(cacheKey);
    if (cachedUser) {
      if (isPureIdLookup && String(cachedUser.id) === String(match.id)) {
        return cachedUser;
      }
      if (isPureApiKeyLookup && utils.timingSafeStringEqual(cachedUser.apikey, match.apikey)) {
        return cachedUser;
      }
    }
  }

  const query = knex("users");
  applyMatchConditions(query, match);

  const user = await query.first();

  if (user && env.REDIS_ENABLED) {
    if (isPureIdLookup) {
      redis.safeSet(redis.key.userById(user.id), user, 60 * 15);
    }
    if (isPureApiKeyLookup && user.apikey) {
      redis.safeSet(redis.key.userByApiKey(user.apikey), user, 60 * 15);
    }
  }

  return user;
}

async function add(params) {
  const data = {
    email: normalizeEmail(params.email),
    password: params.password,
    ...(params.role && { role: params.role }),
    ...(params.verified !== undefined && { verified: params.verified }),
    verification_token: randomUUID(),
    verification_expires: utils.dateToUTC(addMinutes(new Date(), 60))
  };

  await knex("users").insert(data);
  return data;
}

async function update(match, update, methods) {
  const { user, updated_user } = await knex.transaction(async function(trx) {
    const query = trx("users");
    applyMatchConditions(query, match);
    if (!knex.isSQLite) {
      query.forUpdate();
    }

    const user = await query.select("id", "apikey").first();
    if (!user) return {};
    
    const updateQuery = trx("users").where("id", user.id);
    applyMatchConditions(updateQuery, match);
    if (methods?.increments) {
      methods.increments.forEach(columnName => {
        updateQuery.increment(columnName);
      });
    }
    
    const affected = await updateQuery.update({ ...update, updated_at: utils.dateToUTC(new Date()) });
    if (!affected) return {};

    const updated_user = await trx("users").where("id", user.id).first();

    return { user, updated_user };
  });

  if (env.REDIS_ENABLED && user) {
    const cacheKeys = [
      user.id !== undefined && user.id !== null ? redis.key.userById(user.id) : null,
      user.apikey ? redis.key.userByApiKey(user.apikey) : null,
      updated_user?.apikey ? redis.key.userByApiKey(updated_user.apikey) : null,
    ];
    await redis.safeDelMany(cacheKeys);
  }

  return updated_user;
}

async function remove(user) {
  const { deletedUser, currentUser, userLinks, userDomains } = await knex.transaction(async (trx) => {
    const userQuery = trx("users").select("id", "apikey").where("id", user.id);
    if (!knex.isSQLite) {
      userQuery.forUpdate();
    }
    const existing = await userQuery.first();
    if (!existing) {
      return { deletedUser: 0, currentUser: null, userLinks: [], userDomains: [] };
    }

    let links = [];
    let domains = [];
    if (env.REDIS_ENABLED) {
      // Run queries sequentially on the shared transaction connection
      links = await trx("links").select("id", "address", "domain_id").where("user_id", user.id);
      domains = await trx("domains").select("address").where("user_id", user.id);
    }

    await trx("users").where("banned_by_id", user.id).update({ banned_by_id: null });
    await trx("domains").where("banned_by_id", user.id).update({ banned_by_id: null });
    await trx("hosts").where("banned_by_id", user.id).update({ banned_by_id: null });
    await trx("links").where("banned_by_id", user.id).update({ banned_by_id: null });

    const deleted = await trx("users").where("id", user.id).delete();
    return {
      deletedUser: deleted,
      currentUser: existing,
      userLinks: links,
      userDomains: domains,
    };
  });

  if (env.REDIS_ENABLED && deletedUser) {
    const cacheKeys = [
      "any-user",
      user.id !== undefined && user.id !== null ? redis.key.userById(user.id) : null,
      user.apikey ? redis.key.userByApiKey(user.apikey) : null,
      currentUser?.apikey ? redis.key.userByApiKey(currentUser.apikey) : null,
    ];

    for (const link of userLinks) {
      if (link.address) {
        cacheKeys.push(redis.key.link(link.address, link.domain_id));
      }
      if (link.id !== undefined && link.id !== null) {
        cacheKeys.push(redis.key.stats(link.id));
      }
    }

    for (const domain of userDomains) {
      if (domain.address) {
        cacheKeys.push(redis.key.domain(domain.address));
      }
    }

    await redis.safeDelMany(cacheKeys);
  }
  
  return !!deletedUser;
}

const selectable_admin = [
  "users.id",
  "users.email",
  "users.verified",
  "users.role",
  "users.banned",
  "users.banned_by_id",
  "users.created_at",
  "users.updated_at"
];

function normalizeMatch(match) {
  return normalizeMatchColumns(match, "users", ["banned"]);
}

function applyAdminFilters(query, params) {
  if (params?.search) {
    const parsedUserId = parsePositiveInt32(params.search);
    if (parsedUserId === null) {
      knexUtils.whereLikeEscaped(query, "users.email", params.search);
    } else {
      query.andWhere("users.id", parsedUserId);
    }
  }

  if (params?.domains !== undefined) {
    const domainsSubquery = function () {
      this.select(1).from("domains").whereRaw("domains.user_id = users.id");
    };
    if (params.domains) {
      query.whereExists(domainsSubquery);
    } else {
      query.whereNotExists(domainsSubquery);
    }
  }

  if (params?.links !== undefined) {
    const linksSubquery = function () {
      this.select(1).from("links").whereRaw("links.user_id = users.id");
    };
    if (params.links) {
      query.whereExists(linksSubquery);
    } else {
      query.whereNotExists(linksSubquery);
    }
  }
}

async function getAdmin(match, params) {
  const query = knex("users")
    .select(...selectable_admin)
    .where(normalizeMatch(match))
    .offset(params.skip)
    .limit(params.limit)
    .orderBy("users.id", "desc");

  applyAdminFilters(query, params);

  const users = await query;
  if (users.length === 0) {
    return [];
  }

  const userIds = users.map((u) => u.id);
  const needLinks = params?.links === undefined || Boolean(params.links);
  const needDomains = params?.domains === undefined || Boolean(params.domains);

  const domainsAgg = knex.isMySQL
    ? knex.raw("group_concat(address SEPARATOR ', ') AS domains")
    : knex.isSQLite
    ? knex.raw("group_concat(address, ', ') AS domains")
    : knex.raw("string_agg(address, ', ') AS domains");

  const linksByUserId = new Map();
  const domainsByUserId = new Map();

  for (const chunk of chunkArray(userIds)) {
    const [linkRows, domainRows] = await Promise.all([
      needLinks
        ? knex("links")
            .select("user_id")
            .count("* as links_count")
            .whereIn("user_id", chunk)
            .groupBy("user_id")
        : [],
      needDomains
        ? knex("domains")
            .select("user_id", domainsAgg)
            .whereIn("user_id", chunk)
            .groupBy("user_id")
        : []
    ]);

    for (const row of linkRows) {
      linksByUserId.set(row.user_id, row.links_count);
    }
    for (const row of domainRows) {
      domainsByUserId.set(row.user_id, row.domains);
    }
  }

  return users.map((user) => ({
    ...user,
    links_count: linksByUserId.get(user.id) ?? null,
    domains: domainsByUserId.get(user.id) ?? null
  }));
}

async function totalAdmin(match, params) {
  const query = knex("users")
    .count("* as count")
    .where(normalizeMatch(match));

  applyAdminFilters(query, params);

  const [{ count }] = await query;

  return typeof count === "number" ? count : parseInt(count);
}

async function create(params) {
  const shouldGenerateVerification = env.MAIL_ENABLED && params.verification_email && !params.banned && !params.verified;
  let [user] = await knex("users").insert({
    email: normalizeEmail(params.email),
    password: params.password,
    role: params.role || ROLES.USER,
    verified: params.verified ?? false,
    banned: params.banned ?? false,
    ...(params.oidc_issuer && { oidc_issuer: params.oidc_issuer }),
    ...(params.oidc_sub && { oidc_sub: params.oidc_sub }),
    ...(shouldGenerateVerification && {
      verification_token: randomUUID(),
      verification_expires: utils.dateToUTC(addMinutes(new Date(), 60)),
    }),
  }, "*");

  // mysql doesn't return the whole user, but rather the id number only
  // so we need to fetch the user ourselves
  if (typeof user === "number") {
    user = await knex("users").where("id", user).first();
  }

  return user;
}

// check if there exists a user
async function findAny() {
  if (env.REDIS_ENABLED) {
    const anyuser = await redis.safeGetJSON("any-user");
    if (anyuser) return true;
  }

  const anyuser = await knex("users").select("id").first();

  if (env.REDIS_ENABLED && anyuser) {
    redis.safeSet("any-user", anyuser, 60 * 5);
  }

  return !!anyuser;
}

async function clearDefaultDomain(domainId, keepUserId) {
  const affectedUsers = await knex.transaction(async (trx) => {
    const selectQuery = trx("users")
      .select("id", "apikey")
      .where("default_domain_id", domainId);
    if (keepUserId) {
      selectQuery.andWhereNot("id", keepUserId);
    }
    if (!knex.isSQLite) {
      selectQuery.forUpdate();
    }

    const users = await selectQuery;
    if (!users.length) return [];

    const now = utils.dateToUTC(new Date());
    const ids = users.map((u) => u.id);
    for (const chunk of chunkArray(ids)) {
      const updateQuery = trx("users")
        .whereIn("id", chunk)
        .andWhere("default_domain_id", domainId);
      if (keepUserId) {
        updateQuery.andWhereNot("id", keepUserId);
      }
      await updateQuery.update({
        default_domain_id: null,
        updated_at: now,
      });
    }

    return users;
  });

  if (env.REDIS_ENABLED && affectedUsers.length) {
    const cacheKeys = [];
    for (const u of affectedUsers) {
      if (u.id !== undefined && u.id !== null) cacheKeys.push(redis.key.userById(u.id));
      if (u.apikey) cacheKeys.push(redis.key.userByApiKey(u.apikey));
    }
    await redis.safeDelMany(cacheKeys);
  }
}

module.exports = {
  add,
  clearDefaultDomain,
  create,
  find,
  findAny,
  getAdmin,
  remove,
  totalAdmin,
  update,
}
