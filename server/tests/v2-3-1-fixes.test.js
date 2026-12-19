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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dyslinks-v231-"));
const dbFile = path.join(tmpDir, "v231.sqlite");

process.env.DYSLINKS_DISABLE_DOTENV = "true";
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.DEFAULT_DOMAIN = "links.example.com";
process.env.CUSTOM_DOMAIN_USE_HTTPS = "false";
process.env.DB_CLIENT = "better-sqlite3";
process.env.DB_FILENAME = dbFile;
process.env.REDIS_ENABLED = "false";
process.env.ENABLE_RATE_LIMIT = "false";
process.env.DISALLOW_REGISTRATION = "true";
process.env.DISALLOW_ANONYMOUS_LINKS = "true";
process.env.DISALLOW_CUSTOM_DOMAINS = "false";
process.env.TRUST_PROXY = "true";
process.env.NODE_APP_INSTANCE = "1";

const knex = require("../knex");
const helpers = require("../handlers/helpers.handler");
const { app } = require("../server");

let httpServer;
let serverPort;
let adminToken;
let adminApiKey;
let userToken;
let userApiKey;
let user2Token;

function rawRequest(pathname, { method = "GET", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload =
      body !== null && body !== undefined
        ? typeof body === "string"
          ? body
          : JSON.stringify(body)
        : null;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: serverPort,
        path: pathname,
        method,
        headers: {
          Host: "links.example.com",
          ...(payload !== null ? { "Content-Length": Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          let json = null;
          try {
            json = JSON.parse(data);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, body: data, json });
        });
      }
    );
    req.on("error", reject);
    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

function apiJson(pathname, { method = "GET", headers = {}, body } = {}) {
  return rawRequest(pathname, {
    method,
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body,
  });
}

function buildCleanChildEnv(extraEnv = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (
      /^(DYSLINKS_|NODE_ENV|JWT_SECRET|DB_|REDIS_|MAIL_|OIDC_|TRUST_|PORT|DEFAULT_DOMAIN|LINK_|DISALLOW_|ENABLE_RATE_LIMIT|ALLOWED_CUSTOM_PROTOCOLS|ADMIN_BOOTSTRAP_SECRET|REPORT_EMAIL|CONTACT_EMAIL|NODE_APP_INSTANCE|CUSTOM_DOMAIN_USE_HTTPS|DOTENV_)/.test(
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

function runIsolatedNode(script, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", script], {
      cwd: repoRoot,
      env: buildCleanChildEnv(extraEnv),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code, stdout, stderr }));
  });
}

test.before(async () => {
  await knex.migrate.latest({
    directory: path.resolve(__dirname, "../migrations"),
  });

  await new Promise((resolve) => {
    httpServer = app.listen(0, "127.0.0.1", () => {
      serverPort = httpServer.address().port;
      resolve();
    });
  });

  const adminRes = await apiJson("/api/auth/create-admin", {
    method: "POST",
    headers: { Origin: "https://links.example.com" },
    body: { email: "admin@example.com", password: "AdminPassword123!" },
  });
  assert.equal(adminRes.status, 201);
  adminToken = adminRes.json.token;

  const adminKeyRes = await apiJson("/api/auth/apikey", {
    method: "POST",
    headers: { Cookie: `token=${adminToken}`, Origin: "https://links.example.com" },
  });
  assert.equal(adminKeyRes.status, 201);
  adminApiKey = adminKeyRes.json.apikey;

  for (const [email, password] of [
    ["user1@example.com", "User1Password123!"],
    ["user2@example.com", "User2Password123!"],
  ]) {
    const createRes = await apiJson("/api/users/admin", {
      method: "POST",
      headers: { "x-api-key": adminApiKey },
      body: { email, password, verified: true },
    });
    assert.equal(createRes.status, 201);
  }

  const login1 = await apiJson("/api/auth/login", {
    method: "POST",
    headers: { Origin: "https://links.example.com" },
    body: { email: "user1@example.com", password: "User1Password123!" },
  });
  assert.equal(login1.status, 200);
  userToken = login1.json.token;

  const key1 = await apiJson("/api/auth/apikey", {
    method: "POST",
    headers: { Cookie: `token=${userToken}`, Origin: "https://links.example.com" },
  });
  assert.equal(key1.status, 201);
  userApiKey = key1.json.apikey;

  const login2 = await apiJson("/api/auth/login", {
    method: "POST",
    headers: { Origin: "https://links.example.com" },
    body: { email: "user2@example.com", password: "User2Password123!" },
  });
  assert.equal(login2.status, 200);
  user2Token = login2.json.token;
});

test.after(async () => {
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  await knex.destroy();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("1. Unregistered Host headers are isolated from app/API routes, preserve HSTS/CSP, block HTTP Origin downgrade, and still allow /api/health", async () => {
  // Register a valid custom domain and a protected link on it
  const regDom = await apiJson("/api/domains/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { address: "reg-custom.example.org", shared: true },
  });
  assert.equal(regDom.status, 200);

  const protLink = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: {
      target: "https://example.org/reg-prot",
      customurl: "regprot",
      domain: "reg-custom.example.org",
      password: "Password123!",
    },
  });
  assert.equal(protLink.status, 201);

  // Docker HEALTHCHECK against 127.0.0.1 continues to return 200 OK
  for (const healthPath of ["/api/health", "/api/v2/health"]) {
    const h = await rawRequest(healthPath, {
      headers: { Host: `127.0.0.1:${serverPort}` },
    });
    assert.equal(h.status, 200);
    assert.equal(h.body, "OK");
  }

  // Unregistered hosts are redirected to /404 on app/slug routes and receive 404 JSON on API routes
  for (const rogueHost of ["spoofed.example.net", `127.0.0.1:${serverPort}`]) {
    for (const appPath of ["/", "/login", "/admin", "/settings", "/create-admin", "/regprot"]) {
      const r = await rawRequest(appPath, {
        headers: { Host: rogueHost, Accept: "text/html" },
      });
      assert.equal(r.status, 302, `Expected 302 for ${appPath} on ${rogueHost}, got ${r.status}`);
      assert.equal(r.headers.location, "/404");
      assert.ok(r.headers["strict-transport-security"], `Expected HSTS on ${rogueHost} ${appPath}`);
      assert.match(r.headers["content-security-policy"] || "", /upgrade-insecure-requests/);
    }

    // /404 itself renders 404 without redirecting and preserves defaultHelmet
    const p404 = await rawRequest("/404", {
      headers: { Host: rogueHost, Accept: "text/html" },
    });
    assert.equal(p404.status, 404);
    assert.ok(p404.headers["strict-transport-security"]);
    assert.match(p404.headers["content-security-policy"] || "", /upgrade-insecure-requests/);

    // API mutations & reads on unregistered hosts are blocked with 404 JSON
    const apiLogin = await apiJson("/api/auth/login", {
      method: "POST",
      headers: { Host: rogueHost, Origin: `http://${rogueHost}` },
      body: { email: "admin@example.com", password: "AdminPassword123!" },
    });
    assert.equal(apiLogin.status, 404);

    const apiLinks = await apiJson("/api/links", {
      headers: { Host: rogueHost, "x-api-key": adminApiKey },
    });
    assert.equal(apiLinks.status, 404);

    const apiUnlock = await apiJson(`/api/links/${protLink.json.id}/protected`, {
      method: "POST",
      headers: { Host: rogueHost, Origin: `http://${rogueHost}` },
      body: { password: "Password123!" },
    });
    assert.equal(apiUnlock.status, 404);
  }

  // Registered custom domain still uses httpCustomDomainHelmet and accepts HTTP Origin on /protected
  const regProtGet = await rawRequest("/regprot", {
    headers: { Host: "reg-custom.example.org", Accept: "text/html" },
  });
  assert.equal(regProtGet.status, 200);
  assert.equal(regProtGet.headers["strict-transport-security"], undefined);
  assert.doesNotMatch(regProtGet.headers["content-security-policy"] || "", /upgrade-insecure-requests/);

  const regUnlockOk = await apiJson(`/api/links/${protLink.json.id}/protected`, {
    method: "POST",
    headers: { Host: "reg-custom.example.org", Origin: "http://reg-custom.example.org" },
    body: { password: "Password123!" },
  });
  assert.equal(regUnlockOk.status, 200);
  assert.equal(regUnlockOk.json.target, "https://example.org/reg-prot");

  // Direct verifyOrigin defense-in-depth checks:
  // 1) Spoofed host HTTP Origin is rejected even if middleware called directly
  const callVerifyOrigin = (req) =>
    new Promise((resolve) => {
      helpers.verifyOrigin(req, {}, (err) => resolve(err || null));
    });

  const errSpoofAuth = await callVerifyOrigin({
    method: "POST",
    originalUrl: "/api/auth/login",
    headers: { host: "spoofed.example.net", origin: "http://spoofed.example.net" },
    cookies: {},
  });
  assert.ok(errSpoofAuth && errSpoofAuth.statusCode === 403);

  const errSpoofProt = await callVerifyOrigin({
    method: "POST",
    originalUrl: `/api/links/${protLink.json.id}/protected`,
    headers: { host: "spoofed.example.net", origin: "http://spoofed.example.net" },
    cookies: {},
  });
  assert.ok(errSpoofProt && errSpoofProt.statusCode === 403);

  // 2) Registered custom domain HTTP Origin is rejected on non-protected routes
  const errCustomAuth = await callVerifyOrigin({
    method: "POST",
    originalUrl: "/api/auth/apikey",
    headers: { host: "reg-custom.example.org", origin: "http://reg-custom.example.org" },
    cookies: { token: adminToken },
  });
  assert.ok(errCustomAuth && errCustomAuth.statusCode === 403);
});

test("2. POST /api/auth/verify-email never mints sessions for unauthenticated, revoked, or different-user callers; refreshes only matching active sessions", async () => {
  // 2a. Unauthenticated caller confirms email change -> NO token cookie minted, no auto-redirect to /
  const targetEmail1 = "ce-unauth-orig@example.com";
  await apiJson("/api/users/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { email: targetEmail1, password: "StrongPassword123!", role: "ADMIN", verified: true },
  });
  const u1Row = await knex("users").where({ email: targetEmail1 }).first();
  const tok1 = crypto.randomUUID();
  await knex("users").where({ id: u1Row.id }).update({
    change_email_address: "ce-unauth-new@example.com",
    change_email_token: tok1,
    change_email_expires: "2099-01-01 00:00:00",
  });

  const unauthConfirm = await rawRequest("/api/auth/verify-email", {
    method: "POST",
    headers: {
      Accept: "text/html",
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "https://links.example.com",
    },
    body: new URLSearchParams({ change_email_token: tok1 }).toString(),
  });
  assert.equal(unauthConfirm.status, 200);
  assert.match(unauthConfirm.body, /Email address is verified/);
  assert.doesNotMatch(unauthConfirm.body, /data-redirect="\/"/);
  assert.match(unauthConfirm.body, /href="\/login"/);
  assert.equal((unauthConfirm.headers["set-cookie"] || []).some((c) => /^token=[^;]/.test(c)), false);
  const u1After = await knex("users").where({ id: u1Row.id }).first();
  assert.equal(u1After.email, "ce-unauth-new@example.com");
  assert.equal(u1After.token_version, u1Row.token_version + 1);

  // 2b. Revoked (stale token_version) cookie for the same user -> NO token cookie minted
  const loginU1 = await apiJson("/api/auth/login", {
    method: "POST",
    headers: { Origin: "https://links.example.com" },
    body: { email: "ce-unauth-new@example.com", password: "StrongPassword123!" },
  });
  assert.equal(loginU1.status, 200);
  const staleCookieToken = loginU1.json.token;

  // Revoke staleCookieToken via logout
  const logoutU1 = await apiJson("/api/auth/logout", {
    method: "POST",
    headers: { Cookie: `token=${staleCookieToken}`, Origin: "https://links.example.com" },
  });
  assert.equal(logoutU1.status, 200);

  const tokStale = crypto.randomUUID();
  await knex("users").where({ id: u1Row.id }).update({
    change_email_address: "ce-stale-new@example.com",
    change_email_token: tokStale,
    change_email_expires: "2099-01-01 00:00:00",
  });

  const staleConfirm = await rawRequest("/api/auth/verify-email", {
    method: "POST",
    headers: {
      Accept: "text/html",
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "https://links.example.com",
      Cookie: `token=${staleCookieToken}`,
    },
    body: new URLSearchParams({ change_email_token: tokStale }).toString(),
  });
  assert.equal(staleConfirm.status, 200);
  assert.equal((staleConfirm.headers["set-cookie"] || []).some((c) => /^token=[^;]/.test(c)), false);
  assert.doesNotMatch(staleConfirm.body, /data-redirect="\/"/);

  // 2c. Different user's active session cookie -> does NOT overwrite caller's cookie or mint target's session
  const tokDiff = crypto.randomUUID();
  await knex("users").where({ id: u1Row.id }).update({
    change_email_address: "ce-diff-new@example.com",
    change_email_token: tokDiff,
    change_email_expires: "2099-01-01 00:00:00",
  });

  const diffConfirm = await rawRequest("/api/auth/verify-email", {
    method: "POST",
    headers: {
      Accept: "text/html",
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "https://links.example.com",
      Cookie: `token=${user2Token}`,
    },
    body: new URLSearchParams({ change_email_token: tokDiff }).toString(),
  });
  assert.equal(diffConfirm.status, 200);
  assert.equal((diffConfirm.headers["set-cookie"] || []).some((c) => /^token=[^;]/.test(c)), false);
  assert.doesNotMatch(diffConfirm.body, /data-redirect="\/"/);

  // 2d. Same user's ACTIVE matching session cookie -> refreshes session cookie and invalidates old token
  const freshLogin = await apiJson("/api/auth/login", {
    method: "POST",
    headers: { Origin: "https://links.example.com" },
    body: { email: "ce-diff-new@example.com", password: "StrongPassword123!" },
  });
  assert.equal(freshLogin.status, 200);
  const activeToken = freshLogin.json.token;

  const tokActive = crypto.randomUUID();
  await knex("users").where({ id: u1Row.id }).update({
    change_email_address: "ce-active-new@example.com",
    change_email_token: tokActive,
    change_email_expires: "2099-01-01 00:00:00",
  });

  const activeConfirm = await rawRequest("/api/auth/verify-email", {
    method: "POST",
    headers: {
      Accept: "text/html",
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "https://links.example.com",
      Cookie: `token=${activeToken}`,
    },
    body: new URLSearchParams({ change_email_token: tokActive }).toString(),
  });
  assert.equal(activeConfirm.status, 200);
  assert.match(activeConfirm.body, /data-redirect="\/"/);
  const newTokenCookie = (activeConfirm.headers["set-cookie"] || []).find((c) => /^token=[^;]/.test(c));
  assert.ok(newTokenCookie, "Expected refreshed token cookie for active matching session");

  // Old token is invalidated; refreshed token works
  const oldMe = await apiJson("/api/users", { headers: { Cookie: `token=${activeToken}` } });
  assert.equal(oldMe.status, 401);
  const newMe = await apiJson("/api/users", { headers: { Cookie: newTokenCookie.split(";")[0] } });
  assert.equal(newMe.status, 200);
  assert.equal(newMe.json.email, "ce-active-new@example.com");
});

test("3. Initial admin bootstrap cannot be locked out via POST /api/auth/signup or GET /login/oidc", async () => {
  const bootstrapDb = path.join(tmpDir, "bootstrap-lockout.sqlite");
  const script = `
    const assert = require("node:assert/strict");
    const path = require("node:path");
    const knex = require("./server/knex");
    const { app } = require("./server/server");

    (async () => {
      await knex.migrate.latest({ directory: path.resolve("./server/migrations") });
      const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
      const url = "http://127.0.0.1:" + server.address().port;

      try {
        // Signup before initial admin creation must be rejected with 403
        const preSignup = await fetch(url + "/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "attacker@example.com", password: "StrongPassword123!" }),
        });
        assert.equal(preSignup.status, 403);
        assert.equal((await knex("users")).length, 0);

        // GET /login/oidc before initial admin creation must redirect to /create-admin
        const preOidc = await fetch(url + "/login/oidc", {
          redirect: "manual",
          headers: { Accept: "text/html" },
        });
        assert.equal(preOidc.status, 302);
        assert.equal(preOidc.headers.get("location"), "/create-admin");
        assert.equal((await knex("users")).length, 0);

        // Legitimate admin bootstrap with secret still succeeds
        const createAdmin = await fetch(url + "/api/auth/create-admin", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            email: "realadmin@example.com",
            password: "StrongPassword123!",
            bootstrap_secret: "super-secret-bootstrap-token",
          }),
        });
        assert.equal(createAdmin.status, 201);

        // Regular signup works after admin exists
        const postSignup = await fetch(url + "/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "regular@example.com", password: "StrongPassword123!" }),
        });
        assert.equal(postSignup.status, 201);
      } finally {
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
        await new Promise((r) => server.close(r));
        await knex.destroy();
      }
    })();
  `;

  const res = await runIsolatedNode(script, {
    NODE_ENV: "production",
    JWT_SECRET: crypto.randomBytes(32).toString("hex"),
    DEFAULT_DOMAIN: "localhost:3000",
    DB_CLIENT: "better-sqlite3",
    DB_FILENAME: bootstrapDb,
    REDIS_ENABLED: "false",
    ENABLE_RATE_LIMIT: "false",
    DISALLOW_REGISTRATION: "false",
    OIDC_ENABLED: "true",
    OIDC_ISSUER: "http://127.0.0.1:1",
    OIDC_CLIENT_ID: "cid",
    OIDC_CLIENT_SECRET: "csec",
    OIDC_ALLOW_REGISTRATION: "true",
    ADMIN_BOOTSTRAP_SECRET: "super-secret-bootstrap-token",
    NODE_APP_INSTANCE: "1",
  });
  assert.equal(res.code, 0, `Bootstrap lockout test failed:\n${res.stderr}\n${res.stdout}`);
});

test("4. POST /api/domains enforces subdomain bans when a parent domain is banned", async () => {
  const banParent = await apiJson("/api/domains/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { address: "phish-root.example", banned: true },
  });
  assert.equal(banParent.status, 200);

  for (const candidate of ["sub.phish-root.example", "deep.sub.phish-root.example", "SUB.PHISH-ROOT.EXAMPLE."]) {
    const res = await apiJson("/api/domains", {
      method: "POST",
      headers: { "x-api-key": userApiKey },
      body: { address: candidate },
    });
    assert.equal(res.status, 400, `Expected 400 for banned subdomain ${candidate}, got ${res.status}`);
    assert.match(res.json.error, /Domain is banned/i);
  }

  // HTMX form renders address field error with aria-invalid="true"
  const htmxRes = await rawRequest("/api/domains", {
    method: "POST",
    headers: {
      Accept: "text/html",
      "HX-Request": "true",
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: `token=${userToken}`,
      Origin: "https://links.example.com",
    },
    body: new URLSearchParams({ address: "sub.phish-root.example" }).toString(),
  });
  assert.equal(htmxRes.status, 200);
  assert.match(htmxRes.body, /Domain is banned/);
  assert.match(htmxRes.body, /aria-invalid="true"/);

  // Unrelated domain sharing suffix characters is not falsely blocked
  const cleanRes = await apiJson("/api/domains", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { address: "not-phish-root.example" },
  });
  assert.equal(cleanRes.status, 200);
});

test("5. Deleting a banned domain with links=false propagates banned status to detached links instead of reactivating them", async () => {
  const domRes = await apiJson("/api/domains", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { address: "mal-dom.example.org" },
  });
  assert.equal(domRes.status, 200);
  const domRow = await knex("domains").where({ address: "mal-dom.example.org" }).first();

  const pubLink = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://malware.example/x", customurl: "mal-detach", domain: "mal-dom.example.org" },
  });
  assert.equal(pubLink.status, 201);

  const protLink = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: {
      target: "https://malware.example/secret",
      customurl: "mal-detach-prot",
      domain: "mal-dom.example.org",
      password: "Password123!",
    },
  });
  assert.equal(protLink.status, 201);

  // Ban domain WITHOUT banning individual links
  const banDom = await apiJson(`/api/domains/admin/ban/${domRow.id}`, {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { links: false },
  });
  assert.equal(banDom.status, 200);

  // Before delete: redirect on custom domain goes to /banned
  const beforeDel = await rawRequest("/mal-detach", { headers: { Host: "mal-dom.example.org" } });
  assert.equal(beforeDel.status, 302);
  assert.equal(beforeDel.headers.location, "/banned");

  // Confirm dialog warns admin that unchecked detached links stay banned
  const dialogRes = await rawRequest(`/confirm-domain-delete-admin?id=${domRow.id}`, {
    headers: { Accept: "text/html", "HX-Request": "true", Cookie: `token=${adminToken}` },
  });
  assert.equal(dialogRes.status, 200);
  assert.match(dialogRes.body, /will stay banned/i);

  // Delete banned domain with default links=false
  const delDom = await apiJson(`/api/domains/admin/${domRow.id}?links=false`, {
    method: "DELETE",
    headers: { "x-api-key": adminApiKey },
  });
  assert.equal(delDom.status, 200);

  // Detached links must now be individually banned on the default domain
  const pubRow = await knex("links").where({ uuid: pubLink.json.id }).first();
  assert.equal(pubRow.domain_id, null);
  assert.equal(Boolean(pubRow.banned), true);
  assert.ok(pubRow.banned_by_id);

  const afterDel = await rawRequest("/mal-detach");
  assert.equal(afterDel.status, 302);
  assert.equal(afterDel.headers.location, "/banned");

  const afterDelProt = await apiJson(`/api/links/${protLink.json.id}/protected`, {
    method: "POST",
    headers: { Origin: "https://links.example.com" },
    body: { password: "Password123!" },
  });
  assert.equal(afterDelProt.status, 403);

  // Non-admin owner cannot edit or delete the detached banned link
  const ownerEdit = await apiJson(`/api/links/${pubLink.json.id}`, {
    method: "PATCH",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://clean.example" },
  });
  assert.equal(ownerEdit.status, 403);
});

test("6. Password-reset pages and API routes are disabled when DISALLOW_LOGIN_FORM=true", async () => {
  const oidcOnlyDb = path.join(tmpDir, "oidc-only-reset.sqlite");
  const script = `
    const assert = require("node:assert/strict");
    const crypto = require("node:crypto");
    const path = require("node:path");
    const mail = require("./server/mail");
    let resetEmails = 0;
    mail.resetPasswordToken = async () => { resetEmails += 1; };

    const knex = require("./server/knex");
    const { app } = require("./server/server");

    (async () => {
      await knex.migrate.latest({ directory: path.resolve("./server/migrations") });
      const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
      const url = "http://127.0.0.1:" + server.address().port;

      try {
        const adm = await fetch(url + "/api/auth/create-admin", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "oidconly@example.com", password: "StrongPassword123!" }),
        });
        assert.equal(adm.status, 201);

        const resetToken = crypto.randomUUID();
        const beforeRow = await knex("users").where({ email: "oidconly@example.com" }).first();
        await knex("users").where({ id: beforeRow.id }).update({
          reset_password_token: resetToken,
          reset_password_expires: "2099-01-01 00:00:00",
        });

        // GET /reset-password and GET /reset-password/:token redirect to /
        const rPage = await fetch(url + "/reset-password", { redirect: "manual", headers: { Accept: "text/html" } });
        assert.equal(rPage.status, 302);
        assert.equal(rPage.headers.get("location"), "/");

        const rTokPage = await fetch(url + "/reset-password/" + resetToken, { redirect: "manual", headers: { Accept: "text/html" } });
        assert.equal(rTokPage.status, 302);
        assert.equal(rTokPage.headers.get("location"), "/");

        // POST /api/auth/reset-password rejected with 400 and sends no email
        const rPost = await fetch(url + "/api/auth/reset-password", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "oidconly@example.com" }),
        });
        assert.equal(rPost.status, 400);
        assert.equal(resetEmails, 0);

        // POST /api/auth/new-password rejected with 400 and leaves password & token_version untouched
        const rNew = await fetch(url + "/api/auth/new-password", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            reset_password_token: resetToken,
            new_password: "NewPassword456!",
            repeat_password: "NewPassword456!",
          }),
        });
        assert.equal(rNew.status, 400);

        const afterRow = await knex("users").where({ id: beforeRow.id }).first();
        assert.equal(afterRow.password, beforeRow.password);
        assert.equal(afterRow.token_version, beforeRow.token_version);
      } finally {
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
        await new Promise((r) => server.close(r));
        await knex.destroy();
      }
    })();
  `;

  const res = await runIsolatedNode(script, {
    NODE_ENV: "production",
    JWT_SECRET: crypto.randomBytes(32).toString("hex"),
    DEFAULT_DOMAIN: "localhost:3000",
    DB_CLIENT: "better-sqlite3",
    DB_FILENAME: oidcOnlyDb,
    REDIS_ENABLED: "false",
    ENABLE_RATE_LIMIT: "false",
    MAIL_ENABLED: "true",
    DISALLOW_LOGIN_FORM: "true",
    NODE_APP_INSTANCE: "1",
  });
  assert.equal(res.code, 0, `OIDC-only password reset check failed:\n${res.stderr}\n${res.stdout}`);
});

test("7. Exhausted click-limit protected links do not run bcrypt or expose a password verification oracle", async () => {
  const created = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: {
      target: "https://secret.example.com/oracle-check",
      customurl: "oracle-prot",
      password: "CorrectPassword1!",
      max_clicks: 1,
    },
  });
  assert.equal(created.status, 201);

  // Consume the single allowed click
  const firstUnlock = await apiJson(`/api/links/${created.json.id}/protected`, {
    method: "POST",
    headers: { Origin: "https://links.example.com" },
    body: { password: "CorrectPassword1!" },
  });
  assert.equal(firstUnlock.status, 200);

  // Spy on bcrypt.compare to ensure it is NOT invoked for exhausted links
  let compareCalls = 0;
  const origCompare = bcrypt.compare;
  bcrypt.compare = async (...args) => {
    compareCalls += 1;
    return origCompare(...args);
  };

  try {
    const wrongAfterExhaust = await apiJson(`/api/links/${created.json.id}/protected`, {
      method: "POST",
      headers: { Origin: "https://links.example.com" },
      body: { password: "WrongPassword99!" },
    });
    const rightAfterExhaust = await apiJson(`/api/links/${created.json.id}/protected`, {
      method: "POST",
      headers: { Origin: "https://links.example.com" },
      body: { password: "CorrectPassword1!" },
    });

    assert.equal(wrongAfterExhaust.status, 400);
    assert.equal(rightAfterExhaust.status, 400);
    assert.deepEqual(wrongAfterExhaust.json, rightAfterExhaust.json);

    // Basic Auth redirect also skips bcrypt on exhausted protected link
    const basicWrong = await rawRequest("/oracle-prot", {
      headers: { Authorization: "Basic " + Buffer.from("u:WrongPassword99!").toString("base64") },
    });
    assert.equal(basicWrong.status, 302);
    assert.equal(basicWrong.headers.location, "/404");

    assert.equal(compareCalls, 0, "bcrypt.compare must not be called on click-exhausted links");
  } finally {
    bcrypt.compare = origCompare;
  }
});

test("8. POST /api/links with reuse:true continues reusing newest active link after older links are exhausted, expired, or banned", async () => {
  // 8a. Exhausted older link
  const firstExhausted = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://example.com/reuse-exhausted", customurl: "reuse-ex1", max_clicks: 1 },
  });
  assert.equal(firstExhausted.status, 201);
  const consume = await rawRequest("/reuse-ex1");
  assert.equal(consume.status, 302);

  const createdSecond = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://example.com/reuse-exhausted", reuse: true },
  });
  assert.equal(createdSecond.status, 201);
  assert.notEqual(createdSecond.json.id, firstExhausted.json.id);

  const reusedSecond = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://example.com/reuse-exhausted", reuse: true },
  });
  assert.equal(reusedSecond.status, 200);
  assert.equal(reusedSecond.json.id, createdSecond.json.id);

  // 8b. Banned older link
  const firstBanned = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://example.com/reuse-banned-chain" },
  });
  assert.equal(firstBanned.status, 201);
  assert.equal(
    (await apiJson(`/api/links/admin/ban/${firstBanned.json.id}`, {
      method: "POST",
      headers: { "x-api-key": adminApiKey },
      body: {},
    })).status,
    200
  );

  const activeAfterBan = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://example.com/reuse-banned-chain", reuse: true },
  });
  assert.equal(activeAfterBan.status, 201);
  assert.notEqual(activeAfterBan.json.id, firstBanned.json.id);

  const reusedAfterBan = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://example.com/reuse-banned-chain", reuse: true },
  });
  assert.equal(reusedAfterBan.status, 200);
  assert.equal(reusedAfterBan.json.id, activeAfterBan.json.id);

  // 8c. Expired older link
  const firstExpired = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://example.com/reuse-expired-chain", expire_in: "5m" },
  });
  assert.equal(firstExpired.status, 201);
  await knex("links").where({ uuid: firstExpired.json.id }).update({ expire_in: "2020-01-01 00:00:00" });

  const activeAfterExpire = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://example.com/reuse-expired-chain", reuse: true },
  });
  assert.equal(activeAfterExpire.status, 201);
  assert.notEqual(activeAfterExpire.json.id, firstExpired.json.id);

  const reusedAfterExpire = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://example.com/reuse-expired-chain", reuse: true },
  });
  assert.equal(reusedAfterExpire.status, 200);
  assert.equal(reusedAfterExpire.json.id, activeAfterExpire.json.id);
});

test("9. GET /api/links/check-slug rejects malformed domains with 400 and falls back to user.default_domain_id when omitted", async () => {
  // Malformed domain inputs must return 400 invalid_domain
  for (const qs of [
    "customurl=slug-x&domain=https://",
    "customurl=slug-x&domain=...",
    "customurl=slug-x&domain=%20%20%20",
    "customurl=slug-x&domain=a.example&domain=b.example",
  ]) {
    const res = await apiJson(`/api/links/check-slug?${qs}`, {
      headers: { "x-api-key": userApiKey },
    });
    assert.equal(res.status, 400, `Expected 400 for ${qs}, got ${res.status}`);
    assert.deepEqual(res.json, { available: false, reason: "invalid_domain" });
  }

  // User sets default_domain_id to custom domain
  const customDom = await apiJson("/api/domains", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { address: "def-slug.example.org" },
  });
  assert.equal(customDom.status, 200);

  const setDef = await apiJson("/api/users/default-domain", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { domain: "def-slug.example.org" },
  });
  assert.equal(setDef.status, 200);

  // Create default-only-taken on default domain and custom-only-taken on def-slug.example.org
  const onDefault = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://example.com/d1", customurl: "default-only-taken", domain: "links.example.com" },
  });
  assert.equal(onDefault.status, 201);

  const onCustom = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://example.com/c1", customurl: "custom-only-taken" },
  });
  assert.equal(onCustom.status, 201);
  assert.match(onCustom.json.link, /def-slug\.example\.org\/custom-only-taken$/);

  // Omitting domain checks user's default_domain_id (def-slug.example.org)
  const checkCustomTaken = await apiJson("/api/links/check-slug?customurl=custom-only-taken", {
    headers: { "x-api-key": userApiKey },
  });
  assert.equal(checkCustomTaken.status, 200);
  assert.deepEqual(checkCustomTaken.json, { available: false, reason: "taken" });

  const checkDefaultOnlyAvailOnCustom = await apiJson("/api/links/check-slug?customurl=default-only-taken", {
    headers: { "x-api-key": userApiKey },
  });
  assert.equal(checkDefaultOnlyAvailOnCustom.status, 200);
  assert.deepEqual(checkDefaultOnlyAvailOnCustom.json, { available: true, reason: "available" });

  // Explicitly passing default domain overrides default_domain_id
  const checkExplicitDefault = await apiJson(
    "/api/links/check-slug?customurl=default-only-taken&domain=links.example.com",
    { headers: { "x-api-key": userApiKey } }
  );
  assert.equal(checkExplicitDefault.status, 200);
  assert.deepEqual(checkExplicitDefault.json, { available: false, reason: "taken" });

  // Reset user default domain back to default
  await apiJson("/api/users/default-domain", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { domain: "" },
  });
});

test("10. Banned OIDC-bound users render an error on /login (no /logout loop) and clear cookie-session on OIDC failure", async () => {
  const oidcTmp = fs.mkdtempSync(path.join(os.tmpdir(), "dyslinks-oidc-banned-bound-"));
  const oidcDb = path.join(oidcTmp, "oidc-banned-bound.sqlite");

  function b64url(input) {
    return Buffer.from(input).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicJwk = { ...publicKey.export({ format: "jwk" }), kid: "bound-key-1", alg: "RS256", use: "sig" };
  const codes = new Map();
  let issuer = "";

  const idpServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, issuer);
    if (reqUrl.pathname === "/.well-known/openid-configuration") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/userinfo`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      }));
      return;
    }
    if (reqUrl.pathname === "/jwks") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ keys: [publicJwk] }));
      return;
    }
    if (reqUrl.pathname === "/token" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const params = new URLSearchParams(body);
        const rec = codes.get(params.get("code"));
        if (!rec) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_grant" }));
          return;
        }
        codes.delete(params.get("code"));
        const now = Math.floor(Date.now() / 1000);
        const h = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "bound-key-1" }));
        const p = b64url(JSON.stringify({ iss: issuer, sub: "bound-banned-sub", aud: "bound-client", iat: now, exp: now + 300, nonce: rec.nonce }));
        const sig = crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKey);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ access_token: "tok-bound-banned", token_type: "Bearer", expires_in: 300, id_token: `${h}.${p}.${b64url(sig)}` }));
      });
      return;
    }
    if (reqUrl.pathname === "/userinfo") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ sub: "bound-banned-sub", email: "bound-banned@example.com", email_verified: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => idpServer.listen(0, "127.0.0.1", r));
  issuer = `http://127.0.0.1:${idpServer.address().port}`;
  const freePort = await new Promise((r) => {
    const s = http.createServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); });
  });
  const appUrl = `http://127.0.0.1:${freePort}`;

  const childEnv = buildCleanChildEnv({
    NODE_ENV: "development",
    PORT: String(freePort),
    DEFAULT_DOMAIN: `127.0.0.1:${freePort}`,
    JWT_SECRET: crypto.randomBytes(32).toString("hex"),
    DB_CLIENT: "better-sqlite3",
    DB_FILENAME: oidcDb,
    REDIS_ENABLED: "false",
    DISALLOW_REGISTRATION: "true",
    OIDC_ENABLED: "true",
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: "bound-client",
    OIDC_CLIENT_SECRET: "bound-secret",
    OIDC_ALLOW_REGISTRATION: "false",
    NODE_APP_INSTANCE: "1",
  });

  let appProc;
  try {
    const knexBin = path.resolve(repoRoot, "node_modules/knex/bin/cli.js");
    await new Promise((resolve, reject) => {
      const m = spawn(process.execPath, [knexBin, "migrate:latest"], { cwd: repoRoot, env: childEnv, stdio: "pipe" });
      m.on("exit", (c) => (c === 0 ? resolve() : reject(new Error(`migrate exit ${c}`))));
    });

    const db = knexLib({ client: "better-sqlite3", connection: { filename: oidcDb }, useNullAsDefault: true });
    try {
      const pwHash = bcrypt.hashSync("Pass123456!", 10);
      await db("users").insert({
        email: "bound-banned@example.com",
        password: pwHash,
        role: "USER",
        verified: true,
        banned: true,
        oidc_issuer: issuer,
        oidc_sub: "bound-banned-sub",
      });
    } finally {
      await db.destroy();
    }

    appProc = spawn(process.execPath, [path.resolve(repoRoot, "server/server.js")], { cwd: repoRoot, env: childEnv, stdio: "pipe" });
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const h = await fetch(`${appUrl}/api/health`);
        if (h.status === 200) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true);

    async function doCallback(accept) {
      const init = await fetch(`${appUrl}/login/oidc`, { redirect: "manual", headers: { Accept: "text/html" } });
      assert.equal(init.status, 302);
      const loc = new URL(init.headers.get("location"));
      const cookie = init.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
      const code = crypto.randomBytes(12).toString("hex");
      codes.set(code, { nonce: loc.searchParams.get("nonce") });
      const cb = new URL(`${appUrl}/login/oidc`);
      cb.searchParams.set("code", code);
      cb.searchParams.set("state", loc.searchParams.get("state"));
      return fetch(cb, { redirect: "manual", headers: { Accept: accept, Cookie: cookie } });
    }

    // HTML request renders error on login page (NOT 302 /logout) and clears session cookie
    const htmlRes = await doCallback("text/html");
    assert.equal(htmlRes.status, 200);
    const htmlBody = await htmlRes.text();
    assert.match(htmlBody, /OIDC authentication failed\./);
    assert.equal(htmlRes.headers.get("location"), null);
    const clearedCookies = htmlRes.headers.getSetCookie();
    assert.ok(
      clearedCookies.some((c) => /^session=;/.test(c)),
      `Expected cleared session cookie on OIDC failure, got: ${JSON.stringify(clearedCookies)}`
    );

    // JSON request returns 401 and clears session cookie
    const jsonRes = await doCallback("application/json");
    assert.equal(jsonRes.status, 401);
    assert.ok(jsonRes.headers.getSetCookie().some((c) => /^session=;/.test(c)));
  } finally {
    if (appProc && appProc.exitCode === null && appProc.signalCode === null) {
      appProc.kill("SIGTERM");
      await new Promise((resolve) => {
        const t = setTimeout(() => {
          if (appProc.exitCode === null && appProc.signalCode === null) appProc.kill("SIGKILL");
          resolve();
        }, 2000);
        appProc.once("exit", () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    if (typeof idpServer.closeAllConnections === "function") idpServer.closeAllConnections();
    await new Promise((r) => idpServer.close(r));
    fs.rmSync(oidcTmp, { recursive: true, force: true });
  }
});

test("11. Clearing required target or address in PATCH /api/links/:id and /api/links/admin/:id is rejected", async () => {
  const created = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: {
      target: "https://example.com/req-fields",
      customurl: "req-fields-slug",
      description: "Original description",
    },
  });
  assert.equal(created.status, 201);
  const id = created.json.id;

  // JSON empty / whitespace / null target or address rejected with 400
  for (const payload of [
    { target: "", address: "req-fields-slug", description: "Changed" },
    { target: "   ", address: "req-fields-slug", description: "Changed" },
    { target: null, description: "Changed" },
    { target: "https://example.com/req-fields", address: "", description: "Changed" },
    { target: "https://example.com/req-fields", address: "   ", description: "Changed" },
    { address: null, description: "Changed" },
  ]) {
    const r = await apiJson(`/api/links/${id}`, {
      method: "PATCH",
      headers: { "x-api-key": userApiKey },
      body: payload,
    });
    assert.equal(r.status, 400, `Expected 400 for payload ${JSON.stringify(payload)}, got ${r.status}`);
  }

  // Admin PATCH also rejects empty target and empty address
  for (const payload of [
    { target: "", description: "Admin changed" },
    { address: "", description: "Admin changed" },
  ]) {
    const r = await apiJson(`/api/links/admin/${id}`, {
      method: "PATCH",
      headers: { "x-api-key": adminApiKey },
      body: payload,
    });
    assert.equal(r.status, 400, `Expected 400 for admin payload ${JSON.stringify(payload)}, got ${r.status}`);
  }

  // HTMX form submission with cleared target renders field error and does NOT update description
  const htmxEmptyTarget = await rawRequest(`/api/links/${id}`, {
    method: "PATCH",
    headers: {
      Accept: "text/html",
      "HX-Request": "true",
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: `token=${userToken}`,
      Origin: "https://links.example.com",
    },
    body: new URLSearchParams({
      target: "",
      address: "req-fields-slug",
      description: "Should not save",
    }).toString(),
  });
  assert.equal(htmxEmptyTarget.status, 200);
  assert.match(htmxEmptyTarget.body, /Target is missing\./);
  assert.doesNotMatch(htmxEmptyTarget.body, /Link has been updated\./);

  // HTMX form submission with cleared address renders field error and does NOT update description
  const htmxEmptyAddress = await rawRequest(`/api/links/${id}`, {
    method: "PATCH",
    headers: {
      Accept: "text/html",
      "HX-Request": "true",
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: `token=${userToken}`,
      Origin: "https://links.example.com",
    },
    body: new URLSearchParams({
      target: "https://example.com/req-fields",
      address: "",
      description: "Should not save",
    }).toString(),
  });
  assert.equal(htmxEmptyAddress.status, 200);
  assert.match(htmxEmptyAddress.body, /Custom URL is missing\./);
  assert.doesNotMatch(htmxEmptyAddress.body, /Link has been updated\./);

  // Verify DB was not modified by any of the invalid edits
  const unchangedRow = await knex("links").where({ uuid: id }).first();
  assert.equal(unchangedRow.description, "Original description");
  assert.equal(unchangedRow.target, "https://example.com/req-fields");
  assert.equal(unchangedRow.address, "req-fields-slug");

  // Omitting target & address in a partial JSON PATCH still works cleanly
  const partialOk = await apiJson(`/api/links/${id}`, {
    method: "PATCH",
    headers: { "x-api-key": userApiKey },
    body: { description: "Partial update ok" },
  });
  assert.equal(partialOk.status, 200);
  assert.equal(partialOk.json.description, "Partial update ok");
});

test("12. POST /api/auth/change-email avoids enumerating other users' email addresses while rejecting own current email", async () => {
  const ceEnumDb = path.join(tmpDir, "ce-enum.sqlite");
  const script = `
    const assert = require("node:assert/strict");
    const path = require("node:path");
    const mail = require("./server/mail");
    const sentTo = [];
    mail.changeEmail = async (u) => { sentTo.push(u.email); };

    const knex = require("./server/knex");
    const { app } = require("./server/server");

    (async () => {
      await knex.migrate.latest({ directory: path.resolve("./server/migrations") });
      const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
      const url = "http://127.0.0.1:" + server.address().port;

      try {
        const adm = await (await fetch(url + "/api/auth/create-admin", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "adm-ce@example.com", password: "StrongPassword123!" }),
        })).json();
        const key = (await (await fetch(url + "/api/auth/apikey", {
          method: "POST",
          headers: { Cookie: "token=" + adm.token, Origin: url, Accept: "application/json" },
        })).json()).apikey;

        await fetch(url + "/api/users/admin", {
          method: "POST",
          headers: { "x-api-key": key, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "other-ce@example.com", password: "OtherPassword123!", verified: true }),
        });

        // Changing to own current email returns 400
        const sameRes = await fetch(url + "/api/auth/change-email", {
          method: "POST",
          headers: { Cookie: "token=" + adm.token, Origin: url, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "adm-ce@example.com", password: "StrongPassword123!" }),
        });
        assert.equal(sameRes.status, 400);

        // Changing to another existing user's email returns generic 200 without sending mail or setting token
        const takenRes = await fetch(url + "/api/auth/change-email", {
          method: "POST",
          headers: { Cookie: "token=" + adm.token, Origin: url, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "other-ce@example.com", password: "StrongPassword123!" }),
        });
        assert.equal(takenRes.status, 200);
        const takenBody = await takenRes.json();
        assert.equal(sentTo.length, 0);
        const rowAfterTaken = await knex("users").where({ email: "adm-ce@example.com" }).first();
        assert.equal(rowAfterTaken.change_email_token, null);

        // Changing to an available email returns identical 200 response AND sends mail
        const availRes = await fetch(url + "/api/auth/change-email", {
          method: "POST",
          headers: { Cookie: "token=" + adm.token, Origin: url, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "brandnew-ce@example.com", password: "StrongPassword123!" }),
        });
        assert.equal(availRes.status, 200);
        assert.deepEqual(await availRes.json(), takenBody);
        assert.deepEqual(sentTo, ["brandnew-ce@example.com"]);
        const rowAfterAvail = await knex("users").where({ email: "adm-ce@example.com" }).first();
        assert.ok(rowAfterAvail.change_email_token);
        assert.equal(rowAfterAvail.change_email_address, "brandnew-ce@example.com");
      } finally {
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
        await new Promise((r) => server.close(r));
        await knex.destroy();
      }
    })();
  `;

  const res = await runIsolatedNode(script, {
    NODE_ENV: "production",
    JWT_SECRET: crypto.randomBytes(32).toString("hex"),
    DEFAULT_DOMAIN: "localhost:3000",
    DB_CLIENT: "better-sqlite3",
    DB_FILENAME: ceEnumDb,
    REDIS_ENABLED: "false",
    ENABLE_RATE_LIMIT: "false",
    MAIL_ENABLED: "true",
    NODE_APP_INSTANCE: "1",
  });
  assert.equal(res.code, 0, `change-email anti-enum test failed:\n${res.stderr}\n${res.stdout}`);
});
