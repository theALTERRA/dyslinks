const { chunkArray } = require("../queries/helpers");
const validators = require("./validators.handler");
const locals = require("./locals.handler");
const query = require("../queries");
const redis = require("../redis");
const utils = require("../utils");
const knex = require("../knex");
const env = require("../env");

const { CustomError, sanitize } = utils;

async function validateDomainHomepageTarget(homepage, domainAddress, res) {
  if (!homepage) return;
  const homepageDomain = utils.normalizeHostname(URL.parse(homepage)?.hostname);
  const normalizedDomainAddress = utils.normalizeHostname(domainAddress);
  if (homepageDomain && normalizedDomainAddress && homepageDomain === normalizedDomainAddress) {
    const error = "Homepage cannot point to the domain itself.";
    res.locals.errors = { homepage: error };
    throw new CustomError(error, 400);
  }
  const homepageLookupHost = utils.extractLookupHostname(homepage);
  try {
    await Promise.all([
      validators.bannedDomain(homepageDomain),
      validators.bannedHost(homepageLookupHost),
    ]);
  } catch (err) {
    if (err instanceof CustomError) {
      res.locals.errors = { homepage: err.message };
    }
    throw err;
  }
}

async function add(req, res) {
  const { address, homepage } = req.body;

  try {
    await validators.bannedDomain(address);
  } catch (err) {
    if (err instanceof CustomError) {
      res.locals.errors = { address: err.message };
    }
    throw err;
  }

  await validateDomainHomepageTarget(homepage, address, res);

  let domain;
  try {
    domain = await query.domain.create({
      address,
      homepage: homepage || null,
      user_id: req.user.id
    });
  } catch (err) {
    if (utils.isUniqueConstraintError(err)) {
      const error = "You can't add this domain.";
      res.locals.errors = { address: error };
      throw new CustomError(error, 400);
    }
    throw err;
  }

  if (req.isHTML) {
    const [ownDomains, availableDomains] = await Promise.all([
      query.domain.get({ user_id: req.user.id }),
      query.domain.getForUser(req.user.id)
    ]);
    res.setHeader("HX-Reswap", "none");
    res.setHeader("HX-Trigger-After-Swap", "closeAddDomainForm");
    res.render("partials/settings/domain/table", {
      domains: ownDomains.map(sanitize.domain),
      shortener_domains: availableDomains.map(sanitize.domain),
      user_default_domain: locals.resolveUserDefaultDomain(req.user, availableDomains),
      swap_oob_default: true,
    });
    return;
  }
  
  return res.status(200).send(sanitize.domain(domain));
};

async function addAdmin(req, res) {
  const { address, banned, homepage, shared } = req.body;

  await validateDomainHomepageTarget(homepage, address, res);

  let domain;
  try {
    domain = await query.domain.create({
      address,
      homepage: homepage || null,
      banned,
      shared: !banned && !!shared,
      ...(banned && { banned_by_id: req.user.id })
    });
  } catch (err) {
    if (utils.isUniqueConstraintError(err)) {
      const error = "Domain already exists.";
      res.locals.errors = { address: error };
      throw new CustomError(error, 400);
    }
    throw err;
  }

  if (req.isHTML) {
    res.setHeader("HX-Trigger", "reloadMainTable");
    res.render("partials/admin/dialog/add_domain_success", {
      address: domain.address,
    });
    return;
  }
  
  return res.status(200).send({ message: "The domain has been added successfully." });
};

async function edit(req, res) {
  const domain =
    req.targetDomain ||
    (await query.domain.find({
      uuid: req.params.id,
      user_id: req.user.id
    }));

  if (!domain) {
    throw new CustomError("Could not find the domain.", 404);
  }

  if (domain.banned && !req.user.admin) {
    throw new CustomError("Banned domains cannot be edited.", 403);
  }

  const homepage = req.body.homepage ? req.body.homepage : null;

  await validateDomainHomepageTarget(homepage, domain.address, res);

  const [updatedDomain] = await query.domain.update(
    { id: domain.id },
    { homepage }
  );

  if (!updatedDomain) {
    throw new CustomError("Could not update the domain.", 500);
  }

  if (req.isHTML) {
    const [ownDomains, availableDomains] = await Promise.all([
      query.domain.get({ user_id: req.user.id }),
      query.domain.getForUser(req.user.id)
    ]);
    res.setHeader("HX-Reswap", "outerHTML");
    res.render("partials/settings/domain/edit_success", {
      domains: ownDomains.map(sanitize.domain),
      user_default_domain: locals.resolveUserDefaultDomain(req.user, availableDomains),
      address: updatedDomain.address,
      homepage_url: updatedDomain.homepage || null,
    });
    return;
  }

  return res.status(200).send(sanitize.domain(updatedDomain));
}

async function editAdmin(req, res) {
  const id = parseInt(req.params.id, 10);
  const domain = req.targetDomain || (await query.domain.find({ id }));

  if (!domain) {
    throw new CustomError("Could not find the domain.", 404);
  }

  const homepage = req.body.homepage ? req.body.homepage : null;

  await validateDomainHomepageTarget(homepage, domain.address, res);

  const [updatedDomain] = await query.domain.update(
    { id: domain.id },
    { homepage }
  );

  if (!updatedDomain) {
    throw new CustomError("Could not update the domain.", 500);
  }

  if (req.isHTML) {
    res.setHeader("HX-Reswap", "outerHTML");
    res.setHeader("HX-Trigger", "reloadMainTable");
    res.render("partials/admin/dialog/edit_domain_success", {
      address: updatedDomain.address,
      homepage_url: updatedDomain.homepage || null,
    });
    return;
  }

  return res.status(200).send(sanitize.domain(updatedDomain));
}

async function remove(req, res) {
  const domain = await query.domain.find({
    uuid: req.params.id,
    user_id: req.user.id
  });

  if (!domain) {
    throw new CustomError("Could not delete the domain.", 400);
  }
  
  const [updatedDomain] = await query.domain.update(
    { id: domain.id },
    { user_id: null }
  );

  if (!updatedDomain) {
    throw new CustomError("Could not delete the domain.", 500);
  }

  if (!domain.shared) {
    await query.user.clearDefaultDomain(domain.id);
    if (req.user.default_domain_id === domain.id) {
      req.user.default_domain_id = null;
    }
  }

  if (req.isHTML) {
    const [ownDomains, availableDomains] = await Promise.all([
      query.domain.get({ user_id: req.user.id }),
      query.domain.getForUser(req.user.id)
    ]);
    res.setHeader("HX-Reswap", "outerHTML");
    res.render("partials/settings/domain/delete_success", {
      domains: ownDomains.map(sanitize.domain),
      shortener_domains: availableDomains.map(sanitize.domain),
      user_default_domain: locals.resolveUserDefaultDomain(req.user, availableDomains),
      address: domain.address,
    });
    return;
  }

  return res.status(200).send({ message: "Domain deleted successfully" });
};

async function removeAdmin(req, res) {
  const id = req.params.id;
  const links =
    utils.parseBooleanQuery(req.query.links) === true ||
    req.query.links === "1" ||
    req.query.links === "on";

  const { domain, affectedLinks, affectedUsers } = await knex.transaction(async (trx) => {
    const domainQuery = trx("domains").where({ id });
    if (!knex.isSQLite) {
      domainQuery.forUpdate();
    }
    const domain = await domainQuery.first();

    if (!domain) {
      throw new CustomError("Could not find the domain.", 400);
    }

    const domainLinks = await trx("links")
      .select("id", "address", "domain_id")
      .where("domain_id", domain.id);

    const now = utils.dateToUTC(new Date());

    if (links) {
      await trx("links").where("domain_id", domain.id).delete();
    } else if (domainLinks.length > 0) {
      const addresses = domainLinks.map(l => l.address);
      for (const chunk of chunkArray(addresses)) {
        const collision = await trx("links")
          .select("address")
          .whereNull("domain_id")
          .whereIn("address", chunk)
          .first();
        if (collision) {
          throw new CustomError(
            `Cannot detach links because slug "${collision.address}" already exists on the default domain.`,
            409
          );
        }
      }

      try {
        if (domain.banned) {
          await trx("links")
            .where("domain_id", domain.id)
            .andWhere("banned", false)
            .update({
              domain_id: null,
              banned: true,
              banned_by_id: domain.banned_by_id || req.user.id,
              updated_at: now,
            });
          await trx("links")
            .where("domain_id", domain.id)
            .update({ domain_id: null, updated_at: now });
        } else {
          await trx("links")
            .where("domain_id", domain.id)
            .update({ domain_id: null, updated_at: now });
        }
      } catch (err) {
        if (utils.isUniqueConstraintError(err)) {
          throw new CustomError("Cannot detach links due to slug collision on the default domain.", 409);
        }
        throw err;
      }
    }

    const affectedUsers = env.REDIS_ENABLED
      ? await trx("users").select("id", "apikey").where("default_domain_id", domain.id)
      : [];

    await trx("users")
      .where("default_domain_id", domain.id)
      .update({ default_domain_id: null, updated_at: now });

    await trx("domains").where("id", domain.id).delete();

    return { domain, affectedLinks: domainLinks, affectedUsers };
  });

  if (env.REDIS_ENABLED) {
    const cacheKeys = [redis.key.domain(domain.address)];
    for (const link of affectedLinks) {
      if (link.address) {
        cacheKeys.push(redis.key.link(link.address, link.domain_id));
        if (!links) {
          cacheKeys.push(redis.key.link(link.address, null));
        }
      }
      if (links && link.id !== undefined && link.id !== null) {
        cacheKeys.push(redis.key.stats(link.id));
      }
    }
    for (const u of affectedUsers) {
      if (u.id !== undefined && u.id !== null) cacheKeys.push(redis.key.userById(u.id));
      if (u.apikey) cacheKeys.push(redis.key.userByApiKey(u.apikey));
    }
    await redis.safeDelMany(cacheKeys);
  }

  if (req.isHTML) {
    res.setHeader("HX-Reswap", "outerHTML");
    res.setHeader("HX-Trigger", "reloadMainTable");
    res.render("partials/admin/dialog/delete_domain_success", {
      address: domain.address,
    });
    return;
  }

  return res.status(200).send({ message: "Domain deleted successfully" });
}

async function getAdmin(req, res) {
  const { limit, skip } = req.context;
  const search = req.query.search;
  const user = req.query.user;
  const banned = utils.parseBooleanQuery(req.query.banned);
  const owner = utils.parseBooleanQuery(req.query.owner);
  const links = utils.parseBooleanQuery(req.query.links);
  const shared = utils.parseBooleanQuery(req.query.shared);

  const match = {
    ...(banned !== undefined && { banned }),
    ...(shared !== undefined && { shared }),
    ...(owner !== undefined && { user_id: [owner ? "is not" : "is", null] }),
  };

  const [data, total] = await Promise.all([
    query.domain.getAdmin(match, { limit, search, user, links, skip }),
    query.domain.totalAdmin(match, { search, user, links })
  ]);

  const domains = data.map(utils.sanitize.domain_admin);

  if (req.isHTML) {
    const view = req.headers["hx-request"] === "true" && req.headers["hx-target"] === "admin-table-body"
      ? "partials/admin/domains/rows"
      : "partials/admin/domains/table";
    res.render(view, {
      total,
      total_formatted: total.toLocaleString("en-US"),
      limit,
      skip,
      table_domains: domains,
    })
    return;
  }

  return res.send({
    total,
    limit,
    skip,
    data: domains,
  });
}

async function ban(req, res) {
  const { id } = req.params;
  const body = req.body || {};

  const update = {
    banned_by_id: req.user.id,
    banned: true,
  };

  const { domain, cacheKeys } = await knex.transaction(async (trx) => {
    const now = utils.dateToUTC(new Date());
    const domainQuery = trx("domains").where({ id });
    if (!knex.isSQLite) {
      domainQuery.forUpdate();
    }
    const targetDomain = await domainQuery.first();

    if (!targetDomain) {
      throw new CustomError("No domain has been found.", 400);
    }

    if (targetDomain.banned) {
      throw new CustomError("Domain has been banned already.", 400);
    }

    const keys = [];
    if (env.REDIS_ENABLED && targetDomain.address) {
      keys.push(redis.key.domain(targetDomain.address));
    }

    await trx("domains")
      .where("id", targetDomain.id)
      .update({ ...update, shared: false, updated_at: now });

    if (env.REDIS_ENABLED) {
      const defaultUsers = await trx("users")
        .select("id", "apikey")
        .where("default_domain_id", targetDomain.id);
      for (const u of defaultUsers) {
        if (u.id !== undefined && u.id !== null) keys.push(redis.key.userById(u.id));
        if (u.apikey) keys.push(redis.key.userByApiKey(u.apikey));
      }
    }
    await trx("users")
      .where("default_domain_id", targetDomain.id)
      .update({ default_domain_id: null, updated_at: now });

    // Ban owner (guard against banning self or admin accounts)
    if (body.user && targetDomain.user_id && targetDomain.user_id !== req.user.id) {
      const ownerQuery = trx("users").where("id", targetDomain.user_id);
      if (!knex.isSQLite) {
        ownerQuery.forUpdate();
      }
      const owner = await ownerQuery.first();
      if (owner && !utils.isAdmin(owner)) {
        if (env.REDIS_ENABLED) {
          keys.push(redis.key.userById(owner.id));
          if (owner.apikey) keys.push(redis.key.userByApiKey(owner.apikey));
        }
        await trx("users")
          .where("id", owner.id)
          .increment("token_version", 1)
          .update({ ...update, apikey: null, updated_at: now });
      }
    }

    // Ban links on this domain
    if (body.links) {
      if (env.REDIS_ENABLED) {
        const domainLinks = await trx("links")
          .select("address", "domain_id")
          .where("domain_id", targetDomain.id);
        for (const l of domainLinks) {
          if (l.address) keys.push(redis.key.link(l.address, l.domain_id));
        }
      }
      await trx("links")
        .where("domain_id", targetDomain.id)
        .update({ ...update, updated_at: now });
    }

    return { domain: targetDomain, cacheKeys: keys };
  }).catch((err) => {
    if (err instanceof CustomError) throw err;
    throw new CustomError("Couldn't ban entries.");
  });

  if (env.REDIS_ENABLED && cacheKeys.length > 0) {
    await redis.safeDelMany(cacheKeys);
  }

  // 6. send response
  if (req.isHTML) {
    res.setHeader("HX-Reswap", "outerHTML");
    res.setHeader("HX-Trigger", "reloadMainTable");
    res.render("partials/admin/dialog/ban_domain_success", {
      address: domain.address,
    });
    return;
  }

  return res.status(200).send({ message: "Banned domain successfully." });
}

async function toggleShare(req, res) {
  const { id } = req.params;

  const { nextShared, cacheKeys } = await knex.transaction(async (trx) => {
    const domainQuery = trx("domains").where({ id });
    if (!knex.isSQLite) {
      domainQuery.forUpdate();
    }
    const domain = await domainQuery.first();

    if (!domain) {
      throw new CustomError("No domain has been found.", 400);
    }

    if (domain.banned) {
      throw new CustomError("Cannot share a banned domain.", 400);
    }

    const updatedShared = !domain.shared;
    const now = utils.dateToUTC(new Date());

    const affected = await trx("domains")
      .where({ id: domain.id, banned: false })
      .update({ shared: updatedShared, updated_at: now });

    if (!affected) {
      throw new CustomError("Cannot share a banned domain.", 400);
    }

    const keys = [];
    if (env.REDIS_ENABLED && domain.address) {
      keys.push(redis.key.domain(domain.address));
    }

    if (!updatedShared) {
      const usersQuery = trx("users")
        .select("id", "apikey")
        .where("default_domain_id", domain.id);
      if (domain.user_id) {
        usersQuery.andWhereNot("id", domain.user_id);
      }
      if (!knex.isSQLite) {
        usersQuery.forUpdate();
      }
      const affectedUsers = await usersQuery;

      if (affectedUsers.length > 0) {
        for (const chunk of chunkArray(affectedUsers.map((u) => u.id))) {
          const updateUsers = trx("users")
            .whereIn("id", chunk)
            .andWhere("default_domain_id", domain.id);
          if (domain.user_id) {
            updateUsers.andWhereNot("id", domain.user_id);
          }
          await updateUsers.update({ default_domain_id: null, updated_at: now });
        }

        if (env.REDIS_ENABLED) {
          for (const u of affectedUsers) {
            if (u.id !== undefined && u.id !== null) keys.push(redis.key.userById(u.id));
            if (u.apikey) keys.push(redis.key.userByApiKey(u.apikey));
          }
        }
      }
    }

    return { nextShared: updatedShared, cacheKeys: keys };
  });

  if (env.REDIS_ENABLED && cacheKeys.length > 0) {
    await redis.safeDelMany(cacheKeys);
  }

  if (req.isHTML) {
    res.setHeader("HX-Trigger", "reloadMainTable");
    return res.status(200).send("");
  }

  return res.status(200).send({
    shared: nextShared,
    message: nextShared ? "Domain is now shared with all users." : "Domain is no longer shared."
  });
}

module.exports = {
  add,
  addAdmin,
  ban,
  edit,
  editAdmin,
  getAdmin,
  remove,
  removeAdmin,
  toggleShare,
}