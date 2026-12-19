const pkg = require("../../package.json");
const query = require("../queries");
const utils = require("../utils");
const env = require("../env");

function isHTML(req, res, next) {
  if (req.headers["hx-request"] === "true") {
    req.isHTML = true;
    next();
    return;
  }
  const accepts = req.accepts(["json", "html"]);
  req.isHTML = accepts === "html";
  next();
}

function noLayout(req, res, next) {
  res.locals.layout = null;
  next();
}

function viewTemplate(template) {
  return function (req, res, next) {
    req.viewTemplate = template;
    next();
  }
}

const SITE_ORIGIN = utils.getSiteURL();

function initAppLocals(app) {
  app.locals.default_domain = utils.DEFAULT_DOMAIN_CLEAN;
  app.locals.site_origin = SITE_ORIGIN;
  app.locals.site_name = env.SITE_NAME;
  app.locals.contact_email = env.CONTACT_EMAIL;
  app.locals.server_ip_address = env.SERVER_IP_ADDRESS;
  app.locals.server_cname_address = env.SERVER_CNAME_ADDRESS;
  app.locals.disallow_registration = env.DISALLOW_REGISTRATION;
  app.locals.disallow_login_form = env.DISALLOW_LOGIN_FORM;
  app.locals.disallow_custom_domains = env.DISALLOW_CUSTOM_DOMAINS;
  app.locals.login_disabled = env.DISALLOW_LOGIN_FORM && !env.OIDC_ENABLED;
  app.locals.oidc_enabled = env.OIDC_ENABLED;
  app.locals.oidc_button_text = env.OIDC_BUTTON_TEXT;
  app.locals.mail_enabled = env.MAIL_ENABLED;
  app.locals.report_email = env.REPORT_EMAIL;
  app.locals.admin_bootstrap_required = !!env.ADMIN_BOOTSTRAP_SECRET;
  app.locals.custom_styles = utils.getCustomCSSFileNames();
  app.locals.app_version = pkg.version;
}

function config(req, res, next) {
  const { host: reqHost } = utils.getRequestHost(req);
  const isCustomDomain = typeof utils.isDefaultRequestHost === "function"
    ? !utils.isDefaultRequestHost(reqHost)
    : (!!reqHost && reqHost !== utils.DEFAULT_HOST);
  res.locals.current_path = (req.path || "/").toLowerCase().replace(/\/+$/, "") || "/";
  res.locals.site_url = isCustomDomain ? SITE_ORIGIN : "";
  next();
}

function resolveUserDefaultDomain(user, availableDomains) {
  if (user?.default_domain_id && Array.isArray(availableDomains)) {
    const matched = availableDomains.find(d => d.id === user.default_domain_id);
    if (matched) return matched.address;
  }
  return utils.DEFAULT_DOMAIN_CLEAN;
}

function buildFilterDomains(availableDomains, usedDomains) {
  const filterDomainsMap = new Map();
  [...availableDomains, ...usedDomains].forEach(d => {
    if (!d?.address) return;
    const key = String(d.address).toLowerCase();
    if (key === utils.DEFAULT_HOST) return;
    if (!filterDomainsMap.has(key)) {
      filterDomainsMap.set(key, d.address);
    }
  });
  return Array.from(filterDomainsMap.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" })
  );
}

function userBasic(req, res, next) {
  res.locals.user = utils.sanitize.user_view(req.user);
  next();
}

async function userHome(req, res, next) {
  const user = req.user;
  res.locals.user = utils.sanitize.user_view(user);
  if (user) {
    const canUseCustomDomains = !env.DISALLOW_CUSTOM_DOMAINS || utils.isAdmin(user);
    const [availableDomains, usedDomains] = await Promise.all([
      query.domain.getForUser(user.id, { includeOwn: canUseCustomDomains }),
      query.domain.getUsedByUser(user.id)
    ]);
    res.locals.can_use_custom_domains = canUseCustomDomains;
    res.locals.shortener_domains = availableDomains.map(utils.sanitize.domain);
    res.locals.filter_domains = buildFilterDomains(availableDomains, usedDomains);
    res.locals.user_default_domain = resolveUserDefaultDomain(user, availableDomains);
  } else {
    res.locals.can_use_custom_domains = false;
    res.locals.shortener_domains = null;
    res.locals.filter_domains = null;
    res.locals.user_default_domain = utils.DEFAULT_DOMAIN_CLEAN;
  }
  next();
}

async function userSettings(req, res, next) {
  const user = req.user;
  res.locals.user = utils.sanitize.user_view(user);
  if (user) {
    const canUseCustomDomains = !env.DISALLOW_CUSTOM_DOMAINS || utils.isAdmin(user);
    const [ownDomains, availableDomains] = await Promise.all([
      canUseCustomDomains ? query.domain.get({ user_id: user.id }) : Promise.resolve([]),
      query.domain.getForUser(user.id, { includeOwn: canUseCustomDomains })
    ]);
    res.locals.can_use_custom_domains = canUseCustomDomains;
    res.locals.domains = ownDomains.map(utils.sanitize.domain);
    res.locals.shortener_domains = availableDomains.map(utils.sanitize.domain);
    res.locals.user_default_domain = resolveUserDefaultDomain(user, availableDomains);
  } else {
    res.locals.can_use_custom_domains = false;
    res.locals.domains = null;
    res.locals.shortener_domains = null;
    res.locals.user_default_domain = utils.DEFAULT_DOMAIN_CLEAN;
  }
  next();
}

async function user(req, res, next) {
  const user = req.user;
  res.locals.user = utils.sanitize.user_view(user);
  if (user) {
    const canUseCustomDomains = !env.DISALLOW_CUSTOM_DOMAINS || utils.isAdmin(user);
    const [ownDomains, availableDomains, usedDomains] = await Promise.all([
      canUseCustomDomains ? query.domain.get({ user_id: user.id }) : Promise.resolve([]),
      query.domain.getForUser(user.id, { includeOwn: canUseCustomDomains }),
      query.domain.getUsedByUser(user.id)
    ]);
    res.locals.can_use_custom_domains = canUseCustomDomains;
    res.locals.domains = ownDomains.map(utils.sanitize.domain);
    res.locals.shortener_domains = availableDomains.map(utils.sanitize.domain);
    res.locals.filter_domains = buildFilterDomains(availableDomains, usedDomains);
    res.locals.user_default_domain = resolveUserDefaultDomain(user, availableDomains);
  } else {
    res.locals.can_use_custom_domains = false;
    res.locals.domains = null;
    res.locals.shortener_domains = null;
    res.locals.filter_domains = null;
    res.locals.user_default_domain = utils.DEFAULT_DOMAIN_CLEAN;
  }
  next();
}

function newPassword(req, res, next) {
  res.locals.reset_password_token = req.body?.reset_password_token;
  next();
}

function createLink(req, res, next) {
  res.locals.show_advanced = !!req.body?.show_advanced;
  if (req.user && !res.locals.user) {
    res.locals.user = utils.sanitize.user_view(req.user);
  }
  next();
}

function editLink(req, res, next) {
  res.locals.id = req.params.id;
  res.locals.class = "no-animation";
  if (typeof req.body?.initial_expire_in === "string") {
    res.locals.initial_expire_in = req.body.initial_expire_in;
  }
  next();
}

async function editDomain(req, res, next) {
  if (!req.isHTML) return next();
  res.locals.id = req.params.id;
  res.locals.homepage_input = typeof req.body?.homepage === "string" ? req.body.homepage : "";
  if (utils.UUID_REGEX.test(req.params.id)) {
    const domain = await query.domain.find({
      uuid: req.params.id,
      user_id: req.user.id,
    });
    if (domain) {
      req.targetDomain = domain;
      if (!domain.banned || req.user.admin) {
        res.locals.address = domain.address;
      }
    }
  }
  next();
}

async function editDomainAdmin(req, res, next) {
  if (!req.isHTML) return next();
  res.locals.id = req.params.id;
  res.locals.homepage_input = typeof req.body?.homepage === "string" ? req.body.homepage : "";
  if (/^\d+$/.test(String(req.params.id || ""))) {
    const parsedId = parseInt(req.params.id, 10);
    if (parsedId >= 1 && parsedId <= 2147483647) {
      const domain = await query.domain.find({ id: parsedId });
      if (domain) {
        req.targetDomain = domain;
        res.locals.address = domain.address;
      }
    }
  }
  next();
}

function protected(req, res, next) {
  res.locals.id = req.params.id;
  next();
}

function adminTable(req, res, next) {
  res.locals.query = {
    anonymous: req.query.anonymous,
    banned: req.query.banned,
    domain: req.query.domain,
    domains: req.query.domains,
    has_domain: req.query.has_domain,
    links: req.query.links,
    owner: req.query.owner,
    role: req.query.role,
    search: req.query.search,
    user: req.query.user,
    verified: req.query.verified,
    shared: req.query.shared,
  };
  next();
}

module.exports = {
  adminTable,
  config,
  createLink,
  editDomain,
  editDomainAdmin,
  editLink,
  initAppLocals,
  isHTML,
  newPassword,
  noLayout,
  protected,
  resolveUserDefaultDomain,
  user,
  userBasic,
  userHome,
  userSettings,
  viewTemplate,
}