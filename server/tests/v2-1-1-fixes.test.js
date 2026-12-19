const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const EventEmitter = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const vm = require("node:vm");
const bcrypt = require("bcryptjs");
const knexLib = require("knex");

const repoRoot = path.resolve(__dirname, "../..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dyslinks-v211-"));
const dbFile = path.join(tmpDir, "v211.sqlite");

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
const query = require("../queries");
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

test("1. Non-standard NODE_ENV (staging/prod) fails closed for JWT_SECRET, Secure cookies, CSP, HSTS, and verifyOrigin", async () => {
  for (const nodeEnv of ["staging", "prod"]) {
    const weakCheck = await runIsolatedNode(
      `require("./server/env");`,
      {
        NODE_ENV: nodeEnv,
        JWT_SECRET: "short-weak",
      }
    );
    assert.notEqual(weakCheck.code, 0, `Expected NODE_ENV=${nodeEnv} to reject weak JWT_SECRET`);
    assert.match(weakCheck.stderr, /JWT_SECRET must be a strong random string/);

    const envFlagCheck = await runIsolatedNode(
      `
      const assert = require("node:assert/strict");
      const env = require("./server/env");
      assert.equal(env.isProd, true);
      assert.equal(env.isDev, false);
      assert.equal(env.isTest, false);
      `,
      {
        NODE_ENV: nodeEnv,
        JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      }
    );
    assert.equal(envFlagCheck.code, 0, `env check failed for ${nodeEnv}: ${envFlagCheck.stderr}`);
  }

  const stagingDb = path.join(tmpDir, "staging-prod.sqlite");
  const stagingCheck = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const http = require("node:http");
    const path = require("node:path");
    const knex = require("./server/knex");
    const { app } = require("./server/server");

    (async () => {
      await knex.migrate.latest({ directory: path.resolve("./server/migrations") });
      const server = await new Promise((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
      });
      const port = server.address().port;
      const reqHttp = (pathname, { method = "GET", headers = {}, body = null } = {}) =>
        new Promise((resolve, reject) => {
          const req = http.request({ hostname: "127.0.0.1", port, path: pathname, method, headers }, (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (d) => (text += d));
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
          });
          req.on("error", reject);
          if (body !== null && body !== undefined) req.write(body);
          req.end();
        });

      try {
        const createAdmin = await reqHttp("/api/auth/create-admin", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", Host: "links.example.com" },
          body: JSON.stringify({ email: "stagingadmin@example.com", password: "StagingPassword123!" }),
        });
        assert.equal(createAdmin.status, 201);
        const token = JSON.parse(createAdmin.text).token;

        const loginPage = await reqHttp("/login", {
          headers: { Accept: "text/html", Host: "links.example.com" },
        });
        assert.equal(loginPage.status, 200);
        assert.match(loginPage.headers["content-security-policy"] || "", /upgrade-insecure-requests/);
        assert.ok(loginPage.headers["strict-transport-security"]);

        const htmlLogin = await reqHttp("/api/auth/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/html",
            Host: "links.example.com",
            Origin: "https://links.example.com",
          },
          body: JSON.stringify({ email: "stagingadmin@example.com", password: "StagingPassword123!" }),
        });
        assert.equal(htmlLogin.status, 200);
        const setCookies = htmlLogin.headers["set-cookie"] || [];
        assert.ok(setCookies.some((c) => /^token=/.test(c) && /;\\s*Secure/i.test(c)), "Expected Secure cookie in staging");

        const badOrigin = await reqHttp("/api/auth/apikey", {
          method: "POST",
          headers: {
            Accept: "application/json",
            Cookie: "token=" + token,
            Host: "links.example.com",
            Origin: "http://links.example.com",
          },
        });
        assert.equal(badOrigin.status, 403);
      } finally {
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        await knex.destroy();
      }
    })();
    `,
    {
      NODE_ENV: "staging",
      JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      DEFAULT_DOMAIN: "links.example.com",
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: stagingDb,
      REDIS_ENABLED: "false",
      ENABLE_RATE_LIMIT: "false",
      NODE_APP_INSTANCE: "1",
    }
  );
  assert.equal(stagingCheck.code, 0, `staging production controls test failed:\n${stagingCheck.stderr}`);
});

test("2. Non-local production DEFAULT_DOMAIN enforces Secure cookies, CSP, HTTPS Origin, while allowing HTTP custom domains when CUSTOM_DOMAIN_USE_HTTPS=false", async () => {
  const prodDb = path.join(tmpDir, "prod-nonlocal.sqlite");
  const script = `
    const assert = require("node:assert/strict");
    const http = require("node:http");
    const path = require("node:path");
    const knex = require("./server/knex");
    const { app } = require("./server/server");

    (async () => {
      await knex.migrate.latest({ directory: path.resolve("./server/migrations") });
      const server = await new Promise((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
      });
      const port = server.address().port;
      const url = "http://127.0.0.1:" + port;
      const reqHttp = (pathname, { method = "GET", headers = {}, body = null } = {}) =>
        new Promise((resolve, reject) => {
          const req = http.request({ hostname: "127.0.0.1", port, path: pathname, method, headers }, (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (d) => (text += d));
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
          });
          req.on("error", reject);
          if (body !== null && body !== undefined) req.write(body);
          req.end();
        });

      try {
        // Admin creation on non-local DEFAULT_DOMAIN sets Secure cookie on login
        const createAdmin = await reqHttp("/api/auth/create-admin", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Host: "links.example.com",
          },
          body: JSON.stringify({ email: "prodadmin@example.com", password: "ProdPassword123!" }),
        });
        assert.equal(createAdmin.status, 201);
        const adminToken = JSON.parse(createAdmin.text).token;

        const loginRes = await reqHttp("/api/auth/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Host: "links.example.com",
            Origin: "https://links.example.com",
          },
          body: JSON.stringify({ email: "prodadmin@example.com", password: "ProdPassword123!" }),
        });
        assert.equal(loginRes.status, 200);

        // HTML login sets Secure cookie
        const htmlLogin = await reqHttp("/api/auth/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/html",
            Host: "links.example.com",
            Origin: "https://links.example.com",
          },
          body: JSON.stringify({ email: "prodadmin@example.com", password: "ProdPassword123!" }),
        });
        assert.equal(htmlLogin.status, 200);
        const setCookies = htmlLogin.headers["set-cookie"] || [];
        assert.ok(setCookies.some((c) => /^token=/.test(c) && /;\\s*Secure/i.test(c)), "Expected Secure cookie in prod");

        // CSP on DEFAULT_DOMAIN includes upgrade-insecure-requests and HSTS
        const loginPage = await reqHttp("/login", {
          headers: { Accept: "text/html", Host: "links.example.com" },
        });
        assert.match(loginPage.headers["content-security-policy"] || "", /upgrade-insecure-requests/);
        assert.ok(loginPage.headers["strict-transport-security"]);

        // verifyOrigin rejects http:// Origin for DEFAULT_DOMAIN
        const badOriginDefault = await reqHttp("/api/auth/apikey", {
          method: "POST",
          headers: {
            Accept: "application/json",
            Cookie: "token=" + adminToken,
            Host: "links.example.com",
            Origin: "http://links.example.com",
          },
        });
        assert.equal(badOriginDefault.status, 403);

        // verifyOrigin accepts https:// Origin for DEFAULT_DOMAIN
        const goodOriginDefault = await reqHttp("/api/auth/apikey", {
          method: "POST",
          headers: {
            Accept: "application/json",
            Cookie: "token=" + adminToken,
            Host: "links.example.com",
            Origin: "https://links.example.com",
          },
        });
        assert.equal(goodOriginDefault.status, 201);
        const apiKey = JSON.parse(goodOriginDefault.text).apikey;

        // Add custom domain and password-protected link on it
        const domRes = await reqHttp("/api/domains/admin", {
          method: "POST",
          headers: {
            "x-api-key": apiKey,
            "Content-Type": "application/json",
            Accept: "application/json",
            Host: "links.example.com",
          },
          body: JSON.stringify({ address: "custom.example.org", shared: true }),
        });
        assert.equal(domRes.status, 200);

        const linkRes = await reqHttp("/api/links", {
          method: "POST",
          headers: {
            "x-api-key": apiKey,
            "Content-Type": "application/json",
            Accept: "application/json",
            Host: "links.example.com",
          },
          body: JSON.stringify({
            target: "https://example.org/custom-prot",
            customurl: "cprot",
            domain: "custom.example.org",
            password: "CustomPassword1!",
          }),
        });
        assert.equal(linkRes.status, 201);
        const linkUuid = JSON.parse(linkRes.text).id;

        // Custom domain page with CUSTOM_DOMAIN_USE_HTTPS=false omits upgrade-insecure-requests & HSTS
        const customGet = await reqHttp("/cprot", {
          headers: { Accept: "text/html", Host: "custom.example.org" },
        });
        assert.equal(customGet.status, 200);
        assert.doesNotMatch(customGet.headers["content-security-policy"] || "", /upgrade-insecure-requests/);
        assert.equal(customGet.headers["strict-transport-security"], undefined);

        // POST /api/links/:id/protected accepts http:// Origin matching custom domain when CUSTOM_DOMAIN_USE_HTTPS=false
        const unlockBody = JSON.stringify({ password: "CustomPassword1!" });
        const unlockRes = await reqHttp("/api/links/" + linkUuid + "/protected", {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            Host: "custom.example.org",
            Origin: "http://custom.example.org",
          },
          body: unlockBody,
        });
        assert.equal(unlockRes.status, 200);
        assert.equal(JSON.parse(unlockRes.text).target, "https://example.org/custom-prot");
      } finally {
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        await knex.destroy();
      }
    })();
  `;

  const res = await runIsolatedNode(script, {
    NODE_ENV: "production",
    JWT_SECRET: crypto.randomBytes(32).toString("hex"),
    DEFAULT_DOMAIN: "links.example.com",
    CUSTOM_DOMAIN_USE_HTTPS: "false",
    DB_CLIENT: "better-sqlite3",
    DB_FILENAME: prodDb,
    REDIS_ENABLED: "false",
    ENABLE_RATE_LIMIT: "false",
    NODE_APP_INSTANCE: "1",
  });
  assert.equal(res.code, 0, `Prod non-local test failed:\n${res.stderr}\n${res.stdout}`);
});

test("3. Stale recovery and email-change tokens are invalidated on password/email updates, and newPassword verifies unverified accounts", async () => {
  // 3a. changePassword clears pending change_email_* and reset_password_* tokens
  const u1 = await createAndAuthUser("stale1@example.com", "StalePass123!");
  const ceToken1 = crypto.randomUUID();
  const rpToken1 = crypto.randomUUID();
  await knex("users").where({ id: u1.id }).update({
    change_email_address: "hijack1@example.com",
    change_email_token: ceToken1,
    change_email_expires: "2099-01-01 00:00:00",
    reset_password_token: rpToken1,
    reset_password_expires: "2099-01-01 00:00:00",
  });

  const chgPw = await jsonRequest("/api/auth/change-password", {
    method: "POST",
    headers: { Cookie: `token=${u1.token}`, Origin: baseUrl },
    body: { currentpassword: "StalePass123!", newpassword: "StalePass456!" },
  });
  assert.equal(chgPw.status, 200);

  const u1After = await knex("users").where({ id: u1.id }).first();
  assert.equal(u1After.change_email_token, null);
  assert.equal(u1After.change_email_expires, null);
  assert.equal(u1After.change_email_address, null);
  assert.equal(u1After.reset_password_token, null);
  assert.equal(u1After.reset_password_expires, null);

  // 3b. newPassword clears change_email_*, marks verified=true, and clears verification_* even when unverified
  const unvHash = bcrypt.hashSync("UnvPassword123!", 10);
  const rpToken2 = crypto.randomUUID();
  const ceToken2 = crypto.randomUUID();
  await knex("users").insert({
    email: "unvreset@example.com",
    password: unvHash,
    role: "USER",
    verified: false,
    verification_token: crypto.randomUUID(),
    verification_expires: "2099-01-01 00:00:00",
    reset_password_token: rpToken2,
    reset_password_expires: "2099-01-01 00:00:00",
    change_email_address: "hijack2@example.com",
    change_email_token: ceToken2,
    change_email_expires: "2099-01-01 00:00:00",
  });

  const resetRes = await jsonRequest("/api/auth/new-password", {
    method: "POST",
    body: {
      reset_password_token: rpToken2,
      new_password: "UnvNewPassword123!",
      repeat_password: "UnvNewPassword123!",
    },
  });
  assert.equal(resetRes.status, 200);

  const u2After = await knex("users").where({ email: "unvreset@example.com" }).first();
  assert.equal(Boolean(u2After.verified), true);
  assert.equal(u2After.verification_token, null);
  assert.equal(u2After.verification_expires, null);
  assert.equal(u2After.change_email_token, null);
  assert.equal(u2After.change_email_address, null);

  const loginAfterReset = await jsonRequest("/api/auth/login", {
    method: "POST",
    body: { email: "unvreset@example.com", password: "UnvNewPassword123!" },
  });
  assert.equal(loginAfterReset.status, 200);

  // 3c. changeEmailConfirm clears pending reset_password_* tokens
  const u3 = await createAndAuthUser("stale3@example.com", "StalePass123!");
  const ceToken3 = crypto.randomUUID();
  const rpToken3 = crypto.randomUUID();
  await knex("users").where({ id: u3.id }).update({
    change_email_address: "stale3-new@example.com",
    change_email_token: ceToken3,
    change_email_expires: "2099-01-01 00:00:00",
    reset_password_token: rpToken3,
    reset_password_expires: "2099-01-01 00:00:00",
  });

  const chgEmailConfirm = await jsonRequest("/api/auth/verify-email", {
    method: "POST",
    body: { change_email_token: ceToken3 },
  });
  assert.equal(chgEmailConfirm.status, 200);

  const u3After = await knex("users").where({ id: u3.id }).first();
  assert.equal(u3After.email, "stale3-new@example.com");
  assert.equal(u3After.reset_password_token, null);
  assert.equal(u3After.reset_password_expires, null);
});

test("4. GET /verify and GET /verify-email are read-only confirmation pages; POST mutates state and enforces verifyOrigin", async () => {
  // 4a. Account verification GET -> POST
  const vToken = crypto.randomUUID();
  const vPassHash = bcrypt.hashSync("VerifyUser123!", 10);
  await knex("users").insert({
    email: "getpostverify@example.com",
    password: vPassHash,
    role: "USER",
    verified: false,
    verification_token: vToken,
    verification_expires: "2099-01-01 00:00:00",
  });

  const getVerify = await rawRequest(`/verify/${vToken}`, {
    headers: { Host: "localhost:3000", Accept: "text/html" },
  });
  assert.equal(getVerify.status, 200);
  assert.match(getVerify.body, /action="\/api\/auth\/verify"/);
  assert.match(getVerify.body, new RegExp(`value="${vToken}"`));
  assert.equal((getVerify.headers["set-cookie"] || []).some((c) => /^token=[^;]/.test(c)), false);

  const headVerify = await rawRequest(`/verify/${vToken}`, {
    method: "HEAD",
    headers: { Host: "localhost:3000" },
  });
  assert.equal(headVerify.status, 200);

  const rowBeforePost = await knex("users").where({ email: "getpostverify@example.com" }).first();
  assert.equal(Boolean(rowBeforePost.verified), false);
  assert.equal(rowBeforePost.verification_token, vToken);

  const crossSitePost = await rawRequest("/api/auth/verify", {
    method: "POST",
    headers: {
      Host: "localhost:3000",
      Accept: "text/html",
      "Content-Type": "application/x-www-form-urlencoded",
      "Sec-Fetch-Site": "cross-site",
    },
    body: new URLSearchParams({ verification_token: vToken }).toString(),
  });
  assert.equal(crossSitePost.status, 403);

  const postVerify = await rawRequest("/api/auth/verify", {
    method: "POST",
    headers: {
      Host: "localhost:3000",
      Accept: "text/html",
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "http://localhost:3000",
    },
    body: new URLSearchParams({ verification_token: vToken }).toString(),
  });
  assert.equal(postVerify.status, 200);
  assert.match(postVerify.body, /Your account has been verified/);
  assert.ok((postVerify.headers["set-cookie"] || []).some((c) => /^token=[^;]/.test(c)));

  const rowAfterPost = await knex("users").where({ email: "getpostverify@example.com" }).first();
  assert.equal(Boolean(rowAfterPost.verified), true);
  assert.equal(rowAfterPost.verification_token, null);

  // 4b. Change-email GET -> POST
  const ceUser = await createAndAuthUser("ce-getpost@example.com", "CePass123!");
  const ceToken = crypto.randomUUID();
  await knex("users").where({ id: ceUser.id }).update({
    change_email_address: "ce-updated@example.com",
    change_email_token: ceToken,
    change_email_expires: "2099-01-01 00:00:00",
  });

  const getChg = await rawRequest(`/verify-email/${ceToken}`, {
    headers: { Host: "localhost:3000", Accept: "text/html", Cookie: `token=${ceUser.token}` },
  });
  assert.equal(getChg.status, 200);
  assert.match(getChg.body, /action="\/api\/auth\/verify-email"/);
  assert.match(getChg.body, /ce-updated@example\.com/);
  assert.equal((await knex("users").where({ id: ceUser.id }).first()).email, "ce-getpost@example.com");

  const postChg = await rawRequest("/api/auth/verify-email", {
    method: "POST",
    headers: {
      Host: "localhost:3000",
      Accept: "text/html",
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "http://localhost:3000",
    },
    body: new URLSearchParams({ change_email_token: ceToken }).toString(),
  });
  assert.equal(postChg.status, 200);
  assert.match(postChg.body, /Email address is verified/);
  assert.equal((postChg.headers["set-cookie"] || []).some((c) => /^token=[^;]/.test(c)), false);
  assert.equal((await knex("users").where({ id: ceUser.id }).first()).email, "ce-updated@example.com");

  // Authenticated change-email POST with active matching session cookie refreshes session cookie
  const ceUserAuthed = await createAndAuthUser("ce-authed@example.com", "CePass123!");
  const ceTokenAuthed = crypto.randomUUID();
  await knex("users").where({ id: ceUserAuthed.id }).update({
    change_email_address: "ce-authed-updated@example.com",
    change_email_token: ceTokenAuthed,
    change_email_expires: "2099-01-01 00:00:00",
  });

  const postChgAuthed = await rawRequest("/api/auth/verify-email", {
    method: "POST",
    headers: {
      Host: "localhost:3000",
      Accept: "text/html",
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "http://localhost:3000",
      Cookie: `token=${ceUserAuthed.token}`,
    },
    body: new URLSearchParams({ change_email_token: ceTokenAuthed }).toString(),
  });
  assert.equal(postChgAuthed.status, 200);
  assert.match(postChgAuthed.body, /Email address is verified/);
  assert.ok((postChgAuthed.headers["set-cookie"] || []).some((c) => /^token=[^;]/.test(c)));
  assert.equal((await knex("users").where({ id: ceUserAuthed.id }).first()).email, "ce-authed-updated@example.com");
});

test("5. POST /api/auth/signup with MAIL_ENABLED=true avoids registered email enumeration", async () => {
  const signupDb = path.join(tmpDir, "signup-enum.sqlite");
  const script = `
    const assert = require("node:assert/strict");
    const path = require("node:path");
    const mail = require("./server/mail");
    let sentCount = 0;
    mail.verification = async () => { sentCount += 1; };

    const knex = require("./server/knex");
    const { app } = require("./server/server");

    (async () => {
      await knex.migrate.latest({ directory: path.resolve("./server/migrations") });
      const server = await new Promise((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
      });
      const url = "http://127.0.0.1:" + server.address().port;

      try {
        // Seed admin
        const adm = await fetch(url + "/api/auth/create-admin", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "adm@example.com", password: "StrongPassword123!" }),
        });
        assert.equal(adm.status, 201);

        // New signup -> 201 and sends 1 email
        const s1 = await fetch(url + "/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "newuser@example.com", password: "StrongPassword123!" }),
        });
        assert.equal(s1.status, 201);
        const b1 = await s1.json();
        assert.equal(sentCount, 1);

        // Existing unverified user with WRONG password -> identical 201 without sending email
        const s2 = await fetch(url + "/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "newuser@example.com", password: "WrongPassword999!" }),
        });
        assert.equal(s2.status, 201);
        assert.deepEqual(await s2.json(), b1);
        assert.equal(sentCount, 1);

        // Existing admin (verified) -> identical 201 without sending email
        const s3 = await fetch(url + "/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "adm@example.com", password: "StrongPassword123!" }),
        });
        assert.equal(s3.status, 201);
        assert.deepEqual(await s3.json(), b1);
        assert.equal(sentCount, 1);

        // Existing unverified user with MATCHING password -> identical 201 and resends verification email
        const s4 = await fetch(url + "/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "newuser@example.com", password: "StrongPassword123!" }),
        });
        assert.equal(s4.status, 201);
        assert.deepEqual(await s4.json(), b1);
        assert.equal(sentCount, 2);
      } finally {
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        await knex.destroy();
      }
    })();
  `;

  const res = await runIsolatedNode(script, {
    NODE_ENV: "production",
    JWT_SECRET: crypto.randomBytes(32).toString("hex"),
    DEFAULT_DOMAIN: "localhost:3000",
    DB_CLIENT: "better-sqlite3",
    DB_FILENAME: signupDb,
    REDIS_ENABLED: "false",
    ENABLE_RATE_LIMIT: "false",
    DISALLOW_REGISTRATION: "false",
    MAIL_ENABLED: "true",
    NODE_APP_INSTANCE: "1",
  });
  assert.equal(res.code, 0, `Signup anti-enum failed:\n${res.stderr}\n${res.stdout}`);
});

test("6. auth.admin returns 403 for non-admins and cross-user IDOR is blocked on links and domains", async () => {
  const adminEndpoints = [
    ["GET", "/api/links/admin"],
    ["GET", "/api/users/admin"],
    ["POST", "/api/users/admin", { email: "x@example.com", password: "Password123!" }],
    ["DELETE", `/api/users/admin/${userBId}`],
    ["POST", `/api/users/admin/ban/${userBId}`, {}],
    ["GET", "/api/domains/admin"],
    ["POST", "/api/domains/admin", { address: "evil-admin.example.org" }],
    ["DELETE", "/api/domains/admin/1"],
    ["POST", "/api/domains/admin/ban/1", {}],
    ["POST", "/api/domains/admin/share/1"],
    ["PATCH", `/api/links/admin/${crypto.randomUUID()}`, { target: "https://example.com" }],
    ["POST", `/api/links/admin/ban/${crypto.randomUUID()}`, {}],
  ];

  for (const [method, url, body] of adminEndpoints) {
    const r = await jsonRequest(url, {
      method,
      headers: { "x-api-key": userAApiKey },
      ...(body !== undefined ? { body } : {}),
    });
    assert.equal(r.status, 403, `Expected 403 for ${method} ${url}, got ${r.status}: ${r.text}`);
  }

  // User A creates a link & custom domain; User B cannot view stats, patch, or delete them
  const linkA = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { target: "https://example.com/idor-a" },
  });
  assert.equal(linkA.status, 201);

  const domA = await jsonRequest("/api/domains", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { address: "idor-a.example.org" },
  });
  assert.equal(domA.status, 200);

  assert.equal(
    (await jsonRequest(`/api/links/${linkA.json.id}/stats`, { headers: { "x-api-key": userBApiKey } })).status,
    404
  );
  assert.equal(
    (await jsonRequest(`/api/links/${linkA.json.id}`, {
      method: "PATCH",
      headers: { "x-api-key": userBApiKey },
      body: { target: "https://evil.example.org" },
    })).status,
    404
  );
  assert.equal(
    (await jsonRequest(`/api/links/${linkA.json.id}`, {
      method: "DELETE",
      headers: { "x-api-key": userBApiKey },
    })).status,
    404
  );
  assert.equal(
    (await jsonRequest(`/api/domains/${domA.json.id}`, {
      method: "DELETE",
      headers: { "x-api-key": userBApiKey },
    })).status,
    400
  );
});

test("7. User deletion error schema ({ error }), JSON self-delete cookie clearing, and bootstrap_secret header fallback", async () => {
  // Missing user & self-delete return { error }, not { message }
  const missingDel = await jsonRequest("/api/users/admin/999999", {
    method: "DELETE",
    headers: { "x-api-key": adminApiKey },
  });
  assert.equal(missingDel.status, 400);
  assert.equal(typeof missingDel.json.error, "string");
  assert.equal(missingDel.json.message, undefined);

  const selfAdminDel = await jsonRequest("/api/users/admin/1", {
    method: "DELETE",
    headers: { "x-api-key": adminApiKey },
  });
  assert.equal(selfAdminDel.status, 400);
  assert.equal(typeof selfAdminDel.json.error, "string");
  assert.equal(selfAdminDel.json.message, undefined);

  // Self-deletion via JSON clears token cookie
  const victim = await createAndAuthUser("selfdel-json@example.com", "SelfDelPass123!");
  const delRes = await fetch(`${baseUrl}/api/users/delete`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Cookie: `token=${victim.token}`,
      Origin: baseUrl,
    },
    body: JSON.stringify({ password: "SelfDelPass123!" }),
  });
  assert.equal(delRes.status, 200);
  const cookies = delRes.headers.getSetCookie();
  assert.ok(cookies.some((c) => /^token=;/.test(c)), "Expected token cookie cleared on JSON self-delete");

  // bootstrap_secret empty string in body falls back to x-bootstrap-secret header
  const bsDb = path.join(tmpDir, "bootstrap-fallback.sqlite");
  const bsRes = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const path = require("node:path");
    const knex = require("./server/knex");
    const { app } = require("./server/server");
    (async () => {
      await knex.migrate.latest({ directory: path.resolve("./server/migrations") });
      const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
      const url = "http://127.0.0.1:" + server.address().port;
      try {
        const res = await fetch(url + "/api/auth/create-admin", {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "x-bootstrap-secret": "top-secret-bootstrap",
          },
          body: JSON.stringify({ email: "bs@example.com", password: "StrongPassword123!", bootstrap_secret: "" }),
        });
        assert.equal(res.status, 201);
      } finally {
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
        await new Promise((r) => server.close(r));
        await knex.destroy();
      }
    })();
    `,
    {
      NODE_ENV: "production",
      JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      ADMIN_BOOTSTRAP_SECRET: "top-secret-bootstrap",
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: bsDb,
      REDIS_ENABLED: "false",
      ENABLE_RATE_LIMIT: "false",
      NODE_APP_INSTANCE: "1",
    }
  );
  assert.equal(bsRes.code, 0, `bootstrap header fallback failed:\n${bsRes.stderr}`);
});

test("8. Subdomain ban enforcement, bannedHost DNS SSRF/host blocking, IPv6 hardening, // domain rejection, and Punycode IDN TLDs", async () => {
  // 8a. Banning parent domain blocks subdomains
  await jsonRequest("/api/domains/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { address: "banned-parent.example", banned: true },
  });

  const subRes = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { target: "https://deep.sub.banned-parent.example/phish" },
  });
  assert.equal(subRes.status, 400);
  assert.match(subRes.json.error, /Domain is banned/i);

  const deepSubRes = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { target: "https://a.b.c.d.e.f.g.h.i.j.banned-parent.example/phish" },
  });
  assert.equal(deepSubRes.status, 400);
  assert.match(deepSubRes.json.error, /Domain is banned/i);

  // 8b. //example.com rejected by POST /api/domains/admin (never inserts empty address)
  const slashRes = await jsonRequest("/api/domains/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { address: "//example.com" },
  });
  assert.equal(slashRes.status, 400);
  const emptyDom = await knex("domains").where({ address: "" }).first();
  assert.equal(emptyDom, undefined);

  // Port-bearing DEFAULT_DOMAIN rejects bare hostname in addDomainAdmin
  const portDefaultCheck = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const validators = require("./server/handlers/validators.handler");
    const helpers = require("./server/handlers/helpers.handler");
    (async () => {
      const req = { body: { address: "links.example.com" }, params: {}, query: {}, headers: {}, user: { id: 1, admin: true } };
      const res = { locals: {} };
      for (const mw of validators.addDomainAdmin) {
        await new Promise((resolve, reject) => mw(req, res, (e) => e ? reject(e) : resolve()));
      }
      assert.throws(() => helpers.verify(req, res, () => {}), /default domain/i);
    })();
    `,
    {
      NODE_ENV: "production",
      JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      DEFAULT_DOMAIN: "links.example.com:8080",
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: path.join(tmpDir, "port-default-dom.sqlite"),
      REDIS_ENABLED: "false",
    }
  );
  assert.equal(portDefaultCheck.code, 0, `port DEFAULT_DOMAIN domain check failed:\n${portDefaultCheck.stderr}`);

  // 8c. Punycode IDN TLDs are allowed by isSafeUrl and link creation
  assert.equal(utils.isSafeUrl("https://example.xn--p1ai/path"), true);
  const idnLink = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { target: "https://example.xn--p1ai/idn-path" },
  });
  assert.equal(idnLink.status, 201);

  // 8d. IPv6 transitional/expanded checks without false positives
  assert.equal(utils.isPrivateHostname("0:0:0:0:0:0:0:1"), true);
  assert.equal(utils.isPrivateHostname("::127.0.0.1"), true);
  assert.equal(utils.isPrivateHostname("::ffff:127.0.0.1"), true);
  assert.equal(utils.isPrivateHostname("64:ff9b::10.0.0.1"), true);
  assert.equal(utils.isPrivateHostname("fc00::1"), true);
  assert.equal(utils.isPrivateHostname("fe80::1"), true);
  assert.equal(utils.isPrivateHostname("fc:1::1"), false);
  assert.equal(utils.isPrivateHostname("2001:4860:4860::8888"), false);
  assert.equal(utils.isPrivateHostname("fcbarcelona.com"), false);

  // 8e. bannedHost blocks DNS-resolved private IPs & banned hosts
  const dnsCheckRes = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const dns = require("node:dns");
    let currentAddr = "64:ff9b::10.0.0.1";
    dns.lookup = (host, opts, cb) => {
      if (typeof opts === "function") { cb = opts; opts = {}; }
      cb(null, opts && opts.all ? [{ address: currentAddr, family: 6 }] : currentAddr, 6);
    };
    const path = require("node:path");
    const knex = require("./server/knex");
    const query = require("./server/queries");
    const validators = require("./server/handlers/validators.handler");

    (async () => {
      await knex.migrate.latest({ directory: path.resolve("./server/migrations") });
      await assert.rejects(() => validators.bannedHost("rebind.example.org"), /URL is not valid/i);
      await query.host.add({ address: "93.184.216.99", banned: true });
      currentAddr = "93.184.216.99";
      await assert.rejects(() => validators.bannedHost("malware.example.org"), /malware\\/scam/i);
      currentAddr = "93.184.216.34";
      await assert.doesNotReject(() => validators.bannedHost("clean.example.org"));
      await knex.destroy();
    })();
    `,
    {
      NODE_ENV: "production",
      JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: path.join(tmpDir, "banned-host.sqlite"),
      REDIS_ENABLED: "false",
    }
  );
  assert.equal(dnsCheckRes.code, 0, `bannedHost test failed:\n${dnsCheckRes.stderr}`);
});

test("9. API contracts: expire_in '' clearing, boolean AdminUser.verified, and 32-bit int bounds on admin ID params", async () => {
  const linkRes = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { target: "https://example.com/exp-clear", expire_in: "1m" },
  });
  assert.equal(linkRes.status, 201);

  // Set expire_in to already-expired in DB, then clear via JSON expire_in: ""
  await knex("links").where({ uuid: linkRes.json.id }).update({ expire_in: "2000-01-01 00:00:00" });

  const patchRes = await jsonRequest(`/api/links/${linkRes.json.id}`, {
    method: "PATCH",
    headers: { "x-api-key": userAApiKey },
    body: { expire_in: "" },
  });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.json.expire_in, null);

  // GET /api/users/admin returns boolean verified
  const usersRes = await jsonRequest("/api/users/admin", {
    headers: { "x-api-key": adminApiKey },
  });
  assert.equal(usersRes.status, 200);
  assert.ok(usersRes.json.data.length > 0);
  for (const u of usersRes.json.data) {
    assert.equal(typeof u.verified, "boolean");
  }

  // Out-of-range >32-bit integer IDs return 400
  const overflowId = "2147483648";
  const overflowChecks = [
    ["DELETE", `/api/users/admin/${overflowId}`],
    ["POST", `/api/users/admin/ban/${overflowId}`, {}],
    ["DELETE", `/api/domains/admin/${overflowId}`],
    ["POST", `/api/domains/admin/ban/${overflowId}`, {}],
    ["POST", `/api/domains/admin/share/${overflowId}`],
  ];
  for (const [method, url, body] of overflowChecks) {
    const r = await jsonRequest(url, {
      method,
      headers: { "x-api-key": adminApiKey },
      ...(body !== undefined ? { body } : {}),
    });
    assert.equal(r.status, 400, `Expected 400 for overflow ID on ${method} ${url}, got ${r.status}`);
  }
});

test("10. Transactional rollback on links.ban, domains.ban, and users.ban prevents partial ban state", async () => {
  const txUser = await createAndAuthUser("tx-victim@example.com", "TxPass123!");
  const txDomRes = await jsonRequest("/api/domains", {
    method: "POST",
    headers: { "x-api-key": txUser.apiKey },
    body: { address: "tx-dom.example.org" },
  });
  assert.equal(txDomRes.status, 200);
  const txDomRow = await knex("domains").where({ address: "tx-dom.example.org" }).first();

  const txLinkRes = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": txUser.apiKey },
    body: { target: "https://example.com/tx-target", domain: "tx-dom.example.org" },
  });
  assert.equal(txLinkRes.status, 201);

  // Trigger failure on users.ban (domains update aborts -> user must remain unbanned)
  await knex.raw(`
    CREATE TRIGGER test_abort_domain_ban BEFORE UPDATE ON domains
    WHEN NEW.banned = 1 AND NEW.id = ${txDomRow.id}
    BEGIN
      SELECT RAISE(ABORT, 'simulated domain ban failure');
    END;
  `);
  try {
    const banUserFail = await jsonRequest(`/api/users/admin/ban/${txUser.id}`, {
      method: "POST",
      headers: { "x-api-key": adminApiKey },
      body: { links: true, domains: true },
    });
    assert.equal(banUserFail.status, 500);
    const uAfter = await knex("users").where({ id: txUser.id }).first();
    const lAfter = await knex("links").where({ uuid: txLinkRes.json.id }).first();
    assert.equal(Boolean(uAfter.banned), false);
    assert.equal(Boolean(lAfter.banned), false);
  } finally {
    await knex.raw("DROP TRIGGER IF EXISTS test_abort_domain_ban");
  }

  // Trigger failure on domains.ban (links update aborts -> domain must remain unbanned)
  await knex.raw(`
    CREATE TRIGGER test_abort_link_ban BEFORE UPDATE ON links
    WHEN NEW.banned = 1 AND NEW.domain_id = ${txDomRow.id}
    BEGIN
      SELECT RAISE(ABORT, 'simulated link ban failure');
    END;
  `);
  try {
    const banDomFail = await jsonRequest(`/api/domains/admin/ban/${txDomRow.id}`, {
      method: "POST",
      headers: { "x-api-key": adminApiKey },
      body: { links: true, user: true },
    });
    assert.equal(banDomFail.status, 500);
    const dAfter = await knex("domains").where({ id: txDomRow.id }).first();
    const uAfter = await knex("users").where({ id: txUser.id }).first();
    assert.equal(Boolean(dAfter.banned), false);
    assert.equal(Boolean(uAfter.banned), false);
  } finally {
    await knex.raw("DROP TRIGGER IF EXISTS test_abort_link_ban");
  }

  // Trigger failure on links.ban (domain insert/update aborts -> link remains unbanned and retry succeeds)
  await knex.raw(`
    CREATE TRIGGER test_abort_target_domain BEFORE INSERT ON domains
    WHEN NEW.address = 'example.com'
    BEGIN
      SELECT RAISE(ABORT, 'simulated target domain ban failure');
    END;
  `);
  try {
    const banLinkFail = await jsonRequest(`/api/links/admin/ban/${txLinkRes.json.id}`, {
      method: "POST",
      headers: { "x-api-key": adminApiKey },
      body: { domain: true, user: true },
    });
    assert.equal(banLinkFail.status, 500);
    const lAfter = await knex("links").where({ uuid: txLinkRes.json.id }).first();
    assert.equal(Boolean(lAfter.banned), false);
  } finally {
    await knex.raw("DROP TRIGGER IF EXISTS test_abort_target_domain");
  }

  // Retrying without the fault succeeds cleanly
  const retryOk = await jsonRequest(`/api/links/admin/ban/${txLinkRes.json.id}`, {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { user: true },
  });
  assert.equal(retryOk.status, 200);
});

test("11. Redis cache invalidation on domains.remove/removeAdmin (awaited & batched with stats) and single-prefix rate-limit keys", async () => {
  const redisDb = path.join(tmpDir, "redis-inval.sqlite");
  const script = `
    const assert = require("node:assert/strict");
    const EventEmitter = require("node:events");
    const path = require("node:path");

    const store = new Map();
    const delCalls = [];
    const evalCalls = [];

    class MemRedis extends EventEmitter {
      async get(k) { return store.has(k) ? store.get(k) : null; }
      async set(k, v) { store.set(k, v); return "OK"; }
      async del(...keys) {
        delCalls.push(keys);
        let c = 0;
        for (const k of keys) if (store.delete(k)) c += 1;
        return c;
      }
      async call(cmd, ...args) {
        evalCalls.push([cmd, ...args]);
        if (String(cmd).toUpperCase() === "EVALSHA" || String(cmd).toUpperCase() === "EVAL") {
          return [1, 60000];
        }
        return "OK";
      }
      async ping() { return "PONG"; }
      async quit() { return "OK"; }
      disconnect() {}
    }

    const bullmqPath = require.resolve("bullmq");
    class MockQueue extends EventEmitter {
      on() {}
      async add() {}
      async close() {}
    }
    class MockWorker extends EventEmitter {
      on() {}
      async close() {}
    }
    require.cache[bullmqPath] = { id: bullmqPath, filename: bullmqPath, loaded: true, exports: { Queue: MockQueue, Worker: MockWorker } };

    const ioredisPath = require.resolve("ioredis");
    require.cache[ioredisPath] = { id: ioredisPath, filename: ioredisPath, loaded: true, exports: MemRedis };

    const knex = require("./server/knex");
    const redis = require("./server/redis");
    const queues = require("./server/queues");
    const helpers = require("./server/handlers/helpers.handler");
    const { app } = require("./server/server");

    (async () => {
      await knex.migrate.latest({ directory: path.resolve("./server/migrations") });
      const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
      const url = "http://127.0.0.1:" + server.address().port;
      try {
        // Rate limit single prefix check
        const rl = helpers.rateLimit({ window: 60, limit: 10, key: "testkey" });
        await new Promise((resolve) => rl({ ip: "127.0.0.1", method: "GET", headers: {} }, { setHeader() {}, statusCode: 200, locals: {} }, resolve));
        // Store SCRIPT LOAD or EVAL script sends single-prefixed rl:testkey:* and never rl:rl:
        assert.ok(evalCalls.length > 0, "Expected rate limiter to invoke Redis commands");
        assert.equal(
          evalCalls.some((c) => c.some((arg) => typeof arg === "string" && arg.startsWith("rl:testkey:"))),
          true,
          "Expected single-prefixed rl:testkey: key in Redis rate-limit commands"
        );
        assert.equal(evalCalls.some((c) => c.some((arg) => typeof arg === "string" && arg.includes("rl:rl:"))), false);

        const adm = await (await fetch(url + "/api/auth/create-admin", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "radm@example.com", password: "StrongPassword123!" }),
        })).json();
        const key = (await (await fetch(url + "/api/auth/apikey", {
          method: "POST",
          headers: { Cookie: "token=" + adm.token, Origin: url, Accept: "application/json" },
        })).json()).apikey;

        const d1 = await (await fetch(url + "/api/domains", {
          method: "POST",
          headers: { "x-api-key": key, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ address: "rem1.example.org" }),
        })).json();

        // Populate domain cache then delete via DELETE /api/domains/:id
        await store.set(redis.key.domain("rem1.example.org"), JSON.stringify({ address: "rem1.example.org" }));
        const rDel = await fetch(url + "/api/domains/" + d1.id, {
          method: "DELETE",
          headers: { "x-api-key": key, Accept: "application/json" },
        });
        assert.equal(rDel.status, 200);
        // Awaited: cache key must already be gone when response arrives
        assert.equal(store.has(redis.key.domain("rem1.example.org")), false);

        // Add domain + link + stats cache, then DELETE /api/domains/admin/:id?links=true
        const d2 = await (await fetch(url + "/api/domains/admin", {
          method: "POST",
          headers: { "x-api-key": key, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ address: "rem2.example.org", shared: true }),
        })).json();
        assert.ok(d2);
        const domRow = await knex("domains").where({ address: "rem2.example.org" }).first();
        const l2 = await (await fetch(url + "/api/links", {
          method: "POST",
          headers: { "x-api-key": key, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ target: "https://example.org/rem2", customurl: "rem2slug", domain: "rem2.example.org" }),
        })).json();
        assert.ok(l2);
        const linkRow = await knex("links").where({ address: "rem2slug", domain_id: domRow.id }).first();

        await store.set(redis.key.domain("rem2.example.org"), JSON.stringify(domRow));
        await store.set(redis.key.link("rem2slug", domRow.id), JSON.stringify(linkRow));
        await store.set(redis.key.stats(linkRow.id), JSON.stringify({ ok: true }));

        delCalls.length = 0;
        const rAdminDel = await fetch(url + "/api/domains/admin/" + domRow.id + "?links=true", {
          method: "DELETE",
          headers: { "x-api-key": key, Accept: "application/json" },
        });
        assert.equal(rAdminDel.status, 200);
        assert.equal(store.has(redis.key.domain("rem2.example.org")), false);
        assert.equal(store.has(redis.key.link("rem2slug", domRow.id)), false);
        assert.equal(store.has(redis.key.stats(linkRow.id)), false);
        assert.equal(delCalls.length, 1, "Expected single batched DEL via safeDelMany");
      } finally {
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
        await new Promise((r) => server.close(r));
        await queues.visit.close();
        await redis.close();
        await knex.destroy();
      }
    })();
  `;

  const res = await runIsolatedNode(script, {
    NODE_ENV: "production",
    JWT_SECRET: crypto.randomBytes(32).toString("hex"),
    DB_CLIENT: "better-sqlite3",
    DB_FILENAME: redisDb,
    REDIS_ENABLED: "true",
    ENABLE_RATE_LIMIT: "true",
    NODE_APP_INSTANCE: "1",
  });
  assert.equal(res.code, 0, `Redis invalidation test failed:\n${res.stderr}\n${res.stdout}`);
});

test("12. View hardening: res.locals.user omits secrets, table errors render role=alert, dialog errors render message partial, and non-JS errors keep layout", async () => {
  // 12a. res.locals.user projection
  const locals = require("../handlers/locals.handler");
  const mockReq = {
    user: {
      id: 99,
      email: "proj@example.com",
      role: "USER",
      admin: false,
      apikey: "sha256:secret-hash",
      password: "$2a$12$secretbcrypt",
      verification_token: "sec-ver",
      reset_password_token: "sec-rst",
      change_email_token: "sec-chg",
      oidc_sub: "sec-sub",
    },
  };
  const mockRes = { locals: {} };
  await locals.user(mockReq, mockRes, () => {});
  assert.deepEqual(mockRes.locals.user, {
    id: 99,
    email: "proj@example.com",
    role: "USER",
    admin: false,
    apikey: true,
  });
  assert.equal("password" in mockRes.locals.user, false);
  assert.equal("reset_password_token" in mockRes.locals.user, false);
  assert.equal("verification_token" in mockRes.locals.user, false);
  assert.equal("change_email_token" in mockRes.locals.user, false);

  // 12b. Table error renders role="alert" instead of infinite loading spinner
  const tableErrRes = await rawRequest("/api/links/admin", {
    headers: {
      Host: "localhost:3000",
      Accept: "text/html",
      "hx-request": "true",
      Cookie: `token=${userAToken}`,
    },
  });
  assert.equal(tableErrRes.status, 200);
  assert.match(tableErrRes.body, /role="alert"/);
  assert.doesNotMatch(tableErrRes.body, /Loading links\.\.\./);

  // 12c. Partial dialog error route renders dialog message partial
  const dialogErrRes = await rawRequest("/confirm-user-delete?id=1", {
    headers: {
      Host: "localhost:3000",
      Accept: "text/html",
      "hx-request": "true",
      Cookie: `token=${userAToken}`,
    },
  });
  assert.equal(dialogErrRes.status, 200);
  assert.match(dialogErrRes.body, /role="alert"/);
  assert.match(dialogErrRes.body, /data-action="close-dialog"/);

  // 12d. Non-JS HTML error on POST /api/links/:id/protected & POST /api/auth/logout renders full layout
  const protLink = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": userAApiKey },
    body: { target: "https://example.com/nonjs-err", password: "CorrectPassword1!" },
  });
  assert.equal(protLink.status, 201);

  const wrongPwHtml = await rawRequest(`/api/links/${protLink.json.id}/protected`, {
    method: "POST",
    headers: {
      Host: "localhost:3000",
      Accept: "text/html",
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "http://localhost:3000",
    },
    body: new URLSearchParams({ password: "WrongPassword1!" }).toString(),
  });
  assert.equal(wrongPwHtml.status, 401);
  assert.match(wrongPwHtml.body, /^<!DOCTYPE html>/i);
  assert.match(wrongPwHtml.body, /Password is not correct/);

  const badLogoutHtml = await rawRequest("/api/auth/logout", {
    method: "POST",
    headers: {
      Host: "localhost:3000",
      Accept: "text/html",
      Cookie: `token=${userAToken}`,
    },
  });
  assert.equal(badLogoutHtml.status, 403);
  assert.match(badLogoutHtml.body, /^<!DOCTYPE html>/i);
});

test("13. Frontend main.js hardening: redirect check, no preload ext, dialog race guard, error handlers, deferred search reset, and QR catch", () => {
  const listeners = { document: {}, body: {}, window: {} };
  const definedExtensions = [];
  const htmxTriggers = [];

  function mkClassList(init = []) {
    const s = new Set(init);
    return {
      add: (...n) => n.forEach((x) => s.add(x)),
      remove: (...n) => n.forEach((x) => s.delete(x)),
      contains: (n) => s.has(n),
      [Symbol.iterator]: () => s[Symbol.iterator](),
    };
  }

  function mkEl({ tagName = "div", id = "", classes = [], dataset = {}, attrs = {}, children = [], textContent = "", value = "" } = {}) {
    const map = new Map(Object.entries(attrs));
    const el = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      id,
      classList: mkClassList(classes),
      dataset,
      children,
      textContent,
      value,
      open: false,
      focused: false,
      parentNode: null,
      get parentElement() { return this.parentNode; },
      focus() { this.focused = true; },
      showModal() { this.open = true; },
      close() { this.open = false; },
      append(...nodes) {
        for (const n of nodes) {
          if (n && typeof n === "object") n.parentNode = this;
          this.children.push(n);
        }
      },
      replaceChildren(...nodes) {
        for (const n of nodes) {
          if (n && typeof n === "object") n.parentNode = this;
        }
        this.children = [...nodes];
        this.textContent = nodes.map((n) => (typeof n === "string" ? n : n.textContent || "")).join("");
      },
      setAttribute(k, v) { map.set(k, String(v)); },
      getAttribute(k) { return map.has(k) ? map.get(k) : null; },
      removeAttribute(k) { map.delete(k); },
      matches(sel) {
        if (sel === "dialog.dialog, .dialog") return (this.tagName === "DIALOG" && this.classList.contains("dialog")) || this.classList.contains("dialog");
        if (sel === ".content-wrapper") return this.classList.contains("content-wrapper");
        if (sel === "tr.edit") return this.tagName === "TR" && this.classList.contains("edit");
        if (sel === "[data-action='toggle-edit-row']") return this.dataset && this.dataset.action === "toggle-edit-row";
        if (sel === "tr") return this.tagName === "TR";
        return false;
      },
      querySelector(sel) {
        for (const c of this.children) {
          if (c.matches && c.matches(sel)) return c;
          const nested = c.querySelector ? c.querySelector(sel) : null;
          if (nested) return nested;
        }
        return null;
      },
      querySelectorAll() { return []; },
      closest(sel) {
        let cur = this;
        while (cur && cur.nodeType === 1) {
          if (cur.matches(sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
    };
    for (const c of children) if (c && typeof c === "object") c.parentNode = el;
    return el;
  }

  const wrapper = mkEl({ tagName: "div", classes: ["content-wrapper"] });
  const dialog = mkEl({ tagName: "dialog", id: "link-dialog", classes: ["dialog"], children: [wrapper] });
  const skipInput = mkEl({ tagName: "input", id: "skip", value: "20" });
  const totalInput = mkEl({ tagName: "input", id: "total", value: "50" });
  const limitInput = mkEl({ tagName: "input", id: "limit", value: "10" });
  const toastMsg = mkEl({ tagName: "span", id: "app-toast-message" });
  const toastEl = mkEl({ tagName: "div", id: "app-toast", children: [toastMsg] });
  const searchEl = mkEl({ tagName: "input", id: "search", dataset: { action: "search-input" } });

  const byId = {
    "link-dialog": dialog,
    skip: skipInput,
    total: totalInput,
    limit: limitInput,
    "app-toast": toastEl,
    "app-toast-message": toastMsg,
    search: searchEl,
  };

  const doc = {
    head: { appendChild() {} },
    body: { addEventListener: (t, fn) => (listeners.body[t] ||= []).push(fn) },
    addEventListener: (t, fn) => (listeners.document[t] ||= []).push(fn),
    createElement: (tag) => mkEl({ tagName: tag }),
    getElementById: (id) => byId[id] || null,
    querySelector: (sel) => (sel === "#total" ? totalInput : sel === "#limit" ? limitInput : sel === "#skip" ? skipInput : null),
    querySelectorAll: () => [],
  };

  function ThrowingQRCode() {
    throw new Error("code length overflow");
  }
  ThrowingQRCode.CorrectLevel = { H: 2 };

  const ctx = vm.createContext({
    document: doc,
    window: { addEventListener: (t, fn) => (listeners.window[t] ||= []).push(fn), location: { origin: "https://links.example.com", search: "", replace() {} } },
    navigator: {},
    URL,
    URLSearchParams,
    QRCode: ThrowingQRCode,
    htmx: {
      defineExtension: (name) => definedExtensions.push(name),
      trigger: (t, e) => htmxTriggers.push({ t, e }),
      ajax() {},
    },
    setTimeout,
    clearTimeout,
  });

  const mainJs = fs.readFileSync(path.join(repoRoot, "static/scripts/main.js"), "utf8");
  vm.runInContext(mainJs, ctx);

  // 1. No preload extension registered; isSafeRedirectPath rejects /\evil.com and //evil.com
  assert.equal(definedExtensions.includes("preload"), false);
  assert.equal(ctx.isSafeRedirectPath("/stats?id=1"), true);
  assert.equal(ctx.isSafeRedirectPath("//evil.com"), false);
  assert.equal(ctx.isSafeRedirectPath("/\\evil.com"), false);
  assert.equal(ctx.isSafeRedirectPath("https://evil.com"), false);

  // 2. Typing on search input is NOT registered as raw document input reset; skip stays 20 until htmx:configRequest
  assert.equal((listeners.document.input || []).length, 0);
  assert.equal(skipInput.value, "20");

  const cfgDetail = { headers: {}, triggeringEvent: { target: searchEl }, parameters: { skip: "20" } };
  for (const fn of listeners.body["htmx:configRequest"] || []) fn({ detail: cfgDetail });
  assert.equal(skipInput.value, 0);
  assert.equal(cfgDetail.parameters.skip, "0");

  // 3. Dialog race guard: stale/closed dialog response is dropped in beforeSwap, openDialog clears content, close aborts initiating element's pending XHR
  wrapper.replaceChildren(mkEl({ tagName: "p", textContent: "Stale item A" }));
  ctx.openDialog("link-dialog");
  assert.equal(wrapper.children.length, 0);
  const triggerBtn = mkEl({ tagName: "button" });
  const xhrA = {};
  for (const fn of listeners.body["htmx:beforeRequest"] || []) {
    fn({ target: triggerBtn, detail: { elt: triggerBtn, target: wrapper, xhr: xhrA } });
  }
  const seqA = xhrA.__dyslinksDialogSeq;

  // Simulate user closing dialog -> aborts initiating trigger element and clears content
  dialog.close();
  for (const fn of listeners.document.close || []) fn({ target: dialog });
  assert.equal(htmxTriggers.some((x) => x.t === triggerBtn && x.e === "htmx:abort"), true);
  assert.equal(htmxTriggers.some((x) => x.t === wrapper && x.e === "htmx:abort"), false);

  // Late swap from xhrA on closed dialog must set shouldSwap = false
  const lateClosedEvt = { target: wrapper, detail: { target: wrapper, xhr: xhrA, shouldSwap: true } };
  for (const fn of listeners.body["htmx:beforeSwap"] || []) fn(lateClosedEvt);
  assert.equal(lateClosedEvt.detail.shouldSwap, false);

  // Reopen for item B -> late swap from xhrA (stale seqA) must also set shouldSwap = false
  ctx.openDialog("link-dialog");
  assert.notEqual(dialog.dataset.dialogSeq, seqA);
  const staleSwapEvt = { target: wrapper, detail: { target: wrapper, xhr: xhrA, shouldSwap: true } };
  for (const fn of listeners.body["htmx:beforeSwap"] || []) fn(staleSwapEvt);
  assert.equal(staleSwapEvt.detail.shouldSwap, false);

  const getDeepText = (node) =>
    typeof node === "string"
      ? node
      : [node?.textContent || "", ...(node?.children || []).map(getDeepText)].join(" ");
  // 4. Dialog error handler renders accessible Close button notice, edit row error collapses .show
  const xhrB = { __dyslinksDialogSeq: dialog.dataset.dialogSeq };
  for (const fn of listeners.body["htmx:responseError"] || []) fn({ target: wrapper, detail: { target: wrapper, xhr: xhrB } });
  assert.match(getDeepText(wrapper), /An error occurred/i);

  const editBtn = mkEl({ tagName: "button", dataset: { action: "toggle-edit-row" }, attrs: { "aria-expanded": "true" } });
  const editRow = mkEl({ tagName: "tr", classes: ["edit", "show"] });
  for (const fn of listeners.body["htmx:responseError"] || []) fn({ target: editBtn, detail: { elt: editBtn, target: editRow } });
  assert.equal(editRow.classList.contains("show"), false);
  assert.equal(editBtn.getAttribute("aria-expanded"), "false");
  assert.match(toastMsg.textContent, /Could not load edit form/);

  // 5. QRCode throwing error does not throw unhandled exception from handleQRCode
  const qrTrigger = mkEl({ tagName: "button", dataset: { url: "https://example.com/" + "a".repeat(3000) } });
  return ctx.handleQRCode(qrTrigger, "link-dialog").then(() => {
    assert.match(getDeepText(wrapper), /Could not generate QR code/);
  });
});

test("14. OIDC negative paths: already-linked conflict, banned user, OIDC_ALLOW_REGISTRATION=false, and invalid state", async () => {
  const oidcTmp = fs.mkdtempSync(path.join(os.tmpdir(), "dyslinks-oidc-neg-"));
  const oidcDb = path.join(oidcTmp, "oidc-neg.sqlite");

  function b64url(input) {
    return Buffer.from(input).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicJwk = { ...publicKey.export({ format: "jwk" }), kid: "neg-key-1", alg: "RS256", use: "sig" };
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
        const idToken = (() => {
          const h = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "neg-key-1" }));
          const p = b64url(JSON.stringify({ iss: issuer, sub: rec.sub, aud: "neg-client", iat: now, exp: now + 300, nonce: rec.nonce }));
          const sig = crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKey);
          return `${h}.${p}.${b64url(sig)}`;
        })();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ access_token: `tok-${rec.kind}`, token_type: "Bearer", expires_in: 300, id_token: idToken }));
      });
      return;
    }
    if (reqUrl.pathname === "/userinfo") {
      const authz = req.headers.authorization || "";
      const kind = authz.replace("Bearer tok-", "");
      const profiles = {
        conflict: { sub: "other-sub-999", email: "conflict@example.com", email_verified: true },
        banned: { sub: "banned-sub-111", email: "oidc-banned@example.com", email_verified: true },
        noreg: { sub: "new-sub-222", email: "new-noreg@example.com", email_verified: true },
      };
      const prof = profiles[kind];
      res.writeHead(prof ? 200 : 401, { "Content-Type": "application/json" });
      res.end(JSON.stringify(prof || { error: "invalid_token" }));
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
    OIDC_CLIENT_ID: "neg-client",
    OIDC_CLIENT_SECRET: "neg-secret",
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
      await db("users").insert([
        { email: "conflict@example.com", password: pwHash, role: "USER", verified: true, banned: false, oidc_issuer: issuer, oidc_sub: "original-sub-000" },
        { email: "oidc-banned@example.com", password: pwHash, role: "USER", verified: true, banned: true, oidc_issuer: null, oidc_sub: null },
      ]);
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

    async function runOidcAttempt(kind, tamperState = false) {
      const init = await fetch(`${appUrl}/login/oidc`, { redirect: "manual", headers: { Accept: "text/html" } });
      assert.equal(init.status, 302);
      const loc = new URL(init.headers.get("location"));
      const cookie = init.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
      const code = crypto.randomBytes(12).toString("hex");
      codes.set(code, { kind, sub: kind === "conflict" ? "other-sub-999" : kind === "banned" ? "banned-sub-111" : "new-sub-222", nonce: loc.searchParams.get("nonce") });
      const cb = new URL(`${appUrl}/login/oidc`);
      cb.searchParams.set("code", code);
      cb.searchParams.set("state", tamperState ? "tampered-state" : loc.searchParams.get("state"));
      return fetch(cb, { redirect: "manual", headers: { Accept: "application/json", Cookie: cookie } });
    }

    assert.equal((await runOidcAttempt("conflict")).status, 401);
    assert.equal((await runOidcAttempt("banned")).status, 401);
    assert.equal((await runOidcAttempt("noreg")).status, 401);
    assert.equal((await runOidcAttempt("noreg", true)).status, 401);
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

test("15. Static verification of hardened CI/CD workflow, Dockerfile, .dockerignore, Compose files, and API OpenAPI spec", () => {
  const workflow = fs.readFileSync(path.join(repoRoot, ".github/workflows/docker-publish.yaml"), "utf8");
  const usesLines = workflow.match(/uses:\s*\S+/g) || [];
  assert.equal(usesLines.length, 12);
  for (const line of usesLines) {
    assert.match(line, /^uses:\s*[\w-]+\/[\w-]+@[0-9a-f]{40}$/, `Expected SHA-pinned action: ${line}`);
  }
  const checkoutMatches = workflow.match(/actions\/checkout@/g) || [];
  const persistFalseMatches = workflow.match(/persist-credentials:\s*false/g) || [];
  assert.equal(persistFalseMatches.length, checkoutMatches.length);
  assert.match(workflow, /if:\s*github\.event_name == 'push' \|\| \(github\.event_name == 'workflow_dispatch'/);

  const dockerfile = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
  assert.doesNotMatch(dockerfile, /chown\s+-R\s+node:node\s+.*\/dyslinks\/custom/);
  assert.match(dockerfile, /--timeout=8s/);
  assert.match(dockerfile, /SKIP_MIGRATIONS/);

  const dockerignore = fs.readFileSync(path.join(repoRoot, ".dockerignore"), "utf8");
  assert.match(dockerignore, /^\*\*\/\.env$/m);
  assert.match(dockerignore, /^custom\/\*$/m);

  for (const composeFile of ["docker-compose.yml", "docker-compose.postgres.yml", "docker-compose.mariadb.yml", "docker-compose.sqlite-redis.yml"]) {
    const content = fs.readFileSync(path.join(repoRoot, composeFile), "utf8");
    assert.match(content, /custom:\/dyslinks\/custom:ro/, `${composeFile} should mount custom read-only`);
    assert.doesNotMatch(content, /:\?Set /, `${composeFile} should allow *_FILE secrets without :? failure`);
    assert.doesNotMatch(content, /--requirepass/, `${composeFile} must not pass Redis password on command line`);
  }

  const mariadb = fs.readFileSync(path.join(repoRoot, "docker-compose.mariadb.yml"), "utf8");
  assert.doesNotMatch(mariadb, /MARIADB_ROOT_PASSWORD:\s*\$\{DB_ROOT_PASSWORD:-\$\{DB_PASSWORD/);

  const postgres = fs.readFileSync(path.join(repoRoot, "docker-compose.postgres.yml"), "utf8");
  assert.match(postgres, /POSTGRES_PASSWORD_FILE:\s*\$\{POSTGRES_PASSWORD_FILE:-\$\{DB_PASSWORD_FILE:-\}\}/);

  const apiSpec = require("../../docs/api/api.js");
  assert.ok(apiSpec.components.securitySchemes.CookieAuth);
  assert.ok(apiSpec.components.schemas.Domain.properties.is_http_homepage);
  assert.ok(apiSpec.components.schemas.AdminDomain.properties.is_http_homepage);

  const postLinksSec = apiSpec.paths["/links"].post.security;
  assert.equal(postLinksSec.length, 3);
  assert.ok(postLinksSec.some((s) => "APIKeyAuth" in s));
  assert.ok(postLinksSec.some((s) => "CookieAuth" in s));
  assert.ok(postLinksSec.some((s) => Object.keys(s).length === 0));

  for (const [p, m] of [["/domains", "post"], ["/users/delete", "post"]]) {
    const sec = apiSpec.paths[p][m].security;
    assert.equal(sec.length, 2, `Expected 2 security schemes on ${m.toUpperCase()} ${p}`);
    assert.ok(sec.some((s) => "APIKeyAuth" in s), `Expected APIKeyAuth on ${m.toUpperCase()} ${p}`);
    assert.ok(sec.some((s) => "CookieAuth" in s), `Expected CookieAuth on ${m.toUpperCase()} ${p}`);
    assert.equal(sec.some((s) => Object.keys(s).length === 0), false, `Did not expect empty {} security on ${m.toUpperCase()} ${p}`);
  }

  const opsWith409 = [];
  for (const [pathKey, methods] of Object.entries(apiSpec.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      if (op.responses && op.responses["409"]) {
        opsWith409.push(`${method.toUpperCase()} ${pathKey}`);
      }
    }
  }
  assert.deepEqual(opsWith409, ["DELETE /domains/admin/{id}"]);
});
