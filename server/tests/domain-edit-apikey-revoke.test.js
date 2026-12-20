const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dyslinks-domain-apikey-test-"));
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
process.env.DISALLOW_ANONYMOUS_LINKS = "true";
process.env.NODE_APP_INSTANCE = "1";

const knex = require("../knex");
const { app } = require("../server");

let httpServer;
let serverPort;
let baseUrl;
let adminCookie;
let userACookie;
let userBCookie;

function rawRequest(pathname, { method = "GET", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: serverPort,
        path: pathname,
        method,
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
    ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...options,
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

async function htmxRequest(pathname, { method = "GET", cookie, form } = {}) {
  const headers = {
    Accept: "text/html,*/*",
    "HX-Request": "true",
    Origin: "http://localhost:3000",
    ...(cookie ? { Cookie: cookie } : {}),
  };
  let body;
  if (form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(form).toString();
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body,
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

async function loginAs(email, password) {
  const res = await jsonRequest("/api/auth/login", {
    method: "POST",
    headers: { Origin: "http://localhost:3000" },
    body: { email, password },
  });
  assert.equal(res.status, 200);
  return `token=${res.json.token}`;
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

  // Create initial admin
  const createAdmin = await jsonRequest("/api/auth/create-admin", {
    method: "POST",
    headers: { Origin: "http://localhost:3000" },
    body: { email: "admin@example.com", password: "AdminPassword123!" },
  });
  assert.equal(createAdmin.status, 201);
  adminCookie = `token=${createAdmin.json.token}`;

  // Create two verified regular users via admin endpoint
  for (const [email, password] of [
    ["usera@example.com", "UserAPassword123!"],
    ["userb@example.com", "UserBPassword123!"],
  ]) {
    const createRes = await jsonRequest("/api/users/admin", {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: "http://localhost:3000" },
      body: { email, password, role: "USER", verified: true },
    });
    assert.equal(createRes.status, 201);
  }

  userACookie = await loginAs("usera@example.com", "UserAPassword123!");
  userBCookie = await loginAs("userb@example.com", "UserBPassword123!");
});

test.after(async () => {
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  await knex.destroy();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("User domain homepage edit: API, validation, redirect behavior, HTMX modal, IDOR, and banned guard", async () => {
  // User A adds a custom domain without homepage
  const addRes = await jsonRequest("/api/domains", {
    method: "POST",
    headers: { Cookie: userACookie, Origin: "http://localhost:3000" },
    body: { address: "mybrand.example.org" },
  });
  assert.equal(addRes.status, 200);
  const domainId = addRes.json.id;
  assert.equal(addRes.json.homepage, "localhost:3000");

  // Settings page shows Edit homepage button and domain-dialog
  const settingsRes = await fetch(`${baseUrl}/settings`, {
    headers: { Cookie: userACookie, Accept: "text/html" },
  });
  assert.equal(settingsRes.status, 200);
  const settingsHtml = await settingsRes.text();
  assert.match(settingsHtml, /aria-label="Edit homepage for mybrand\.example\.org"/);
  assert.match(settingsHtml, /hx-get="\/edit-domain"/);
  assert.doesNotMatch(settingsHtml, /\son(?:click|change|submit|input)=|hx-on:/i);

  // GET /edit-domain pre-fills empty value (not DEFAULT_DOMAIN) when DB homepage is null
  const editModalRes = await htmxRequest(`/edit-domain?id=${domainId}`, { cookie: userACookie });
  assert.equal(editModalRes.status, 200);
  assert.match(editModalRes.text, /<h1 id="dialog-title">Edit homepage<\/h1>/);
  assert.match(editModalRes.text, /value=""/);
  assert.doesNotMatch(editModalRes.text, /value="localhost:3000"/);

  // PATCH omitting homepage returns 400
  const missingBodyRes = await jsonRequest(`/api/domains/${domainId}`, {
    method: "PATCH",
    headers: { Cookie: userACookie, Origin: "http://localhost:3000" },
    body: {},
  });
  assert.equal(missingBodyRes.status, 400);

  // PATCH with invalid/unsafe homepages returns 400
  for (const badHomepage of [
    "javascript:alert(1)",
    "http://127.0.0.1/admin",
    "mailto:test@example.com",
    "not a valid url",
    123,
    false,
    `https://example.com/${"a".repeat(2040)}`,
  ]) {
    const badRes = await jsonRequest(`/api/domains/${domainId}`, {
      method: "PATCH",
      headers: { Cookie: userACookie, Origin: "http://localhost:3000" },
      body: { homepage: badHomepage },
    });
    assert.equal(badRes.status, 400, `Expected 400 for homepage=${JSON.stringify(badHomepage)}`);
  }

  // PATCH with valid HTTPS homepage updates domain and live redirect
  const updateRes = await jsonRequest(`/api/domains/${domainId}`, {
    method: "PATCH",
    headers: { Cookie: userACookie, Origin: "http://localhost:3000" },
    body: { homepage: "https://landing.example.com/welcome" },
  });
  assert.equal(updateRes.status, 200);
  assert.equal(updateRes.json.homepage, "https://landing.example.com/welcome");
  assert.equal(updateRes.json.is_http_homepage, true);

  const redirectRes = await rawRequest("/", { headers: { Host: "mybrand.example.org" } });
  assert.equal(redirectRes.status, 302);
  assert.equal(redirectRes.headers.location, "https://landing.example.com/welcome");

  // GET /edit-domain now pre-fills the saved homepage
  const editModalPopulated = await htmxRequest(`/edit-domain?id=${domainId}`, { cookie: userACookie });
  assert.equal(editModalPopulated.status, 200);
  assert.match(editModalPopulated.text, /value="https:\/\/landing\.example\.com\/welcome"/);

  // HTMX validation error re-renders form with aria-invalid="true" and preserves typed value
  const htmxInvalidRes = await htmxRequest(`/api/domains/${domainId}`, {
    method: "PATCH",
    cookie: userACookie,
    form: { homepage: "http://127.0.0.1/nope" },
  });
  assert.equal(htmxInvalidRes.status, 200);
  assert.match(htmxInvalidRes.text, /aria-invalid="true"/);
  assert.match(htmxInvalidRes.text, /Homepage is not valid\./);
  assert.match(htmxInvalidRes.text, /value="http:\/\/127\.0\.0\.1\/nope"/);
  assert.match(htmxInvalidRes.text, /mybrand\.example\.org/);

  // HTMX valid update returns HX-Reswap: outerHTML + success message + OOB domains-table
  const htmxValidRes = await htmxRequest(`/api/domains/${domainId}`, {
    method: "PATCH",
    cookie: userACookie,
    form: { homepage: "updated-home.example.com" },
  });
  assert.equal(htmxValidRes.status, 200);
  assert.equal(htmxValidRes.headers.get("hx-reswap"), "outerHTML");
  assert.match(htmxValidRes.text, /has been updated to <b>http:\/\/updated-home\.example\.com<\/b>/);
  assert.match(htmxValidRes.text, /id="domains-table"[^>]*hx-swap-oob="true"/);
  assert.match(htmxValidRes.text, /http:\/\/updated-home\.example\.com/);

  // Clearing homepage with empty string resets DB homepage to null and table to DEFAULT_DOMAIN
  const htmxClearRes = await htmxRequest(`/api/domains/${domainId}`, {
    method: "PATCH",
    cookie: userACookie,
    form: { homepage: "   " },
  });
  assert.equal(htmxClearRes.status, 200);
  assert.match(htmxClearRes.text, /has been reset to <b>localhost:3000<\/b>/);
  const dbRow = await knex("domains").where({ uuid: domainId }).first();
  assert.equal(dbRow.homepage, null);

  // Clearing homepage via JSON null also succeeds
  const setAgainRes = await jsonRequest(`/api/domains/${domainId}`, {
    method: "PATCH",
    headers: { Cookie: userACookie, Origin: "http://localhost:3000" },
    body: { homepage: "https://again.example.com" },
  });
  assert.equal(setAgainRes.status, 200);
  const clearNullRes = await jsonRequest(`/api/domains/${domainId}`, {
    method: "PATCH",
    headers: { Cookie: userACookie, Origin: "http://localhost:3000" },
    body: { homepage: null },
  });
  assert.equal(clearNullRes.status, 200);
  assert.equal(clearNullRes.json.homepage, "localhost:3000");
  assert.equal(clearNullRes.json.is_http_homepage, false);

  // Cross-user IDOR blocked: User B cannot edit or load modal for User A's domain
  const idorPatchRes = await jsonRequest(`/api/domains/${domainId}`, {
    method: "PATCH",
    headers: { Cookie: userBCookie, Origin: "http://localhost:3000" },
    body: { homepage: "https://attacker.example.com" },
  });
  assert.equal(idorPatchRes.status, 404);

  const idorModalRes = await htmxRequest(`/edit-domain?id=${domainId}`, { cookie: userBCookie });
  assert.equal(idorModalRes.status, 200);
  assert.match(idorModalRes.text, /Could not find the domain\./);
  assert.doesNotMatch(idorModalRes.text, /mybrand\.example\.org/);

  // Ban User A's domain via admin -> User A cannot edit their banned domain
  const domainRecord = await knex("domains").where({ uuid: domainId }).first();
  const banRes = await jsonRequest(`/api/domains/admin/ban/${domainRecord.id}`, {
    method: "POST",
    headers: { Cookie: adminCookie, Origin: "http://localhost:3000" },
    body: {},
  });
  assert.equal(banRes.status, 200);

  const bannedEditRes = await jsonRequest(`/api/domains/${domainId}`, {
    method: "PATCH",
    headers: { Cookie: userACookie, Origin: "http://localhost:3000" },
    body: { homepage: "https://evade.example.com" },
  });
  assert.equal(bannedEditRes.status, 403);

  const bannedModalRes = await htmxRequest(`/edit-domain?id=${domainId}`, { cookie: userACookie });
  assert.equal(bannedModalRes.status, 200);
  assert.match(bannedModalRes.text, /Banned domains cannot be edited\./);
});

test("Admin domain homepage edit: API, HTMX modal, reloadMainTable, and authorization", async () => {
  // Admin adds a shared system domain
  const addAdminRes = await jsonRequest("/api/domains/admin", {
    method: "POST",
    headers: { Cookie: adminCookie, Origin: "http://localhost:3000" },
    body: { address: "shared.example.org", shared: true },
  });
  assert.equal(addAdminRes.status, 200);

  const sharedDomain = await knex("domains").where({ address: "shared.example.org" }).first();
  assert.ok(sharedDomain);
  assert.equal(sharedDomain.homepage, null);

  // Admin domains table HTML includes Edit homepage button
  const tableRes = await htmxRequest("/api/domains/admin", { cookie: adminCookie });
  assert.equal(tableRes.status, 200);
  assert.match(tableRes.text, /aria-label="Edit homepage for shared\.example\.org"/);
  assert.match(tableRes.text, /hx-get="\/edit-domain-admin"/);

  // Non-admin blocked from admin edit modal & PATCH endpoint
  const nonAdminModalRes = await jsonRequest(`/edit-domain-admin?id=${sharedDomain.id}`, {
    headers: { Cookie: userACookie },
  });
  assert.equal(nonAdminModalRes.status, 403);

  const nonAdminPatchRes = await jsonRequest(`/api/domains/admin/${sharedDomain.id}`, {
    method: "PATCH",
    headers: { Cookie: userACookie, Origin: "http://localhost:3000" },
    body: { homepage: "https://nope.example.com" },
  });
  assert.equal(nonAdminPatchRes.status, 403);

  // Admin modal renders cleanly with empty input
  const adminModalRes = await htmxRequest(`/edit-domain-admin?id=${sharedDomain.id}`, {
    cookie: adminCookie,
  });
  assert.equal(adminModalRes.status, 200);
  assert.match(adminModalRes.text, /<h1 id="dialog-title">Edit homepage<\/h1>/);
  assert.match(adminModalRes.text, /shared\.example\.org/);

  // Admin HTMX PATCH updates homepage and triggers reloadMainTable
  const adminHtmxUpdate = await htmxRequest(`/api/domains/admin/${sharedDomain.id}`, {
    method: "PATCH",
    cookie: adminCookie,
    form: { homepage: "https://corp.example.org" },
  });
  assert.equal(adminHtmxUpdate.status, 200);
  assert.equal(adminHtmxUpdate.headers.get("hx-reswap"), "outerHTML");
  assert.equal(adminHtmxUpdate.headers.get("hx-trigger"), "reloadMainTable");
  assert.match(adminHtmxUpdate.text, /has been updated to <b>https:\/\/corp\.example\.org<\/b>/);

  // Live redirect uses updated homepage
  const redirectRes = await rawRequest("/", { headers: { Host: "shared.example.org" } });
  assert.equal(redirectRes.status, 302);
  assert.equal(redirectRes.headers.location, "https://corp.example.org");

  // Admin JSON PATCH clears homepage back to null
  const adminClearRes = await jsonRequest(`/api/domains/admin/${sharedDomain.id}`, {
    method: "PATCH",
    headers: { Cookie: adminCookie, Origin: "http://localhost:3000" },
    body: { homepage: "" },
  });
  assert.equal(adminClearRes.status, 200);
  assert.equal(adminClearRes.json.homepage, "localhost:3000");

  // Invalid numeric IDs and missing domain IDs handled cleanly
  const badIdRes = await jsonRequest("/api/domains/admin/0", {
    method: "PATCH",
    headers: { Cookie: adminCookie, Origin: "http://localhost:3000" },
    body: { homepage: "https://example.com" },
  });
  assert.equal(badIdRes.status, 400);

  const missingIdRes = await jsonRequest("/api/domains/admin/999999", {
    method: "PATCH",
    headers: { Cookie: adminCookie, Origin: "http://localhost:3000" },
    body: { homepage: "https://example.com" },
  });
  assert.equal(missingIdRes.status, 404);
});

test("API key revocation: one-key-at-a-time lifecycle, confirmation dialog, CSRF & auth guards", async () => {
  // Initially User B has no API key
  const initialUserRes = await jsonRequest("/api/users", {
    headers: { Cookie: userBCookie },
  });
  assert.equal(initialUserRes.status, 200);
  assert.equal(initialUserRes.json.has_apikey, false);

  // Settings page shows Generate key, no Revoke key button, and has #apikey-dialog outside #apikey-wrapper
  const settingsNoKeyRes = await fetch(`${baseUrl}/settings`, {
    headers: { Cookie: userBCookie, Accept: "text/html" },
  });
  assert.equal(settingsNoKeyRes.status, 200);
  const settingsNoKeyHtml = await settingsNoKeyRes.text();
  assert.match(settingsNoKeyHtml, /Generate key/);
  assert.doesNotMatch(settingsNoKeyHtml, /Revoke key/);
  assert.match(settingsNoKeyHtml, /<dialog id="apikey-dialog" class="dialog"[^>]*closedby="any">/);
  // Ensure apikey-dialog is placed after </section> of apikey-wrapper
  assert.ok(
    settingsNoKeyHtml.indexOf('id="apikey-wrapper"') < settingsNoKeyHtml.indexOf('id="apikey-dialog"'),
    "apikey-dialog should exist after apikey-wrapper"
  );

  // DELETE /api/auth/apikey when no key exists returns 400
  const revokeEmptyRes = await jsonRequest("/api/auth/apikey", {
    method: "DELETE",
    headers: { Cookie: userBCookie, Origin: "http://localhost:3000" },
  });
  assert.equal(revokeEmptyRes.status, 400);

  // Generate API key K1 via HTMX -> shows new_apikey AND both Regenerate key and Revoke key buttons
  const htmxGenRes = await htmxRequest("/api/auth/apikey", {
    method: "POST",
    cookie: userBCookie,
  });
  assert.equal(htmxGenRes.status, 200);
  assert.match(htmxGenRes.text, /Regenerate key/);
  assert.match(htmxGenRes.text, /Revoke key/);

  // Generate API key K1 (replaces previous key — one key at a time)
  const gen1Res = await jsonRequest("/api/auth/apikey", {
    method: "POST",
    headers: { Cookie: userBCookie, Origin: "http://localhost:3000" },
  });
  assert.equal(gen1Res.status, 201);
  const key1 = gen1Res.json.apikey;
  assert.ok(typeof key1 === "string" && key1.length >= 20);

  // K1 authenticates API requests (including PATCH /api/domains/:id)
  const k1AuthRes = await jsonRequest("/api/users", {
    headers: { "X-API-KEY": key1 },
  });
  assert.equal(k1AuthRes.status, 200);
  assert.equal(k1AuthRes.json.has_apikey, true);

  const userBDomainAdd = await jsonRequest("/api/domains", {
    method: "POST",
    headers: { "X-API-KEY": key1 },
    body: { address: "userb-api.example.org" },
  });
  assert.equal(userBDomainAdd.status, 200);

  const userBDomainPatch = await jsonRequest(`/api/domains/${userBDomainAdd.json.id}`, {
    method: "PATCH",
    headers: { "X-API-KEY": key1 },
    body: { homepage: "https://api-updated.example.org" },
  });
  assert.equal(userBDomainPatch.status, 200);
  assert.equal(userBDomainPatch.json.homepage, "https://api-updated.example.org");

  // Settings page now shows Regenerate key AND Revoke key
  const settingsWithKeyRes = await fetch(`${baseUrl}/settings`, {
    headers: { Cookie: userBCookie, Accept: "text/html" },
  });
  const settingsWithKeyHtml = await settingsWithKeyRes.text();
  assert.match(settingsWithKeyHtml, /Regenerate key/);
  assert.match(settingsWithKeyHtml, /Revoke key/);
  assert.match(settingsWithKeyHtml, /hx-get="\/confirm-apikey-delete"/);

  // Confirmation dialog renders safe autofocus on Cancel and hx-delete="/api/auth/apikey"
  const confirmModalRes = await htmxRequest("/confirm-apikey-delete", { cookie: userBCookie });
  assert.equal(confirmModalRes.status, 200);
  assert.match(confirmModalRes.text, /<h1 id="dialog-title">Revoke API key\?<\/h1>/);
  assert.match(confirmModalRes.text, /data-action="close-dialog" autofocus>Cancel<\/button>/);
  assert.match(confirmModalRes.text, /hx-delete="\/api\/auth\/apikey"/);

  // Cannot revoke API key using X-API-KEY alone (session cookie required)
  const revokeViaApiKeyRes = await jsonRequest("/api/auth/apikey", {
    method: "DELETE",
    headers: { "X-API-KEY": key1 },
  });
  assert.equal(revokeViaApiKeyRes.status, 401);

  // Cross-origin CSRF blocked on DELETE /api/auth/apikey
  const csrfRes = await jsonRequest("/api/auth/apikey", {
    method: "DELETE",
    headers: { Cookie: userBCookie, Origin: "https://evil.example" },
  });
  assert.equal(csrfRes.status, 403);

  // Revoke K1 via HTMX (simulating dialog confirm click)
  const htmxRevokeRes = await htmxRequest("/api/auth/apikey", {
    method: "DELETE",
    cookie: userBCookie,
  });
  assert.equal(htmxRevokeRes.status, 200);
  assert.equal(htmxRevokeRes.headers.get("hx-reswap"), "outerHTML");
  assert.match(htmxRevokeRes.text, /Your API key has been revoked\./);
  assert.match(htmxRevokeRes.text, /<section id="apikey-wrapper" hx-swap-oob="true">/);
  assert.match(htmxRevokeRes.text, /Generate key/);
  assert.doesNotMatch(htmxRevokeRes.text, /Revoke key/);

  // K1 is immediately rejected
  const k1AfterRevokeRes = await jsonRequest("/api/users", {
    headers: { "X-API-KEY": key1 },
  });
  assert.equal(k1AfterRevokeRes.status, 401);

  const userAfterRevokeRes = await jsonRequest("/api/users", {
    headers: { Cookie: userBCookie },
  });
  assert.equal(userAfterRevokeRes.json.has_apikey, false);

  // Generate new key K2 (one key at a time), then revoke via JSON API
  const gen2Res = await jsonRequest("/api/auth/apikey", {
    method: "POST",
    headers: { Cookie: userBCookie, Origin: "http://localhost:3000" },
  });
  assert.equal(gen2Res.status, 201);
  const key2 = gen2Res.json.apikey;
  assert.notEqual(key2, key1);

  const k2ValidRes = await jsonRequest("/api/users", {
    headers: { "X-API-KEY": key2 },
  });
  assert.equal(k2ValidRes.status, 200);

  const jsonRevokeRes = await jsonRequest("/api/auth/apikey", {
    method: "DELETE",
    headers: { Cookie: userBCookie, Origin: "http://localhost:3000" },
  });
  assert.equal(jsonRevokeRes.status, 200);
  assert.equal(jsonRevokeRes.json.message, "API key revoked successfully.");

  const k2AfterRevokeRes = await jsonRequest("/api/users", {
    headers: { "X-API-KEY": key2 },
  });
  assert.equal(k2AfterRevokeRes.status, 401);
});

test("New modal routes are reserved in preservedURLs and documented in OpenAPI spec", async () => {
  for (const slug of ["edit-domain", "edit-domain-admin", "confirm-apikey-delete"]) {
    const res = await jsonRequest("/api/links", {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: "http://localhost:3000" },
      body: { target: "https://example.com", customurl: slug },
    });
    assert.equal(res.status, 400, `Expected reserved slug "${slug}" to be rejected`);
  }

  const apiSpec = require("../../docs/api/api.js");
  assert.ok(apiSpec.paths["/domains/{id}"].patch);
  assert.ok(apiSpec.paths["/domains/admin/{id}"].patch);
  assert.ok(apiSpec.paths["/auth/apikey"].post);
  assert.ok(apiSpec.paths["/auth/apikey"].delete);
  assert.ok(apiSpec.components.schemas.UpdateDomainBody);
  assert.ok(apiSpec.components.schemas.GenerateApiKeyResponse);
});
