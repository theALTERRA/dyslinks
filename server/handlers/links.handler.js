const { differenceInSeconds } = require("date-fns");
const { lookup: dnsLookup } = require("node:dns/promises");
const bcrypt = require("bcryptjs");
const geoip = require("geoip-lite");
const { isbot } = require("isbot");

const validators = require("./validators.handler");
const auth = require("./auth.handler");
const transporter = require("../mail");
const query = require("../queries");
const queue = require("../queues");
const redis = require("../redis");
const knex = require("../knex");
const utils = require("../utils");
const env = require("../env");

const CustomError = utils.CustomError;

async function get(req, res) {
  const { limit, skip } = req.context;
  const search = req.query.search;
  const domain = req.query.domain;
  const sort = typeof req.query.sort === "string" ? req.query.sort : "created_at";
  const order = req.query.order === "asc" ? "asc" : "desc";
  const userId = req.user.id;

  const match = {
    user_id: userId
  };

  const [data, total] = await Promise.all([
    query.link.get(match, { limit, search, domain, skip, sort, order }),
    query.link.total(match, { search, domain })
  ]);

  if (req.isHTML) {
    const view = req.headers["hx-request"] === "true"
      ? "partials/links/rows"
      : "partials/links/table";
    res.render(view, {
      total,
      limit,
      skip,
      sort,
      order,
      has_filters: !!(search || domain),
      links: data.map(utils.sanitize.link_html),
    })
    return;
  }

  return res.send({
    total,
    limit,
    skip,
    data: data.map(utils.sanitize.link),
  });
};

async function getAdmin(req, res) {
  const { limit, skip } = req.context;
  const search = req.query.search;
  const user = req.query.user;
  let domain = req.query.domain;
  const banned = utils.parseBooleanQuery(req.query.banned);
  const anonymous = utils.parseBooleanQuery(req.query.anonymous);
  const has_domain = utils.parseBooleanQuery(req.query.has_domain);
  
  const match = {
    ...(banned !== undefined && { banned }),
    ...(anonymous !== undefined && { user_id: [anonymous ? "is" : "is not", null] }),
    ...(has_domain !== undefined && { domain_id: [has_domain ? "is not" : "is", null] }),
  };
  
  // if domain is equal to the default domain,
  // it means admins is looking for links with the default domain (no custom user domain)
  if (typeof domain === "string" && utils.normalizeHostname(domain) === utils.DEFAULT_HOST) {
    domain = undefined;
    match.domain_id = null;
  }
  
  const [data, total] = await Promise.all([
    query.link.getAdmin(match, { limit, search, user, domain, skip }),
    query.link.totalAdmin(match, { search, user, domain })
  ]);

  const links = data.map(utils.sanitize.link_admin);

  if (req.isHTML) {
    const view = req.headers["hx-request"] === "true" && req.headers["hx-target"] === "admin-table-body"
      ? "partials/admin/links/rows"
      : "partials/admin/links/table";
    res.render(view, {
      total,
      total_formatted: total.toLocaleString("en-US"),
      limit,
      skip,
      links,
    })
    return;
  }

  return res.send({
    total,
    limit,
    skip,
    data: links,
  });
};

async function create(req, res) {
  const { reuse, password, customurl, description, target, expire_in, max_clicks } = req.body;
  let fetched_domain = req.validatedDomain || null;

  if (!fetched_domain && !req.domainExplicit && req.user?.default_domain_id) {
    const defaultDomain = await query.domain.find({ id: req.user.default_domain_id });
    const canUseOwn = !env.DISALLOW_CUSTOM_DOMAINS || req.user.admin;
    if (defaultDomain && !defaultDomain.banned && (defaultDomain.shared || (canUseOwn && defaultDomain.user_id === req.user.id))) {
      fetched_domain = defaultDomain;
    }
  }

  const domain_id = fetched_domain ? fetched_domain.id : null;
  
  const targetDomain = utils.normalizeHostname(URL.parse(target)?.hostname);
  const targetLookupHost = utils.extractLookupHostname(target);
  const shouldReuse = reuse === true && !!req.user;

  const [existingLink, existingCustomUrl] = await Promise.all([
    shouldReuse &&
      query.link.findReusable({
        target,
        user_id: req.user.id,
        domain_id
      }),
    customurl &&
      query.link.find({
        address: customurl,
        domain_id
      }),
    validators.bannedDomain(targetDomain),
    validators.bannedHost(targetLookupHost)
  ]);
  
  // if "reuse" is true, try to return
  // the existent URL without creating one (unless banned or expired)
  const isExistingExpired =
    (existingLink?.expire_in && utils.parseDatetime(existingLink.expire_in) < new Date()) ||
    (existingLink?.max_clicks != null && Number(existingLink.visit_count ?? 0) >= Number(existingLink.max_clicks));
  if (existingLink && !existingLink.banned && !isExistingExpired) {
    if (req.isHTML) {
      res.setHeader("HX-Trigger", "reloadMainTable");
      res.setHeader("HX-Trigger-After-Swap", "resetShortenerForm");
      const shortURL = utils.getShortURL(existingLink.address, existingLink.domain);
      return res.render("partials/shortener", {
        link: shortURL.link,
        url: shortURL.url,
      });
    }
    return res.json(utils.sanitize.link(existingLink));
  }
  
  // Check if custom link already exists
  if (existingCustomUrl) {
    const error = "Custom URL is already in use.";
    res.locals.errors = { customurl: error };
    throw new CustomError(error, 400);
  }

  // Create new link (retry on rare concurrent auto-generated slug collision)
  let address = customurl || utils.generateRandomSlug();
  let link;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      link = await query.link.create({
        password,
        address,
        domain_id,
        description,
        target,
        expire_in,
        max_clicks,
        user_id: req.user && req.user.id
      });
      break;
    } catch (err) {
      if (!utils.isUniqueConstraintError(err)) {
        throw err;
      }
      if (customurl) {
        const error = "Custom URL is already in use.";
        res.locals.errors = { customurl: error };
        throw new CustomError(error, 400);
      }
      if (attempt === 2) {
        throw new CustomError("Could not generate a unique short link. Please try again.", 500);
      }
      address = utils.generateRandomSlug();
    }
  }

  link.domain = fetched_domain?.address;
  
  if (req.isHTML) {
    res.setHeader("HX-Trigger", "reloadMainTable");
    res.setHeader("HX-Trigger-After-Swap", "resetShortenerForm");
    const shortURL = utils.getShortURL(link.address, link.domain);
    return res.render("partials/shortener", {
      link: shortURL.link, 
      url: shortURL.url,
    });
  }
  
  return res
    .status(201)
    .send(utils.sanitize.link(link));
}

async function editLink(req, res, { template, sanitizeHtml }) {
  const link = await query.link.find({
    uuid: req.params.id,
    ...(!req.user.admin && { user_id: req.user.id })
  });

  if (!link) {
    throw new CustomError("Link was not found.", 404);
  }

  if (link.banned && !req.user.admin) {
    throw new CustomError("Banned links cannot be edited.", 403);
  }

  let isChanged = false;
  const clearExpireIn = req.body.clear_expire_in === true;
  delete req.body.clear_expire_in;

  [
    [req.body.address, "address"],
    [req.body.target, "target"],
    [req.body.description, "description"],
    [req.body.expire_in, "expire_in"],
    [req.body.max_clicks, "max_clicks"],
    [req.body.password, "password"]
  ].forEach(([value, name]) => {
    if (value === undefined) {
      if (name === "expire_in" && clearExpireIn && link.expire_in) {
        req.body.expire_in = null;
        isChanged = true;
      } else {
        delete req.body[name];
      }
      return;
    }
    if (value === "" || value === null) {
      if (name === "password" && link.password) {
        req.body.password = null;
        isChanged = true;
      } else if (name === "description" && link.description) {
        req.body.description = null;
        isChanged = true;
      } else if (name === "max_clicks" && link.max_clicks != null) {
        req.body.max_clicks = null;
        isChanged = true;
      } else if (
        name === "expire_in" &&
        link.expire_in &&
        (clearExpireIn ||
          (!req.isHTML && (value === null || value === "")) ||
          differenceInSeconds(utils.parseDatetime(link.expire_in), new Date()) >= 60)
      ) {
        req.body.expire_in = null;
        isChanged = true;
      } else {
        delete req.body[name];
      }
      return;
    }
    if (value === link[name] && name !== "password") {
      delete req.body[name];
      return;
    }
    if (name === "expire_in" && link.expire_in) {
      const initialExpireIn = typeof req.body.initial_expire_in === "string"
        ? req.body.initial_expire_in.trim().toLowerCase()
        : "";
      const rawExpireIn = typeof req.rawExpireIn === "string"
        ? req.rawExpireIn.trim().toLowerCase()
        : "";
      if (
        (initialExpireIn && rawExpireIn && initialExpireIn === rawExpireIn) ||
        Math.abs(differenceInSeconds(utils.parseDatetime(value), utils.parseDatetime(link.expire_in))) < 60
      ) {
        delete req.body.expire_in;
        return;
      }
    }
    if (name === "password") {
      if (value && value.replace(/•/ig, "").length === 0) {
        delete req.body.password;
        return;
      }
    }
    isChanged = true;
  });

  if (!isChanged) {
    throw new CustomError("Should at least update one field.", 400);
  }

  const { address, target, description, expire_in, max_clicks, password } = req.body;

  const targetDomain = target && utils.normalizeHostname(URL.parse(target)?.hostname);
  const targetLookupHost = target && utils.extractLookupHostname(target);
  const domain_id = link.domain_id || null;

  const tasks = await Promise.all([
    address &&
      query.link.find({
        address,
        domain_id
      }),
    target && validators.bannedDomain(targetDomain),
    target && validators.bannedHost(targetLookupHost)
  ]);

  // Check if custom link already exists
  if (tasks[0]) {
    const error = "Custom URL is already in use.";
    res.locals.errors = { address: error };
    throw new CustomError(error, 400);
  }

  // Update link
  let updatedLink;
  try {
    [updatedLink] = await query.link.update(
      {
        id: link.id
      },
      {
        ...(address && { address }),
        ...((description || description === null) && { description }),
        ...(target && { target }),
        ...((expire_in || expire_in === null) && { expire_in }),
        ...((max_clicks || max_clicks === null) && { max_clicks }),
        ...((password || password === null) && { password })
      }
    );
  } catch (err) {
    if (utils.isUniqueConstraintError(err)) {
      const error = "Custom URL is already in use.";
      res.locals.errors = { address: error };
      throw new CustomError(error, 400);
    }
    throw err;
  }

  if (req.isHTML) {
    const sanitized = sanitizeHtml(updatedLink);
    const initial_expire_in = expire_in === null
      ? ""
      : (typeof req.rawExpireIn === "string" ? req.rawExpireIn : sanitized.edit_expire_in);
    res.render(template, {
      swap_oob: true,
      edit_expanded: true,
      initial_expire_in,
      success: "Link has been updated.",
      ...sanitized,
    });
    return;
  }

  return res.status(200).send(utils.sanitize.link(updatedLink));
}

function edit(req, res) {
  return editLink(req, res, {
    template: "partials/links/edit",
    sanitizeHtml: utils.sanitize.link_html,
  });
}

function editAdmin(req, res) {
  return editLink(req, res, {
    template: "partials/admin/links/edit",
    sanitizeHtml: utils.sanitize.link_admin,
  });
}

async function remove(req, res) {
  const { error, isRemoved, link } = await query.link.remove({
    uuid: req.params.id,
    ...(!req.user.admin && { user_id: req.user.id, banned: false })
  });

  if (!isRemoved) {
    const message = error || "Could not delete the link.";
    throw new CustomError(message, 404);
  }

  if (req.isHTML) {
    res.setHeader("HX-Reswap", "outerHTML");
    res.setHeader("HX-Trigger", JSON.stringify({ reloadMainTable: true, linkDeleted: link.uuid }));
    res.render("partials/links/dialog/delete_success", {
      link: utils.getShortURL(link.address, link.domain).link,
    });
    return;
  }

  return res
    .status(200)
    .send({ message: "Link has been deleted successfully." });
};

async function bulkRemove(req, res) {
  const { all, domain, search, ids } = req.body;
  const match = {
    user_id: req.user.id,
    ...(!req.user.admin && { banned: false })
  };

  const params = all
    ? { domain, search }
    : { uuids: ids };

  const { count } = await query.link.batchRemoveFiltered(match, params);

  if (!count) {
    throw new CustomError("Could not find any matching links to delete.", 404);
  }

  if (req.isHTML) {
    res.setHeader("HX-Reswap", "outerHTML");
    res.setHeader("HX-Trigger", "reloadMainTable, clearLinkSelection");
    res.render("partials/links/dialog/bulk_delete_success", {
      count,
      count_formatted: count.toLocaleString("en-US"),
      is_plural: count !== 1,
    });
    return;
  }

  return res.status(200).send({
    message: count === 1
      ? "1 link has been deleted successfully."
      : `${count} links have been deleted successfully.`,
    count,
  });
};

async function report(req, res) {
  const { link } = req.body;

  await transporter.sendReportEmail(link);

  if (req.isHTML) {
    res.render("partials/report/form", {
      message: "Report was received. We'll take actions shortly."
    });
    return;
  }
  
  return res
    .status(200)
    .send({ message: "Thanks for the report, we'll take actions shortly." });
};

async function upsertBannedRow(trx, tableName, address, payload, now) {
  const normalizedAddress = String(address || "").toLowerCase();
  const selectQuery = trx(tableName).where("address", normalizedAddress);
  if (!knex.isSQLite) {
    selectQuery.forUpdate();
  }
  const existing = await selectQuery.first();
  if (existing) {
    await trx(tableName)
      .where("id", existing.id)
      .update({ ...payload, updated_at: now });
    return existing.id;
  }

  try {
    const insertedId = await trx.transaction(async (subTrx) => {
      const [inserted] = await subTrx(tableName).insert({
        address: normalizedAddress,
        ...payload,
      }, "*");
      return typeof inserted === "number" ? inserted : inserted?.id;
    });
    if (insertedId) return insertedId;
    const row = await trx(tableName).select("id").where("address", normalizedAddress).first();
    return row?.id;
  } catch (err) {
    if (!utils.isUniqueConstraintError(err)) {
      throw err;
    }
    const raced = await trx(tableName).select("id").where("address", normalizedAddress).first();
    if (!raced) throw err;
    await trx(tableName)
      .where("id", raced.id)
      .update({ ...payload, updated_at: now });
    return raced.id;
  }
}

async function ban(req, res) {
  const { id } = req.params;
  const body = req.body || {};

  const update = {
    banned_by_id: req.user.id,
    banned: true
  };

  // 1. Pre-flight check & DNS lookup before opening DB transaction
  const preflightLink = await query.link.find({ uuid: id });

  if (!preflightLink) {
    throw new CustomError("No link has been found.", 400);
  }

  if (preflightLink.banned) {
    throw new CustomError("Link has been banned already.", 400);
  }

  const domain = utils.normalizeHostname(URL.parse(preflightLink.target)?.hostname);
  const lookupHost = utils.extractLookupHostname(preflightLink.target);

  let hostAddresses = [];
  if (body.host && lookupHost) {
    let dnsTimer;
    const dnsRecords = await Promise.race([
      dnsLookup(lookupHost, { all: true }),
      new Promise((_, reject) => {
        dnsTimer = setTimeout(() => reject(new Error("DNS lookup timed out")), 5000);
        if (typeof dnsTimer.unref === "function") dnsTimer.unref();
      }),
    ])
      .finally(() => clearTimeout(dnsTimer))
      .catch(() => {
        throw new CustomError("Couldn't fetch DNS info.");
      });
    hostAddresses = [...new Set((dnsRecords || []).map(r => r?.address).filter(Boolean))];
  }

  const { link, cacheKeys } = await knex.transaction(async (trx) => {
    const now = utils.dateToUTC(new Date());
    const linkQuery = trx("links").where("uuid", id);
    if (!knex.isSQLite) {
      linkQuery.forUpdate();
    }
    const targetLink = await linkQuery.first();

    if (!targetLink) {
      throw new CustomError("No link has been found.", 400);
    }

    if (targetLink.banned) {
      throw new CustomError("Link has been banned already.", 400);
    }

    if (targetLink.domain_id) {
      const linkDomain = await trx("domains")
        .select("address")
        .where("id", targetLink.domain_id)
        .first();
      targetLink.domain = linkDomain?.address;
    }

    const keys = [];
    if (env.REDIS_ENABLED && targetLink.address) {
      keys.push(redis.key.link(targetLink.address, targetLink.domain_id));
    }

    // 2. Ban link
    await trx("links")
      .where("id", targetLink.id)
      .update({ ...update, updated_at: now });

    // 3. Ban target's domain
    if (body.domain && domain) {
      const targetDomainId = await upsertBannedRow(
        trx,
        "domains",
        domain,
        { ...update, shared: false },
        now
      );
      if (env.REDIS_ENABLED) {
        keys.push(redis.key.domain(domain));
      }
      if (targetDomainId) {
        if (env.REDIS_ENABLED) {
          const defaultUsers = await trx("users")
            .select("id", "apikey")
            .where("default_domain_id", targetDomainId);
          for (const u of defaultUsers) {
            if (u.id !== undefined && u.id !== null) keys.push(redis.key.userById(u.id));
            if (u.apikey) keys.push(redis.key.userByApiKey(u.apikey));
          }
        }
        await trx("users")
          .where("default_domain_id", targetDomainId)
          .update({ default_domain_id: null, updated_at: now });
      }
    }

    // 4. Ban all resolved target host IPs
    for (const host of hostAddresses) {
      await upsertBannedRow(trx, "hosts", host, update, now);
      if (env.REDIS_ENABLED) {
        keys.push(redis.key.host(host));
      }
    }

    // 5. Ban link owner and/or owner's links (guard against banning self or admin accounts)
    if ((body.user || body.userLinks) && targetLink.user_id && targetLink.user_id !== req.user.id) {
      const ownerQuery = trx("users").where("id", targetLink.user_id);
      if (!knex.isSQLite) {
        ownerQuery.forUpdate();
      }
      const owner = await ownerQuery.first();
      if (owner && !utils.isAdmin(owner)) {
        if (body.user) {
          if (env.REDIS_ENABLED) {
            keys.push(redis.key.userById(owner.id));
            if (owner.apikey) keys.push(redis.key.userByApiKey(owner.apikey));
          }
          await trx("users")
            .where("id", owner.id)
            .increment("token_version", 1)
            .update({ ...update, apikey: null, updated_at: now });
        }
        if (body.userLinks) {
          if (env.REDIS_ENABLED) {
            const ownerLinks = await trx("links")
              .select("address", "domain_id")
              .where("user_id", owner.id);
            for (const l of ownerLinks) {
              if (l.address) keys.push(redis.key.link(l.address, l.domain_id));
            }
          }
          await trx("links")
            .where("user_id", owner.id)
            .update({ ...update, updated_at: now });
        }
      }
    }

    return { link: targetLink, cacheKeys: keys };
  }).catch((err) => {
    if (err instanceof CustomError) throw err;
    throw new CustomError("Couldn't ban entries.");
  });

  if (env.REDIS_ENABLED && cacheKeys.length > 0) {
    await redis.safeDelMany(cacheKeys);
  }

  // 8. send response
  if (req.isHTML) {
    res.setHeader("HX-Reswap", "outerHTML");
    res.setHeader("HX-Trigger", "reloadMainTable");
    res.render("partials/links/dialog/ban_success", {
      link: utils.getShortURL(link.address, link.domain).link,
    });
    return;
  }

  return res.status(200).send({ message: "Banned link successfully." });
};

function getTrustedCountryHeader(req) {
  if (!env.TRUST_CF_HEADERS) return undefined;
  const trustProxyFn = req.app?.get("trust proxy fn");
  if (typeof trustProxyFn !== "function" || !trustProxyFn(req.socket?.remoteAddress, 0)) {
    return undefined;
  }
  const raw = req.get("cf-ipcountry");
  if (typeof raw !== "string") return undefined;
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === "XX" || code === "T1") return undefined;
  return code;
}

function enqueueVisit(req, link, { skipIncrement = false } = {}) {
  const country = getTrustedCountryHeader(req) || (req.ip ? geoip.lookup(req.ip)?.country : undefined);
  queue.visit.add({
    userAgent: req.headers["user-agent"],
    country,
    referrer: req.get("Referrer"),
    skipIncrement,
    link: { id: link.id, user_id: link.user_id }
  });
}

async function getRequestCustomDomain(req, hostname) {
  if (!hostname) return null;
  if (req._customDomainLookup && req._customDomainLookup.hostname === hostname) {
    return req._customDomainLookup.domain;
  }
  const domain = (await query.domain.find({ address: hostname })) || null;
  req._customDomainLookup = { hostname, domain };
  return domain;
}

async function redirect(req, res, next) {
  const normalizedPath = req.path.replace(/^\/+/, "").toLowerCase();
  if (utils.preservedURLsSet.has(normalizedPath)) return next();

  // 1. If custom domain, get domain info
  const { host, hostname } = utils.getRequestHost(req);
  const isCustomHost = !utils.isDefaultRequestHost(host);
  const domain = isCustomHost
    ? await getRequestCustomDomain(req, hostname)
    : null;

  // Do not fall back to default domain links when accessed via an unknown custom domain
  if (isCustomHost && !domain) {
    return res.redirect("/404");
  }

  // If custom domain itself is banned, redirect to banned page
  if (domain?.banned) {
    return res.redirect("/banned");
  }

  // 2. Get link
  const isRequestingInfo = req.params.id.endsWith("+");
  const address = isRequestingInfo ? req.params.id.slice(0, -1) : req.params.id;
  const link = await query.link.find({
    address,
    domain_id: domain ? domain.id : null
  });

  // 3. When no link, or link is expired, if has domain redirect to domain's homepage
  // otherwise redirect to 404
  const fallbackUrl = domain?.homepage && utils.isSafeUrl(domain.homepage) ? domain.homepage : "/404";
  const isExpired = link?.expire_in && utils.parseDatetime(link.expire_in) < new Date();
  if (!link || isExpired) {
    return res.redirect(fallbackUrl);
  }

  // 4. If link is banned, redirect to banned page.
  if (link.banned) {
    return res.redirect("/banned");
  }

  // Defense-in-depth: ensure target URL is safe before redirecting
  if (!utils.isSafeUrl(link.target, { allowCustomProtocols: true })) {
    return res.redirect("/404");
  }

  if (link.max_clicks != null || link.expire_in || link.password) {
    res.setHeader("Cache-Control", "no-store");
  }

  // 5. If wants to see link info, then redirect
  if (isRequestingInfo && !link.password) {
    if (link.max_clicks != null && await query.link.isClickLimitReached(link.id)) {
      return res.redirect(fallbackUrl);
    }
    if (req.isHTML) {
      await auth.attachHeaderUser(req, res);
      res.render("url_info", {
        title: "Short link information",
        is_http_target: utils.isHttpUrl(link.target),
        target: link.target,
        link: utils.getShortURL(link.address, link.domain).link
      });
      return;
    }
    return res.send({ target: link.target });
  }

  // 6. If link is protected, redirect to password page
  if (link.password) {
    if (link.max_clicks != null && await query.link.isClickLimitReached(link.id)) {
      return res.redirect(fallbackUrl);
    }
    if ("authorization" in req.headers) {
      const authHeader = req.headers.authorization;
      const firstSpace = authHeader.indexOf(" ");
      if (firstSpace !== -1) {
        const method = authHeader.slice(0, firstSpace);
        const payload = authHeader.slice(firstSpace + 1);
        if (method.toLowerCase() === "basic") {
          const decoded = Buffer.from(payload, "base64").toString("utf8");
          const colon = decoded.indexOf(":");
          if (colon !== -1) {
            const password = decoded.slice(colon + 1);
            const matches = await bcrypt.compare(password, link.password);
            if (matches) {
              const isBot = isbot(req.headers["user-agent"]);
              if (link.max_clicks != null) {
                if (req.method !== "GET") {
                  if (await query.link.isClickLimitReached(link.id)) {
                    return res.redirect(fallbackUrl);
                  }
                  return res.set("Allow", "GET").status(405).end();
                }
                const claimed = await query.link.claimClick(link.id);
                if (!claimed) {
                  return res.redirect(fallbackUrl);
                }
                if (link.user_id && !isBot) {
                  enqueueVisit(req, link, { skipIncrement: true });
                }
              } else if (req.method === "GET" && link.user_id && !isBot) {
                enqueueVisit(req, link);
              }
              let redirectTarget = link.target;
              try {
                redirectTarget = new URL(link.target).href;
              } catch {}
              return res.redirect(redirectTarget);
            }
          }
        }
      }
    }
    await auth.attachHeaderUser(req, res);
    res.render("protected", {
      title: "Protected short link",
      id: link.uuid
    });
    return;
  }

  // 7. Enforce click limit & create link visit
  const isBot = isbot(req.headers["user-agent"]);
  if (link.max_clicks != null) {
    if (req.method !== "GET") {
      if (await query.link.isClickLimitReached(link.id)) {
        return res.redirect(fallbackUrl);
      }
      return res.set("Allow", "GET").status(405).end();
    }
    const claimed = await query.link.claimClick(link.id);
    if (!claimed) {
      return res.redirect(fallbackUrl);
    }
    if (link.user_id && !isBot) {
      enqueueVisit(req, link, { skipIncrement: true });
    }
  } else if (req.method === "GET" && link.user_id && !isBot) {
    enqueueVisit(req, link);
  }

  // 8. Redirect to target
  let redirectTarget = link.target;
  try {
    redirectTarget = new URL(link.target).href;
  } catch {}
  return res.redirect(redirectTarget);
};

async function redirectProtected(req, res) {
  // 1. Get link
  const uuid = req.params.id;
  const link = await query.link.find({ uuid });

  // 2. Throw error if no link or expired
  const isExpired = link?.expire_in && utils.parseDatetime(link.expire_in) < new Date();
  if (!link || !link.password || isExpired) {
    throw new CustomError("Couldn't find the link.", 400);
  }

  if (link.banned) {
    throw new CustomError("This link has been banned.", 403);
  }

  if (link.domain_id) {
    const domain = await query.domain.find({ id: link.domain_id });
    if (domain?.banned) {
      throw new CustomError("This link has been banned.", 403);
    }
  }

  if (link.max_clicks != null && await query.link.isClickLimitReached(link.id)) {
    throw new CustomError("Couldn't find the link.", 400);
  }

  if (!utils.isSafeUrl(link.target, { allowCustomProtocols: true })) {
    throw new CustomError("Target URL is not valid.", 400);
  }

  // 3. Check if password matches
  const matches = await bcrypt.compare(req.body.password, link.password);

  if (!matches) {
    throw new CustomError("Password is not correct.", 401);
  }

  // 4. Enforce click limit & create visit
  const isBot = isbot(req.headers["user-agent"]);
  if (link.max_clicks != null) {
    const claimed = await query.link.claimClick(link.id);
    if (!claimed) {
      throw new CustomError("Couldn't find the link.", 400);
    }
    if (link.user_id && !isBot) {
      enqueueVisit(req, link, { skipIncrement: true });
    }
  } else if (link.user_id && !isBot) {
    enqueueVisit(req, link);
  }

  // 5. Send target
  let redirectTarget = link.target;
  try {
    redirectTarget = new URL(link.target).href;
  } catch {}

  if (req.isHTML) {
    if (req.headers["hx-request"]) {
      res.setHeader("HX-Redirect", redirectTarget);
      res.render("partials/protected/form", {
        id: link.uuid,
        message: "Redirecting...",
      });
      return;
    }
    await auth.attachHeaderUser(req, res);
    res.render("protected", {
      layout: "layout",
      title: "Protected short link",
      id: link.uuid,
      redirect_target: redirectTarget,
    });
    return;
  }
  return res.status(200).send({ target: link.target });
};

async function redirectCustomDomainHomepage(req, res, next) {
  const { host, hostname } = utils.getRequestHost(req);
  if (utils.isDefaultRequestHost(host)) {
    next();
    return;
  }

  const path = req.path;
  const isReadMethod = req.method === "GET" || req.method === "HEAD";

  // Always allow health checks (e.g. Docker HEALTHCHECK against 127.0.0.1)
  if (isReadMethod && /^\/api(?:\/v2)?\/health\/?$/i.test(path)) {
    next();
    return;
  }

  const domain = await getRequestCustomDomain(req, hostname);
  const pathName = path.replace(/^\/+/, "").split("/")[0].toLowerCase();

  // Reject or redirect unregistered non-default hosts away from app and API routes
  if (!domain) {
    if (isReadMethod && /^\/404\/?$/i.test(path)) {
      next();
      return;
    }
    if ((pathName === "api" || !isReadMethod) && !req.isHTML) {
      res.status(404).json({ error: "Not found." });
      return;
    }
    res.redirect(302, "/404");
    return;
  }

  // Block banned custom domains from app/API/unlock routes while allowing /banned and footer support email
  if (domain.banned) {
    if (
      (isReadMethod && /^\/banned\/?$/i.test(path)) ||
      (req.method === "GET" && /^\/get-support-email\/?$/i.test(path))
    ) {
      next();
      return;
    }
    if ((pathName === "api" || !isReadMethod) && !req.isHTML) {
      res.status(403).json({ error: "This domain has been banned." });
      return;
    }
    res.redirect(302, "/banned");
    return;
  }

  // Allow unlocking password-protected links and footer support email on registered custom domains
  if (
    (req.method === "POST" && /^\/api(?:\/v2)?\/links\/[^/]+\/protected\/?$/i.test(path)) ||
    (req.method === "GET" && /^\/get-support-email\/?$/i.test(path))
  ) {
    next();
    return;
  }

  if (
    path === "/" ||
    (pathName !== "banned" && utils.preservedURLsSet.has(pathName))
  ) {
    if (domain.homepage && utils.isSafeUrl(domain.homepage)) {
      res.redirect(302, domain.homepage);
      return;
    } else if (pathName !== "404") {
      res.redirect(302, utils.getSiteURL());
      return;
    }
  }

  next();
};

async function stats(req, res) {
  const { user } = req;
  const uuid = req.params.id;

  const link = await query.link.find({
    ...(!user.admin && { user_id: user.id }),
    uuid
  });

  if (!link) {
    if (req.isHTML) {
      res.setHeader("HX-Redirect", "/404");
      res.status(200).send("");
      return;
    }
    throw new CustomError("Link could not be found.", 404);
  }

  const stats = await query.visit.find({ link_id: link.id });

  if (!stats) {
    throw new CustomError("Could not get the short link stats. Try again later.");
  }

  if (req.isHTML) {
    res.render("partials/stats", {
      link: utils.sanitize.link_html(link),
      stats,
    });
    return;
  }

  return res.status(200).send({
    ...stats,
    ...utils.sanitize.link(link)
  });
};

async function checkSlug(req, res) {
  const rawSlug = typeof req.query.customurl === "string" ? req.query.customurl.trim() : "";
  if (!rawSlug) {
    return res.status(400).json({ available: false, reason: "empty" });
  }
  if (rawSlug.length > 64 || (!utils.customAddressRegex.test(rawSlug) && !utils.customAlphabetRegex.test(rawSlug))) {
    return res.status(200).json({ available: false, reason: "invalid" });
  }
  if (utils.preservedURLsSet.has(rawSlug.toLowerCase())) {
    return res.status(200).json({ available: false, reason: "reserved" });
  }

  let domain_id = null;
  const hasDomainParam = req.query.domain !== undefined && req.query.domain !== "";
  if (hasDomainParam) {
    if (typeof req.query.domain !== "string") {
      return res.status(400).json({ available: false, reason: "invalid_domain" });
    }
    const normalizedDomain = utils.normalizeHostname(req.query.domain);
    if (!normalizedDomain) {
      return res.status(400).json({ available: false, reason: "invalid_domain" });
    }
    if (normalizedDomain !== utils.DEFAULT_HOST) {
      const domain = await query.domain.find({ address: normalizedDomain });
      const canUseOwn = !env.DISALLOW_CUSTOM_DOMAINS || req.user.admin;
      const allowed = domain && !domain.banned && (domain.shared || (canUseOwn && domain.user_id === req.user.id));
      if (!allowed) {
        return res.status(400).json({ available: false, reason: "invalid_domain" });
      }
      domain_id = domain.id;
    }
  } else if (req.user?.default_domain_id) {
    const defaultDomain = await query.domain.find({ id: req.user.default_domain_id });
    const canUseOwn = !env.DISALLOW_CUSTOM_DOMAINS || req.user.admin;
    if (defaultDomain && !defaultDomain.banned && (defaultDomain.shared || (canUseOwn && defaultDomain.user_id === req.user.id))) {
      domain_id = defaultDomain.id;
    }
  }

  const existing = await query.link.find({ address: rawSlug, domain_id });
  return res.status(200).json({
    available: !existing,
    reason: existing ? "taken" : "available",
  });
}

module.exports = {
  ban,
  bulkRemove,
  checkSlug,
  create,
  edit,
  editAdmin,
  get,
  getAdmin,
  remove,
  report,
  stats,
  redirect,
  redirectProtected,
  redirectCustomDomainHomepage,
}