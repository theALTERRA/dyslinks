const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const bcrypt = require("bcryptjs");
const knexLib = require("knex");

const repoRoot = path.resolve(__dirname, "../..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dyslinks-v210-"));
const dbFile = path.join(tmpDir, "v210.sqlite");

process.env.DYSLINKS_DISABLE_DOTENV = "true";
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.DEFAULT_DOMAIN = "localhost:3000";
process.env.DB_CLIENT = "better-sqlite3";
process.env.DB_FILENAME = dbFile;
process.env.REDIS_ENABLED = "false";
process.env.ENABLE_RATE_LIMIT = "false";
process.env.DISALLOW_REGISTRATION = "true";
process.env.DISALLOW_ANONYMOUS_LINKS = "true";
process.env.DISALLOW_CUSTOM_DOMAINS = "false";
process.env.DISALLOW_LOGIN_FORM = "false";
process.env.REPORT_EMAIL = "";
process.env.MAIL_ENABLED = "false";
process.env.NODE_APP_INSTANCE = "1";

const knex = require("../knex");
const knexUtils = require("../utils/knex");
const query = require("../queries");
const queues = require("../queues");
const visitProcessor = require("../queues/visit");
const utils = require("../utils");
const { app } = require("../server");

let httpServer;
let serverPort;
let baseUrl;
let adminToken;
let adminApiKey;
let userAToken;
let userAApiKey;
let userAId;
let userBToken;
let userBApiKey;
let userBId;

function rawRequest(pathname, { method = "GET", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: serverPort,
        path: pathname,
        method,
        headers,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          resolve({ status: res.statusCode, headers: res.headers, body: data });
        });
      }
    );
    req.on("error", reject);
    if (body !== null && body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

async function jsonRequest(pathname, options = {}) {
  const headers = {
    Accept: "application/json",
    ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(`${baseUrl}${pathname}`, {
    redirect: options.redirect || "follow",
    method: options.method || "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

function buildCleanChildEnv(extraEnv = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (
      /^(DYSLINKS_|NODE_ENV|JWT_SECRET|DB_|REDIS_|MAIL_|OIDC_|TRUST_|PORT|DEFAULT_DOMAIN|LINK_|DISALLOW_|ENABLE_RATE_LIMIT|ALLOWED_CUSTOM_PROTOCOLS|ADMIN_BOOTSTRAP_SECRET|REPORT_EMAIL|CONTACT_EMAIL|NODE_APP_INSTANCE|DOTENV_)/.test(
        k
      )
    ) {
      continue;
    }
    clean[k] = v;
  }
  clean.DYSLINKS_DISABLE_DOTENV = "true";
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v === undefined) delete clean[k];
    else clean[k] = String(v);
  }
  return clean;
}

function runIsolatedNode(script, extraEnv = {}, extraArgs = []) {
  return new Promise((resolve, reject) => {
    const args = extraArgs.length > 0 ? ["-e", script, "--", ...extraArgs] : ["-e", script];
    const child = spawn(process.execPath, args, {
      cwd: repoRoot,
      env: buildCleanChildEnv(extraEnv),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("exit", (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

async function createAndAuthUser(email, password, role = "USER") {
  const createRes = await jsonRequest("/api/users/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { email, password, role, verified: true },
  });
  assert.equal(createRes.status, 201, `Failed creating ${email}: ${createRes.text}`);

  const loginRes = await jsonRequest("/api/auth/login", {
    method: "POST",
    body: { email, password },
  });
  assert.equal(loginRes.status, 200, `Failed login for ${email}: ${loginRes.text}`);
  const token = loginRes.json.token;

  const keyRes = await jsonRequest("/api/auth/apikey", {
    method: "POST",
    headers: { Cookie: `token=${token}`, Origin: baseUrl },
  });
  assert.equal(keyRes.status, 201, `Failed apikey for ${email}: ${keyRes.text}`);
  const apiKey = keyRes.json.apikey;

  const row = await knex("users").where({ email }).first();
  return { id: row.id, email, password, token, apiKey };
}

test.before(async () => {
  await knex.migrate.latest({
    directory: path.resolve(__dirname, "../migrations"),
  });

  await new Promise((resolve) => {
    httpServer = app.listen(0, "127.0.0.1", () => {
      const { port } = httpServer.address();
      serverPort = port;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });

  const adminRes = await jsonRequest("/api/auth/create-admin", {
    method: "POST",
    body: { email: "admin@example.com", password: "StrongPassword123!" },
  });
  assert.equal(adminRes.status, 201);
  adminToken = adminRes.json.token;

  const adminKeyRes = await jsonRequest("/api/auth/apikey", {
    method: "POST",
    headers: { Cookie: `token=${adminToken}`, Origin: baseUrl },
  });
  assert.equal(adminKeyRes.status, 201);
  adminApiKey = adminKeyRes.json.apikey;

  const userA = await createAndAuthUser("usera@example.com", "UserAPassword123!");
  userAToken = userA.token;
  userAApiKey = userA.apiKey;
  userAId = userA.id;

  const userB = await createAndAuthUser("userb@example.com", "UserBPassword123!");
  userBToken = userB.token;
  userBApiKey = userB.apiKey;
  userBId = userB.id;
});

test.after(async () => {
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  await knex.destroy();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("1. Express 5 DELETE /api/domains/admin/:id?links=false and ?links=0 detach links; slug collision returns 409", async () => {
  // ?links=false detaches links instead of deleting them
  const addA = await jsonRequest("/api/domains/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { address: "detach-false.example.org", shared: true },
  });
  assert.equal(addA.status, 200);
  const domA = await knex("domains").where({ address: "detach-false.example.org" }).first();

  const linkA = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://example.com/det-false", customurl: "det-false", domain: "detach-false.example.org" },
  });
  assert.equal(linkA.status, 201);

  const delA = await jsonRequest(`/api/domains/admin/${domA.id}?links=false`, {
    method: "DELETE",
    headers: { "x-api-key": adminApiKey },
  });
  assert.equal(delA.status, 200);
  assert.equal(await knex("domains").where({ id: domA.id }).first(), undefined);
  const linkARow = await knex("links").where({ uuid: linkA.json.id }).first();
  assert.ok(linkARow, "Expected link to remain after ?links=false");
  assert.equal(linkARow.domain_id, null);

  // ?links=0 detaches links instead of deleting them
  const addB = await jsonRequest("/api/domains/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { address: "detach-zero.example.org", shared: true },
  });
  assert.equal(addB.status, 200);
  const domB = await knex("domains").where({ address: "detach-zero.example.org" }).first();

  const linkB = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://example.com/det-zero", customurl: "det-zero", domain: "detach-zero.example.org" },
  });
  assert.equal(linkB.status, 201);

  const delB = await jsonRequest(`/api/domains/admin/${domB.id}?links=0`, {
    method: "DELETE",
    headers: { "x-api-key": adminApiKey },
  });
  assert.equal(delB.status, 200);
  const linkBRow = await knex("links").where({ uuid: linkB.json.id }).first();
  assert.ok(linkBRow, "Expected link to remain after ?links=0");
  assert.equal(linkBRow.domain_id, null);

  // Slug collision on detach returns 409 cleanly without deleting domain or links
  const addC = await jsonRequest("/api/domains/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { address: "detach-collide.example.org", shared: true },
  });
  assert.equal(addC.status, 200);
  const domC = await knex("domains").where({ address: "detach-collide.example.org" }).first();

  const defaultSlug = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://example.com/default-col", customurl: "collide-slug" },
  });
  assert.equal(defaultSlug.status, 201);

  const customSlug = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://example.com/custom-col", customurl: "collide-slug", domain: "detach-collide.example.org" },
  });
  assert.equal(customSlug.status, 201);

  const delC = await jsonRequest(`/api/domains/admin/${domC.id}?links=false`, {
    method: "DELETE",
    headers: { "x-api-key": adminApiKey },
  });
  assert.equal(delC.status, 409);
  assert.ok(await knex("domains").where({ id: domC.id }).first(), "Domain must remain when detach collides");
  const customSlugRow = await knex("links").where({ uuid: customSlug.json.id }).first();
  assert.equal(customSlugRow.domain_id, domC.id);
});

test("2. MySQL/PG SQL compilation, knexfile DB_SSL, v2.1.0 migration idempotency, and visits_user_id SQLite migration", async () => {
  // 2a. knex({ client: "mysql2" }) andWhereILike emits no COLLATE utf8_bin
  const mysqlKnex = knexLib({ client: "mysql2" });
  const pgKnex = knexLib({ client: "pg" });
  const sqliteKnex = knexLib({
    client: "better-sqlite3",
    connection: { filename: ":memory:" },
    useNullAsDefault: true,
  });

  try {
    const mysqlIlikeSql = mysqlKnex("links").where("id", 1).andWhereILike("address", "%foo%").toSQL().sql;
    assert.doesNotMatch(mysqlIlikeSql, /COLLATE\s+utf8_bin/i);

    // 2b. whereLikeEscaped emits ESCAPE '!' on sqlite, pg, and mysql2
    const sqliteLike = knexUtils.whereLikeEscaped(sqliteKnex("links"), "links.address", "100!%_test").toSQL();
    assert.ok(sqliteLike.sql.includes("LIKE ? ESCAPE '!'"), `Unexpected SQLite SQL: ${sqliteLike.sql}`);
    assert.equal(sqliteLike.bindings[0], "%100!!!%!_test%");

    const pgLike = knexUtils.whereLikeEscaped(pgKnex("links"), "links.address", "100!%_test").toSQL();
    assert.ok(pgLike.sql.includes("ILIKE ? ESCAPE '!'"), `Unexpected PG SQL: ${pgLike.sql}`);
    assert.equal(pgLike.bindings[0], "%100!!!%!_test%");

    const mysqlLike = knexUtils.whereLikeEscaped(mysqlKnex("links"), "links.address", "100!%_test").toSQL();
    assert.ok(mysqlLike.sql.includes("LIKE ? ESCAPE '!'"), `Unexpected MySQL SQL: ${mysqlLike.sql}`);
    assert.equal(mysqlLike.bindings[0], "%100!!!%!_test%");
  } finally {
    await Promise.all([mysqlKnex.destroy(), pgKnex.destroy(), sqliteKnex.destroy()]);
  }

  // 2c. knexfile with DB_CLIENT=mysql2 & DB_SSL=true produces ssl: {}
  const knexfileCheck = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const cfg = require("./knexfile");
    assert.equal(cfg.client, "mysql2");
    assert.deepEqual(cfg.connection.ssl, {});
    `,
    {
      NODE_ENV: "production",
      DB_CLIENT: "mysql2",
      DB_SSL: "true",
    }
  );
  assert.equal(knexfileCheck.code, 0, `knexfile check failed: ${knexfileCheck.stderr}`);

  // 2d. 20261206000000_v2_1_0_integrity_hardening.js runs up -> idempotent up -> down -> up cleanly on SQLite
  const migDbFile = path.join(tmpDir, "mig-v210.sqlite");
  const migKnex = knexLib({
    client: "better-sqlite3",
    connection: { filename: migDbFile },
    useNullAsDefault: true,
  });
  try {
    await migKnex.migrate.latest({
      directory: path.resolve(__dirname, "../migrations"),
    });
    const v210Mig = require("../migrations/20261206000000_v2_1_0_integrity_hardening");
    // Idempotent second up
    await v210Mig.up(migKnex);
    assert.equal(await migKnex.schema.hasColumn("visits", "hour_bucket"), true);
    // Down
    await v210Mig.down(migKnex);
    assert.equal(await migKnex.schema.hasColumn("visits", "hour_bucket"), false);
    // Up again
    await v210Mig.up(migKnex);
    assert.equal(await migKnex.schema.hasColumn("visits", "hour_bucket"), true);
  } finally {
    await migKnex.destroy();
  }

  // 2e. 20241223103044_visits_user_id.js works on SQLite with existing visit rows (legacy schema without user_id)
  const legacyDbFile = path.join(tmpDir, "legacy-visits.sqlite");
  const legacyKnex = knexLib({
    client: "better-sqlite3",
    connection: { filename: legacyDbFile },
    useNullAsDefault: true,
  });
  try {
    await legacyKnex.schema.createTable("users", (t) => {
      t.increments("id").primary();
      t.string("email").notNullable();
      t.string("password").notNullable();
    });
    await legacyKnex.schema.createTable("links", (t) => {
      t.increments("id").primary();
      t.string("address").notNullable();
      t.string("target").notNullable();
      t.integer("user_id").unsigned().references("id").inTable("users");
    });
    await legacyKnex.schema.createTable("visits", (t) => {
      t.increments("id").primary();
      t.integer("link_id").unsigned().references("id").inTable("links");
      t.integer("total").notNullable().defaultTo(0);
    });

    const [uid] = await legacyKnex("users").insert({ email: "legacy@example.com", password: "hash" });
    const [lid] = await legacyKnex("links").insert({ address: "leg1", target: "https://example.com", user_id: uid });
    const [vid] = await legacyKnex("visits").insert({ link_id: lid, total: 5 });

    const visitsUserIdMig = require("../migrations/20241223103044_visits_user_id");
    await visitsUserIdMig.up(legacyKnex);

    assert.equal(await legacyKnex.schema.hasColumn("visits", "user_id"), true);
    const updatedVisit = await legacyKnex("visits").where({ id: vid }).first();
    assert.equal(updatedVisit.user_id, uid);
  } finally {
    await legacyKnex.destroy();
  }
});

test("3. Deleting an admin user who banned a user, link, domain, and host succeeds and sets banned_by_id to NULL", async () => {
  const admin2 = await createAndAuthUser("admin2@example.com", "Admin2Password123!", "ADMIN");
  const victim = await createAndAuthUser("victim@example.com", "VictimPassword123!", "USER");

  const victimLink = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": victim.apiKey },
    body: { target: "https://example.com/victim-link", customurl: "viclink" },
  });
  assert.equal(victimLink.status, 201);

  const victimDomRes = await jsonRequest("/api/domains", {
    method: "POST",
    headers: { "x-api-key": victim.apiKey },
    body: { address: "victim-dom.example.org" },
  });
  assert.equal(victimDomRes.status, 200);
  const victimDomRow = await knex("domains").where({ address: "victim-dom.example.org" }).first();

  // admin2 bans the link, domain, user, and a host row
  assert.equal(
    (await jsonRequest(`/api/links/admin/ban/${victimLink.json.id}`, {
      method: "POST",
      headers: { "x-api-key": admin2.apiKey },
      body: {},
    })).status,
    200
  );
  assert.equal(
    (await jsonRequest(`/api/domains/admin/ban/${victimDomRow.id}`, {
      method: "POST",
      headers: { "x-api-key": admin2.apiKey },
      body: {},
    })).status,
    200
  );
  assert.equal(
    (await jsonRequest(`/api/users/admin/ban/${victim.id}`, {
      method: "POST",
      headers: { "x-api-key": admin2.apiKey },
      body: {},
    })).status,
    200
  );
  const bannedHostRow = await query.host.add({
    address: "198.51.100.77",
    banned: true,
    banned_by_id: admin2.id,
  });
  assert.equal(bannedHostRow.banned_by_id, admin2.id);

  // Primary admin deletes admin2 -> must succeed without FK constraint error
  const delAdmin2 = await jsonRequest(`/api/users/admin/${admin2.id}`, {
    method: "DELETE",
    headers: { "x-api-key": adminApiKey },
  });
  assert.equal(delAdmin2.status, 200);

  const [uRow, lRow, dRow, hRow] = await Promise.all([
    knex("users").where({ id: victim.id }).first(),
    knex("links").where({ uuid: victimLink.json.id }).first(),
    knex("domains").where({ id: victimDomRow.id }).first(),
    knex("hosts").where({ id: bannedHostRow.id }).first(),
  ]);
  assert.equal(uRow.banned_by_id, null);
  assert.equal(lRow.banned_by_id, null);
  assert.equal(dRow.banned_by_id, null);
  assert.equal(hRow.banned_by_id, null);
});

test("4. Concurrent POST /api/domains cannot hijack ownership or unban an existing domain", async () => {
  const attempts = await Promise.all([
    jsonRequest("/api/domains", {
      method: "POST",
      headers: { "x-api-key": userAApiKey },
      body: { address: "race-own.example.org" },
    }),
    jsonRequest("/api/domains", {
      method: "POST",
      headers: { "x-api-key": userBApiKey },
      body: { address: "race-own.example.org" },
    }),
  ]);

  const statuses = attempts.map((r) => r.status).sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 400]);

  const winnerUserId = attempts[0].status === 200 ? userAId : userBId;
  const rows = await knex("domains").where({ address: "race-own.example.org" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].user_id, winnerUserId);

  // Admin creates a banned domain; concurrent user attempts cannot claim or unban it
  const banDomAdd = await jsonRequest("/api/domains/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { address: "banned-no-unban.example.org", banned: true },
  });
  assert.equal(banDomAdd.status, 200);

  const hijackAttempts = await Promise.all([
    jsonRequest("/api/domains", {
      method: "POST",
      headers: { "x-api-key": userAApiKey },
      body: { address: "banned-no-unban.example.org" },
    }),
    jsonRequest("/api/domains", {
      method: "POST",
      headers: { "x-api-key": userBApiKey },
      body: { address: "banned-no-unban.example.org" },
    }),
  ]);
  assert.deepEqual(hijackAttempts.map((r) => r.status), [400, 400]);

  const bannedRow = await knex("domains").where({ address: "banned-no-unban.example.org" }).first();
  assert.equal(Boolean(bannedRow.banned), true);
  assert.equal(bannedRow.user_id, null);
});

test("5. Bulk delete with all:true escapes LIKE wildcards (% and _) and only deletes literal matches", async () => {
  const wildcardUser = await createAndAuthUser("wildcard@example.com", "WildcardPass123!");

  const makeLink = async (customurl, description) => {
    const res = await jsonRequest("/api/links", {
      method: "POST",
      headers: { "x-api-key": wildcardUser.apiKey },
      body: { target: `https://example.com/${customurl}`, customurl, description },
    });
    assert.equal(res.status, 201);
    return res.json;
  };

  const pctLiteral = await makeLink("wc-pct-1", "Promo 100% off");
  const pctOther = await makeLink("wc-pct-2", "Promo 1000 off");
  const underLiteral = await makeLink("wc-und-1", "token_abc");
  const underOther = await makeLink("wc-und-2", "tokenXabc");

  const delPct = await jsonRequest("/api/links/bulk-delete", {
    method: "POST",
    headers: { "x-api-key": wildcardUser.apiKey },
    body: { all: true, search: "100%" },
  });
  assert.equal(delPct.status, 200);
  assert.equal(delPct.json.count, 1);
  assert.equal(await knex("links").where({ uuid: pctLiteral.id }).first(), undefined);
  assert.ok(await knex("links").where({ uuid: pctOther.id }).first());

  const delUnder = await jsonRequest("/api/links/bulk-delete", {
    method: "POST",
    headers: { "x-api-key": wildcardUser.apiKey },
    body: { all: true, search: "token_abc" },
  });
  assert.equal(delUnder.status, 200);
  assert.equal(delUnder.json.count, 1);
  assert.equal(await knex("links").where({ uuid: underLiteral.id }).first(), undefined);
  assert.ok(await knex("links").where({ uuid: underOther.id }).first());
  assert.ok(await knex("links").where({ uuid: pctOther.id }).first());
});

test("6. Link ban evasion blocked: non-admin owner cannot PATCH, DELETE, or bulk-delete their banned link", async () => {
  const created = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { target: "https://example.com/evade-orig", customurl: "evade-slug" },
  });
  assert.equal(created.status, 201);

  const banRes = await jsonRequest(`/api/links/admin/ban/${created.json.id}`, {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: {},
  });
  assert.equal(banRes.status, 200);

  const patchRes = await jsonRequest(`/api/links/${created.json.id}`, {
    method: "PATCH",
    headers: { "x-api-key": userAApiKey },
    body: { target: "https://example.com/evade-clean" },
  });
  assert.equal(patchRes.status, 403);

  const delRes = await jsonRequest(`/api/links/${created.json.id}`, {
    method: "DELETE",
    headers: { "x-api-key": userAApiKey },
  });
  assert.equal(delRes.status, 404);

  const bulkIdsRes = await jsonRequest("/api/links/bulk-delete", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { ids: [created.json.id] },
  });
  assert.equal(bulkIdsRes.status, 404);

  const bulkAllRes = await jsonRequest("/api/links/bulk-delete", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { all: true, search: "evade-slug" },
  });
  assert.equal(bulkAllRes.status, 404);

  const row = await knex("links").where({ uuid: created.json.id }).first();
  assert.ok(row);
  assert.equal(Boolean(row.banned), true);
  assert.equal(row.target, "https://example.com/evade-orig");
});

test("7. Trailing-dot FQDNs are rejected by banned-domain and DEFAULT_DOMAIN checks", async () => {
  const addBanned = await jsonRequest("/api/domains/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { address: "banned-test.example", banned: true },
  });
  assert.equal(addBanned.status, 200);

  const bannedTargetRes = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://banned-test.example./path" },
  });
  assert.equal(bannedTargetRes.status, 400);
  assert.match(bannedTargetRes.json.error, /Domain is banned/i);

  const selfLocalRes = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://localhost.:3000/slug" },
  });
  assert.equal(selfLocalRes.status, 400);

  // Also verify trailing-dot DEFAULT_DOMAIN check on a public non-loopback DEFAULT_DOMAIN (with and without :port)
  const publicSelfCheck = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const utils = require("./server/utils");
    const env = require("./server/env");
    const validators = require("./server/handlers/validators.handler");
    const helpers = require("./server/handlers/helpers.handler");

    (async () => {
      assert.equal(
        utils.normalizeHostname(URL.parse("https://links.example.com.:8080/slug")?.host),
        utils.normalizeHostname(env.DEFAULT_DOMAIN)
      );
      const req = { body: { target: "https://links.example.com.:8080/slug" }, user: { id: 1, admin: false }, headers: {}, isHTML: false };
      const res = { locals: {} };
      for (const mw of validators.createLink) {
        await new Promise((resolve, reject) => mw(req, res, (err) => err ? reject(err) : resolve()));
      }
      assert.throws(() => helpers.verify(req, res, () => {}), /links\\.example\\.com:8080 URLs are not allowed/i);
    })();
    `,
    {
      NODE_ENV: "production",
      JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      DEFAULT_DOMAIN: "links.example.com:8080",
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: path.join(tmpDir, "fqdn-check.sqlite"),
      REDIS_ENABLED: "false",
    }
  );
  assert.equal(publicSelfCheck.code, 0, `public DEFAULT_DOMAIN trailing-dot check failed: ${publicSelfCheck.stderr}`);
});

test("8. Custom domain & banned domain redirects: uppercase /Login, :443/trailing-dot Host, banned link on homepage domain, and add-domain slug", async () => {
  assert.equal(
    (await jsonRequest("/api/domains/admin", {
      method: "POST",
      headers: { "x-api-key": adminApiKey },
      body: { address: "hp.example.org", homepage: "https://example.com/custom-home", shared: true },
    })).status,
    200
  );
  assert.equal(
    (await jsonRequest("/api/domains/admin", {
      method: "POST",
      headers: { "x-api-key": adminApiKey },
      body: { address: "ban-dom.example.org", banned: true },
    })).status,
    200
  );

  // Uppercase /Login intercepted on homepage custom domain and banned custom domain
  const loginHp = await rawRequest("/Login", { headers: { Host: "hp.example.org" } });
  assert.equal(loginHp.status, 302);
  assert.equal(loginHp.headers.location, "https://example.com/custom-home");

  const loginBan = await rawRequest("/Login", { headers: { Host: "ban-dom.example.org" } });
  assert.equal(loginBan.status, 302);
  assert.equal(loginBan.headers.location, "/banned");

  // Host with :443 and/or trailing dot resolves custom domain links cleanly
  const cdLink = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://example.com/cd-dest", customurl: "cdslug", domain: "hp.example.org" },
  });
  assert.equal(cdLink.status, 201);

  for (const hostHeader of ["hp.example.org:443", "hp.example.org.", "hp.example.org.:443"]) {
    const res = await rawRequest("/cdslug", { headers: { Host: hostHeader } });
    assert.equal(res.status, 302, `Expected 302 for Host ${hostHeader}, got ${res.status}`);
    assert.equal(res.headers.location, "https://example.com/cd-dest");
  }

  // Banned short link on custom domain with homepage redirects to /banned (not homepage)
  const bannedCdLink = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://example.com/banned-cd", customurl: "banned-cd", domain: "hp.example.org" },
  });
  assert.equal(bannedCdLink.status, 201);
  assert.equal(
    (await jsonRequest(`/api/links/admin/ban/${bannedCdLink.json.id}`, {
      method: "POST",
      headers: { "x-api-key": adminApiKey },
      body: {},
    })).status,
    200
  );

  const bannedCdRedirect = await rawRequest("/banned-cd", { headers: { Host: "hp.example.org" } });
  assert.equal(bannedCdRedirect.status, 302);
  assert.equal(bannedCdRedirect.headers.location, "/banned");

  // "add-domain" is rejected as a custom slug
  const preservedRes = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://example.com/ok", customurl: "add-domain" },
  });
  assert.equal(preservedRes.status, 400);
});

test("9. TRUST_PROXY=1 configures Express trust proxy as numeric 1", async () => {
  const trustDb = path.join(tmpDir, "trust-proxy.sqlite");
  const result = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const knex = require("./server/knex");
    const { app } = require("./server/server");
    (async () => {
      try {
        assert.strictEqual(app.get("trust proxy"), 1);
      } finally {
        await knex.destroy();
      }
    })();
    `,
    {
      NODE_ENV: "production",
      JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      DEFAULT_DOMAIN: "localhost:3000",
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: trustDb,
      REDIS_ENABLED: "false",
      TRUST_PROXY: "1",
      NODE_APP_INSTANCE: "1",
    }
  );
  assert.equal(result.code, 0, `TRUST_PROXY=1 check failed: ${result.stderr}`);
});

test("10. Express 5 bodyless requests without Content-Type never crash with 500", async () => {
  const dispUser = await createAndAuthUser("bodyless@example.com", "BodylessPass123!");
  const dispDomRes = await jsonRequest("/api/domains/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { address: "bodyless-dom.example.org" },
  });
  assert.equal(dispDomRes.status, 200);
  const dispDom = await knex("domains").where({ address: "bodyless-dom.example.org" }).first();

  const dispLink = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://example.com/bodyless-ban", customurl: "bodyless-ban" },
  });
  assert.equal(dispLink.status, 201);

  const activeLink = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://example.com/bodyless-patch", customurl: "bodyless-patch" },
  });
  assert.equal(activeLink.status, 201);

  const banUserRes = await rawRequest(`/api/users/admin/ban/${dispUser.id}`, {
    method: "POST",
    headers: { Accept: "application/json", "x-api-key": adminApiKey },
  });
  assert.equal(banUserRes.status, 200);

  const banDomRes = await rawRequest(`/api/domains/admin/ban/${dispDom.id}`, {
    method: "POST",
    headers: { Accept: "application/json", "x-api-key": adminApiKey },
  });
  assert.equal(banDomRes.status, 200);

  const banLinkRes = await rawRequest(`/api/links/admin/ban/${dispLink.json.id}`, {
    method: "POST",
    headers: { Accept: "application/json", "x-api-key": adminApiKey },
  });
  assert.equal(banLinkRes.status, 200);

  const patchLinkRes = await rawRequest(`/api/links/${activeLink.json.id}`, {
    method: "PATCH",
    headers: { Accept: "application/json", "x-api-key": adminApiKey },
  });
  assert.equal(patchLinkRes.status, 400);
});

test("11. Validator hardening: non-string inputs, extreme expire_in, reuse edge cases, admin createUser role/allowlist, and .isInt IDs", async () => {
  // Non-string arrays/objects return 400, never 500
  assert.equal(
    (await jsonRequest("/api/auth/login", {
      method: "POST",
      body: { email: ["a@example.com"], password: { raw: "12345678" } },
    })).status,
    400
  );
  assert.equal(
    (await jsonRequest("/api/links", {
      method: "POST",
      headers: { "x-api-key": adminApiKey },
      body: { target: ["https://example.com"], customurl: { a: 1 }, description: 123, expire_in: [] },
    })).status,
    400
  );
  assert.equal(
    (await jsonRequest("/api/domains", {
      method: "POST",
      headers: { "x-api-key": adminApiKey },
      body: { address: ["bad.example.org"], homepage: 123 },
    })).status,
    400
  );
  assert.equal(
    (await jsonRequest("/api/auth/new-password", {
      method: "POST",
      body: { reset_password_token: [], new_password: 123, repeat_password: {} },
    })).status,
    400
  );

  // expire_in: "999999999y" returns 400
  const hugeExpire = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://example.com/huge-expire", expire_in: "999999999y" },
  });
  assert.equal(hugeExpire.status, 400);

  // reuse: "false" creates a new link instead of reusing
  const firstReuse = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { target: "https://example.com/reuse-false-check" },
  });
  assert.equal(firstReuse.status, 201);

  const secondReuse = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { target: "https://example.com/reuse-false-check", reuse: "false" },
  });
  assert.equal(secondReuse.status, 201);
  assert.notEqual(secondReuse.json.id, firstReuse.json.id);

  // reuse: true skips banned links
  const bannedOrig = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { target: "https://example.com/reuse-skip-banned" },
  });
  assert.equal(bannedOrig.status, 201);
  assert.equal(
    (await jsonRequest(`/api/links/admin/ban/${bannedOrig.json.id}`, {
      method: "POST",
      headers: { "x-api-key": adminApiKey },
      body: {},
    })).status,
    200
  );
  const reuseAfterBan = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { target: "https://example.com/reuse-skip-banned", reuse: true },
  });
  assert.equal(reuseAfterBan.status, 201);
  assert.notEqual(reuseAfterBan.json.id, bannedOrig.json.id);

  // reuse: true skips expired links
  const expiredOrig = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { target: "https://example.com/reuse-skip-expired", expire_in: "5m" },
  });
  assert.equal(expiredOrig.status, 201);
  await knex("links").where({ uuid: expiredOrig.json.id }).update({ expire_in: "2020-01-01 00:00:00" });

  const reuseAfterExpire = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { target: "https://example.com/reuse-skip-expired", reuse: true },
  });
  assert.equal(reuseAfterExpire.status, 201);
  assert.notEqual(reuseAfterExpire.json.id, expiredOrig.json.id);

  // role: "" defaults to USER and ignores unallowlisted oidc_sub / oidc_issuer
  const blankRoleRes = await jsonRequest("/api/users/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: {
      email: "blankrole@example.com",
      password: "ValidPassword123!",
      role: "",
      verified: true,
      oidc_sub: "injected-sub",
      oidc_issuer: "https://evil.idp",
    },
  });
  assert.equal(blankRoleRes.status, 201);
  const blankRoleRow = await knex("users").where({ email: "blankrole@example.com" }).first();
  assert.equal(blankRoleRow.role, "USER");
  assert.equal(blankRoleRow.oidc_sub, null);
  assert.equal(blankRoleRow.oidc_issuer, null);

  // .isInt rejects 1.5 and -1 IDs
  for (const [method, endpoint] of [
    ["DELETE", "/api/users/admin/1.5"],
    ["DELETE", "/api/users/admin/-1"],
    ["POST", "/api/users/admin/ban/1.5"],
    ["POST", "/api/users/admin/ban/-1"],
    ["DELETE", "/api/domains/admin/1.5"],
    ["DELETE", "/api/domains/admin/-1"],
    ["POST", "/api/domains/admin/ban/1.5"],
    ["POST", "/api/domains/admin/share/-1"],
  ]) {
    const res = await jsonRequest(endpoint, {
      method,
      headers: { "x-api-key": adminApiKey },
    });
    assert.equal(res.status, 400, `Expected 400 for ${method} ${endpoint}, got ${res.status}`);
  }
});

test("12. POST /api/links/report returns 400 when REPORT_EMAIL is empty and accepts registered custom domains when configured", async () => {
  // When REPORT_EMAIL is empty (even if MAIL_ENABLED=true)
  const emptyReportCheck = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const path = require("node:path");
    const knex = require("./server/knex");
    const { app } = require("./server/server");
    (async () => {
      let server;
      try {
        await knex.migrate.latest({ directory: path.resolve("server/migrations") });
        await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
        const { port } = server.address();
        const res = await fetch(\`http://127.0.0.1:\${port}/api/links/report\`, {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify({ link: "http://localhost:3000/abc" }),
        });
        assert.equal(res.status, 400);
      } finally {
        if (server) await new Promise((r) => server.close(r));
        await knex.destroy();
      }
    })();
    `,
    {
      NODE_ENV: "production",
      JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      DEFAULT_DOMAIN: "localhost:3000",
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: path.join(tmpDir, "report-empty.sqlite"),
      REDIS_ENABLED: "false",
      ENABLE_RATE_LIMIT: "false",
      MAIL_ENABLED: "true",
      REPORT_EMAIL: "",
      NODE_APP_INSTANCE: "1",
    }
  );
  assert.equal(emptyReportCheck.code, 0, `Empty REPORT_EMAIL check failed: ${emptyReportCheck.stderr}`);

  // When MAIL_ENABLED=true and REPORT_EMAIL is configured, accepts registered custom domain and rejects unregistered
  const configuredReportCheck = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const path = require("node:path");
    const knex = require("./server/knex");
    const mail = require("./server/mail");
    const sent = [];
    mail.sendReportEmail = async (link) => { sent.push(link); };
    const { app } = require("./server/server");
    (async () => {
      let server;
      try {
        await knex.migrate.latest({ directory: path.resolve("server/migrations") });
        await knex("domains").insert({ address: "custom-rep.example.org", shared: true, banned: false });
        await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
        const { port } = server.address();

        const okRes = await fetch(\`http://127.0.0.1:\${port}/api/links/report\`, {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify({ link: "https://custom-rep.example.org/phish" }),
        });
        assert.equal(okRes.status, 200);
        assert.deepEqual(sent, ["https://custom-rep.example.org/phish"]);

        const badRes = await fetch(\`http://127.0.0.1:\${port}/api/links/report\`, {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify({ link: "https://unregistered.example.org/phish" }),
        });
        assert.equal(badRes.status, 400);
      } finally {
        if (server) await new Promise((r) => server.close(r));
        await knex.destroy();
      }
    })();
    `,
    {
      NODE_ENV: "production",
      JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      DEFAULT_DOMAIN: "localhost:3000",
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: path.join(tmpDir, "report-configured.sqlite"),
      REDIS_ENABLED: "false",
      ENABLE_RATE_LIMIT: "false",
      MAIL_ENABLED: "true",
      REPORT_EMAIL: "abuse@example.com",
      NODE_APP_INSTANCE: "1",
    }
  );
  assert.equal(configuredReportCheck.code, 0, `Configured REPORT_EMAIL check failed: ${configuredReportCheck.stderr}`);
});

test("13. Invalid edit UUIDs do not crash; /a+bc returns 404 (not abc); /abc+ returns link info", async () => {
  const editUserRes = await rawRequest("/link/edit/not-a-uuid", {
    headers: { Host: "localhost:3000", Accept: "text/html", Cookie: `token=${adminToken}` },
  });
  assert.equal(editUserRes.status, 200);

  const editAdminRes = await rawRequest("/admin/link/edit/not-a-uuid", {
    headers: { Host: "localhost:3000", Accept: "text/html", Cookie: `token=${adminToken}` },
  });
  assert.equal(editAdminRes.status, 200);

  const created = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://example.com/abc-dest", customurl: "abc" },
  });
  assert.equal(created.status, 201);

  // /a+bc must NOT redirect to abc's target; redirects to /404 -> 404
  const plusMidRes = await rawRequest("/a+bc", { headers: { Host: "localhost:3000" } });
  assert.equal(plusMidRes.status, 302);
  assert.equal(plusMidRes.headers.location, "/404");

  const plusMidFollow = await fetch(`${baseUrl}/a+bc`, { headers: { Accept: "text/html" } });
  assert.equal(plusMidFollow.status, 404);

  // /abc+ returns link info for both JSON and HTML
  const infoJson = await rawRequest("/abc+", { headers: { Host: "localhost:3000", Accept: "application/json" } });
  assert.equal(infoJson.status, 200);
  assert.deepEqual(JSON.parse(infoJson.body), { target: "https://example.com/abc-dest" });

  const infoHtml = await rawRequest("/abc+", { headers: { Host: "localhost:3000", Accept: "text/html" } });
  assert.equal(infoHtml.status, 200);
  assert.match(infoHtml.body, /https:\/\/example\.com\/abc-dest/);
});

test("14. generateId skips preservedURLs; addProtocol preserves RFC 3986 schemes; ALLOWED_CUSTOM_PROTOCOLS=''; unreadable _FILE throws; --development uses devDefault", async () => {
  // 14a. utils.addProtocol preserves custom RFC 3986 scheme
  assert.equal(utils.addProtocol("my-app://open"), "my-app://open");
  assert.equal(utils.addProtocol("example.com/path"), "http://example.com/path");

  // 14b. utils.generateId skips preservedURLs
  const genIdCheck = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const nanoidPath = require.resolve("nanoid");
    const seq = ["login", "add-domain", "safe99"];
    let idx = 0;
    require.cache[nanoidPath] = {
      id: nanoidPath,
      filename: nanoidPath,
      loaded: true,
      exports: { customAlphabet: () => () => seq[idx++] },
    };
    const knex = require("./server/knex");
    const utils = require("./server/utils");
    (async () => {
      try {
        const lookedUp = [];
        const fakeQuery = { link: { find: async ({ address }) => { lookedUp.push(address); return null; } } };
        const id = await utils.generateId(fakeQuery, null);
        assert.equal(id, "safe99");
        assert.deepEqual(lookedUp, ["safe99"]);
      } finally {
        await knex.destroy();
      }
    })();
    `,
    {
      NODE_ENV: "production",
      JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: path.join(tmpDir, "genid.sqlite"),
      REDIS_ENABLED: "false",
    }
  );
  assert.equal(genIdCheck.code, 0, `generateId check failed: ${genIdCheck.stderr}`);

  // 14c. ALLOWED_CUSTOM_PROTOCOLS="" disables custom protocols
  const disabledProtoCheck = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const env = require("./server/env");
    const knex = require("./server/knex");
    const utils = require("./server/utils");
    (async () => {
      try {
        assert.equal(env.ALLOWED_CUSTOM_PROTOCOLS, "");
        assert.equal(utils.isSafeUrl("mailto:user@example.com", { allowCustomProtocols: true }), false);
        assert.equal(utils.isSafeUrl("tel:+1234567890", { allowCustomProtocols: true }), false);
        assert.equal(utils.isSafeUrl("https://example.com", { allowCustomProtocols: true }), true);
      } finally {
        await knex.destroy();
      }
    })();
    `,
    {
      NODE_ENV: "production",
      JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: path.join(tmpDir, "noproto.sqlite"),
      REDIS_ENABLED: "false",
      ALLOWED_CUSTOM_PROTOCOLS: "",
    }
  );
  assert.equal(disabledProtoCheck.code, 0, `ALLOWED_CUSTOM_PROTOCOLS='' check failed: ${disabledProtoCheck.stderr}`);

  // 14d. Unreadable <VAR>_FILE throws at startup
  const missingFile = path.join(tmpDir, "does-not-exist-secret.txt");
  const unreadableFileCheck = await runIsolatedNode(
    `require("./server/env");`,
    {
      NODE_ENV: "production",
      JWT_SECRET_FILE: missingFile,
    }
  );
  assert.notEqual(unreadableFileCheck.code, 0);
  assert.match(unreadableFileCheck.stderr, /Failed to read JWT_SECRET_FILE/);

  // 14e. --development flag sets env.isDev === true with devDefault JWT secret
  const devFlagCheck = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const env = require("./server/env");
    assert.equal(env.isDev, true);
    assert.equal(env.JWT_SECRET, "securekey");
    `,
    {},
    ["--development"]
  );
  assert.equal(devFlagCheck.code, 0, `--development flag check failed: ${devFlagCheck.stderr}`);
});

test("15. ADMIN_BOOTSTRAP_SECRET, DISALLOW_CUSTOM_DOMAINS=true, and shared protected-link rate limit (429)", async () => {
  const secDb = path.join(tmpDir, "bootstrap-rl.sqlite");
  const check = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const http = require("node:http");
    const path = require("node:path");
    const knex = require("./server/knex");
    const { app } = require("./server/server");

    (async () => {
      let server;
      try {
        await knex.migrate.latest({ directory: path.resolve("server/migrations") });
        await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
        const { port } = server.address();
        const base = \`http://127.0.0.1:\${port}\`;

        const req = async (p, opts = {}) => {
          const res = await fetch(base + p, {
            method: opts.method || "GET",
            redirect: "manual",
            headers: {
              Accept: "application/json",
              ...(opts.body ? { "Content-Type": "application/json" } : {}),
              ...(opts.headers || {}),
            },
            body: opts.body ? JSON.stringify(opts.body) : undefined,
          });
          const text = await res.text();
          let json = null;
          try { json = JSON.parse(text); } catch {}
          return { status: res.status, json, text };
        };

        // Missing bootstrap secret -> 403
        assert.equal(
          (await req("/api/auth/create-admin", {
            method: "POST",
            body: { email: "admin@example.com", password: "StrongPassword123!" },
          })).status,
          403
        );

        // Wrong bootstrap secret -> 403
        assert.equal(
          (await req("/api/auth/create-admin", {
            method: "POST",
            body: { email: "admin@example.com", password: "StrongPassword123!", bootstrap_secret: "wrong-secret" },
          })).status,
          403
        );

        // Matching bootstrap secret -> 201
        const adminRes = await req("/api/auth/create-admin", {
          method: "POST",
          body: { email: "admin@example.com", password: "StrongPassword123!", bootstrap_secret: "bootstrap-secret-xyz" },
        });
        assert.equal(adminRes.status, 201);
        const adminToken = adminRes.json.token;

        const adminKeyRes = await req("/api/auth/apikey", {
          method: "POST",
          headers: { Cookie: \`token=\${adminToken}\`, Origin: base },
        });
        assert.equal(adminKeyRes.status, 201);
        const adminKey = adminKeyRes.json.apikey;

        // Create regular user
        assert.equal(
          (await req("/api/users/admin", {
            method: "POST",
            headers: { "x-api-key": adminKey },
            body: { email: "reg@example.com", password: "RegPassword123!", verified: true },
          })).status,
          201
        );
        const regLogin = await req("/api/auth/login", {
          method: "POST",
          body: { email: "reg@example.com", password: "RegPassword123!" },
        });
        assert.equal(regLogin.status, 200);
        const regKeyRes = await req("/api/auth/apikey", {
          method: "POST",
          headers: { Cookie: \`token=\${regLogin.json.token}\`, Origin: base },
        });
        const regKey = regKeyRes.json.apikey;

        // DISALLOW_CUSTOM_DOMAINS=true blocks regular user with 403, allows admin
        assert.equal(
          (await req("/api/domains", {
            method: "POST",
            headers: { "x-api-key": regKey },
            body: { address: "reg-blocked.example.org" },
          })).status,
          403
        );
        assert.equal(
          (await req("/api/domains", {
            method: "POST",
            headers: { "x-api-key": adminKey },
            body: { address: "admin-ok.example.org" },
          })).status,
          200
        );

        // Protected-link rate limiter (limit 10) shared across POST /:id/protected and Basic Auth GET /:id
        const protLink = await req("/api/links", {
          method: "POST",
          headers: { "x-api-key": adminKey },
          body: { target: "https://example.com/prot", customurl: "prot-rl", password: "right-password" },
        });
        assert.equal(protLink.status, 201);

        // 5 attempts via POST /api/links/:id/protected
        for (let i = 0; i < 5; i++) {
          const r = await req(\`/api/links/\${protLink.json.id}/protected\`, {
            method: "POST",
            body: { password: "wrong-password" },
          });
          assert.equal(r.status, 401);
        }

        // 5 attempts via Basic Auth GET /prot-rl
        const badBasic = "Basic " + Buffer.from("u:wrong-password").toString("base64");
        for (let i = 0; i < 5; i++) {
          const r = await new Promise((resolve, reject) => {
            const rq = http.request(
              {
                hostname: "127.0.0.1",
                port,
                path: "/prot-rl",
                method: "GET",
                headers: { Host: "localhost:3000", Authorization: badBasic, Accept: "application/json" },
              },
              (res) => {
                let b = "";
                res.on("data", (c) => (b += c));
                res.on("end", () => resolve({ status: res.statusCode, body: b }));
              }
            );
            rq.on("error", reject);
            rq.end();
          });
          assert.equal(r.status, 200);
        }

        // 11th attempt on POST /:id/protected hits shared budget -> 429
        const eleventhPost = await req(\`/api/links/\${protLink.json.id}/protected\`, {
          method: "POST",
          body: { password: "right-password" },
        });
        assert.equal(eleventhPost.status, 429);

        // Basic Auth GET /prot-rl also sees 429 from the shared budget
        const twelfthBasic = await new Promise((resolve, reject) => {
          const rq = http.request(
            {
              hostname: "127.0.0.1",
              port,
              path: "/prot-rl",
              method: "GET",
              headers: { Host: "localhost:3000", Authorization: badBasic, Accept: "application/json" },
            },
            (res) => {
              let b = "";
              res.on("data", (c) => (b += c));
              res.on("end", () => resolve({ status: res.statusCode, body: b }));
            }
          );
          rq.on("error", reject);
          rq.end();
        });
        assert.equal(twelfthBasic.status, 429);
      } finally {
        if (server) await new Promise((r) => server.close(r));
        await knex.destroy();
      }
    })();
    `,
    {
      NODE_ENV: "production",
      JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      DEFAULT_DOMAIN: "localhost:3000",
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: secDb,
      REDIS_ENABLED: "false",
      ENABLE_RATE_LIMIT: "true",
      ADMIN_BOOTSTRAP_SECRET: "bootstrap-secret-xyz",
      DISALLOW_CUSTOM_DOMAINS: "true",
      DISALLOW_LOGIN_FORM: "false",
      NODE_APP_INSTANCE: "1",
    }
  );
  assert.equal(check.code, 0, `Bootstrap/custom-domain/rate-limit check failed: ${check.stderr}`);
});

test("16. queues/visit.js atomically increments visit_count and hourly visits row; links.redirect omits raw ip, password, and target", async () => {
  const created = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://example.com/visit-atomic", customurl: "visit-atomic" },
  });
  assert.equal(created.status, 201);
  const linkRow = await knex("links").where({ uuid: created.json.id }).first();
  assert.equal(linkRow.visit_count, 0);

  // Run visit processor twice directly
  for (let i = 0; i < 2; i++) {
    await visitProcessor({
      data: {
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
        country: "US",
        referrer: "https://news.example.org/story",
        link: { id: linkRow.id, user_id: linkRow.user_id },
      },
    });
  }

  const updatedLink = await knex("links").where({ id: linkRow.id }).first();
  assert.equal(updatedLink.visit_count, 2);
  const visitRows = await knex("visits").where({ link_id: linkRow.id });
  assert.equal(visitRows.length, 1);
  assert.equal(visitRows[0].total, 2);
  assert.match(String(visitRows[0].hour_bucket), /^\d{4}-\d{2}-\d{2} \d{2}:00:00$/);

  // Spy on queues.visit.add during redirect (both normal and Basic Auth protected link)
  const prot = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: {
      target: "https://example.com/secret-visit-target",
      customurl: "visit-secret",
      password: "secret-password",
    },
  });
  assert.equal(prot.status, 201);

  const captured = [];
  const origAdd = queues.visit.add;
  queues.visit.add = (payload) => {
    captured.push(payload);
    return Promise.resolve();
  };

  try {
    const r1 = await rawRequest("/visit-atomic", {
      headers: {
        Host: "localhost:3000",
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
        Referer: "https://ref.example.org/page",
      },
    });
    assert.equal(r1.status, 302);

    const basicAuth = "Basic " + Buffer.from("user:secret-password").toString("base64");
    const r2 = await rawRequest("/visit-secret", {
      headers: {
        Host: "localhost:3000",
        Authorization: basicAuth,
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
      },
    });
    assert.equal(r2.status, 302);
  } finally {
    queues.visit.add = origAdd;
  }

  assert.equal(captured.length, 2);
  for (const payload of captured) {
    assert.equal("ip" in payload, false, "Queued visit payload must not contain raw ip");
    assert.equal("headers" in payload, false, "Queued visit payload must not contain raw headers");
    assert.equal("password" in payload.link, false, "Queued visit link must not contain password");
    assert.equal("target" in payload.link, false, "Queued visit link must not contain target");
    assert.deepEqual(Object.keys(payload.link).sort(), ["id", "user_id"]);
  }
});

test("17. Auth hardening: verify rejects banned users, /logout never loops for banned users, Sec-Fetch-Site, apikey auth/error state, change-password cookie refresh, new-password JSON & apikey revocation", async () => {
  // 17a. auth.verify rejects banned users
  const verifyToken = crypto.randomUUID();
  const bannedUnverifiedHash = bcrypt.hashSync("BannedPass123!", 10);
  await knex("users").insert({
    email: "banned-verify@example.com",
    password: bannedUnverifiedHash,
    role: "USER",
    verified: false,
    banned: true,
    verification_token: verifyToken,
    verification_expires: "2099-01-01 00:00:00",
  });

  const verifyRes = await rawRequest(`/verify/${verifyToken}`, {
    headers: { Host: "localhost:3000", Accept: "text/html" },
  });
  assert.equal(verifyRes.status, 200);
  const verifyCookies = verifyRes.headers["set-cookie"] || [];
  assert.equal(verifyCookies.some((c) => /^token=[^;]/.test(c)), false, "Banned user must not get session cookie");

  const confirmVerifyRes = await jsonRequest("/api/auth/verify", {
    method: "POST",
    body: { verification_token: verifyToken },
  });
  assert.equal(confirmVerifyRes.status, 400);
  assert.equal(confirmVerifyRes.headers.getSetCookie().some((c) => /^token=[^;]/.test(c)), false);
  const bannedVerifyRow = await knex("users").where({ email: "banned-verify@example.com" }).first();
  assert.equal(Boolean(bannedVerifyRow.verified), false);
  assert.equal(bannedVerifyRow.verification_token, verifyToken);

  // 17b. GET /logout never redirect-loops for banned users (even if JWT still matches token_version)
  const loopUser = await createAndAuthUser("banned-logout@example.com", "LogoutPass123!");
  await knex("users").where({ id: loopUser.id }).update({ banned: true });

  const settingsRes = await rawRequest("/settings", {
    headers: { Host: "localhost:3000", Accept: "text/html", Cookie: `token=${loopUser.token}` },
  });
  assert.equal(settingsRes.status, 302);
  assert.equal(settingsRes.headers.location, "/logout");

  const logoutRes = await rawRequest("/logout", {
    headers: { Host: "localhost:3000", Accept: "text/html", Cookie: `token=${loopUser.token}` },
  });
  assert.equal(logoutRes.status, 302);
  assert.equal(logoutRes.headers.location, "/login");
  const logoutCookies = logoutRes.headers["set-cookie"] || [];
  assert.ok(logoutCookies.some((c) => c.startsWith("token=;")), "Expected /logout to clear banned user's token cookie");

  // 17c. POST /api/auth/login rejects Sec-Fetch-Site: cross-site (403)
  const crossSiteLogin = await jsonRequest("/api/auth/login", {
    method: "POST",
    headers: { "Sec-Fetch-Site": "cross-site" },
    body: { email: "usera@example.com", password: "UserAPassword123!" },
  });
  assert.equal(crossSiteLogin.status, 403);

  // 17d. POST /api/auth/apikey rejects cookie-auth when x-api-key is present (401)
  const mixedAuthKey = await jsonRequest("/api/auth/apikey", {
    method: "POST",
    headers: {
      Cookie: `token=${adminToken}`,
      Origin: baseUrl,
      "x-api-key": adminApiKey,
    },
  });
  assert.equal(mixedAuthKey.status, 401);

  // 17d (part 2). POST /api/auth/apikey retains user.apikey state on HTML error
  const origUserUpdate = query.user.update;
  query.user.update = async () => null;
  let htmlErrorBody = "";
  try {
    const htmlErrRes = await fetch(`${baseUrl}/api/auth/apikey`, {
      method: "POST",
      headers: {
        Accept: "text/html",
        "hx-request": "true",
        Cookie: `token=${adminToken}`,
        Origin: baseUrl,
      },
    });
    htmlErrorBody = await htmlErrRes.text();
  } finally {
    query.user.update = origUserUpdate;
  }
  assert.match(htmlErrorBody, /An API key is active\./);
  assert.match(htmlErrorBody, /Regenerate key/);
  assert.match(htmlErrorBody, /role="alert"/);

  // 17e. POST /api/auth/change-password sets refreshed cookie
  const pwUser = await createAndAuthUser("changepw@example.com", "OldPassword123!");
  const changePwRes = await fetch(`${baseUrl}/api/auth/change-password`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Cookie: `token=${pwUser.token}`,
      Origin: baseUrl,
    },
    body: JSON.stringify({
      currentpassword: "OldPassword123!",
      newpassword: "NewPassword456!",
    }),
  });
  assert.equal(changePwRes.status, 200);
  const refreshedCookie = changePwRes.headers.getSetCookie().find((c) => /^token=[^;]/.test(c));
  assert.ok(refreshedCookie, "Expected refreshed token cookie on change-password");
  const refreshedTokenValue = refreshedCookie.split(";")[0];
  assert.notEqual(refreshedTokenValue, `token=${pwUser.token}`);

  // Old cookie is revoked; refreshed cookie works
  const oldCookieCheck = await jsonRequest("/api/users", {
    headers: { Cookie: `token=${pwUser.token}` },
  });
  assert.equal(oldCookieCheck.status, 401);

  const newCookieCheck = await jsonRequest("/api/users", {
    headers: { Cookie: refreshedTokenValue },
  });
  assert.equal(newCookieCheck.status, 200);

  // 17f. POST /api/auth/new-password returns 400 on invalid token, 200 JSON on valid token, and revokes apikey
  const resetUser = await createAndAuthUser("resetpw@example.com", "ResetInitPass123!");
  const validResetToken = crypto.randomUUID();
  await knex("users").where({ id: resetUser.id }).update({
    reset_password_token: validResetToken,
    reset_password_expires: "2099-01-01 00:00:00",
  });

  const invalidResetRes = await jsonRequest("/api/auth/new-password", {
    method: "POST",
    body: {
      reset_password_token: crypto.randomUUID(),
      new_password: "ResetFinalPass123!",
      repeat_password: "ResetFinalPass123!",
    },
  });
  assert.equal(invalidResetRes.status, 400);

  const validResetRes = await jsonRequest("/api/auth/new-password", {
    method: "POST",
    body: {
      reset_password_token: validResetToken,
      new_password: "ResetFinalPass123!",
      repeat_password: "ResetFinalPass123!",
    },
  });
  assert.equal(validResetRes.status, 200);
  assert.equal(validResetRes.json.message, "Your password has been reset.");

  const resetUserAfter = await knex("users").where({ id: resetUser.id }).first();
  assert.equal(resetUserAfter.apikey, null);
  assert.equal(resetUserAfter.reset_password_token, null);

  const revokedKeyRes = await jsonRequest("/api/users", {
    headers: { "x-api-key": resetUser.apiKey },
  });
  assert.equal(revokedKeyRes.status, 401);
});

test("18. docs/api/generate.js smoke check: produces index.html, redoc.js, and v2.1.0 OpenAPI api.json with has_apikey", async () => {
  const staticDir = path.join(repoRoot, "docs/api/static");
  const existedBefore = fs.existsSync(staticDir);

  try {
    const genRes = await runIsolatedNode(`require("./docs/api/generate.js");`);
    assert.equal(genRes.code, 0, `docs/api/generate.js failed: ${genRes.stderr}`);

    const indexHtml = fs.readFileSync(path.join(staticDir, "index.html"), "utf8");
    assert.match(indexHtml, /<redoc spec-url="api\.json"><\/redoc>/);
    assert.match(indexHtml, /<script type="module" src="redoc\.js"><\/script>/);
    assert.equal(fs.existsSync(path.join(staticDir, "redoc.js")), true);

    const pkg = require("../../package.json");
    const apiJson = JSON.parse(fs.readFileSync(path.join(staticDir, "api.json"), "utf8"));
    assert.equal(apiJson.info.version, pkg.version);
    assert.ok(apiJson.components?.schemas?.User?.properties?.has_apikey, "Expected User.properties.has_apikey");
    assert.equal("apikey" in (apiJson.components?.schemas?.User?.properties || {}), false, "User.properties.apikey must not exist");
  } finally {
    if (!existedBefore) {
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  }
});

test("19. Non-HTMX HTML POST /api/links/:id/protected renders full layout with Continue to link", async () => {
  const prot = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: {
      target: "https://example.com/non-htmx-target",
      customurl: "non-htmx-prot",
      password: "secret-pass",
    },
  });
  assert.equal(prot.status, 201);

  const htmlRes = await fetch(`${baseUrl}/api/links/${prot.json.id}/protected`, {
    method: "POST",
    headers: {
      Accept: "text/html",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ password: "secret-pass" }).toString(),
  });
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /^<!DOCTYPE html>/i);
  assert.match(html, /\/css\/styles\.css/);
  assert.match(html, /Continue to link/);
  assert.match(html, /href="https:\/\/example\.com\/non-htmx-target"/);
});
