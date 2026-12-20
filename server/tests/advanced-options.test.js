const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dyslinks-adv-test-"));
const dbFile = path.join(tmpDir, "data.sqlite");

process.env.DYSLINKS_DISABLE_DOTENV = "true";
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.DEFAULT_DOMAIN = "localhost:3000";
process.env.DB_CLIENT = "better-sqlite3";
process.env.DB_FILENAME = dbFile;
process.env.REDIS_ENABLED = "false";
process.env.ENABLE_RATE_LIMIT = "false";
process.env.DISALLOW_REGISTRATION = "true";
process.env.DISALLOW_ANONYMOUS_LINKS = "false";
process.env.NODE_APP_INSTANCE = "1";

const { waitFor } = require("./helpers");
const knex = require("../knex");
const { app } = require("../server");
const maxClicksMigration = require("../migrations/20261211000000_link_max_clicks");

let httpServer;
let serverPort;
let baseUrl;
let adminCookie;
let apiKey;

function rawGet(pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: serverPort,
        path: pathname,
        method: "GET",
        headers: {
          Host: "localhost:3000",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/135.0.0.0",
          ...headers,
        },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          resolve({ status: res.statusCode, headers: res.headers, body });
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

async function jsonRequest(pathname, options = {}) {
  const headers = {
    Accept: "application/json",
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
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
    body: { email: "admin@example.com", password: "SuperSecretPassword123!" },
  });
  assert.equal(adminRes.status, 201);
  adminCookie = `token=${adminRes.json.token}`;

  const keyRes = await jsonRequest("/api/auth/apikey", {
    method: "POST",
    headers: { Cookie: adminCookie, Origin: "http://localhost:3000" },
  });
  assert.equal(keyRes.status, 201);
  apiKey = keyRes.json.apikey;
});

test.after(async () => {
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  await knex.destroy();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("20261211000000_link_max_clicks migration is idempotent across up/down/up", async () => {
  assert.equal(await knex.schema.hasColumn("links", "max_clicks"), true);
  await maxClicksMigration.up(knex);
  assert.equal(await knex.schema.hasColumn("links", "max_clicks"), true);
  await maxClicksMigration.down(knex);
  assert.equal(await knex.schema.hasColumn("links", "max_clicks"), false);
  await maxClicksMigration.up(knex);
  assert.equal(await knex.schema.hasColumn("links", "max_clicks"), true);
});

test("GET /api/links/check-slug validates format, reserved names, domain scope, and availability", async () => {
  const unauth = await jsonRequest("/api/links/check-slug?customurl=my-slug");
  assert.equal(unauth.status, 401);

  const authHeaders = { "X-API-Key": apiKey };

  const avail = await jsonRequest("/api/links/check-slug?customurl=fresh-slug", { headers: authHeaders });
  assert.equal(avail.status, 200);
  assert.deepEqual(avail.json, { available: true, reason: "available" });

  const reserved = await jsonRequest("/api/links/check-slug?customurl=Admin", { headers: authHeaders });
  assert.equal(reserved.status, 200);
  assert.deepEqual(reserved.json, { available: false, reason: "reserved" });

  const invalid = await jsonRequest("/api/links/check-slug?customurl=bad%20slug!", { headers: authHeaders });
  assert.equal(invalid.status, 200);
  assert.deepEqual(invalid.json, { available: false, reason: "invalid" });

  // Create link with fresh-slug on default domain
  const created = await jsonRequest("/api/links", {
    method: "POST",
    headers: authHeaders,
    body: { target: "https://example.com/slug-check", customurl: "fresh-slug" },
  });
  assert.equal(created.status, 201);

  const taken = await jsonRequest("/api/links/check-slug?customurl=fresh-slug", { headers: authHeaders });
  assert.equal(taken.status, 200);
  assert.deepEqual(taken.json, { available: false, reason: "taken" });

  // Same slug on an owned custom domain is still available
  const addDomain = await jsonRequest("/api/domains", {
    method: "POST",
    headers: authHeaders,
    body: { address: "custom-check.example.com" },
  });
  assert.equal(addDomain.status, 200);

  const availCustom = await jsonRequest(
    "/api/links/check-slug?customurl=fresh-slug&domain=custom-check.example.com",
    { headers: authHeaders }
  );
  assert.equal(availCustom.status, 200);
  assert.deepEqual(availCustom.json, { available: true, reason: "available" });

  // Unknown domain returns 400
  const unknownDomain = await jsonRequest(
    "/api/links/check-slug?customurl=fresh-slug&domain=unowned.example.com",
    { headers: authHeaders }
  );
  assert.equal(unknownDomain.status, 400);
});

test("expire_in accepts ISO 8601 datetimes and legacy ms() durations while rejecting past/invalid dates", async () => {
  const authHeaders = { "X-API-Key": apiKey };
  const futureIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

  const createdIso = await jsonRequest("/api/links", {
    method: "POST",
    headers: authHeaders,
    body: { target: "https://example.com/iso-expire", expire_in: futureIso },
  });
  assert.equal(createdIso.status, 201);
  assert.ok(createdIso.json.expire_in);

  const createdMs = await jsonRequest("/api/links", {
    method: "POST",
    headers: authHeaders,
    body: { target: "https://example.com/ms-expire", expire_in: "2 hours" },
  });
  assert.equal(createdMs.status, 201);
  assert.ok(createdMs.json.expire_in);

  const pastIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const rejectedPast = await jsonRequest("/api/links", {
    method: "POST",
    headers: authHeaders,
    body: { target: "https://example.com/past-expire", expire_in: pastIso },
  });
  assert.equal(rejectedPast.status, 400);

  const rejectedCalendar = await jsonRequest("/api/links", {
    method: "POST",
    headers: authHeaders,
    body: { target: "https://example.com/bad-calendar", expire_in: "2027-02-31T10:00:00.000Z" },
  });
  assert.equal(rejectedCalendar.status, 400);
});

test("max_clicks validates inputs, enforces atomic click limit on redirect & protected links, and supports editing/clearing", async () => {
  const authHeaders = { "X-API-Key": apiKey };

  // Reject invalid values (0, negative, non-integer, string) and anonymous usage
  for (const bad of [0, "0", -3, 1.5, "abc", [5]]) {
    const res = await jsonRequest("/api/links", {
      method: "POST",
      headers: authHeaders,
      body: { target: "https://example.com/bad-limit", max_clicks: bad },
    });
    assert.equal(res.status, 400, `Expected 400 for max_clicks=${JSON.stringify(bad)}`);
  }

  const anonRes = await jsonRequest("/api/links", {
    method: "POST",
    body: { target: "https://example.com/anon-limit", max_clicks: 5 },
  });
  assert.equal(anonRes.status, 400);

  // Create link with max_clicks: 2
  const created = await jsonRequest("/api/links", {
    method: "POST",
    headers: authHeaders,
    body: {
      target: "https://example.com/click-limited",
      customurl: "limited-2",
      max_clicks: 2,
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.max_clicks, 2);

  // Click 1 -> redirects to target
  const r1 = await rawGet("/limited-2");
  assert.equal(r1.status, 302);
  assert.equal(r1.headers.location, "https://example.com/click-limited");

  // Click 2 -> redirects to target
  const r2 = await rawGet("/limited-2");
  assert.equal(r2.status, 302);
  assert.equal(r2.headers.location, "https://example.com/click-limited");

  // Click 3 -> limit reached -> redirects to /404
  const r3 = await rawGet("/limited-2");
  assert.equal(r3.status, 302);
  assert.equal(r3.headers.location, "/404");

  // Wait for async visit queue to record visit and confirm visit_count wasn't double-incremented
  const dbRow = await knex("links").where({ uuid: created.json.id }).first();
  await waitFor(async () => {
    const visitRow = await knex("visits").where({ link_id: dbRow.id }).first();
    return visitRow && visitRow.total >= 2;
  });
  const afterRow = await knex("links").where({ id: dbRow.id }).first();
  assert.equal(afterRow.visit_count, 2);

  // Raise limit via PATCH -> 1 more click succeeds, next fails
  const raised = await jsonRequest(`/api/links/${created.json.id}`, {
    method: "PATCH",
    headers: authHeaders,
    body: { max_clicks: 3 },
  });
  assert.equal(raised.status, 200);
  assert.equal(raised.json.max_clicks, 3);

  const r4 = await rawGet("/limited-2");
  assert.equal(r4.status, 302);
  assert.equal(r4.headers.location, "https://example.com/click-limited");

  const r5 = await rawGet("/limited-2");
  assert.equal(r5.status, 302);
  assert.equal(r5.headers.location, "/404");

  // Clear limit via PATCH "" -> becomes unlimited
  const cleared = await jsonRequest(`/api/links/${created.json.id}`, {
    method: "PATCH",
    headers: authHeaders,
    body: { max_clicks: "" },
  });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.max_clicks, null);

  const r6 = await rawGet("/limited-2");
  assert.equal(r6.status, 302);
  assert.equal(r6.headers.location, "https://example.com/click-limited");

  // Password-protected link with max_clicks: 1
  const prot = await jsonRequest("/api/links", {
    method: "POST",
    headers: authHeaders,
    body: {
      target: "https://example.com/protected-limited",
      customurl: "prot-limit-1",
      password: "secret-password",
      max_clicks: 1,
    },
  });
  assert.equal(prot.status, 201);

  // GET prompt does not burn the click
  const promptRes = await rawGet("/prot-limit-1");
  assert.equal(promptRes.status, 200);

  // First unlock succeeds
  const unlock1 = await jsonRequest(`/api/links/${prot.json.id}/protected`, {
    method: "POST",
    headers: { "User-Agent": "Mozilla/5.0 Chrome/135.0.0.0" },
    body: { password: "secret-password" },
  });
  assert.equal(unlock1.status, 200);
  assert.equal(unlock1.json.target, "https://example.com/protected-limited");

  // Second unlock is rejected and GET now redirects to /404
  const unlock2 = await jsonRequest(`/api/links/${prot.json.id}/protected`, {
    method: "POST",
    headers: { "User-Agent": "Mozilla/5.0 Chrome/135.0.0.0" },
    body: { password: "secret-password" },
  });
  assert.equal(unlock2.status, 400);

  const afterLimitGet = await rawGet("/prot-limit-1");
  assert.equal(afterLimitGet.status, 302);
  assert.equal(afterLimitGet.headers.location, "/404");

  // HTML links table shows "views / max_clicks" in views badge and "Limit reached" once hit
  const activeLimited = await jsonRequest("/api/links", {
    method: "POST",
    headers: authHeaders,
    body: {
      target: "https://example.com/active-limited",
      customurl: "active-limit-100",
      max_clicks: 100,
    },
  });
  assert.equal(activeLimited.status, 201);

  const tableRes = await rawGet("/api/links", {
    Cookie: adminCookie,
    Accept: "text/html",
    "HX-Request": "true",
  });
  assert.equal(tableRes.status, 200);
  assert.match(tableRes.body, /<span>0 \/ 100<\/span>/);
  assert.match(tableRes.body, /<p class="description">Limit reached<\/p>/);
  assert.doesNotMatch(tableRes.body, /<p class="description">Max 100<\/p>/);
});

test("homepage renders redesigned advanced options cards with CSP-clean markup", async () => {
  const res = await rawGet("/", { Cookie: adminCookie, Accept: "text/html" });
  assert.equal(res.status, 200);
  assert.match(res.body, /<fieldset class="advanced-section">/);
  assert.match(res.body, /Link Identity/);
  assert.match(res.body, /Access &amp; Security/);
  assert.match(res.body, /id="password-enabled"[^>]*\bswitch\b/);
  assert.match(res.body, /type="datetime-local"[^>]*id="expire_in"/);
  assert.match(res.body, /id="max_clicks"/);
  assert.match(res.body, /id="slug-status"/);
  assert.doesNotMatch(res.body, /\son(?:click|change|input)=/i);
});
