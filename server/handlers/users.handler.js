const bcrypt = require("bcryptjs");

const { chunkArray } = require("../queries/helpers");
const locals = require("./locals.handler");
const query = require("../queries");
const utils = require("../utils");
const redis = require("../redis");
const knex = require("../knex");
const mail = require("../mail");
const env = require("../env");

const CustomError = utils.CustomError;

async function get(req, res) {
  const canUseOwn = !env.DISALLOW_CUSTOM_DOMAINS || req.user.admin;
  const domains = await query.domain.getForUser(req.user.id, { includeOwn: canUseOwn });

  const data = {
    has_apikey: !!req.user.apikey,
    email: req.user.email,
    default_domain: locals.resolveUserDefaultDomain(req.user, domains),
    domains: domains.map(utils.sanitize.domain)
  };

  return res.status(200).send(data);
};

async function setDefaultDomain(req, res) {
  const domain = req.validatedDomain || null;

  const updatedUser = await query.user.update(
    { id: req.user.id },
    { default_domain_id: domain ? domain.id : null }
  );

  if (!updatedUser) {
    throw new CustomError("Couldn't update default domain. Try again later.");
  }

  req.user.default_domain_id = updatedUser.default_domain_id;

  const user_default_domain = domain ? domain.address : utils.DEFAULT_DOMAIN_CLEAN;

  if (req.isHTML) {
    const canUseOwn = !env.DISALLOW_CUSTOM_DOMAINS || req.user.admin;
    let domains = res.locals.domains;
    let shortenerDomains = res.locals.shortener_domains;
    if (!Array.isArray(shortenerDomains) || (canUseOwn && !Array.isArray(domains))) {
      const [ownDomains, availableDomains] = await Promise.all([
        canUseOwn ? query.domain.get({ user_id: req.user.id }) : Promise.resolve([]),
        query.domain.getForUser(req.user.id, { includeOwn: canUseOwn })
      ]);
      domains = ownDomains.map(utils.sanitize.domain);
      shortenerDomains = availableDomains.map(utils.sanitize.domain);
    }

    res.render("partials/settings/domain/default_domain", {
      domains,
      shortener_domains: shortenerDomains,
      user_default_domain,
      swap_oob_table: canUseOwn,
      success: "Default domain has been updated."
    });
    return;
  }

  return res.status(200).send({
    default_domain: user_default_domain,
    message: "Default domain has been updated."
  });
};

async function remove(req, res) {
  await query.user.remove(req.user);

  utils.deleteCurrentToken(res);
  if (req.session) {
    req.session = null;
  }

  if (req.isHTML) {
    res.setHeader("HX-Trigger-After-Swap", "redirectToHomepage");
    res.render("partials/settings/delete_account", {
      success: "Account has been deleted. Logging out..."
    });
    return;
  }

  return res.status(200).send("OK");
};

async function removeByAdmin(req, res) {
  const user = await query.user.find({ id: req.params.id });

  if (!user) {
    const message = "Could not find the user.";
    if (req.isHTML) {
      res.setHeader("HX-Reswap", "outerHTML");
      return res.render("partials/dialog_message", {
        layout: false,
        message
      });
    } else {
      throw new CustomError(message, 400);
    }
  }

  if (user.id === req.user.id) {
    const message = "You cannot delete your own account from the admin panel.";
    if (req.isHTML) {
      res.setHeader("HX-Reswap", "outerHTML");
      return res.render("partials/dialog_message", {
        layout: false,
        message
      });
    } else {
      throw new CustomError(message, 400);
    }
  }

  await query.user.remove(user);

  if (req.isHTML) {
    res.setHeader("HX-Reswap", "outerHTML");
    res.setHeader("HX-Trigger", "reloadMainTable");
    res.render("partials/admin/dialog/delete_user_success", {
      email: user.email,
    });
    return;
  }
  
  return res.status(200).send({ message: "User has been deleted successfully." });
};

async function getAdmin(req, res) {
  const { limit, skip } = req.context;
  const { role, search } = req.query;
  const verified = utils.parseBooleanQuery(req.query.verified);
  const banned = utils.parseBooleanQuery(req.query.banned);
  const domains = utils.parseBooleanQuery(req.query.domains);
  const links = utils.parseBooleanQuery(req.query.links);

  const match = {
    ...(role && { role }),
    ...(verified !== undefined && { verified }),
    ...(banned !== undefined && { banned }),
  };

  const [data, total] = await Promise.all([
    query.user.getAdmin(match, { limit, search, domains, links, skip }),
    query.user.totalAdmin(match, { search, domains, links })
  ]);

  const users = data.map(utils.sanitize.user_admin);
    
  if (req.isHTML) {
    const view = req.headers["hx-request"] === "true" && req.headers["hx-target"] === "admin-table-body"
      ? "partials/admin/users/rows"
      : "partials/admin/users/table";
    res.render(view, {
      total,
      total_formatted: total.toLocaleString("en-US"),
      limit,
      skip,
      users,
    })
    return;
  }

  return res.send({
    total,
    limit,
    skip,
    data: users,
  });
};

async function ban(req, res) {
  const { id } = req.params;
  const body = req.body || {};

  const update = {
    banned_by_id: req.user.id,
    banned: true
  };

  const { user, cacheKeys } = await knex.transaction(async (trx) => {
    const now = utils.dateToUTC(new Date());
    const userQuery = trx("users").where({ id });
    if (!knex.isSQLite) {
      userQuery.forUpdate();
    }
    const targetUser = await userQuery.first();

    if (!targetUser) {
      throw new CustomError("No user has been found.", 400);
    }

    if (targetUser.id === req.user.id) {
      throw new CustomError("You cannot ban your own account.", 400);
    }

    if (utils.isAdmin(targetUser)) {
      throw new CustomError("You cannot ban an admin account.", 400);
    }

    if (targetUser.banned) {
      throw new CustomError("User has been banned already.", 400);
    }

    const keys = [];
    if (env.REDIS_ENABLED) {
      keys.push(redis.key.userById(targetUser.id));
      if (targetUser.apikey) keys.push(redis.key.userByApiKey(targetUser.apikey));
    }

    // Ban user (invalidate active sessions and revoke API key)
    await trx("users")
      .where("id", targetUser.id)
      .increment("token_version", 1)
      .update({ ...update, apikey: null, updated_at: now });

    // Ban user links
    if (body.links) {
      if (env.REDIS_ENABLED) {
        const userLinks = await trx("links")
          .select("address", "domain_id")
          .where("user_id", targetUser.id);
        for (const l of userLinks) {
          if (l.address) keys.push(redis.key.link(l.address, l.domain_id));
        }
      }
      await trx("links").where("user_id", targetUser.id).update({ ...update, updated_at: now });
    }

    // Ban user domains and clear default_domain_id references
    if (body.domains) {
      const userDomains = await trx("domains")
        .select("id", "address")
        .where("user_id", targetUser.id);

      if (userDomains.length > 0) {
        const domainIds = userDomains.map(d => d.id);
        if (env.REDIS_ENABLED) {
          for (const d of userDomains) {
            if (d.address) keys.push(redis.key.domain(d.address));
          }
        }
        await trx("domains")
          .where("user_id", targetUser.id)
          .update({ ...update, shared: false, updated_at: now });

        for (const chunk of chunkArray(domainIds)) {
          if (env.REDIS_ENABLED) {
            const defaultUsers = await trx("users")
              .select("id", "apikey")
              .whereIn("default_domain_id", chunk);
            for (const u of defaultUsers) {
              if (u.id !== undefined && u.id !== null) keys.push(redis.key.userById(u.id));
              if (u.apikey) keys.push(redis.key.userByApiKey(u.apikey));
            }
          }
          await trx("users")
            .whereIn("default_domain_id", chunk)
            .update({ default_domain_id: null, updated_at: now });
        }
      }
    }

    return { user: targetUser, cacheKeys: keys };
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
    res.render("partials/admin/dialog/ban_user_success", {
      email: user.email,
    });
    return;
  }

  return res.status(200).send({ message: "Banned user successfully." });
}

async function create(req, res) {
  const { email, password: rawPassword, role, verified, banned, verification_email } = req.body;
  const salt = await bcrypt.genSalt(12);
  const password = await bcrypt.hash(rawPassword, salt);

  let user;
  try {
    user = await query.user.create({
      email: String(email).trim().toLowerCase(),
      password,
      role,
      verified,
      banned,
      verification_email,
    });
  } catch (err) {
    if (utils.isUniqueConstraintError(err)) {
      const error = "User already exists.";
      res.locals.errors = { email: error };
      throw new CustomError(error, 400);
    }
    throw err;
  }

  if (env.MAIL_ENABLED && verification_email && !user.banned && !user.verified) {
    mail.verification(user).catch((error) => {
      console.error("Send verification email error:\n", error);
    });
  }

  if (req.isHTML) {
    res.setHeader("HX-Trigger", "reloadMainTable");
    res.render("partials/admin/dialog/create_user_success", {
      email: user.email,
    });
    return;
  }

  return res.status(201).send({ message: "The user has been created successfully." });
}

module.exports = {
  ban,
  create,
  get,
  getAdmin,
  remove,
  removeByAdmin,
  setDefaultDomain,
}