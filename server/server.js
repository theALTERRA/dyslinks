const env = require("./env");

const cookieParser = require("cookie-parser");
const passport = require("passport");
const express = require("express");
const session = require("cookie-session");
const helmet = require("helmet");
const crypto = require("node:crypto");
const path = require("node:path");

const helpers = require("./handlers/helpers.handler");
const renders = require("./handlers/renders.handler");
const locals = require("./handlers/locals.handler");
const links = require("./handlers/links.handler");
const auth = require("./handlers/auth.handler");
const routes = require("./routes");
const queues = require("./queues");
const query = require("./queries");
const redis = require("./redis");
const knex = require("./knex");
const utils = require("./utils");


// intialize passport authentication library
require("./passport");

// create express app
const app = express();
app.disable("x-powered-by");

// this tells the express app that it's running behind a proxy server
// and thus it should get the IP address from the proxy server
// never use `true` (trust every hop): that lets any client spoof X-Forwarded-For
// and bypass rate limits when the container port is reachable directly
const trustProxy = String(env.TRUST_PROXY).trim().toLowerCase();
if (/^\d+$/.test(trustProxy) && trustProxy !== "0") {
  app.set("trust proxy", Number(trustProxy));
} else if (["true", "t", "yes", "y", "on"].includes(trustProxy)) {
  app.set("trust proxy", "loopback, linklocal, uniquelocal");
} else if (!["false", "f", "no", "n", "off", "0", ""].includes(trustProxy)) {
  app.set("trust proxy", env.TRUST_PROXY);
}

const isLocalDefaultDomain = utils.IS_LOCAL_DEFAULT_DOMAIN;

const baseCspDirectives = {
  defaultSrc: ["'self'"],
  baseUri: ["'self'"],
  objectSrc: ["'none'"],
  frameAncestors: ["'none'"],
  formAction: ["'self'"],
  connectSrc: ["'self'"],
  fontSrc: ["'self'"],
  imgSrc: ["'self'", "data:"],
  styleSrc: ["'self'", "'unsafe-inline'"],
  scriptSrc: ["'self'"],
};

const defaultHelmet = helmet({
  contentSecurityPolicy: {
    directives: {
      ...baseCspDirectives,
      upgradeInsecureRequests: env.isProd && !isLocalDefaultDomain ? [] : null,
    },
  },
  referrerPolicy: { policy: "strict-origin-when-cross-origin" },
});

const httpCustomDomainHelmet = helmet({
  contentSecurityPolicy: {
    directives: {
      ...baseCspDirectives,
      upgradeInsecureRequests: null,
    },
  },
  strictTransportSecurity: false,
  referrerPolicy: { policy: "strict-origin-when-cross-origin" },
});

app.use(async (req, res, next) => {
  if (env.isProd && !isLocalDefaultDomain && !env.CUSTOM_DOMAIN_USE_HTTPS) {
    const { host, hostname } = utils.getRequestHost(req, env.DEFAULT_DOMAIN);
    if (
      !utils.isDefaultRequestHost(host) &&
      hostname &&
      !/^\/api(?:\/v2)?\/health\/?$/i.test(req.path)
    ) {
      try {
        const domain = await query.domain.find({ address: hostname });
        req._customDomainLookup = { hostname, domain: domain || null };
        if (domain) {
          return httpCustomDomainHelmet(req, res, next);
        }
      } catch {
        // Fail closed to defaultHelmet if domain lookup fails
      }
    }
  }
  return defaultHelmet(req, res, next);
});
app.use(cookieParser());
const jsonParser = express.json({ limit: "100kb" });
const urlencodedParser = express.urlencoded({ extended: true, limit: "100kb" });
app.use((req, res, next) => {
  if (req.method === "GET" || req.method === "HEAD") {
    return next();
  }
  jsonParser(req, res, (err) => {
    if (err) return next(err);
    urlencodedParser(req, res, (err2) => {
      if (err2) return next(err2);
      if (req.body === undefined) req.body = {};
      next();
    });
  });
});

// use cookie sessions only when OIDC is enabled
// because only OIDC is using it
if (env.OIDC_ENABLED) {
  const oidcSessionKey = crypto
    .createHmac("sha256", env.JWT_SECRET)
    .update("dyslinks:oidc-session")
    .digest("hex");

  const oidcSessionMiddleware = session({
    keys: [oidcSessionKey],
    maxAge: 1000 * 60 * 15, // 15 minutes (only needed for OIDC PKCE handshake)
    httpOnly: true,
    secure: env.isProd && !isLocalDefaultDomain,
    sameSite: "lax",
  });

  app.use(
    [
      "/login/oidc",
      "/api/auth/login",
      "/api/v2/auth/login",
      "/api/auth/logout",
      "/api/v2/auth/logout",
      "/api/users/delete",
      "/api/v2/users/delete",
    ],
    oidcSessionMiddleware
  );
}

// serve static
const immutableStaticOpts = { maxAge: "1y", immutable: true };
const versionedStaticDirs = {
  "/css": express.static("static/css", immutableStaticOpts),
  "/scripts": express.static("static/scripts", immutableStaticOpts),
  "/libs": express.static("static/libs", immutableStaticOpts),
  "/images": express.static("static/images", immutableStaticOpts),
};
app.use("/images", express.static("custom/images"));
app.use("/css", express.static("custom/css", { extensions: ["css"] }));
app.use("/fonts", express.static("static/fonts", immutableStaticOpts));
for (const [mountPath, staticMiddleware] of Object.entries(versionedStaticDirs)) {
  app.use(mountPath, (req, res, next) => {
    if (req.query.v) {
      return staticMiddleware(req, res, next);
    }
    return next();
  });
}
app.use(express.static("static", { maxAge: "1h" }));

locals.initAppLocals(app);
app.use(passport.initialize());
app.use(locals.isHTML);
app.use(locals.config);

// template engine / serve html

app.set("view engine", "hbs");
app.set("views", [
  path.join(__dirname, "../custom/views"),
  path.join(__dirname, "views"),
]);
utils.registerHandlebarsHelpers();

// if is custom domain, redirect to the set homepage
app.use(links.redirectCustomDomainHomepage);

// render html pages
app.use("/", routes.render);

// handle api requests
app.use("/api/v2", helpers.verifyOrigin, routes.api);
app.use("/api", helpers.verifyOrigin, routes.api);
app.use(["/api", "/api/v2"], (req, res) => res.status(404).json({ error: "Not found." }));

// finally, redirect the short link to the target
const redirectBasicAuthRateLimit = helpers.rateLimit({
  window: 60,
  limit: 10,
  key: "protected-link",
});
function rateLimitBasicAuthRedirect(req, res, next) {
  if (typeof req.headers.authorization === "string" && /^basic\s+/i.test(req.headers.authorization)) {
    return redirectBasicAuthRateLimit(req, res, next);
  }
  return next();
}
app.get("/:id", rateLimitBasicAuthRedirect, links.redirect);

// 404 pages that don't exist
app.get("/{*splat}", auth.jwtLooseHeader, renders.notFound);

// handle errors coming from above routes
app.use(helpers.error);

let server = null;
let cron = null;
let isShuttingDown = false;

async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`> Received ${signal}, shutting down gracefully...`);

  const forceTimer = setTimeout(() => {
    console.error("> Graceful shutdown timed out, forcing exit.");
    process.exit(1);
  }, 10_000);
  if (typeof forceTimer.unref === "function") {
    forceTimer.unref();
  }

  let exitCode = 0;
  try {
    if (server) {
      await new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeIdleConnections === "function") {
          server.closeIdleConnections();
        }
      });
    }

    if (cron && typeof cron.stop === "function") {
      await cron.stop();
    }

    // Drain BullMQ / inline visit workers before closing Redis and Knex
    await queues.visit.close();

    await Promise.allSettled([
      redis.close(),
      knex.destroy(),
    ]);
  } catch (err) {
    console.error("> Error during shutdown:", err);
    exitCode = 1;
  } finally {
    clearTimeout(forceTimer);
    process.exit(exitCode);
  }
}

function start(port = env.PORT) {
  // run the cron jobs only on the primary instance in cluster mode
  // NODE_APP_INSTANCE is added by pm2 automatically
  if (env.NODE_APP_INSTANCE === 0 && !cron) {
    cron = require("./cron");
  }

  server = app.listen(port, () => {
    console.log(`> Ready on http://localhost:${port}`);
  });

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));

  return server;
}

if (require.main === module) {
  start();
}

module.exports = {
  app,
  start,
  shutdown,
};
