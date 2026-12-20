const { addMilliseconds } = require("date-fns");
const { body, param, query: queryValidator } = require("express-validator");
const promisify = require("node:util").promisify;
const bcrypt = require("bcryptjs");
const dns = require("node:dns");
const ms = require("ms");

const { ROLES } = require("../consts");
const query = require("../queries");
const utils = require("../utils");
const env = require("../env");

const dnsLookup = promisify(dns.lookup);
const DNS_LOOKUP_TIMEOUT_MS = 3000;

function dnsLookupWithTimeout(host, options, timeoutMs = DNS_LOOKUP_TIMEOUT_MS) {
  let timer;
  return Promise.race([
    dnsLookup(host, options),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("DNS lookup timed out")), timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
}

const checkUser = (value, { req }) => !!req.user;
const sanitizeCheckbox = value => {
  if (value === true || value === "on" || value === "true" || value === "1") return true;
  if (value === false || value === "false" || value === "0" || value === "") return false;
  return value;
};

function stripPortFromHost(host) {
  return String(host || "").replace(/^(\[[^\]]+\]|[^:]+)(?::\d+)?$/, "$1");
}

const DEFAULT_HOST_NO_PORT = stripPortFromHost(utils.DEFAULT_HOST);

function isDefaultDomainAddress(address) {
  return address === utils.DEFAULT_HOST || address === DEFAULT_HOST_NO_PORT;
}

function isValidDomainInput(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("//")) return false;
  const withProto = utils.addProtocol(trimmed);
  const parsed = URL.parse(withProto);
  if (!parsed) return false;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  if (!utils.urlRegex.test(withProto)) return false;
  const normalized = utils.normalizeHostname(parsed.hostname);
  return normalized.length >= 3 && normalized.length <= 64;
}

function uuidParam(field = "id", message = "ID is invalid.") {
  return param(field, message)
    .exists({ values: "falsy" })
    .isUUID();
}

function intIdParam(field = "id", message = "ID is invalid.") {
  return param(field, message)
    .exists({ values: "falsy" })
    .isInt({ min: 1, max: 2147483647 });
}

function booleanField(name, message, source = body) {
  const chain = message !== undefined ? source(name, message) : source(name);
  return chain
    .optional({ values: "null" })
    .customSanitizer(sanitizeCheckbox)
    .isBoolean();
}

function emailField({ min = 1, message = "Email is not valid.", bailAfterEmail = false } = {}) {
  let chain = body("email", message)
    .exists({ values: "falsy" })
    .isString()
    .bail()
    .trim()
    .isLength({ min, max: 255 })
    .withMessage("Email length must be max 255.")
    .isEmail();
  if (bailAfterEmail) {
    chain = chain.bail();
  }
  return chain.customSanitizer(value => value.toLowerCase());
}

function passwordField(name = "password", { min = 8, max = 64, message = "Password is not valid.", withLengthMessage = true } = {}) {
  const chain = body(name, message)
    .exists({ values: "falsy" })
    .isString()
    .bail()
    .isLength({ min, max });
  return withLengthMessage
    ? chain.withMessage(`Password length must be between ${min} and ${max}.`)
    : chain;
}

function targetField({ optional = false } = {}) {
  const base = optional
    ? body("target").optional({ values: "undefined" })
    : body("target").exists({ values: "falsy" }).withMessage("Target is missing.");
  return base
    .isString()
    .withMessage("Target is missing.")
    .bail()
    .trim()
    .notEmpty()
    .withMessage("Target is missing.")
    .bail()
    .isLength({ min: 1, max: 2040 })
    .withMessage("Maximum URL length is 2040.")
    .bail()
    .customSanitizer(utils.addProtocol)
    .isLength({ max: 2040 })
    .withMessage("Maximum URL length is 2040.")
    .bail()
    .custom(value => utils.isSafeUrl(value, { allowCustomProtocols: true }))
    .withMessage("URL is not valid.")
    .bail()
    .custom(value => utils.normalizeHostname(URL.parse(value)?.host) !== utils.DEFAULT_HOST)
    .withMessage(`${env.DEFAULT_DOMAIN} URLs are not allowed.`);
}

function customAddressField(
  name,
  {
    requireUser = false,
    invalidMessage = "Custom URL is not valid.",
    optionalValues = "falsy",
    emptyMessage = "Custom URL is missing.",
  } = {}
) {
  let chain = body(name).optional({ values: optionalValues });
  if (requireUser) {
    chain = chain
      .custom(checkUser)
      .withMessage("Only users can use this field.")
      .bail();
  }
  return chain
    .isString()
    .withMessage(invalidMessage)
    .bail()
    .trim()
    .notEmpty()
    .withMessage(emptyMessage)
    .bail()
    .isLength({ min: 1, max: 64 })
    .withMessage("Custom URL length must be between 1 and 64.")
    .custom(value => utils.customAddressRegex.test(value) || utils.customAlphabetRegex.test(value))
    .withMessage(invalidMessage)
    .custom(value => !utils.preservedURLsSet.has(value.toLowerCase()))
    .withMessage("You can't use this custom URL.");
}

const ISO_DATETIME_REGEX = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:([zZ])|([+-])(\d{2}):?(\d{2}))?$/;

function parseExpireInValue(value) {
  if (typeof value !== "string") return null;
  const isoMatch = value.match(ISO_DATETIME_REGEX);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const hour = Number(isoMatch[4]);
    const minute = Number(isoMatch[5]);
    const second = isoMatch[6] ? Number(isoMatch[6]) : 0;
    const millisecond = isoMatch[7] ? Number(isoMatch[7].padEnd(3, "0")) : 0;
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
      return null;
    }
    const calendarProbe = new Date(Date.UTC(year, month - 1, day));
    if (
      calendarProbe.getUTCFullYear() !== year ||
      calendarProbe.getUTCMonth() !== month - 1 ||
      calendarProbe.getUTCDate() !== day
    ) {
      return null;
    }
    const tzZ = isoMatch[8];
    const tzSign = isoMatch[9];
    const tzHour = isoMatch[10] ? Number(isoMatch[10]) : 0;
    const tzMin = isoMatch[11] ? Number(isoMatch[11]) : 0;
    if (tzSign && (tzHour > 23 || tzMin > 59)) {
      return null;
    }
    let date;
    if (tzZ || tzSign) {
      const offsetMinutes = tzSign ? (tzSign === "+" ? 1 : -1) * (tzHour * 60 + tzMin) : 0;
      const utcMs = Date.UTC(year, month - 1, day, hour, minute, second, millisecond) - offsetMinutes * 60_000;
      date = new Date(utcMs);
    } else {
      date = new Date(year, month - 1, day, hour, minute, second, millisecond);
    }
    if (!Number.isFinite(date.getTime())) return null;
    return { date, diffMs: date.getTime() - Date.now() };
  }

  try {
    const duration = ms(value);
    if (!Number.isFinite(duration)) return null;
    const date = addMilliseconds(new Date(), duration);
    return { date, diffMs: duration };
  } catch {
    return null;
  }
}

function expireInField() {
  return body("expire_in")
    .optional({ values: "falsy" })
    .isString()
    .bail()
    .trim()
    .custom((value, { req }) => {
      req.rawExpireIn = value;
      const parsed = parseExpireInValue(value);
      if (!parsed) return false;
      req.parsedExpireIn = parsed;
      return true;
    })
    .withMessage("Expire format is invalid. Valid examples: 1m, 8h, 42 days, or an ISO date.")
    .bail()
    .custom((_, { req }) => {
      const parsed = req.parsedExpireIn;
      if (!parsed || !Number.isFinite(parsed.diffMs) || parsed.diffMs < ms("1m") || parsed.diffMs > ms("100y")) {
        return false;
      }
      return Number.isFinite(parsed.date.getTime()) && parsed.date.getUTCFullYear() <= 9999;
    })
    .withMessage("Expire time must be between 1 minute and 100 years.")
    .bail()
    .customSanitizer((_, { req }) => utils.dateToUTC(req.parsedExpireIn.date));
}

function maxClicksField({ requireUser = false } = {}) {
  let chain = body("max_clicks")
    .customSanitizer((value) => (typeof value === "string" ? value.trim() : value))
    .if((value) => value !== undefined && value !== null && value !== "");
  if (requireUser) {
    chain = chain
      .custom(checkUser)
      .withMessage("Only users can use this field.")
      .bail();
  }
  return chain
    .custom((value) => {
      if (typeof value === "number") {
        return Number.isInteger(value) && value >= 1 && value <= 2147483647;
      }
      if (typeof value !== "string") return false;
      if (!/^\d+$/.test(value)) return false;
      const parsed = Number(value);
      return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 2147483647;
    })
    .withMessage("Click limit must be a whole number between 1 and 2,147,483,647.")
    .bail()
    .customSanitizer((value) => (typeof value === "number" ? value : parseInt(value, 10)));
}

function domainAddressField({ checkPrivate = false, defaultMessage, duplicateMessage }) {
  let chain = body("address", "Domain is not valid.")
    .exists({ values: "falsy" })
    .isString()
    .bail()
    .trim()
    .isLength({ min: 3, max: 64 })
    .withMessage("Domain length must be between 3 and 64.")
    .bail()
    .custom(isValidDomainInput)
    .withMessage("Domain is not valid.")
    .bail()
    .customSanitizer(value => {
      const parsed = URL.parse(utils.addProtocol(value));
      return utils.normalizeHostname(parsed.hostname);
    });
  if (checkPrivate) {
    chain = chain
      .custom(value => !utils.isPrivateHostname(value))
      .withMessage("Domain is not valid.")
      .bail();
  }
  return chain
    .custom(value => !isDefaultDomainAddress(value))
    .withMessage(defaultMessage)
    .bail()
    .custom(async value => {
      const domain = await query.domain.find({ address: value });
      if (domain) return Promise.reject();
    })
    .withMessage(duplicateMessage);
}

function domainHomepageField({ requiredPresence = false } = {}) {
  let chain = body("homepage", "Homepage is not valid.");
  if (requiredPresence) {
    chain = chain
      .custom((value, { req }) => Object.hasOwn(req.body || {}, "homepage") && value !== undefined)
      .withMessage("Homepage is required.")
      .bail();
  }
  return chain
    .custom(value => value === undefined || value === null || typeof value === "string")
    .withMessage("Homepage is not valid.")
    .bail()
    .customSanitizer(value => (typeof value === "string" ? value.trim() : value))
    .if(value => typeof value === "string" && value.length > 0)
    .isLength({ max: 2040 })
    .withMessage("Maximum URL length is 2040.")
    .bail()
    .customSanitizer(utils.addProtocol)
    .isLength({ max: 2040 })
    .withMessage("Maximum URL length is 2040.")
    .bail()
    .custom(value => utils.isSafeUrl(value, { allowCustomProtocols: false }))
    .withMessage("Homepage is not valid.");
}

async function domainAllowedCheck(address, { req }) {
  if (!address) {
    req.validatedDomain = null;
    return;
  }
  const domain = await query.domain.find({ address });
  const canUseOwn = !env.DISALLOW_CUSTOM_DOMAINS || req.user.admin;
  const allowed = domain && !domain.banned && (domain.shared || (canUseOwn && domain.user_id === req.user.id));
  req.validatedDomain = allowed ? domain : null;

  if (!allowed) return Promise.reject();
}

const createLink = [
  (req, res, next) => {
    req.validatedDomain = null;
    req.domainExplicit = false;
    next();
  },
  targetField(),
  body("password")
    .optional({ values: "falsy" })
    .custom(checkUser)
    .withMessage("Only users can use this field.")
    .bail()
    .isString()
    .bail()
    .isLength({ min: 6, max: 64 })
    .withMessage("Password length must be between 6 and 64."),
  customAddressField("customurl", { requireUser: true, invalidMessage: "Custom URL is not valid." }),
  body("reuse")
    .optional({ values: "null" })
    .custom(checkUser)
    .withMessage("Only users can use this field.")
    .bail()
    .customSanitizer(sanitizeCheckbox)
    .isBoolean({ strict: true })
    .withMessage("Reuse must be boolean."),
  body("description")
    .optional({ values: "falsy" })
    .isString()
    .bail()
    .trim()
    .isLength({ min: 1, max: 2040 })
    .withMessage("Description length must be between 1 and 2040."),
  expireInField(),
  maxClicksField({ requireUser: true }),
  body("domain")
    .optional({ values: "falsy" })
    .isString()
    .withMessage("Domain should be string.")
    .bail()
    .custom((value, { req }) => {
      req.domainExplicit = true;
      return Boolean(utils.normalizeHostname(value));
    })
    .withMessage("You can't use this domain.")
    .bail()
    .customSanitizer((value) => {
      const normalized = utils.normalizeHostname(value);
      return normalized === utils.DEFAULT_HOST ? null : normalized;
    })
    .custom(checkUser)
    .withMessage("Only users can use this field.")
    .bail()
    .custom(domainAllowedCheck)
    .withMessage("You can't use this domain.")
];

const editLink = [
  targetField({ optional: true }),
  body("password")
    .optional({ values: "falsy" })
    .isString()
    .bail()
    .isLength({ min: 6, max: 64 })
    .withMessage("Password length must be between 6 and 64."),
  customAddressField("address", {
    invalidMessage: "Custom URL is not valid.",
    optionalValues: "undefined",
    emptyMessage: "Custom URL is missing.",
  }),
  expireInField(),
  booleanField("clear_expire_in"),
  maxClicksField(),
  body("description")
    .optional({ values: "falsy" })
    .isString()
    .bail()
    .trim()
    .isLength({ min: 0, max: 2040 })
    .withMessage("Description length must be between 0 and 2040."),
  uuidParam()
];

const redirectProtected = [
  passwordField("password", { min: 3, max: 64, message: "Password is invalid." }),
  uuidParam()
];

const addDomain = [
  domainAddressField({
    checkPrivate: true,
    defaultMessage: "You can't use the default domain.",
    duplicateMessage: "You can't add this domain.",
  }),
  domainHomepageField()
];

const addDomainAdmin = [
  domainAddressField({
    checkPrivate: false,
    defaultMessage: "You can't add the default domain.",
    duplicateMessage: "Domain already exists.",
  }),
  domainHomepageField(),
  booleanField("banned"),
  booleanField("shared"),
];

const toggleShareDomain = [intIdParam()];

const editDomain = [
  uuidParam(),
  domainHomepageField({ requiredPresence: true }),
];

const editDomainAdmin = [
  intIdParam(),
  domainHomepageField({ requiredPresence: true }),
];

const removeDomain = [uuidParam()];

const removeDomainAdmin = [
  intIdParam(),
  booleanField("links", undefined, queryValidator),
];

const deleteLink = [uuidParam()];

const bulkDeleteLinks = [
  booleanField("all")
    .withMessage('"all" should be a boolean.'),
  body("domain")
    .optional({ values: "falsy" })
    .isString()
    .withMessage("Domain should be a string.")
    .bail()
    .trim()
    .isLength({ max: 255 })
    .withMessage("Domain is too long."),
  body("search")
    .optional({ values: "falsy" })
    .isString()
    .withMessage("Search should be a string.")
    .bail()
    .trim()
    .isLength({ max: 2040 })
    .withMessage("Search is too long."),
  body("ids")
    .customSanitizer(value => {
      if (value === undefined || value === null || value === "") return [];
      if (typeof value === "string") {
        const trimmed = value.trim();
        return trimmed ? [trimmed] : [];
      }
      if (Array.isArray(value)) {
        const seen = new Set();
        const result = [];
        for (const item of value) {
          if (typeof item !== "string") return value;
          const trimmed = item.trim();
          if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            result.push(trimmed);
          }
        }
        return result;
      }
      return value;
    })
    .custom((value, { req }) => {
      if (req.body.all === true) return true;
      if (!Array.isArray(value) || value.length === 0) return false;
      if (value.length > 500) return false;
      return value.every(id => typeof id === "string" && utils.UUID_REGEX.test(id));
    })
    .withMessage("Please select between 1 and 500 valid links to delete.")
];

const reportLink = [
  body("link", "No link has been provided.")
    .exists({ values: "falsy" })
    .isString()
    .bail()
    .trim()
    .isLength({ min: 1, max: 2040 })
    .bail()
    .customSanitizer(utils.addProtocol)
    .isLength({ max: 2040 })
    .bail()
    .custom(async value => {
      if (/[\u0000-\u001F\u007F]/.test(value)) return Promise.reject();
      let parsed;
      try {
        parsed = new URL(value);
      } catch {
        return Promise.reject();
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return Promise.reject();
      }
      const normalizedHost = utils.normalizeHostname(parsed.host);
      if (normalizedHost === utils.DEFAULT_HOST) {
        return true;
      }
      const domain = normalizedHost ? await query.domain.find({ address: normalizedHost }) : null;
      if (!domain) {
        return Promise.reject();
      }
      return true;
    })
    .withMessage("You can only report a link hosted on this service.")
];

const banLink = [
  uuidParam(),
  booleanField("host", '"host" should be a boolean.'),
  booleanField("user", '"user" should be a boolean.'),
  booleanField("userLinks", '"userLinks" should be a boolean.'),
  booleanField("domain", '"domain" should be a boolean.'),
];

const banUser = [
  intIdParam(),
  booleanField("links", '"links" should be a boolean.'),
  booleanField("domains", '"domains" should be a boolean.'),
];

const banDomain = [
  intIdParam(),
  booleanField("links", '"links" should be a boolean.'),
  booleanField("user", '"user" should be a boolean.'),
];

const createUser = [
  passwordField(),
  emailField({ min: 1, bailAfterEmail: true })
    .custom(async (value) => {
      const user = await query.user.find({ email: value });
      if (user)
        return Promise.reject();
    })
    .withMessage("User already exists."),
  body("role", "Role is not valid.")
    .optional({ values: "falsy" })
    .isString()
    .bail()
    .trim()
    .isIn([ROLES.USER, ROLES.ADMIN]),
  booleanField("verified"),
  booleanField("banned"),
  booleanField("verification_email"),
];

const getStats = [uuidParam()];

const signup = [
  passwordField(),
  emailField({ min: 0 }),
];

const signupEmailTaken = [
  (req, res, next) => {
    req.existingUnverifiedUser = null;
    req.suppressSignupEmail = false;
    next();
  },
  body("email", "Email is not valid.")
    .isString()
    .bail()
    .trim()
    .customSanitizer(value => value.toLowerCase())
    .custom(async (value, { req }) => {
      const user = await query.user.find({ email: value });
      const candidatePassword = typeof req.body.password === "string" ? req.body.password : "";

      if (!user) {
        if (env.MAIL_ENABLED) {
          await bcrypt.compare(candidatePassword, utils.DUMMY_BCRYPT_HASH);
        }
        return;
      }

      if (!env.MAIL_ENABLED) {
        return Promise.reject();
      }

      const passwordMatches = await bcrypt.compare(candidatePassword, user.password);
      if (!user.verified && !user.banned && user.role !== ROLES.ADMIN && passwordMatches) {
        req.existingUnverifiedUser = user;
        return;
      }

      req.suppressSignupEmail = true;
    })
    .withMessage("You can't use this email address.")
];

const login = [
  passwordField(),
  emailField({ min: 1 }),
];

const createAdmin = [
  passwordField(),
  emailField({ min: 0 }),
];

const changePassword = [
  passwordField("currentpassword"),
  passwordField("newpassword"),
];

const changeEmail = [
  passwordField(),
  emailField({ min: 1, message: "Email address is not valid." }),
];

const resetPassword = [
  emailField({ min: 0 }),
];

const newPassword = [
  body("reset_password_token", "Reset password token is invalid.")
    .exists({ values: "falsy" })
    .isString()
    .bail()
    .isUUID(),
  passwordField("new_password"),
  body("repeat_password", "Password is not valid.")
    .isString()
    .bail()
    .custom((repeat_password, { req }) => {
      return repeat_password === req.body.new_password;
    })
    .withMessage("Passwords don't match."),
];

const deleteUser = env.DISALLOW_LOGIN_FORM
  ? [
      body("confirm_email", "Email does not match your account.")
        .exists({ values: "falsy" })
        .isString()
        .bail()
        .trim()
        .custom((email, { req }) => email.toLowerCase() === String(req.user?.email || "").toLowerCase())
        .withMessage("Email does not match your account."),
    ]
  : [
      passwordField("password", { withLengthMessage: false })
        .custom(async (password, { req }) => {
          const isMatch = await bcrypt.compare(password, req.user.password);
          if (!isMatch) return Promise.reject();
        })
        .withMessage("Password is not correct."),
    ];

const deleteUserByAdmin = [intIdParam()];

const verifyAccount = [
  body("verification_token", "Verification token is invalid.")
    .exists({ values: "falsy" })
    .isString()
    .bail()
    .trim()
    .isLength({ min: 1, max: 128 })
];

const verifyChangeEmail = [
  body("change_email_token", "Verification token is invalid.")
    .exists({ values: "falsy" })
    .isString()
    .bail()
    .trim()
    .isLength({ min: 1, max: 128 })
];

async function bannedDomain(domain) {
  const normalized = stripPortFromHost(utils.normalizeHostname(domain));
  if (!normalized) return;

  const parts = normalized.split(".").filter(Boolean);
  const candidates = [];
  if (parts.length < 2) {
    candidates.push(normalized);
  } else {
    for (let i = parts.length - 2; i >= 0; i--) {
      candidates.push(parts.slice(i).join("."));
    }
  }

  const isBanned = await query.domain.findBanned(candidates);
  if (isBanned) {
    throw new utils.CustomError("Domain is banned.", 400);
  }
};

async function bannedHost(domain) {
  if (typeof domain !== "string") return;
  const lookupHost = domain.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!lookupHost) return;

  let records = [];
  try {
    records = await dnsLookupWithTimeout(lookupHost, { all: true });
  } catch {
    return;
  }

  if (!Array.isArray(records) || records.length === 0) return;

  const ips = [];
  for (const entry of records) {
    const ip = entry?.address;
    if (!ip) continue;
    if (utils.isPrivateHostname(ip)) {
      throw new utils.CustomError("URL is not valid.", 400);
    }
    ips.push(ip);
  }

  if (ips.length === 0) return;

  const isBanned = await query.host.findBanned(ips);
  if (isBanned) {
    throw new utils.CustomError("URL is containing malware/scam.", 400);
  }
};

const setDefaultDomain = [
  (req, res, next) => {
    req.validatedDomain = null;
    next();
  },
  body("domain")
    .optional({ values: "falsy" })
    .isString()
    .withMessage("Domain should be string.")
    .bail()
    .customSanitizer(value => {
      const normalized = utils.normalizeHostname(value);
      return !normalized || normalized === utils.DEFAULT_HOST ? null : normalized;
    })
    .custom(domainAllowedCheck)
    .withMessage("You can't use this domain.")
];

module.exports = {
  addDomain,
  addDomainAdmin,
  banDomain,
  banLink,
  banUser,
  bannedDomain,
  bannedHost,
  bulkDeleteLinks,
  changeEmail,
  changePassword,
  createAdmin,
  createLink,
  createUser,
  deleteLink,
  deleteUser,
  deleteUserByAdmin,
  editDomain,
  editDomainAdmin,
  editLink,
  getStats,
  login, 
  newPassword,
  redirectProtected,
  removeDomain,
  removeDomainAdmin,
  reportLink,
  resetPassword,
  setDefaultDomain,
  signup,
  signupEmailTaken,
  toggleShareDomain,
  verifyAccount,
  verifyChangeEmail,
}
