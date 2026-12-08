const { cleanEnv, num, str, bool } = require("envalid");
const { readFileSync } = require("node:fs");

// if started with --production or --development argument, set NODE_ENV
if (process.argv.includes("--production")) {
  process.env.NODE_ENV = "production";
} else if (process.argv.includes("--development")) {
  process.env.NODE_ENV = "development";
}

if (
  (process.env.DYSLINKS_DISABLE_DOTENV !== "true" && process.env.NODE_ENV !== "test") ||
  Boolean(process.env.DOTENV_CONFIG_PATH)
) {
  require("dotenv").config({ quiet: true });
}

const supportedDBClients = [
  "pg",
  "pg-native",
  "sqlite3",
  "better-sqlite3",
  "mysql",
  "mysql2"
];

const spec = {
  PORT: num({ default: 3000 }),
  SITE_NAME: str({ example: "Dyslinks", default: "Dyslinks" }),
  DEFAULT_DOMAIN: str({ example: "links.example.com", default: "localhost:3000" }),
  LINK_LENGTH: num({ default: 6 }),
  LINK_CUSTOM_ALPHABET: str({ default: "abcdefghkmnpqrstuvwxyzABCDEFGHKLMNPQRSTUVWXYZ23456789" }),
  // true = trust proxies on loopback/private networks only (Docker, local Caddy/Nginx, cloudflared)
  // false = ignore X-Forwarded-* headers; a number = hop count; or a comma-separated list of IPs/CIDRs
  TRUST_PROXY: str({ default: "true" }),
  DB_CLIENT: str({ choices: supportedDBClients, default: "better-sqlite3" }),
  DB_FILENAME: str({ default: "db/data" }),
  DB_HOST: str({ default: "localhost" }),
  DB_PORT: num({ default: 5432 }),
  DB_NAME: str({ default: "dyslinks" }),
  DB_USER: str({ default: "postgres" }),
  DB_PASSWORD: str({ default: "" }),
  DB_SSL: bool({ default: false }),
  DB_POOL_MIN: num({ default: 0 }),
  DB_POOL_MAX: num({ default: 10 }),
  REDIS_ENABLED: bool({ default: false }),
  REDIS_HOST: str({ default: "127.0.0.1" }),
  REDIS_PORT: num({ default: 6379 }),
  REDIS_PASSWORD: str({ default: "" }),
  REDIS_DB: num({ default: 0 }),
  DISALLOW_ANONYMOUS_LINKS: bool({ default: true }),
  DISALLOW_REGISTRATION: bool({ default: true }),
  DISALLOW_LOGIN_FORM: bool({ default: false }),
  DISALLOW_CUSTOM_DOMAINS: bool({ default: false }),
  SERVER_IP_ADDRESS: str({ default: "" }),
  SERVER_CNAME_ADDRESS: str({ default: "" }),
  CUSTOM_DOMAIN_USE_HTTPS: bool({ default: false }),
  JWT_SECRET: str({ devDefault: "securekey" }),
  MAIL_ENABLED: bool({ default: false }),
  MAIL_HOST: str({ default: "" }),
  MAIL_PORT: num({ default: 587 }),
  MAIL_SECURE: bool({ default: false }),
  MAIL_USER: str({ default: "" }),
  MAIL_FROM: str({ default: "", example: "Dyslinks <support@example.com>" }),
  MAIL_PASSWORD: str({ default: "" }),
  OIDC_ENABLED: bool({ default: false }),
  OIDC_ISSUER: str({ default: "" }),
  OIDC_PROMPT: str({ default: "" }),
  OIDC_CLIENT_ID: str({ default: "" }),
  OIDC_CLIENT_SECRET: str({ default: "" }),
  OIDC_SCOPE: str({ default: "openid profile email" }),
  OIDC_EMAIL_CLAIM: str({ default: "email" }),
  OIDC_BUTTON_TEXT: str({ default: "Log in with OIDC" }),
  OIDC_ALLOW_REGISTRATION: bool({ default: false }),
  OIDC_ALLOW_UNVERIFIED_EMAIL: bool({ default: false }),
  ENABLE_RATE_LIMIT: bool({ default: true }),
  TRUST_CF_HEADERS: bool({ default: false }),
  ALLOWED_CUSTOM_PROTOCOLS: str({ default: "mailto:,tel:" }),
  ADMIN_BOOTSTRAP_SECRET: str({ default: "" }),
  REPORT_EMAIL: str({ default: "" }),
  CONTACT_EMAIL: str({ default: "" }),
  NODE_APP_INSTANCE: num({ default: 0 }),
};

for (const key in spec) {
  const file_key = key + "_FILE";
  const filePath = process.env[file_key];
  if (!(file_key in process.env) || !filePath) continue;
  try {
    process.env[key] = readFileSync(filePath, "utf8").trim();
  } catch (err) {
    throw new Error(`Failed to read ${file_key} from "${filePath}": ${err.message}`);
  }
}

// make sure custom alphabet is not empty
if (process.env.LINK_CUSTOM_ALPHABET === "") {
  delete process.env.LINK_CUSTOM_ALPHABET;
}

// make sure jwt secret is not empty
if (process.env.JWT_SECRET === "") {
  delete process.env.JWT_SECRET;
}

// normalize legacy lowercase default brand name from older compose/.env files
if (process.env.SITE_NAME === "dyslinks") {
  process.env.SITE_NAME = "Dyslinks";
}

const rawAllowedCustomProtocols = process.env.ALLOWED_CUSTOM_PROTOCOLS;
const isCustomProtocolsDisabled =
  rawAllowedCustomProtocols !== undefined &&
  ["", "none", "false"].includes(String(rawAllowedCustomProtocols).trim().toLowerCase());

const cleanedEnv = cleanEnv(process.env, spec);
const env = Object.freeze({
  ...cleanedEnv,
  // Treat any non-development, non-test NODE_ENV (e.g. "staging", "prod") as production
  isProd: !cleanedEnv.isDev && !cleanedEnv.isTest,
  isDev: cleanedEnv.isDev,
  isTest: cleanedEnv.isTest,
  ...(isCustomProtocolsDisabled ? { ALLOWED_CUSTOM_PROTOCOLS: "" } : {}),
});

const PLACEHOLDER_SECRET_REGEX = /replace|change[-_ ]?me|your[-_ ]?secret|secret[-_ ]?here|example|placeholder|securekey/i;

if (
  env.isProd && (
    env.JWT_SECRET.length < 32 ||
    PLACEHOLDER_SECRET_REGEX.test(env.JWT_SECRET) ||
    new Set(env.JWT_SECRET).size < 10
  )
) {
  throw new Error(
    "JWT_SECRET must be a strong random string of at least 32 characters in production " +
    "(placeholder values are rejected). Generate one with: openssl rand -hex 32"
  );
}

module.exports = env;
