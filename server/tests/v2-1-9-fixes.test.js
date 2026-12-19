const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const knexLib = require("knex");

const repoRoot = path.resolve(__dirname, "../..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dyslinks-v219-"));
const dbFile = path.join(tmpDir, "v219.sqlite");

process.env.DYSLINKS_DISABLE_DOTENV = "true";
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.DEFAULT_DOMAIN = "links.example.com";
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
const query = require("../queries");
const utils = require("../utils");
const { app } = require("../server");

let httpServer;
let serverPort;
let adminToken;
let adminApiKey;
let userToken;
let userApiKey;

function rawRequest(pathname, { method = "GET", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null && body !== undefined
      ? (typeof body === "string" ? body : JSON.stringify(body))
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

  const createUser = await apiJson("/api/users/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { email: "user@example.com", password: "UserPassword123!", verified: true },
  });
  assert.equal(createUser.status, 201);

  const userLogin = await apiJson("/api/auth/login", {
    method: "POST",
    headers: { Origin: "https://links.example.com" },
    body: { email: "user@example.com", password: "UserPassword123!" },
  });
  assert.equal(userLogin.status, 200);
  userToken = userLogin.json.token;

  const userKeyRes = await apiJson("/api/auth/apikey", {
    method: "POST",
    headers: { Cookie: `token=${userToken}`, Origin: "https://links.example.com" },
  });
  assert.equal(userKeyRes.status, 201);
  userApiKey = userKeyRes.json.apikey;
});

test.after(async () => {
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  await knex.destroy();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("1. links.ban locks links without LEFT JOIN ... FOR UPDATE (PostgreSQL safe) and preserves domain in HTML", async () => {
  // 1a. Verify live ban on a custom-domain link returns domain/slug cleanly in HTMX dialog
  const domRes = await apiJson("/api/domains/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { address: "ban-pg.example.org", shared: true },
  });
  assert.equal(domRes.status, 200);

  const linkRes = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://example.com/ban-pg-target", customurl: "banpg", domain: "ban-pg.example.org" },
  });
  assert.equal(linkRes.status, 201);

  const banHtml = await rawRequest(`/api/links/admin/ban/${linkRes.json.id}`, {
    method: "POST",
    headers: {
      Accept: "text/html",
      "HX-Request": "true",
      "Content-Type": "application/json",
      Cookie: `token=${adminToken}`,
      Origin: "https://links.example.com",
    },
    body: {},
  });
  assert.equal(banHtml.status, 200);
  assert.match(banHtml.body, /ban-pg\.example\.org\/banpg/);

  // 1b. Verify links.ban emits valid PostgreSQL FOR UPDATE SQL (no outer join with FOR UPDATE)
  const pgCheck = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const knexLib = require("knex");
    const pgKnex = knexLib({ client: "pg" });
    const capturedSql = [];
    const knexMod = require("./server/knex");
    const queryMod = require("./server/queries");

    const origIsSQLite = knexMod.isSQLite;
    const origTxDesc = Object.getOwnPropertyDescriptor(knexMod, "transaction");
    const origFind = queryMod.link.find;

    (async () => {
      try {
        knexMod.isSQLite = false;
        queryMod.link.find = async () => ({
          id: 42,
          uuid: "11111111-2222-4333-8444-555555555555",
          address: "pgslug",
          domain_id: 7,
          target: "https://example.org/test",
          banned: false,
          user_id: null,
        });
        Object.defineProperty(knexMod, "transaction", {
          configurable: true,
          writable: true,
          value: async (cb) => {
            const trx = (table) => {
              const qb = pgKnex(table);
              const origFirst = qb.first.bind(qb);
              qb.first = async () => {
                const sql = origFirst().toSQL().sql;
                capturedSql.push(sql);
                if (table === "links") {
                  return {
                    id: 42,
                    uuid: "11111111-2222-4333-8444-555555555555",
                    address: "pgslug",
                    domain_id: 7,
                    target: "https://example.org/test",
                    banned: false,
                    user_id: null,
                  };
                }
                if (table === "domains") return { address: "pg-dom.example.org" };
                return null;
              };
              qb.update = async () => 1;
              return qb;
            };
            return cb(trx);
          },
        });

        const links = require("./server/handlers/links.handler");
        const req = { params: { id: "11111111-2222-4333-8444-555555555555" }, body: {}, user: { id: 1, admin: true }, isHTML: false };
        let statusCode = 0;
        const res = { status(c) { statusCode = c; return this; }, send() { return this; } };

        await links.ban(req, res);
        assert.equal(statusCode, 200);
        const forUpdateQueries = capturedSql.filter((s) => /for update/i.test(s));
        assert.ok(forUpdateQueries.length >= 1, "Expected FOR UPDATE query on PG");
        for (const sql of forUpdateQueries) {
          assert.doesNotMatch(sql, /left\\s+join/i, "FOR UPDATE must not be combined with LEFT JOIN on PostgreSQL: " + sql);
        }
        assert.ok(
          capturedSql.some((s) => /from\\s+"domains"/i.test(s) && !/for update/i.test(s)),
          "Expected separate domain lookup query on PG: " + JSON.stringify(capturedSql)
        );
      } finally {
        knexMod.isSQLite = origIsSQLite;
        if (origTxDesc) Object.defineProperty(knexMod, "transaction", origTxDesc);
        queryMod.link.find = origFind;
        await pgKnex.destroy();
        await knexMod.destroy();
      }
    })().catch((err) => {
      console.error(err);
      process.exit(1);
    });
    `,
    {
      NODE_ENV: "production",
      JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: path.join(tmpDir, "pg-ban-mock.sqlite"),
      REDIS_ENABLED: "false",
    }
  );
  assert.equal(pgCheck.code, 0, `PG FOR UPDATE check failed:\n${pgCheck.stderr}`);
});

test("2. max_clicks cannot be bypassed via HEAD requests or bot/curl User-Agent on public or protected links", async () => {
  // 2a. Unprotected link with max_clicks: 1
  const pub = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://secret.example.com/voucher-1", customurl: "mc-pub", max_clicks: 1 },
  });
  assert.equal(pub.status, 201);

  // HEAD must not leak Location or burn clicks
  const headBefore = await rawRequest("/mc-pub", {
    method: "HEAD",
    headers: { "User-Agent": "Mozilla/5.0 Chrome/135.0" },
  });
  assert.equal(headBefore.status, 405);
  assert.equal(headBefore.headers.location, undefined);
  assert.equal(headBefore.headers.allow, "GET");

  const rowAfterHead = await knex("links").where({ uuid: pub.json.id }).first();
  assert.equal(rowAfterHead.visit_count, 0);

  // Bot/curl GET consumes the 1 click
  const curlGet1 = await rawRequest("/mc-pub", {
    method: "GET",
    headers: { "User-Agent": "curl/8.4.0" },
  });
  assert.equal(curlGet1.status, 302);
  assert.equal(curlGet1.headers.location, "https://secret.example.com/voucher-1");
  assert.equal(curlGet1.headers["cache-control"], "no-store");

  // Second bot/browser GET is blocked (redirects to /404)
  const botGet2 = await rawRequest("/mc-pub", {
    method: "GET",
    headers: { "User-Agent": "Googlebot/2.1" },
  });
  assert.equal(botGet2.status, 302);
  assert.equal(botGet2.headers.location, "/404");

  // HEAD after exhaustion redirects to /404 (not target)
  const headAfter = await rawRequest("/mc-pub", { method: "HEAD" });
  assert.equal(headAfter.status, 302);
  assert.equal(headAfter.headers.location, "/404");

  // 2b. Protected link with max_clicks: 1 via POST /protected with curl UA
  const protPost = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: {
      target: "https://secret.example.com/vault-post",
      customurl: "mc-prot-post",
      password: "secret-password",
      max_clicks: 1,
    },
  });
  assert.equal(protPost.status, 201);

  const postCurl1 = await apiJson(`/api/links/${protPost.json.id}/protected`, {
    method: "POST",
    headers: { Origin: "https://links.example.com", "User-Agent": "curl/8.4.0" },
    body: { password: "secret-password" },
  });
  assert.equal(postCurl1.status, 200);
  assert.equal(postCurl1.json.target, "https://secret.example.com/vault-post");

  const postCurl2 = await apiJson(`/api/links/${protPost.json.id}/protected`, {
    method: "POST",
    headers: { Origin: "https://links.example.com", "User-Agent": "curl/8.4.0" },
    body: { password: "secret-password" },
  });
  assert.equal(postCurl2.status, 400);

  // 2c. Protected link with max_clicks: 1 via Basic Auth HEAD and bot GET
  const protBasic = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: {
      target: "https://secret.example.com/vault-basic",
      customurl: "mc-prot-basic",
      password: "secret-password",
      max_clicks: 1,
    },
  });
  assert.equal(protBasic.status, 201);
  const basicAuth = "Basic " + Buffer.from("u:secret-password").toString("base64");

  const basicHead = await rawRequest("/mc-prot-basic", {
    method: "HEAD",
    headers: { Authorization: basicAuth, "User-Agent": "Mozilla/5.0 Chrome/135.0" },
  });
  assert.equal(basicHead.status, 405);
  assert.equal(basicHead.headers.location, undefined);

  const basicBot1 = await rawRequest("/mc-prot-basic", {
    method: "GET",
    headers: { Authorization: basicAuth, "User-Agent": "Googlebot/2.1" },
  });
  assert.equal(basicBot1.status, 302);
  assert.equal(basicBot1.headers.location, "https://secret.example.com/vault-basic");

  const basicBot2 = await rawRequest("/mc-prot-basic", {
    method: "GET",
    headers: { Authorization: basicAuth, "User-Agent": "Googlebot/2.1" },
  });
  assert.equal(basicBot2.status, 302);
  assert.equal(basicBot2.headers.location, "/404");
});

test("3. Custom domain homepage enforces bannedDomain, bannedHost, and blocks self-redirect loops", async () => {
  // Ban a phishing domain
  const banPhish = await apiJson("/api/domains/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { address: "phish-home.example.net", banned: true },
  });
  assert.equal(banPhish.status, 200);

  // User cannot add a domain with a banned domain or subdomain as homepage
  const addBannedHome = await apiJson("/api/domains", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { address: "user-home1.example.org", homepage: "https://sub.phish-home.example.net/steal" },
  });
  assert.equal(addBannedHome.status, 400);
  assert.match(addBannedHome.json.error, /Domain is banned/i);

  // User cannot add a domain whose homepage points to itself (including www.)
  for (const selfHome of ["https://selfloop.example.org/", "https://www.selfloop.example.org/path"]) {
    const addLoop = await apiJson("/api/domains", {
      method: "POST",
      headers: { "x-api-key": userApiKey },
      body: { address: "selfloop.example.org", homepage: selfHome },
    });
    assert.equal(addLoop.status, 400);
    assert.match(addLoop.json.error, /cannot point to the domain itself/i);
  }

  // Create clean custom domain, then attempt PATCH to banned homepage and self-loop homepage
  const cleanDom = await apiJson("/api/domains", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { address: "edit-guard.example.org" },
  });
  assert.equal(cleanDom.status, 200);

  const patchBanned = await apiJson(`/api/domains/${cleanDom.json.id}`, {
    method: "PATCH",
    headers: { "x-api-key": userApiKey },
    body: { homepage: "https://phish-home.example.net/login" },
  });
  assert.equal(patchBanned.status, 400);
  assert.match(patchBanned.json.error, /Domain is banned/i);

  const patchLoop = await apiJson(`/api/domains/${cleanDom.json.id}`, {
    method: "PATCH",
    headers: { "x-api-key": userApiKey },
    body: { homepage: "https://edit-guard.example.org/home" },
  });
  assert.equal(patchLoop.status, 400);
  assert.match(patchLoop.json.error, /cannot point to the domain itself/i);

  // Admin add/edit also blocks self-redirect loop
  const adminLoopAdd = await apiJson("/api/domains/admin", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { address: "admin-loop.example.org", homepage: "https://admin-loop.example.org/" },
  });
  assert.equal(adminLoopAdd.status, 400);
});

test("4. DNS lookups in bannedHost and links.ban preserve www. subdomain and block www.-only private/banned hosts", async () => {
  const wwwDnsCheck = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const dns = require("node:dns");
    const dnsPromises = require("node:dns/promises");
    const path = require("node:path");

    const dnsRecords = {
      "split.example.org": [{ address: "93.184.216.34", family: 4 }],
      "www.split.example.org": [{ address: "127.0.0.1", family: 4 }],
      "badhost.example.org": [{ address: "93.184.216.34", family: 4 }],
      "www.badhost.example.org": [{ address: "198.51.100.88", family: 4 }],
      "ban-www.example.org": [{ address: "93.184.216.34", family: 4 }],
      "www.ban-www.example.org": [{ address: "203.0.113.55", family: 4 }],
    };
    const lookedUp = [];

    const origDnsLookup = dns.lookup.bind(dns);
    const origDnsPromisesLookup = dnsPromises.lookup.bind(dnsPromises);

    dns.lookup = (host, opts, cb) => {
      if (typeof opts === "function") { cb = opts; opts = {}; }
      if (Object.hasOwn(dnsRecords, host)) {
        lookedUp.push(host);
        const recs = dnsRecords[host];
        return process.nextTick(() => cb(null, opts && opts.all ? recs : recs[0].address, recs[0].family));
      }
      return origDnsLookup(host, opts, cb);
    };
    dnsPromises.lookup = async (host, opts = {}) => {
      if (Object.hasOwn(dnsRecords, host)) {
        lookedUp.push(host);
        const recs = dnsRecords[host];
        return opts.all ? recs : recs[0];
      }
      return origDnsPromisesLookup(host, opts);
    };

    const knex = require("./server/knex");
    const query = require("./server/queries");
    const { app } = require("./server/server");

    (async () => {
      await knex.migrate.latest({ directory: path.resolve("./server/migrations") });
      const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
      const url = "http://127.0.0.1:" + server.address().port;

      try {
        const adm = await (await fetch(url + "/api/auth/create-admin", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "dnsadmin@example.com", password: "StrongPassword123!" }),
        })).json();
        const key = (await (await fetch(url + "/api/auth/apikey", {
          method: "POST",
          headers: { Cookie: "token=" + adm.token, Origin: url, Accept: "application/json" },
        })).json()).apikey;

        await query.host.add({ address: "198.51.100.88", banned: true });

        // www.split.example.org -> 127.0.0.1 must be blocked even though apex is public
        const r1 = await fetch(url + "/api/links", {
          method: "POST",
          headers: { "x-api-key": key, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ target: "https://www.split.example.org/ssrf" }),
        });
        assert.equal(r1.status, 400);
        assert.ok(lookedUp.includes("www.split.example.org"));

        // www.badhost.example.org -> banned IP must be blocked on both link and domain homepage
        const r2 = await fetch(url + "/api/links", {
          method: "POST",
          headers: { "x-api-key": key, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ target: "https://www.badhost.example.org/phish" }),
        });
        assert.equal(r2.status, 400);

        const rDom = await fetch(url + "/api/domains", {
          method: "POST",
          headers: { "x-api-key": key, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ address: "home-badhost.example.org", homepage: "https://www.badhost.example.org/phish" }),
        });
        assert.equal(rDom.status, 400);

        // Banning link targeting www.ban-www.example.org with host:true bans 203.0.113.55 (NOT apex 93.184.216.34)
        // Temporarily allow creating the link (203.0.113.55 is TEST-NET-3 private, so use a public test IP instead)
        dnsRecords["www.ban-www.example.org"] = [{ address: "93.184.216.99", family: 4 }];
        const okLink = await (await fetch(url + "/api/links", {
          method: "POST",
          headers: { "x-api-key": key, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ target: "https://www.ban-www.example.org/mal" }),
        })).json();
        assert.ok(okLink.id);

        const banRes = await fetch(url + "/api/links/admin/ban/" + okLink.id, {
          method: "POST",
          headers: { "x-api-key": key, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ host: true }),
        });
        assert.equal(banRes.status, 200);

        const bannedWwwIp = await knex("hosts").where({ address: "93.184.216.99" }).first();
        const apexIp = await knex("hosts").where({ address: "93.184.216.34" }).first();
        assert.ok(bannedWwwIp && Boolean(bannedWwwIp.banned), "Expected www. host IP to be banned");
        assert.equal(apexIp, undefined, "Apex host IP must not be banned instead of www.");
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
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: path.join(tmpDir, "www-dns.sqlite"),
      REDIS_ENABLED: "false",
      ENABLE_RATE_LIMIT: "false",
      NODE_APP_INSTANCE: "1",
    }
  );
  assert.equal(wwwDnsCheck.code, 0, `www. DNS lookup test failed:\n${wwwDnsCheck.stderr}\n${wwwDnsCheck.stdout}`);
});

test("5. Empty-homepage custom domains redirect app/API routes to DEFAULT_DOMAIN while keeping slugs, /404, /banned, and unlock working", async () => {
  const domRes = await apiJson("/api/domains", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { address: "nohome.example.org" },
  });
  assert.equal(domRes.status, 200);

  const linkRes = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://example.org/nohome-dest", customurl: "nhslug", domain: "nohome.example.org" },
  });
  assert.equal(linkRes.status, 201);

  const protRes = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: {
      target: "https://example.org/nohome-prot",
      customurl: "nhprot",
      domain: "nohome.example.org",
      password: "Password123!",
    },
  });
  assert.equal(protRes.status, 201);

  // Root and reserved app/API paths redirect to DEFAULT_DOMAIN site URL
  for (const [method, pathname] of [
    ["GET", "/"],
    ["GET", "/login"],
    ["GET", "/admin"],
    ["GET", "/settings"],
    ["POST", "/api/auth/login"],
  ]) {
    const res = await rawRequest(pathname, {
      method,
      headers: { Host: "nohome.example.org", Accept: "text/html" },
    });
    assert.equal(res.status, 302, `Expected 302 for ${method} ${pathname} on nohome.example.org, got ${res.status}`);
    assert.equal(res.headers.location, "https://links.example.com");
  }

  // Short links, /404, /banned, and protected unlock continue working on the custom domain
  const slugRedir = await rawRequest("/nhslug", { headers: { Host: "nohome.example.org" } });
  assert.equal(slugRedir.status, 302);
  assert.equal(slugRedir.headers.location, "https://example.org/nohome-dest");

  const page404 = await rawRequest("/404", { headers: { Host: "nohome.example.org", Accept: "text/html" } });
  assert.equal(page404.status, 404);
  assert.match(page404.body, /href="https:\/\/links\.example\.com\/"/);

  const pageBanned = await rawRequest("/banned", { headers: { Host: "nohome.example.org", Accept: "text/html" } });
  assert.equal(pageBanned.status, 200);

  const protUnlock = await apiJson(`/api/links/${protRes.json.id}/protected`, {
    method: "POST",
    headers: { Host: "nohome.example.org", Origin: "http://nohome.example.org" },
    body: { password: "Password123!" },
  });
  assert.equal(protUnlock.status, 200);
  assert.equal(protUnlock.json.target, "https://example.org/nohome-prot");
});

test("6. Trusted proxy X-Forwarded-Host is honored consistently by redirect, custom domain homepage, and locals.config", async () => {
  const defLink = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://example.org/xfh-default", customurl: "xfhdef" },
  });
  assert.equal(defLink.status, 201);

  // Behind trusted loopback proxy rewriting Host to internal container name while setting X-Forwarded-Host
  const xfhCustomSlug = await rawRequest("/nhslug", {
    headers: { Host: "dyslinks:3000", "X-Forwarded-Host": "nohome.example.org" },
  });
  assert.equal(xfhCustomSlug.status, 302);
  assert.equal(xfhCustomSlug.headers.location, "https://example.org/nohome-dest");

  const xfhDefaultSlug = await rawRequest("/xfhdef", {
    headers: { Host: "dyslinks:3000", "X-Forwarded-Host": "spoofed.example, links.example.com" },
  });
  assert.equal(xfhDefaultSlug.status, 302);
  assert.equal(xfhDefaultSlug.headers.location, "https://example.org/xfh-default");

  const xfhCustomRoot = await rawRequest("/", {
    headers: { Host: "dyslinks:3000", "X-Forwarded-Host": "nohome.example.org", Accept: "text/html" },
  });
  assert.equal(xfhCustomRoot.status, 302);
  assert.equal(xfhCustomRoot.headers.location, "https://links.example.com");

  const xfhDefault404 = await rawRequest("/404", {
    headers: { Host: "dyslinks:3000", "X-Forwarded-Host": "links.example.com", Accept: "text/html" },
  });
  assert.equal(xfhDefault404.status, 404);
  assert.match(xfhDefault404.body, /href="\/"/);
});

test("7. MySQL link search SQL converts columns to utf8mb4 and lowercases pattern for case-insensitive matching", async () => {
  const mysqlKnex = knexLib({ client: "mysql2" });
  const pgKnex = knexLib({ client: "pg" });
  const sqliteKnex = knexLib({
    client: "better-sqlite3",
    connection: { filename: ":memory:" },
    useNullAsDefault: true,
  });

  try {
    const mysqlQ = mysqlKnex("links");
    query.link.applyLinkSearchFilter(mysqlQ, "GitHub_100%", { includeDomain: true });
    const mysqlSql = mysqlQ.toSQL();
    assert.match(mysqlSql.sql, /LOWER\(concat_ws\(' ', CONVERT\(description USING utf8mb4\), CONVERT\(links\.address USING utf8mb4\), CONVERT\(target USING utf8mb4\), CONVERT\(domains\.address USING utf8mb4\)\)\) LIKE \? ESCAPE '!'/i);
    assert.equal(mysqlSql.bindings[0], "%github!_100!%%");

    const pgQ = pgKnex("links");
    query.link.applyLinkSearchFilter(pgQ, "GitHub", { includeDomain: false });
    const pgSql = pgQ.toSQL();
    assert.match(pgSql.sql, /concat_ws\(' ', description, links\.address, target\) ILIKE \? ESCAPE '!'/i);
    assert.equal(pgSql.bindings[0], "%GitHub%");

    const sqliteQ = sqliteKnex("links");
    query.link.applyLinkSearchFilter(sqliteQ, "GitHub", { includeDomain: true });
    const sqliteSql = sqliteQ.toSQL();
    assert.match(sqliteSql.sql, /concat_ws\(' ', description, links\.address, target, domains\.address\) LIKE \? ESCAPE '!'/i);
    assert.equal(sqliteSql.bindings[0], "%GitHub%");
  } finally {
    await Promise.all([mysqlKnex.destroy(), pgKnex.destroy(), sqliteKnex.destroy()]);
  }
});

test("8. Signup with MAIL_ENABLED=true does not leak SMTP failures and sends verification mail asynchronously", async () => {
  const signupCheck = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const path = require("node:path");
    const mail = require("./server/mail");
    let attempted = 0;
    mail.verification = async () => {
      attempted += 1;
      throw new Error("Simulated SMTP refusal");
    };
    const origConsoleError = console.error;
    console.error = () => {};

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
          body: JSON.stringify({ email: "smtpadmin@example.com", password: "StrongPassword123!" }),
        });
        assert.equal(adm.status, 201);

        const s1 = await fetch(url + "/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "smtpfail@example.com", password: "StrongPassword123!" }),
        });
        assert.equal(s1.status, 201);
        const b1 = await s1.json();
        assert.equal(attempted, 1);

        // Existing unverified account with wrong password returns identical 201
        const s2 = await fetch(url + "/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "smtpfail@example.com", password: "WrongPassword999!" }),
        });
        assert.equal(s2.status, 201);
        assert.deepEqual(await s2.json(), b1);
        assert.equal(attempted, 1);
      } finally {
        console.error = origConsoleError;
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
        await new Promise((r) => server.close(r));
        await knex.destroy();
      }
    })();
    `,
    {
      NODE_ENV: "production",
      JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      DEFAULT_DOMAIN: "localhost:3000",
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: path.join(tmpDir, "signup-smtp-fail.sqlite"),
      REDIS_ENABLED: "false",
      ENABLE_RATE_LIMIT: "false",
      DISALLOW_REGISTRATION: "false",
      MAIL_ENABLED: "true",
      NODE_APP_INSTANCE: "1",
    }
  );
  assert.equal(signupCheck.code, 0, `Signup SMTP resilience check failed:\n${signupCheck.stderr}`);
});

test("9. Sensitive API responses, token pages, and expiring/protected links send Cache-Control: no-store", async () => {
  const meRes = await apiJson("/api/users", { headers: { "x-api-key": userApiKey } });
  assert.equal(meRes.status, 200);
  assert.equal(meRes.headers["cache-control"], "no-store");

  const settingsRes = await rawRequest("/settings", {
    headers: { Accept: "text/html", Cookie: `token=${userToken}` },
  });
  assert.equal(settingsRes.status, 200);
  assert.equal(settingsRes.headers["cache-control"], "no-store");

  const resetRes = await rawRequest(`/reset-password/${crypto.randomUUID()}`, {
    headers: { Accept: "text/html" },
  });
  assert.equal(resetRes.status, 200);
  assert.equal(resetRes.headers["cache-control"], "no-store");

  const verifyRes = await rawRequest(`/verify/${crypto.randomUUID()}`, {
    headers: { Accept: "text/html" },
  });
  assert.equal(verifyRes.status, 200);
  assert.equal(verifyRes.headers["cache-control"], "no-store");

  const expLink = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": adminApiKey },
    body: { target: "https://example.org/exp-cache", customurl: "expcache", expire_in: "10m" },
  });
  assert.equal(expLink.status, 201);
  const expRedir = await rawRequest("/expcache");
  assert.equal(expRedir.status, 302);
  assert.equal(expRedir.headers["cache-control"], "no-store");
});

test("10. Cross-origin anonymous POST /api/links succeeds when DISALLOW_ANONYMOUS_LINKS=false while cookie CSRF stays blocked", async () => {
  const corsCheck = await runIsolatedNode(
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
        const adm = await (await fetch(url + "/api/auth/create-admin", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: "corsadm@example.com", password: "StrongPassword123!" }),
        })).json();

        // Anonymous cross-origin POST (no cookie) succeeds with ACAO: *
        const anonCors = await fetch(url + "/api/links", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Origin: "https://thirdparty.example",
            "Sec-Fetch-Site": "cross-site",
          },
          body: JSON.stringify({ target: "https://example.org/anon-cors" }),
        });
        assert.equal(anonCors.status, 201);
        assert.equal(anonCors.headers.get("access-control-allow-origin"), "*");

        // Cookie-authenticated cross-origin POST is STILL blocked with 403
        const cookieCsrf = await fetch(url + "/api/links", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Cookie: "token=" + adm.token,
            Origin: "https://thirdparty.example",
            "Sec-Fetch-Site": "cross-site",
          },
          body: JSON.stringify({ target: "https://example.org/cookie-csrf" }),
        });
        assert.equal(cookieCsrf.status, 403);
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
      DEFAULT_DOMAIN: "localhost:3000",
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: path.join(tmpDir, "cors-anon.sqlite"),
      REDIS_ENABLED: "false",
      ENABLE_RATE_LIMIT: "false",
      DISALLOW_ANONYMOUS_LINKS: "false",
      NODE_APP_INSTANCE: "1",
    }
  );
  assert.equal(corsCheck.code, 0, `CORS anonymous POST check failed:\n${corsCheck.stderr}`);
});

test("11. Minor fixes: banned reset page pre-check, blank/malformed domain rejection, explicit default domain override, and backslash alphabet escape", async () => {
  // 11a. GET /reset-password/:token rejects banned user on pre-check
  const bannedResetToken = crypto.randomUUID();
  await knex("users").insert({
    email: "banned-reset@example.com",
    password: utils.DUMMY_BCRYPT_HASH,
    role: "USER",
    verified: true,
    banned: true,
    reset_password_token: bannedResetToken,
    reset_password_expires: "2099-01-01 00:00:00",
  });

  const resetPage = await rawRequest(`/reset-password/${bannedResetToken}`, {
    headers: { Accept: "text/html" },
  });
  assert.equal(resetPage.status, 200);
  assert.match(resetPage.body, /Password token is invalid/);
  assert.doesNotMatch(resetPage.body, /name="new_password"/);

  // 11b. Malformed/whitespace domain returns 400; explicit DEFAULT_DOMAIN overrides user default_domain_id
  const setDef = await apiJson("/api/users/default-domain", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { domain: "nohome.example.org" },
  });
  assert.equal(setDef.status, 200);

  for (const badDom of ["   ", "https://"]) {
    const badRes = await apiJson("/api/links", {
      method: "POST",
      headers: { "x-api-key": userApiKey },
      body: { target: "https://example.org/bad-dom", domain: badDom },
    });
    assert.equal(badRes.status, 400, `Expected 400 for domain=${JSON.stringify(badDom)}`);
  }

  const overrideDefault = await apiJson("/api/links", {
    method: "POST",
    headers: { "x-api-key": userApiKey },
    body: { target: "https://example.org/explicit-default", domain: "links.example.com" },
  });
  assert.equal(overrideDefault.status, 201);
  assert.match(overrideDefault.json.link, /^https:\/\/links\.example\.com\//);

  // 11c. LINK_CUSTOM_ALPHABET containing backslash compiles cleanly into customAlphabetRegex
  const backslashCheck = await runIsolatedNode(
    `
    const assert = require("node:assert/strict");
    const utils = require("./server/utils");
    assert.equal(utils.customAlphabetRegex.test("abc"), true);
    assert.equal(utils.customAlphabetRegex.test("a\\\\b"), true);
    `,
    {
      NODE_ENV: "development",
      LINK_CUSTOM_ALPHABET: "abc\\123",
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: path.join(tmpDir, "backslash-alpha.sqlite"),
      REDIS_ENABLED: "false",
    }
  );
  assert.equal(backslashCheck.code, 0, `Backslash alphabet check failed:\n${backslashCheck.stderr}`);
});
