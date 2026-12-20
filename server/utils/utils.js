const { differenceInDays, differenceInHours, differenceInMonths, differenceInMilliseconds, subHours, subDays, subMonths } = require("date-fns");
const { customAlphabet } = require("nanoid");
const crypto = require("node:crypto");
const JWT = require("jsonwebtoken");
const net = require("node:net");
const path = require("node:path");
const fs = require("node:fs");
const hbs = require("hbs");
const ms = require("ms");

const { ROLES } = require("../consts");
const knexUtils = require("./knex");
const knex = require("../knex");
const env = require("../env");

const nanoid = customAlphabet(env.LINK_CUSTOM_ALPHABET, env.LINK_LENGTH);

class CustomError extends Error {
  constructor(message, statusCode, data) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode ?? 500;
    this.data = data;
  }
}

const urlRegex = /^(?:(?:(?:https?|ftp):)?\/\/)(?:\S+(?::\S*)?@)?(?:(?!(?:10|127)(?:\.\d{1,3}){3})(?!(?:169\.254|192\.168)(?:\.\d{1,3}){2})(?!172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2})(?:[1-9]\d?|1\d\d|2[01]\d|22[0-3])(?:\.(?:1?\d{1,2}|2[0-4]\d|25[0-5])){2}(?:\.(?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-4]))|(?:(?:[a-z0-9\u00a1-\uffff][a-z0-9\u00a1-\uffff_-]{0,62})?[a-z0-9\u00a1-\uffff]\.)+(?:(?:xn--[a-z0-9-]{2,}|[a-z\u00a1-\uffff]{2,})\.?))(?::\d{2,5})?(?:[/?#]\S*)?$/i;

const ALLOWED_CUSTOM_PROTOCOLS = new Set(
  String(env.ALLOWED_CUSTOM_PROTOCOLS || "")
    .split(",")
    .map(p => p.trim().toLowerCase())
    .filter(Boolean)
    .map(p => (p.endsWith(":") ? p : `${p}:`))
    .filter(p => /^[a-z][a-z0-9+.-]*:$/.test(p))
    .filter(p => !["javascript:", "data:", "vbscript:", "file:", "blob:", "about:", "filesystem:"].includes(p))
);

const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isUnsafeObjectKey(key) {
  return typeof key !== "string" || UNSAFE_OBJECT_KEYS.has(key);
}

function hashApiKey(rawKey) {
  return "sha256:" + crypto.createHash("sha256").update(String(rawKey)).digest("hex");
}

function isHashedApiKey(value) {
  return typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);
}

function timingSafeStringEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isHttpUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function isUniqueConstraintError(err) {
  if (!err) return false;
  // PostgreSQL unique_violation
  if (err.code === "23505") return true;
  // MySQL / MariaDB duplicate entry
  if (err.code === "ER_DUP_ENTRY" || err.errno === 1062) return true;
  // SQLite (better-sqlite3 / sqlite3)
  if (err.code === "SQLITE_CONSTRAINT_UNIQUE") return true;
  if (err.code === "SQLITE_CONSTRAINT" && /unique constraint failed/i.test(err.message || "")) {
    return true;
  }
  return false;
}

function isForeignKeyError(err) {
  if (!err) return false;
  // PostgreSQL foreign_key_violation
  if (err.code === "23503") return true;
  // MySQL / MariaDB foreign key constraint fails
  if (err.code === "ER_NO_REFERENCED_ROW" || err.code === "ER_NO_REFERENCED_ROW_2" || err.errno === 1452) {
    return true;
  }
  // SQLite (better-sqlite3 / sqlite3)
  if (err.code === "SQLITE_CONSTRAINT_FOREIGNKEY") return true;
  if (err.code === "SQLITE_CONSTRAINT" && /foreign key constraint failed/i.test(err.message || "")) {
    return true;
  }
  return false;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isPrivateIPv4(host) {
  const [a, b, c] = host.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT / Tailscale (100.64.0.0/10)
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF / TEST-NET-1
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // Benchmarking (198.18.0.0/15)
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // Multicast & reserved/broadcast
  );
}

function expandIPv6(address) {
  const cleaned = address.split("%")[0].toLowerCase();
  const doubleColonParts = cleaned.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSegment = (segment) => {
    if (!segment) return [];
    const tokens = segment.split(":");
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.includes(".")) {
        if (i !== tokens.length - 1 || !net.isIPv4(token)) return null;
        const octets = token.split(".").map(Number);
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        out.push(parseInt(token, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 2) {
    const left = parseSegment(doubleColonParts[0]);
    const right = parseSegment(doubleColonParts[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...new Array(missing).fill(0), ...right];
  }

  const groups = parseSegment(cleaned);
  return groups && groups.length === 8 ? groups : null;
}

function groupsToIPv4(highGroup, lowGroup) {
  return [
    highGroup >> 8,
    highGroup & 0xff,
    lowGroup >> 8,
    lowGroup & 0xff,
  ].join(".");
}

// expects a WHATWG-normalized hostname (e.g. new URL(...).hostname)
function isPrivateHostname(hostname) {
  if (!hostname) return true;
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;

  if (net.isIPv4(host)) return isPrivateIPv4(host);

  // only treat the value as IPv6 when it actually is one; plain domain names
  // such as "fcbarcelona.com" or "fdroid.org" must not match the fc00::/7 checks
  if (net.isIPv6(host)) {
    const groups = expandIPv6(host);
    if (!groups) return true;

    const firstSixZero =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0;

    // :: (unspecified), ::1 (loopback), and ::/96 (IPv4-compatible transitional)
    if (firstSixZero) {
      if (groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) return true;
      return isPrivateIPv4(groupsToIPv4(groups[6], groups[7]));
    }

    // ::ffff:0:0/96 (IPv4-mapped)
    if (
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0xffff
    ) {
      return isPrivateIPv4(groupsToIPv4(groups[6], groups[7]));
    }

    // ::ffff:0:0:0/96 (RFC 2765 IPv4-translated)
    if (
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0xffff &&
      groups[5] === 0
    ) {
      return isPrivateIPv4(groupsToIPv4(groups[6], groups[7]));
    }

    // 64:ff9b::/96 (NAT64) and 64:ff9b:1::/48 (local-use NAT64)
    if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
      if (groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) {
        return isPrivateIPv4(groupsToIPv4(groups[6], groups[7]));
      }
      if (groups[2] === 0x0001) return true;
    }

    // 2002::/16 (6to4 embedding an IPv4 address in groups[1..2])
    if (groups[0] === 0x2002) {
      return isPrivateIPv4(groupsToIPv4(groups[1], groups[2]));
    }

    // 2001::/32 (Teredo embedding server IPv4 in groups[2..3] and inverted client IPv4 in groups[6..7])
    if (groups[0] === 0x2001 && groups[1] === 0x0000) {
      return (
        isPrivateIPv4(groupsToIPv4(groups[6] ^ 0xffff, groups[7] ^ 0xffff)) ||
        isPrivateIPv4(groupsToIPv4(groups[2], groups[3]))
      );
    }

    if ((groups[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((groups[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
    if ((groups[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
    if ((groups[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true; // 100::/64 discard
    if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true; // 2001:db8::/32 documentation
  }

  return false;
}

function isSafeUrl(value, { allowCustomProtocols = false } = {}) {
  if (typeof value !== "string") return false;
  if (!value || /[\u0000-\u001F\u007F]/.test(value)) return false;
  if (value.startsWith("//")) return false;

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }

  const protocol = parsed.protocol.toLowerCase();

  if (protocol === "http:" || protocol === "https:") {
    if (isPrivateHostname(parsed.hostname)) return false;
    return urlRegex.test(value);
  }

  if (!allowCustomProtocols) return false;

  // Strict allowlist for non-web schemes (default: mailto:, tel:)
  return ALLOWED_CUSTOM_PROTOCOLS.has(protocol);
}

const charsNeedEscapeInRegExp = "\\.$*+?()[]{}|^-";
const customAlphabetEscaped = env.LINK_CUSTOM_ALPHABET
  .split("").map(c => charsNeedEscapeInRegExp.includes(c) ? "\\" + c : c).join("");
const customAlphabetRegex = new RegExp(`^[${customAlphabetEscaped}_-]+$`);
const customAddressRegex = new RegExp("^[a-zA-Z0-9-_]+$");

// Precomputed cost-12 bcrypt hash for constant-time dummy comparisons on missing accounts
const DUMMY_BCRYPT_HASH = "$2b$12$IjGmw2Tcf09BuXnCNMK4Hu2VgaNH.sThBpQT655UkWs.Z4txRLs/.";

function isAdmin(user) {
  return user.role === ROLES.ADMIN;
}

function signToken(user) {
  const iat = Math.floor(Date.now() / 1000);
  return JWT.sign(
    {
      iss: "ApiAuth",
      sub: user.id,
      ver: user.token_version ?? 0,
      iat,
      exp: iat + 60 * 60 * 24 * 7,
    },
    env.JWT_SECRET,
    { algorithm: "HS256" }
  );
}

function setToken(res, token) {
  res.cookie("token", token, {
    maxAge: 1000 * 60 * 60 * 24 * 7, // expire after seven days
    httpOnly: true,
    secure: env.isProd && !IS_LOCAL_DEFAULT_DOMAIN,
    sameSite: "Lax"
  });
}

function deleteCurrentToken(res) {
  res.clearCookie("token", {
    httpOnly: true,
    secure: env.isProd && !IS_LOCAL_DEFAULT_DOMAIN,
    sameSite: "Lax"
  });
}

function generateRandomPassword() {
  // 24-64 characters, printable ASCII 33..125 inclusive
  const length = crypto.randomInt(24, 65);
  let password = "";
  for (let i = 0; i < length; i++) {
    password += String.fromCharCode(crypto.randomInt(33, 126));
  }
  return password;
}

function generateRandomSlug() {
  for (let attempt = 0; attempt < 10; attempt++) {
    const address = nanoid();
    if (!preservedURLsSet.has(address.toLowerCase())) {
      return address;
    }
  }
  throw new CustomError("Could not generate a unique short link.", 500);
}

const BLOCKED_PROTOCOLS = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
  "about:",
  "filesystem:",
]);

function addProtocol(url) {
  if (typeof url !== "string") return url;
  const trimmed = url.trim();
  if (trimmed.startsWith("//")) return url;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return url;
  const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:)/);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (
      BLOCKED_PROTOCOLS.has(scheme) ||
      ALLOWED_CUSTOM_PROTOCOLS.has(scheme) ||
      scheme === "mailto:" ||
      scheme === "tel:"
    ) {
      return url;
    }
  }
  return "http://" + url;
}

function normalizeHostname(host) {
  if (typeof host !== "string") return "";
  return host
    .trim()
    .replace(/^https?:\/\//i, "")
    .split(/[/?#]/)[0]
    .replace(/^www\./i, "")
    .replace(/\.+(?=(?::\d+)?$)/, "")
    .toLowerCase();
}

function extractLookupHostname(url) {
  const hostname = typeof url === "string" ? URL.parse(url)?.hostname : "";
  if (!hostname) return "";
  return hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
}

function getRequestHost(req, defaultDomain = env.DEFAULT_DOMAIN) {
  const trustProxyFn = req?.app?.get?.("trust proxy fn");
  const isTrustedProxy = typeof trustProxyFn === "function" && trustProxyFn(req?.socket?.remoteAddress, 0);
  const rawForwardedHost = isTrustedProxy ? req?.headers?.["x-forwarded-host"] : null;
  const forwardedHost = rawForwardedHost
    ? String(rawForwardedHost).split(",").map(h => h.trim()).filter(Boolean).pop()
    : null;
  const rawHost = forwardedHost || req?.headers?.host || "";
  const { host, hostname } = normalizeHostHeader(rawHost, defaultDomain);
  return { host, hostname, rawHost, forwardedHost, isTrustedProxy };
}

function normalizeHostHeader(hostHeader, defaultDomain = env.DEFAULT_DOMAIN) {
  const raw = typeof hostHeader === "string" ? hostHeader.trim() : "";
  if (!raw) return { host: "", hostname: "" };

  const cleaned = raw.replace(/^https?:\/\//i, "").split(/[/?#]/)[0];
  let hostname = "";
  let port = "";

  if (cleaned.startsWith("[")) {
    const match = cleaned.match(/^(\[[^\]]+\])(?:\.*)(?::(\d+))?\.?$/);
    if (match) {
      hostname = match[1].toLowerCase();
      port = match[2] || "";
    } else {
      hostname = cleaned.replace(/\.+$/, "").toLowerCase();
    }
  } else {
    const match = cleaned.match(/^([^:]+?)(?::(\d+))?$/);
    if (match) {
      hostname = match[1].replace(/^www\./i, "").replace(/\.+$/, "").toLowerCase();
      port = match[2] || "";
    } else {
      hostname = cleaned.replace(/^www\./i, "").replace(/\.+$/, "").toLowerCase();
    }
  }

  const defaultHost = defaultDomain === env.DEFAULT_DOMAIN ? DEFAULT_HOST : normalizeHostname(defaultDomain);
  const defaultHasPort = /:(\d+)$/.test(defaultHost.replace(/^\[[^\]]+\]/, ""));
  const isDefaultPort = port === "80" || port === "443";
  const host = port && (defaultHasPort || !isDefaultPort)
    ? `${hostname}:${port}`
    : hostname;

  return { host, hostname };
}

function cleanDefaultDomain() {
  return String(env.DEFAULT_DOMAIN || "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

function isLocalDomain(domain) {
  const clean = String(domain || "").replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(clean);
}

const DEFAULT_DOMAIN_CLEAN = cleanDefaultDomain();
const DEFAULT_HOST = normalizeHostname(DEFAULT_DOMAIN_CLEAN);
const IS_LOCAL_DEFAULT_DOMAIN = isLocalDomain(DEFAULT_DOMAIN_CLEAN);

function isDefaultRequestHost(host) {
  if (!host) return true;
  if (host === DEFAULT_HOST) return true;
  if (IS_LOCAL_DEFAULT_DOMAIN && isLocalDomain(host)) return true;
  return false;
}

function getSiteURL() {
  const protocol = !env.isDev && !IS_LOCAL_DEFAULT_DOMAIN ? "https://" : "http://";
  return `${protocol}${DEFAULT_DOMAIN_CLEAN}`;
}

function getShortURL(address, domain) {
  const host = domain ? String(domain).trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "") : DEFAULT_DOMAIN_CLEAN;
  const isLocal = domain ? isLocalDomain(host) : IS_LOCAL_DEFAULT_DOMAIN;
  const protocol = (env.CUSTOM_DOMAIN_USE_HTTPS || !domain) && !env.isDev && !isLocal ? "https://" : "http://";
  const link = `${host}/${address}`;
  const url = `${protocol}${link}`;
  return { address, link, url };
}

function statsObjectToArray(obj) {
  const objToArr = (key) =>
    Object.keys(obj[key])
      .map((name) => ({
        name,
        value: obj[key][name]
      }))
      .sort((a, b) => b.value - a.value);
  
  return {
    browser: objToArr("browser"),
    os: objToArr("os"),
    country: objToArr("country"),
    referrer: objToArr("referrer")
  };
}

function getDifferenceFunction(type) {
  if (type === "lastDay") return differenceInHours;
  if (type === "lastWeek") return differenceInDays;
  if (type === "lastMonth") return differenceInDays;
  if (type === "lastYear") return differenceInMonths;
  throw new Error("Unknown type.");
}

function parseDatetime(date) {
  if (date instanceof Date) return date;
  const str = String(date);
  // because postgres and mysql return date, sqlite returns formatted iso 8601 string in utc
  return new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(str) ? str : str + "Z");
}

function parseTimestamps(item) {
  return {
    created_at: parseDatetime(item.created_at),
    updated_at: parseDatetime(item.updated_at),
  }
}

function dateToUTC(date) {
  const dateUTC = date instanceof Date ? date.toISOString() : new Date(date).toISOString();

  // format the utc date in 'YYYY-MM-DD HH:mm:ss' for SQLite and MySQL/MariaDB
  // (MySQL connections are configured with timezone: "Z" and session time_zone = '+00:00')
  if (knex.isSQLite || knex.isMySQL) {
    return dateUTC.substring(0, 10) + " " + dateUTC.substring(11, 19);
  }
  
  // return unformatted utc string for postgres
  return dateUTC;
}

function getStatsPeriods(now) {
  return [
    ["lastDay", subHours(now, 24)],
    ["lastWeek", subDays(now, 7)],
    ["lastMonth", subDays(now, 30)],
    ["lastYear", subMonths(now, 12)],
  ]
}

const preservedURLs = [
  "login",
  "logout",
  "create-admin",
  "404",
  "settings",
  "admin",
  "stats",
  "signup",
  "banned",
  "report",
  "reset-password",
  "resetpassword",
  "verify-email",
  "verifyemail",
  "verify",
  "terms",
  "confirm-link-delete",
  "confirm-links-delete",
  "confirm-link-ban",
  "confirm-user-delete",
  "confirm-user-ban",
  "create-user",
  "confirm-domain-delete-admin",
  "confirm-domain-ban",
  "add-domain",
  "add-domain-form",
  "edit-domain",
  "edit-domain-admin",
  "confirm-domain-delete",
  "confirm-apikey-delete",
  "get-report-email",
  "get-support-email",
  "link",
  "url-password",
  "url-info",
  "api",
  "static",
  "images",
  "privacy",
  "protected",
  "css",
  "fonts",
  "libs",
  "scripts",
  "pricing"
];

const preservedURLsSet = new Set(preservedURLs.map(u => u.toLowerCase()));

function parseBooleanQuery(query) {
  if (query === "true" || query === true) return true;
  if (query === "false" || query === false) return false;
  return undefined;
}

function getInitStats() {
  return {
    browser: {
      chrome: 0,
      edge: 0,
      firefox: 0,
      ie: 0,
      opera: 0,
      other: 0,
      safari: 0
    },
    os: {
      android: 0,
      ios: 0,
      linux: 0,
      macos: 0,
      other: 0,
      windows: 0
    },
    country: Object.create(null),
    referrer: Object.create(null)
  };
}

// format date to relative date
const MINUTE = 60,
      HOUR = MINUTE * 60,
      DAY = HOUR * 24,
      WEEK = DAY * 7,
      MONTH = DAY * 30,
      YEAR = DAY * 365;
function getTimeAgo(dateString) {
  const date = new Date(dateString);
  const secondsAgo = Math.max(0, Math.round((Date.now() - Number(date)) / 1000));

  if (secondsAgo < MINUTE) {
    return `${secondsAgo} second${secondsAgo !== 1 ? "s" : ""} ago`;
  }

  let divisor;
  let unit = "";

  if (secondsAgo < HOUR) {
    [divisor, unit] = [MINUTE, "minute"];
  } else if (secondsAgo < DAY) {
    [divisor, unit] = [HOUR, "hour"];
  } else if (secondsAgo < WEEK) {
    [divisor, unit] = [DAY, "day"];
  } else if (secondsAgo < MONTH) {
    [divisor, unit] = [WEEK, "week"];
  } else if (secondsAgo < YEAR) {
    [divisor, unit] = [MONTH, "month"];
  } else {
    [divisor, unit] = [YEAR, "year"];
  }

  const count = Math.floor(secondsAgo / divisor);
  return `${count} ${unit}${count > 1 ? "s" : ""} ago`;
}


const sanitize = {
  domain: domain => ({
    ...domain,
    ...parseTimestamps(domain),
    id: domain.uuid,
    banned: !!domain.banned,
    shared: !!domain.shared,
    homepage: domain.homepage || env.DEFAULT_DOMAIN,
    is_http_homepage: isHttpUrl(domain.homepage),
    uuid: undefined,
    user_id: undefined,
    banned_by_id: undefined
  }),
  link: link => {
    const timestamps = parseTimestamps(link);
    return {
      ...link,
      ...timestamps,
      email: undefined,
      banned_by_id: undefined,
      domain_id: undefined,
      domain_id_key: undefined,
      user_id: undefined,
      uuid: undefined,
      banned: !!link.banned,
      id: link.uuid,
      max_clicks: link.max_clicks ?? null,
      password: !!link.password,
      link: getShortURL(link.address, link.domain).url,
    }
  },
  link_html: link => {
    const timestamps = parseTimestamps(link);
    const expireDiffMs = link.expire_in ? differenceInMilliseconds(parseDatetime(link.expire_in), new Date()) : null;
    return {
      ...link,
      ...timestamps,
      email: undefined,
      banned_by_id: undefined,
      domain_id: undefined,
      domain_id_key: undefined,
      user_id: undefined,
      uuid: undefined,
      banned: !!link.banned,
      id: link.uuid,
      relative_created_at: getTimeAgo(timestamps.created_at),
      is_expired: expireDiffMs !== null && expireDiffMs <= 0,
      has_short_or_expired_expiry: expireDiffMs !== null && expireDiffMs < 60_000,
      relative_expire_in: expireDiffMs !== null && expireDiffMs > 0 ? ms(expireDiffMs, { long: true }) : null,
      edit_expire_in: expireDiffMs !== null && expireDiffMs >= 60_000 ? ms(expireDiffMs, { long: true }) : "",
      max_clicks: link.max_clicks ?? null,
      max_clicks_formatted: link.max_clicks != null ? Number(link.max_clicks).toLocaleString("en-US") : null,
      is_click_limit_reached: link.max_clicks != null && Number(link.visit_count ?? 0) >= Number(link.max_clicks),
      password: !!link.password,
      is_http_target: isHttpUrl(link.target),
      visit_count: Number(link.visit_count ?? 0).toLocaleString("en-US"),
      link: getShortURL(link.address, link.domain),
    }
  },
  link_admin: link => {
    const timestamps = parseTimestamps(link);
    const expireDiffMs = link.expire_in ? differenceInMilliseconds(parseDatetime(link.expire_in), new Date()) : null;
    return {
      ...link,
      ...timestamps,
      domain_id_key: undefined,
      domain: link.domain || env.DEFAULT_DOMAIN,
      id: link.uuid,
      banned: !!link.banned,
      relative_created_at: getTimeAgo(timestamps.created_at),
      is_expired: expireDiffMs !== null && expireDiffMs <= 0,
      has_short_or_expired_expiry: expireDiffMs !== null && expireDiffMs < 60_000,
      relative_expire_in: expireDiffMs !== null && expireDiffMs > 0 ? ms(expireDiffMs, { long: true }) : null,
      edit_expire_in: expireDiffMs !== null && expireDiffMs >= 60_000 ? ms(expireDiffMs, { long: true }) : "",
      max_clicks: link.max_clicks ?? null,
      max_clicks_formatted: link.max_clicks != null ? Number(link.max_clicks).toLocaleString("en-US") : null,
      is_click_limit_reached: link.max_clicks != null && Number(link.visit_count ?? 0) >= Number(link.max_clicks),
      password: !!link.password,
      is_http_target: isHttpUrl(link.target),
      visit_count: Number(link.visit_count ?? 0).toLocaleString("en-US"),
      link: getShortURL(link.address, link.domain)
    }
  },
  user_admin: user => {
    const timestamps = parseTimestamps(user);
    return {
      ...user,
      ...timestamps,
      verified: !!user.verified,
      banned: !!user.banned,
      links_count: Number(user.links_count ?? 0).toLocaleString("en-US"),
      relative_created_at: getTimeAgo(timestamps.created_at),
      relative_updated_at: getTimeAgo(timestamps.updated_at),
    }
  },
  user_view: user => user ? ({
    id: user.id,
    email: user.email,
    role: user.role,
    admin: isAdmin(user),
    apikey: !!user.apikey,
  }) : null,
  domain_admin: domain => {
    const timestamps = parseTimestamps(domain);
    return {
      ...domain,
      ...timestamps,
      banned: !!domain.banned,
      shared: !!domain.shared,
      is_http_homepage: isHttpUrl(domain.homepage),
      links_count: Number(domain.links_count ?? 0).toLocaleString("en-US"),
      relative_created_at: getTimeAgo(timestamps.created_at),
      relative_updated_at: getTimeAgo(timestamps.updated_at),
    }
  }
};

function removeWww(host) {
  return host?.replace(/^www\./i, "");
};

/**
 * @param { ReturnType<import("express-useragent").default["parse"]> } agent
 * @returns {string}
 */
function getUseragentBrowser(agent) {
  if (agent.isIE) 
    return "ie";
  else if (agent.isEdge)
    return "edge";
  else if (agent.isOpera)
    return "opera";
  else if (agent.isFirefox)
    return "firefox";
  else if (agent.isChrome)
    return "chrome";
  else if (agent.isSafari)
    return "safari";
  else
    return "other";
}

/**
 * @param { ReturnType<import("express-useragent").default["parse"]> } agent
 * @returns {string}
 */
function getUseragentOS(agent) {
  if (agent.isWindows)
    return "windows";
  else if (agent.isMac && agent.isDesktop)
    return "macos";
  else if (agent.isiPhone || agent.isiPad || agent.isiPod)
    return "ios";
  else if (agent.isMac && agent.isMobile)
    return "ios";
  else if (agent.isAndroid)
    return "android";
  else if (agent.isLinux)
    return "linux";
  else
    return "other";
}

function registerHandlebarsHelpers() {
  hbs.registerHelper("ifEquals", function(arg1, arg2, options) {
    return (arg1 === arg2) ? options.fn(this) : options.inverse(this);
  });

  hbs.registerHelper("json", function(context) {
    return JSON.stringify(context);
  });

  hbs.registerHelper("extend", function(name, context) {
    const root = context?.data?.root;
    if (!root) return;
    if (!root._blocks) {
      root._blocks = Object.create(null);
    }
    if (!root._blocks[name]) {
      root._blocks[name] = [];
    }
    root._blocks[name].push(context.fn(this));
  });

  hbs.registerHelper("block", function(name, context) {
    const blocks = context?.data?.root?._blocks;
    if (!blocks || !blocks[name]) return "";
    const val = blocks[name].join("\n");
    blocks[name] = [];
    return val;
  });

  const defaultPartialsPath = path.join(__dirname, "../views/partials");
  const customPartialsPath = path.join(__dirname, "../../custom/views/partials");
  const customPartialsExist = fs.existsSync(customPartialsPath);
  hbs.registerPartials(defaultPartialsPath, function (err) {
    if (err) {
      console.warn("Could not register default partials:", err);
    }
    if (customPartialsExist) {
      hbs.registerPartials(customPartialsPath, function (customErr) {
        if (customErr) {
          console.warn("Could not register custom partials:", customErr);
        }
      });
    }
  });
}

// grab custom styles file name from the custom/css folder
const custom_css_file_names = [];
const customCSSPath = path.join(__dirname, "../../custom/css");
if (fs.existsSync(customCSSPath)) {
  try {
    for (const file_name of fs.readdirSync(customCSSPath)) {
      if (file_name.endsWith(".css")) {
        custom_css_file_names.push(file_name);
      }
    }
  } catch (error) {
    console.warn("Could not read the custom CSS folder:", error);
  }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getCustomCSSFileNames() {
  return custom_css_file_names;
}

module.exports = {
  addProtocol,
  customAddressRegex,
  customAlphabetRegex,
  CustomError,
  dateToUTC,
  DEFAULT_DOMAIN_CLEAN,
  DEFAULT_HOST,
  deleteCurrentToken,
  DUMMY_BCRYPT_HASH,
  escapeHtml,
  extractLookupHostname,
  generateRandomPassword,
  generateRandomSlug,
  getCustomCSSFileNames,
  getDifferenceFunction,
  getInitStats,
  getRequestHost,
  getShortURL,
  getSiteURL,
  getStatsPeriods,
  getUseragentBrowser,
  getUseragentOS,
  hashApiKey,
  IS_LOCAL_DEFAULT_DOMAIN,
  isAdmin,
  isDefaultRequestHost,
  isForeignKeyError,
  isHashedApiKey,
  isHttpUrl,
  isLocalDomain,
  isPrivateHostname,
  isSafeUrl,
  isUniqueConstraintError,
  isUnsafeObjectKey,
  normalizeHostHeader,
  normalizeHostname,
  parseBooleanQuery,
  parseDatetime,
  preservedURLs,
  preservedURLsSet,
  registerHandlebarsHelpers,
  removeWww,
  sanitize,
  setToken,
  signToken,
  statsObjectToArray,
  timingSafeStringEqual,
  urlRegex,
  UUID_REGEX,
  ...knexUtils,
}
