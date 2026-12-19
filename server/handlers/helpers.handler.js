const { RedisStore: RateLimitRedisStore } = require("rate-limit-redis");
const { rateLimit: expressRateLimit, ipKeyGenerator } = require("express-rate-limit");
const { validationResult } = require("express-validator");

const { ROLES } = require("../consts");
const utils = require("../utils");
const query = require("../queries");
const redis = require("../redis");
const env = require("../env");

const { CustomError } = utils;

const ADVANCED_SHORTENER_FIELDS = ["domain", "customurl", "password", "expire_in", "max_clicks", "description"];
const memoryRateLimiters = new Map();

function error(error, req, res, _next) {
  if (res.headersSent) {
    return _next(error);
  }

  if (!(error instanceof CustomError)) {
    console.error(error);
  } else if (env.isDev) {
    console.error(error.message);
  }

  const message = error instanceof CustomError ? error.message : "An error occurred.";
  const statusCode = error.statusCode ?? 500;

  if (req.isHTML && req.viewTemplate) {
    const isHtmx = req.headers["hx-request"] === "true";
    if (!isHtmx) {
      if (req.viewTemplate === "partials/protected/form") {
        return res.status(statusCode).render("protected", {
          layout: "layout",
          title: "Protected short link",
          error: message,
        });
      }
      if (res.locals.layout === null) {
        return res.status(statusCode).render("error", {
          layout: "layout",
          message: "An error occurred. Please try again later.",
        });
      }
    }
    res.locals.error = message;
    res.render(req.viewTemplate);
    return;
  }

  if (req.isHTML) {
    const isHtmx = req.headers["hx-request"] === "true";
    res.status(statusCode).render("error", {
      ...(!isHtmx && { layout: "layout" }),
      message: "An error occurred. Please try again later."
    });
    return;
  }


  return res.status(statusCode).json({ error: message });
};


function verify(req, res, next) {
  const result = validationResult(req);
  if (result.isEmpty()) return next();

  const errors = result.array();
  const error = errors[0].msg;
  
  res.locals.errors = {};
  errors.forEach(e => {
    const field = e.path ?? e.param;
    if (!field || res.locals.errors[field]) return;
    res.locals.errors[field] = e.msg;
  });

  if (
    req.viewTemplate === "partials/shortener" &&
    ADVANCED_SHORTENER_FIELDS.some(field => Boolean(res.locals.errors[field]))
  ) {
    res.locals.show_advanced = true;
  }

  throw new CustomError(error, 400);
}

function parseQuery(req, res, next) {
  if (
    typeof req.query.limit !== "undefined" &&
    typeof req.query.limit !== "string"
  ) {
    return res.status(400).json({ error: "limit query is not valid." });
  }

  if (
    typeof req.query.skip !== "undefined" &&
    typeof req.query.skip !== "string"
  ) {
    return res.status(400).json({ error: "skip query is not valid." });
  }

  if (
    typeof req.query.search !== "undefined" &&
    typeof req.query.search !== "string"
  ) {
    return res.status(400).json({ error: "search query is not valid." });
  }

  if (
    typeof req.query.domain !== "undefined" &&
    typeof req.query.domain !== "string"
  ) {
    return res.status(400).json({ error: "domain query is not valid." });
  }

  if (
    typeof req.query.user !== "undefined" &&
    typeof req.query.user !== "string"
  ) {
    return res.status(400).json({ error: "user query is not valid." });
  }

  if (
    typeof req.query.role !== "undefined" &&
    (typeof req.query.role !== "string" ||
      (req.query.role !== "" && req.query.role !== ROLES.USER && req.query.role !== ROLES.ADMIN))
  ) {
    return res.status(400).json({ error: "role query is not valid." });
  }

  const parsedLimit = parseInt(req.query.limit, 10);
  const parsedSkip = parseInt(req.query.skip, 10);
  const limit = Number.isNaN(parsedLimit) ? 10 : Math.min(Math.max(parsedLimit, 1), 50);
  const skip = Number.isNaN(parsedSkip) ? 0 : Math.min(Math.max(parsedSkip, 0), 1_000_000);

  req.context = {
    limit,
    skip,
  };

  next();
};

async function verifyOrigin(req, res, next) {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return next();
  }

  const isAuthRoute = /^\/api(?:\/v2)?\/auth(?:\/|\?|$)/i.test(req.originalUrl || "");
  if (req.headers["x-api-key"] && !isAuthRoute) {
    return next();
  }

  const isAnonymousCreateLinkRoute =
    !env.DISALLOW_ANONYMOUS_LINKS &&
    method === "POST" &&
    !req.cookies?.token &&
    /^\/api(?:\/v2)?\/links\/?(?:\?|$)/i.test(req.originalUrl || "");
  if (isAnonymousCreateLinkRoute) {
    return next();
  }

  const originHeader = req.headers.origin;
  const refererHeader = req.headers.referer;
  const secFetchSite = req.headers["sec-fetch-site"];

  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return next(new CustomError("Forbidden cross-origin request.", 403));
  }

  const defaultDomain = env.DEFAULT_DOMAIN.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  const defaultHost = utils.normalizeHostname(defaultDomain);
  const { host: reqHost, hostname: reqHostname, forwardedHost } = utils.getRequestHost(req, defaultDomain);
  const prodNonLocal = env.isProd && !utils.isLocalDomain(env.DEFAULT_DOMAIN);
  const isDefaultHost = utils.isDefaultRequestHost(reqHost);

  const isProtectedUnlockRoute =
    method === "POST" &&
    /^\/api(?:\/v2)?\/links\/[^/]+\/protected\/?(?:\?|$)/i.test(req.originalUrl || "");

  let registeredCustomDomain = null;
  if (!isDefaultHost && isProtectedUnlockRoute && reqHostname) {
    if (req._customDomainLookup && req._customDomainLookup.hostname === reqHostname) {
      registeredCustomDomain = req._customDomainLookup.domain;
    } else {
      registeredCustomDomain = (await query.domain.find({ address: reqHostname })) || null;
      req._customDomainLookup = { hostname: reqHostname, domain: registeredCustomDomain };
    }
  }
  const isVerifiedCustomDomain = Boolean(registeredCustomDomain && !registeredCustomDomain.banned);

  const allowedHosts = new Set(
    [defaultDomain]
      .filter(Boolean)
      .map(h => String(h).trim().toLowerCase())
      .filter(Boolean)
  );

  const effectiveRawHost = forwardedHost || req.headers.host;
  if (effectiveRawHost && (isDefaultHost || isVerifiedCustomDomain)) {
    const cleanedEffective = String(effectiveRawHost).trim().toLowerCase();
    if (cleanedEffective) {
      allowedHosts.add(cleanedEffective);
    }
  }

  const isAllowedUrl = (rawUrl) => {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
      const parsedHost = parsed.host.toLowerCase();
      if (!allowedHosts.has(parsedHost)) return false;
      const { host: normalizedParsedHost } = utils.normalizeHostHeader(parsedHost, defaultDomain);
      const isDefaultTarget = normalizedParsedHost === defaultHost;
      const requireHttps = prodNonLocal && (isDefaultTarget || !isVerifiedCustomDomain || env.CUSTOM_DOMAIN_USE_HTTPS);
      if (requireHttps && parsed.protocol !== "https:") return false;
      return true;
    } catch {
      return false;
    }
  };

  if (originHeader) {
    if (!isAllowedUrl(originHeader)) {
      return next(new CustomError("Forbidden cross-origin request.", 403));
    }
    return next();
  }

  if (!req.cookies?.token) {
    return next();
  }

  if (refererHeader) {
    if (!isAllowedUrl(refererHeader)) {
      return next(new CustomError("Forbidden cross-origin request.", 403));
    }
    return next();
  }

  if (secFetchSite === "same-origin") {
    return next();
  }

  return next(new CustomError("Forbidden cross-origin request.", 403));
}

function rateLimit(params) {
  if (!env.ENABLE_RATE_LIMIT) {
    return function(req, res, next) {
      return next();
    }
  }

  const cacheKey = !env.REDIS_ENABLED && params.key
    ? `${params.key}:${params.window}:${params.limit}:${params.user || ""}`
    : null;

  if (cacheKey && memoryRateLimiters.has(cacheKey)) {
    return memoryRateLimiters.get(cacheKey);
  }

  let store = undefined;
  if (env.REDIS_ENABLED) {
    store = new RateLimitRedisStore({
      sendCommand: (...args) => redis.client.call(...args),
      prefix: "",
    })
  }

  const limiter = expressRateLimit({
    windowMs: params.window * 1000,
    skipSuccessfulRequests: !!params.skipSuccess,
    skipFailedRequests: !!params.skipFailed,
    ...(store && { store, passOnStoreError: true }),
    limit: function (req, res) {
      if (params.user && req.user) {
        return params.user;
      }
      return params.limit;
    },
    keyGenerator: function(req, res) {
      if (typeof params.keyFn === "function") {
        const customKey = params.keyFn(req);
        if (customKey) return "rl:" + customKey;
      }
      let routeKey = params.key;
      if (!routeKey) {
        const normalizedBase = (req.baseUrl || "")
          .toLowerCase()
          .replace(/^\/api\/v2(?=\/|$)/, "/api")
          .replace(/\/+$/, "");
        const routePath = (req.route?.path ? String(req.route.path) : (req.path || ""))
          .toLowerCase()
          .replace(/\/+$/, "");
        routeKey = req.method.toUpperCase() + ":" + normalizedBase + routePath;
      }
      return "rl:" + routeKey + ":" + ipKeyGenerator(req.ip || "");
    },
    requestWasSuccessful: function(req, res) {
      return !res.locals.error && res.statusCode < 400;
    },
    handler: function (req, res, next, options) {
      throw new CustomError(options.message, options.statusCode);
    },
  });

  if (cacheKey) {
    memoryRateLimiters.set(cacheKey, limiter);
  }

  return limiter;
}

// redirect to create admin page if the dyslinks instance is ran for the first time
async function adminSetup(req, res, next) {
  const isThereAUser = req.user || (await query.user.findAny());
  if (isThereAUser) {
    next();
    return;
  }

  res.redirect("/create-admin");
}

// block API registration routes until the initial admin account exists
async function requireAdminSetup(req, res, next) {
  const isThereAUser = req.user || (await query.user.findAny());
  if (isThereAUser) {
    next();
    return;
  }

  next(new CustomError("Initial admin setup is required.", 403));
}

module.exports = {
  adminSetup,
  error,
  parseQuery,
  rateLimit,
  requireAdminSetup,
  verify,
  verifyOrigin,
}