const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const knexLib = require("knex");

const { repoRoot, runIsolatedNode } = require("./helpers");

const TEST_JWT_SECRET = "f4e8b2c79a10d53e61b84c2f90a3d7e5c1b84a6f2e90d3c7a5b1f8e2c4d6a901";

function makeTempDb(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { dir, dbPath: path.join(dir, "test.sqlite") };
}

function cleanupDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

test("1. SQLite migration rollbacks and remove_cooldown.up() preserve child rows with foreign_keys=ON", async () => {
  const { dir, dbPath } = makeTempDb("dyslinks-cr-mig-");
  const db = knexLib({
    client: "better-sqlite3",
    connection: { filename: dbPath },
    useNullAsDefault: true,
    pool: {
      afterCreate(conn, done) {
        conn.pragma("foreign_keys = ON");
        done(null, conn);
      },
    },
    migrations: {
      directory: path.join(repoRoot, "server/migrations"),
      tableName: "knex_migrations",
    },
  });

  try {
    await db.migrate.latest();

    const [userId] = await db("users").insert({
      email: "owner@example.com",
      password: "hashed-password",
      verified: true,
      role: "ADMIN",
      token_version: 1,
    });
    const [domainId] = await db("domains").insert({
      address: "short.example.com",
      user_id: userId,
      shared: true,
    });
    await db("users").where({ id: userId }).update({ default_domain_id: domainId });
    const [linkId] = await db("links").insert({
      address: "keep-me",
      target: "https://example.com/keep",
      user_id: userId,
      domain_id: domainId,
      max_clicks: 50,
    });
    await db("visits").insert({
      link_id: linkId,
      user_id: userId,
      hour_bucket: "2026-06-15 12:00:00",
      total: 3,
      br_chrome: 3,
      os_linux: 3,
      countries: JSON.stringify({ us: 3 }),
      referrers: JSON.stringify({ direct: 3 }),
    });

    // Roll back all 8 post-2025 migrations one by one (including user_default_domain FK column)
    for (let i = 0; i < 8; i++) {
      await db.migrate.down();
    }

    // Exercise 20250106070444_remove_cooldown.up() directly against populated users/links/domains/visits
    await db.schema.alterTable("users", (table) => {
      table.specificType("cooldowns", "text");
    });
    const removeCooldown = require(path.join(repoRoot, "server/migrations/20250106070444_remove_cooldown.js"));
    await removeCooldown.up(db);

    const hasCooldowns = await db.schema.hasColumn("users", "cooldowns");
    assert.equal(hasCooldowns, false, "cooldowns column should be dropped");

    // Re-migrate all the way back up
    await db.migrate.latest();

    const [users, domains, links, visits] = await Promise.all([
      db("users").select("id"),
      db("domains").select("id"),
      db("links").select("id"),
      db("visits").select("id"),
    ]);
    assert.equal(users.length, 1, "users row must survive rollbacks & re-migration");
    assert.equal(domains.length, 1, "domains row must survive rollbacks & re-migration");
    assert.equal(links.length, 1, "links row must survive rollbacks & re-migration");
    assert.equal(visits.length, 1, "visits row must survive rollbacks & re-migration");

    const fkRow = await db.raw("PRAGMA foreign_keys");
    const fkVal = Array.isArray(fkRow) ? fkRow[0]?.foreign_keys : fkRow?.foreign_keys;
    assert.equal(fkVal, 1, "PRAGMA foreign_keys must remain enabled after rollback");

    const fkCheck = await db.raw("PRAGMA foreign_key_check");
    assert.equal(fkCheck.length, 0, "PRAGMA foreign_key_check must report zero violations");

    // Verify the inline REFERENCES constraint added on SQLite actually enforces ON DELETE SET NULL
    const [tempDomId] = await db("domains").insert({ address: "fk-check.example.com", user_id: userId });
    await db("users").where({ id: userId }).update({ default_domain_id: tempDomId });
    await db("domains").where({ id: tempDomId }).delete();
    const userAfterDomDel = await db("users").where({ id: userId }).first();
    assert.equal(userAfterDomDel.default_domain_id, null, "deleting referenced domain must SET NULL on users.default_domain_id");
  } finally {
    await db.destroy();
    cleanupDir(dir);
  }
});

test("2. MySQL UTC consistency, binary collation in findReusable, and dialect-portable FK error helper", async () => {
  const knexfileSrc = fs.readFileSync(path.join(repoRoot, "knexfile.js"), "utf8");
  const knexSrc = fs.readFileSync(path.join(repoRoot, "server/knex.js"), "utf8");
  for (const [label, src] of [["knexfile.js", knexfileSrc], ["server/knex.js", knexSrc]]) {
    assert.match(src, /timezone:\s*["']Z["']/, `${label} must set timezone: "Z" for MySQL/MariaDB`);
    assert.match(src, /SET time_zone = '\+00:00'/, `${label} must enforce session UTC time_zone on MySQL/MariaDB`);
  }

  const script = `
    const assert = require("node:assert/strict");
    const utils = require("./server/utils");
    const knex = require("./server/knex");
    const linkQuery = require("./server/queries/link.queries");

    // MySQL dateToUTC must format UTC components regardless of host timezone
    const d = new Date("2026-06-15T08:09:10.500Z");
    assert.equal(utils.dateToUTC(d), "2026-06-15 08:09:10");

    // isForeignKeyError covers SQLite, PostgreSQL, and MySQL
    assert.equal(utils.isForeignKeyError({ code: "SQLITE_CONSTRAINT_FOREIGNKEY" }), true);
    assert.equal(utils.isForeignKeyError({ code: "23503" }), true);
    assert.equal(utils.isForeignKeyError({ code: "ER_NO_REFERENCED_ROW_2" }), true);
    assert.equal(utils.isForeignKeyError({ errno: 1452 }), true);
    assert.equal(utils.isForeignKeyError({ code: "SQLITE_CONSTRAINT_UNIQUE" }), false);

    // Inspect SQL generated by findReusable under MySQL dialect
    let capturedSql = "";
    const orig = knex.client.queryBuilder;
    const origFirst = knex("links").constructor.prototype.first;
    knex("links").constructor.prototype.first = function () {
      capturedSql = this.toSQL().sql;
      return Promise.resolve(null);
    };
    (async () => {
      try {
        await linkQuery.findReusable({
          target: "https://example.com/CaseSensitive",
          user_id: 1,
          domain_id: null,
        });
        assert.match(capturedSql, /CONVERT\\(links\\.target USING utf8mb4\\) COLLATE utf8mb4_bin/i);
        console.log("OK");
      } finally {
        knex("links").constructor.prototype.first = origFirst;
        await knex.destroy();
      }
    })();
  `;

  const res = await runIsolatedNode(script, {
    DB_CLIENT: "mysql2",
    DB_HOST: "127.0.0.1",
    DB_NAME: "dyslinks_test",
    DB_USER: "root",
    DB_PASSWORD: "secret",
    JWT_SECRET: TEST_JWT_SECRET,
    REDIS_ENABLED: "false",
    TZ: "Asia/Tokyo",
  });
  assert.equal(res.code, 0, `Isolated MySQL check failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout, /OK/);
});

test("3. Query atomicity: user.remove evicts rotated apikey, visit.add ignores deleted links, batchRemove handles >500 rows", async () => {
  const { dir, dbPath } = makeTempDb("dyslinks-cr-queries-");
  try {
    const script = `
      const assert = require("node:assert/strict");
      const path = require("node:path");
      const knex = require("./server/knex");

      // Stub server/redis before requiring queries so no real Redis socket is opened
      const deletedCacheKeys = [];
      const redisModPath = require.resolve("./server/redis");
      const fakeRedis = {
        client: null,
        key: {
          userById: (id) => "user:id:" + id,
          userByApiKey: (apikey) => "user:apikey:" + apikey,
          link: (address, domain_id) => "link:" + address + "-" + (domain_id || ""),
          stats: (link_id) => "stats:" + link_id,
          domain: (address) => "domain:" + address,
          host: (address) => "host:" + address,
        },
        remove: {
          user: async () => {},
          link: async () => {},
          domain: async () => {},
          host: async () => {},
        },
        safeDelMany: async (keys) => {
          deletedCacheKeys.push(...keys.filter(Boolean));
        },
        safeGetJSON: async () => null,
        safeSetJSON: async () => {},
      };
      require.cache[redisModPath] = {
        id: redisModPath,
        filename: redisModPath,
        loaded: true,
        exports: fakeRedis,
      };
      const redis = require("./server/redis");
      const query = require("./server/queries");

      (async () => {
        try {
          await knex.migrate.latest({ directory: path.resolve("server/migrations") });

          // Seed user, rotate apikey in DB directly so caller's user object holds stale apikey
          const [userId] = await knex("users").insert({
            email: "rotate@example.com",
            password: "hash",
            verified: true,
            apikey: "new-authoritative-apikey",
          });
          const [domainId] = await knex("domains").insert({
            address: "userdom.example.com",
            user_id: userId,
          });
          await knex("users").where({ id: userId }).update({ default_domain_id: domainId });
          await knex("links").insert({
            address: "rot-link",
            target: "https://example.com/rot",
            user_id: userId,
            domain_id: domainId,
          });

          // Test clearDefaultDomain clears default_domain_id and invalidates user cache
          await query.user.clearDefaultDomain(domainId);
          const refreshed = await knex("users").where({ id: userId }).first();
          assert.equal(refreshed.default_domain_id, null);
          assert.ok(deletedCacheKeys.includes(redis.key.userById(userId)));
          assert.ok(deletedCacheKeys.includes(redis.key.userByApiKey("new-authoritative-apikey")));

          // Test user.remove with STALE apikey evicts BOTH stale and rotated DB apikeys
          deletedCacheKeys.length = 0;
          const removed = await query.user.remove({ id: userId, apikey: "stale-caller-apikey" });
          assert.equal(removed, true);
          assert.ok(deletedCacheKeys.includes(redis.key.userByApiKey("stale-caller-apikey")), "stale apikey evicted");
          assert.ok(deletedCacheKeys.includes(redis.key.userByApiKey("new-authoritative-apikey")), "rotated DB apikey evicted");
          assert.ok(deletedCacheKeys.includes(redis.key.domain("userdom.example.com")), "user domain evicted");
          assert.ok(deletedCacheKeys.includes(redis.key.link("rot-link", domainId)), "user link evicted");

          // Test visit.add returns null silently for non-existent / concurrently deleted link
          const resInc = await query.visit.add(
            { link_id: 999999, user_id: null, browser: "chrome", os: "linux", country: "us", referrer: "direct" },
            { incrementLink: true }
          );
          assert.equal(resInc, null);
          const resNoInc = await query.visit.add(
            { link_id: 999999, user_id: null, browser: "chrome", os: "linux", country: "us", referrer: "direct" },
            { incrementLink: false }
          );
          assert.equal(resNoInc, null);

          // Test link.batchRemove deletes >550 rows across multiple CHUNK_SIZE (500) batches cleanly
          const [bulkUserId] = await knex("users").insert({
            email: "bulk@example.com",
            password: "hash",
            verified: true,
          });
          const rows = [];
          for (let i = 0; i < 550; i++) {
            rows.push({
              address: "bulk-" + i,
              target: "https://example.com/" + i,
              user_id: bulkUserId,
              expire_in: "2020-01-01T00:00:00.000Z",
            });
          }
          for (let i = 0; i < rows.length; i += 100) {
            await knex("links").insert(rows.slice(i, i + 100));
          }
          deletedCacheKeys.length = 0;
          await query.link.batchRemove({ expire_in: ["<", "2025-01-01T00:00:00.000Z"] });
          const remaining = await knex("links").where({ user_id: bulkUserId }).count("* as c").first();
          assert.equal(Number(remaining.c), 0);
          assert.ok(deletedCacheKeys.length >= 550, "all 550 deleted link cache keys must be evicted");

          console.log("OK");
        } finally {
          await knex.destroy();
        }
      })();
    `;

    const res = await runIsolatedNode(script, {
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: dbPath,
      JWT_SECRET: TEST_JWT_SECRET,
      REDIS_ENABLED: "true",
    });
    assert.equal(res.code, 0, `Isolated query test failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
    assert.match(res.stdout, /OK/);
  } finally {
    cleanupDir(dir);
  }
});

test("4. HTTP regressions: no-store headers, clear_expire_in, atomic toggleShare, non-blocking createUser mail, surfaced validation errors", async () => {
  const { dir, dbPath } = makeTempDb("dyslinks-cr-http-");
  try {
    const script = `
      const assert = require("node:assert/strict");
      const http = require("node:http");
      const path = require("node:path");
      const bcrypt = require("bcryptjs");
      const knex = require("./server/knex");
      const mail = require("./server/mail");
      const utils = require("./server/utils");
      const { app } = require("./server/server");

      function req(baseUrl, method, urlPath, { headers = {}, body } = {}) {
        return fetch(baseUrl + urlPath, {
          method,
          headers,
          body,
          redirect: "manual",
        });
      }

      (async () => {
        const server = http.createServer(app);
        try {
          await knex.migrate.latest({ directory: path.resolve("server/migrations") });
          await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
          const { port } = server.address();
          const baseUrl = "http://127.0.0.1:" + port;
          const originHeaders = { Origin: baseUrl, Host: "127.0.0.1:" + port };

          // 1. Invalid bootstrap_secret on POST /api/auth/create-admin surfaces inline error (not swallowed)
          const badBootstrap = await req(baseUrl, "POST", "/api/auth/create-admin", {
            headers: {
              ...originHeaders,
              "Content-Type": "application/x-www-form-urlencoded",
              "HX-Request": "true",
              Accept: "text/html",
            },
            body: new URLSearchParams({
              email: "admin@example.com",
              password: "StrongPassword123!",
              bootstrap_secret: "wrong-secret",
            }),
          });
          assert.equal(badBootstrap.status, 200);
          const badBootstrapHtml = await badBootstrap.text();
          assert.match(badBootstrapHtml, /Invalid bootstrap secret/i);
          assert.match(badBootstrapHtml, /aria-invalid="true"/);

          // Seed verified admin user directly & mint session cookie
          const passwordHash = await bcrypt.hash("AdminPassword123!", 4);
          const [adminId] = await knex("users").insert({
            email: "admin@example.com",
            password: passwordHash,
            verified: true,
            role: "ADMIN",
            apikey: "admin-api-key-1234567890",
            token_version: 1,
          });
          const adminUser = await knex("users").where({ id: adminId }).first();
          const cookie = "token=" + utils.signToken(adminUser);

          // Create an expired link so we can test clear_expire_in & edit partial
          const pastIso = new Date(Date.now() - 120_000).toISOString();
          const [linkId] = await knex("links").insert({
            address: "expiring1",
            target: "https://example.com/exp",
            user_id: adminId,
            expire_in: pastIso,
          });
          const linkRow = await knex("links").where({ id: linkId }).first();

          // 2. Cache-Control: no-store on / and authenticated HTMX partials
          for (const checkPath of [
            "/",
            "/confirm-link-delete?id=" + linkRow.uuid,
            "/link/edit/" + linkRow.uuid,
            "/confirm-apikey-delete",
          ]) {
            const res = await req(baseUrl, "GET", checkPath, {
              headers: { Cookie: cookie, "HX-Request": "true" },
            });
            assert.equal(res.status, 200, checkPath + " should return 200");
            assert.match(
              res.headers.get("cache-control") || "",
              /no-store/i,
              checkPath + " must send Cache-Control: no-store"
            );
          }

          // 3. Edit partial renders clear_expire_in checkbox for short/expired link
          const editFormRes = await req(baseUrl, "GET", "/link/edit/" + linkRow.uuid, {
            headers: { Cookie: cookie, "HX-Request": "true" },
          });
          const editFormHtml = await editFormRes.text();
          assert.match(editFormHtml, /name="clear_expire_in"/, "expired link edit form must expose clear_expire_in checkbox");

          // Submitting HTML edit WITHOUT clear_expire_in keeps existing expire_in
          const keepRes = await req(baseUrl, "PATCH", "/api/links/" + linkRow.uuid, {
            headers: {
              ...originHeaders,
              Cookie: cookie,
              "HX-Request": "true",
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: new URLSearchParams({
              target: "https://example.com/exp-updated",
              address: "expiring1",
              initial_expire_in: "",
              expire_in: "",
            }),
          });
          assert.equal(keepRes.status, 200);
          const afterKeep = await knex("links").where({ id: linkId }).first();
          assert.ok(afterKeep.expire_in, "expire_in should remain when clear_expire_in is unchecked");

          // Submitting HTML edit WITH clear_expire_in=true clears expire_in in one step
          const clearRes = await req(baseUrl, "PATCH", "/api/links/" + linkRow.uuid, {
            headers: {
              ...originHeaders,
              Cookie: cookie,
              "HX-Request": "true",
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: new URLSearchParams({
              target: "https://example.com/exp-updated",
              address: "expiring1",
              initial_expire_in: "",
              expire_in: "",
              clear_expire_in: "true",
            }),
          });
          assert.equal(clearRes.status, 200);
          const afterClear = await knex("links").where({ id: linkId }).first();
          assert.equal(afterClear.expire_in, null, "clear_expire_in=true must clear expire_in to null");

          // 4. Invalid UUID in PATCH /api/links/:id renders error in partials/links/edit (not swallowed)
          const badUuidRes = await req(baseUrl, "PATCH", "/api/links/not-a-uuid", {
            headers: {
              ...originHeaders,
              Cookie: cookie,
              "HX-Request": "true",
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: new URLSearchParams({ target: "https://example.com/x", address: "abc" }),
          });
          assert.equal(badUuidRes.status, 200);
          const badUuidHtml = await badUuidRes.text();
          assert.match(badUuidHtml, /ID is invalid/i, "partials/links/edit must display non-field validation error");

          // 5. Invalid reset_password_token renders error in new_password_form (not swallowed)
          const badResetRes = await req(baseUrl, "POST", "/api/auth/new-password", {
            headers: {
              ...originHeaders,
              "HX-Request": "true",
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: new URLSearchParams({
              reset_password_token: "not-a-valid-uuid",
              new_password: "NewPassword123!",
              repeat_password: "NewPassword123!",
            }),
          });
          assert.equal(badResetRes.status, 200);
          const badResetHtml = await badResetRes.text();
          assert.match(badResetHtml, /Reset password token is invalid/i, "new_password_form must display reset_password_token error");

          // 6. toggleShare rejects sharing a banned domain atomically
          const [bannedDomainId] = await knex("domains").insert({
            address: "banned-share.example.com",
            banned: true,
            shared: false,
          });
          const toggleRes = await req(baseUrl, "POST", "/api/domains/admin/share/" + bannedDomainId, {
            headers: { ...originHeaders, Cookie: cookie },
          });
          assert.equal(toggleRes.status, 400);
          const toggleBody = await toggleRes.json();
          assert.match(toggleBody.error, /Cannot share a banned domain/i);
          const domainAfter = await knex("domains").where({ id: bannedDomainId }).first();
          assert.equal(Boolean(domainAfter.shared), false);

          // 7. Admin createUser succeeds even when mail.verification rejects (non-blocking mail)
          const origVerification = mail.verification;
          let mailAttempted = false;
          mail.verification = async () => {
            mailAttempted = true;
            throw new Error("Simulated SMTP outage");
          };
          const createUserRes = await req(baseUrl, "POST", "/api/users/admin", {
            headers: {
              ...originHeaders,
              Cookie: cookie,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              email: "newuser@example.com",
              password: "UserPassword123!",
              role: "USER",
              verified: false,
              banned: false,
              verification_email: true,
            }),
          });
          mail.verification = origVerification;
          assert.equal(createUserRes.status, 201, "createUser must return 201 (not 500) when SMTP fails");
          assert.equal(mailAttempted, true, "verification email send should still be attempted");
          const createdUser = await knex("users").where({ email: "newuser@example.com" }).first();
          assert.ok(createdUser, "newly created user should exist in DB");

          console.log("OK");
        } finally {
          server.close();
          await knex.destroy();
        }
      })();
    `;

    const res = await runIsolatedNode(script, {
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: dbPath,
      JWT_SECRET: TEST_JWT_SECRET,
      REDIS_ENABLED: "false",
      MAIL_ENABLED: "true",
      MAIL_HOST: "127.0.0.1",
      MAIL_FROM: "noreply@example.com",
      ADMIN_BOOTSTRAP_SECRET: "expected-secret-1234",
      ENABLE_RATE_LIMIT: "false",
      NODE_APP_INSTANCE: "1",
    });
    assert.equal(res.code, 0, `HTTP regression test failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
    assert.match(res.stdout, /OK/);
  } finally {
    cleanupDir(dir);
  }
});

test("5. OIDC-only mode (DISALLOW_LOGIN_FORM=true): hides password/email forms, blocks endpoints, deletes account via confirm_email", async () => {
  const { dir, dbPath } = makeTempDb("dyslinks-cr-oidc-");
  try {
    const script = `
      const assert = require("node:assert/strict");
      const http = require("node:http");
      const path = require("node:path");
      const knex = require("./server/knex");
      const utils = require("./server/utils");
      const { app } = require("./server/server");

      (async () => {
        const server = http.createServer(app);
        try {
          await knex.migrate.latest({ directory: path.resolve("server/migrations") });
          await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
          const { port } = server.address();
          const baseUrl = "http://127.0.0.1:" + port;
          const originHeaders = { Origin: baseUrl, Host: "127.0.0.1:" + port };

          const [userId] = await knex("users").insert({
            email: "sso-user@example.com",
            password: "random-oidc-password-hash",
            verified: true,
            oidc_sub: "sub-123",
            role: "ADMIN",
            token_version: 1,
          });
          const user = await knex("users").where({ id: userId }).first();
          const token = utils.signToken(user);
          const cookie = "token=" + token;

          // GET /settings hides change-password and change-email, renders confirm_email delete form
          const settingsRes = await fetch(baseUrl + "/settings", {
            headers: { Cookie: cookie },
          });
          assert.equal(settingsRes.status, 200);
          const html = await settingsRes.text();
          assert.doesNotMatch(html, /id="change-password"/, "change-password form must be hidden when DISALLOW_LOGIN_FORM=true");
          assert.doesNotMatch(html, /id="change-email"/, "change-email form must be hidden when DISALLOW_LOGIN_FORM=true");
          assert.match(html, /name="confirm_email"/, "delete-account form must ask for confirm_email when DISALLOW_LOGIN_FORM=true");

          // POST /api/auth/change-password and /api/auth/change-email are disabled
          const cpRes = await fetch(baseUrl + "/api/auth/change-password", {
            method: "POST",
            headers: { ...originHeaders, Cookie: cookie, "Content-Type": "application/json" },
            body: JSON.stringify({ currentpassword: "x", newpassword: "NewPassword123!" }),
          });
          assert.equal(cpRes.status, 400);

          const ceRes = await fetch(baseUrl + "/api/auth/change-email", {
            method: "POST",
            headers: { ...originHeaders, Cookie: cookie, "Content-Type": "application/json" },
            body: JSON.stringify({ password: "x", email: "other@example.com" }),
          });
          assert.equal(ceRes.status, 400);

          // POST /api/users/delete rejects mismatched confirm_email
          const badDel = await fetch(baseUrl + "/api/users/delete", {
            method: "POST",
            headers: { ...originHeaders, Cookie: cookie, "Content-Type": "application/json" },
            body: JSON.stringify({ confirm_email: "wrong@example.com" }),
          });
          assert.equal(badDel.status, 400);
          const stillThere = await knex("users").where({ id: userId }).first();
          assert.ok(stillThere, "user must not be deleted on mismatched confirm_email");

          // POST /api/users/delete succeeds with matching confirm_email (case-insensitive)
          const okDel = await fetch(baseUrl + "/api/users/delete", {
            method: "POST",
            headers: { ...originHeaders, Cookie: cookie, "Content-Type": "application/json" },
            body: JSON.stringify({ confirm_email: "SSO-USER@example.com" }),
          });
          assert.equal(okDel.status, 200);
          const deleted = await knex("users").where({ id: userId }).first();
          assert.equal(deleted, undefined, "user must be deleted on matching confirm_email");

          console.log("OK");
        } finally {
          server.close();
          await knex.destroy();
        }
      })();
    `;

    const res = await runIsolatedNode(script, {
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: dbPath,
      JWT_SECRET: TEST_JWT_SECRET,
      REDIS_ENABLED: "false",
      DISALLOW_LOGIN_FORM: "true",
      OIDC_ENABLED: "false",
      MAIL_HOST: "127.0.0.1",
      MAIL_FROM: "noreply@example.com",
      ENABLE_RATE_LIMIT: "false",
      NODE_APP_INSTANCE: "1",
    });
    assert.equal(res.code, 0, `OIDC-only test failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
    assert.match(res.stdout, /OK/);
  } finally {
    cleanupDir(dir);
  }
});

test("6. Mail token/sender guards, DNS lookup timeout in bannedHost, and graceful cron/queue shutdown", async () => {
  const { dir, dbPath } = makeTempDb("dyslinks-cr-ops-");
  try {
    const script = `
      const assert = require("node:assert/strict");
      const dns = require("node:dns");
      const path = require("node:path");

      // Patch dns.lookup BEFORE requiring validators so promisify(dns.lookup) wraps our hanging stub
      const origLookup = dns.lookup;
      dns.lookup = function hangingLookup(_host, _opts, _cb) {
        // intentionally never invokes callback
      };

      const knex = require("./server/knex");
      const mail = require("./server/mail");
      const validators = require("./server/handlers/validators.handler");

      (async () => {
        try {
          await knex.migrate.latest({ directory: path.resolve("server/migrations") });

          // 1. Mail builders reject missing/blank tokens instead of generating /verify/undefined
          assert.throws(() => mail.buildVerificationEmail({}), /Missing verification token/i);
          assert.throws(() => mail.buildChangeEmail({ change_email_token: "   " }), /Missing change-email token/i);
          assert.throws(() => mail.buildResetPasswordEmail({ reset_password_token: null }), /Missing reset-password token/i);

          // Missing MAIL_FROM & MAIL_USER throws when attempting to send
          await assert.rejects(
            () => mail.emailChangedNotice("old@example.com", "new@example.com"),
            /neither MAIL_FROM nor MAIL_USER/i
          );

          // 2. bannedHost DNS lookup times out instead of hanging forever (~3s bound)
          const start = Date.now();
          await validators.bannedHost("https://hanging-dns.example.com/path");
          const elapsed = Date.now() - start;
          assert.ok(elapsed >= 2500 && elapsed < 8000, "bannedHost DNS lookup should time out cleanly (~3s), took " + elapsed + "ms");

          // 3. queues.visit.close() awaits in-flight inline visit promises before resolving
          let visitResolved = false;
          const visitModPath = require.resolve("./server/queues/visit.js");
          require.cache[visitModPath] = {
            id: visitModPath,
            filename: visitModPath,
            loaded: true,
            exports: async () => {
              await new Promise((r) => setTimeout(r, 120));
              visitResolved = true;
            },
          };
          const queues = require("./server/queues");
          queues.visit.add({ link_id: 1 });
          await queues.visit.close(2000);
          assert.equal(visitResolved, true, "queues.visit.close() must await in-flight inline visit");

          // 4. cron.stop() awaits an active sweep cleanly
          const cron = require("./server/cron");
          assert.equal(typeof cron.stop, "function");
          await cron.stop();

          console.log("OK");
        } finally {
          dns.lookup = origLookup;
          await knex.destroy();
        }
      })();
    `;

    const res = await runIsolatedNode(script, {
      DB_CLIENT: "better-sqlite3",
      DB_FILENAME: dbPath,
      JWT_SECRET: TEST_JWT_SECRET,
      REDIS_ENABLED: "false",
      MAIL_ENABLED: "true",
      MAIL_HOST: "127.0.0.1",
      MAIL_FROM: "",
      MAIL_USER: "",
    });
    assert.equal(res.code, 0, `Ops/mail/DNS/shutdown test failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
    assert.match(res.stdout, /OK/);
  } finally {
    cleanupDir(dir);
  }
});

test("7. Frontend JS regressions: password toggle ARIA, dialog copy fallback, touch tooltip guard, slug clear, error recovery, stats.js", async () => {
  const mainJs = fs.readFileSync(path.join(repoRoot, "static/scripts/main.js"), "utf8");
  const statsJs = fs.readFileSync(path.join(repoRoot, "static/scripts/stats.js"), "utf8");

  // --- Test main.js in lightweight DOM sandbox ---
  const createClassList = (initial = []) => {
    const set = new Set(initial);
    return {
      add: (...c) => c.forEach((x) => set.add(x)),
      remove: (...c) => c.forEach((x) => set.delete(x)),
      contains: (c) => set.has(c),
      toggle: (c, force) => (force === undefined ? (set.has(c) ? (set.delete(c), false) : (set.add(c), true)) : (force ? set.add(c) : set.delete(c), Boolean(force))),
      [Symbol.iterator]: () => set[Symbol.iterator](),
    };
  };

  const makeEl = ({ tagName, id = "", type = "", classes = [], attrs = {}, dataset = {}, textContent = "", value = "", checked = false, disabled = false, open = false } = {}) => {
    const attrMap = new Map(Object.entries(attrs));
    const listeners = new Map();
    const el = {
      nodeType: 1,
      tagName: String(tagName || "div").toUpperCase(),
      id,
      type,
      classList: createClassList(classes),
      dataset: { ...dataset },
      textContent,
      innerHTML: "",
      value,
      checked,
      disabled,
      open,
      style: {
        setProperty() {},
        removeProperty() {},
        getPropertyValue() { return ""; },
      },
      children: [],
      parentNode: null,
      get parentElement() { return this.parentNode; },
      focused: false,
      focusOpts: null,
      selected: false,
      removed: false,
      focus(opts) { this.focused = true; this.focusOpts = opts || null; doc.activeElement = this; },
      select() { this.selected = true; },
      remove() {
        this.removed = true;
        if (this.parentNode && this.parentNode.children) {
          this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        }
        this.parentNode = null;
      },
      append(...nodes) {
        for (const n of nodes) {
          if (n && typeof n === "object") n.parentNode = this;
          this.children.push(n);
        }
      },
      appendChild(n) { this.append(n); return n; },
      removeChild(n) {
        if (n && n.parentNode === this) {
          this.children = this.children.filter((c) => c !== n);
          n.parentNode = null;
        }
        return n;
      },
      replaceChildren(...nodes) {
        this.children.forEach((c) => { if (c) c.parentNode = null; });
        this.children = [];
        this.append(...nodes);
      },
      setAttribute(k, v) { attrMap.set(k, String(v)); },
      getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
      hasAttribute(k) { return attrMap.has(k); },
      removeAttribute(k) { attrMap.delete(k); },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatch(ev, evtObj = {}) {
        for (const fn of listeners.get(ev) || []) fn(evtObj);
      },
      contains(node) {
        let cur = node;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      matches(sel) {
        return sel.split(",").map((s) => s.trim()).some((part) => {
          if (part === "dialog[open]") return this.tagName === "DIALOG" && this.open;
          if (part === "dialog.dialog") return this.tagName === "DIALOG" && this.classList.contains("dialog");
          if (part === ".dialog") return this.classList.contains("dialog");
          if (part === ".field") return this.classList.contains("field");
          if (part === ".target-wrapper") return this.classList.contains("target-wrapper");
          if (part === ".table-card") return this.classList.contains("table-card");
          if (part === "[data-tooltip]") return this.hasAttribute("data-tooltip");
          if (part === "#app-tooltip") return this.id === "app-tooltip";
          if (part === "[data-action]") return Boolean(this.dataset.action);
          if (part === "[role=\"tab\"]") return this.getAttribute("role") === "tab";
          if (part === "p.error[id]") return this.tagName === "P" && this.classList.contains("error") && Boolean(this.id);
          if (part === "input" || part === "select" || part === "textarea") return this.tagName === part.toUpperCase();
          if (part === '[aria-invalid="true"]') return this.getAttribute("aria-invalid") === "true";
          if (part === "tbody tr.loading-placeholder") return this.tagName === "TR" && this.classList.contains("loading-placeholder");
          if (part === "td") return this.tagName === "TD";
          if (part === ".nav") return this.classList.contains("nav");
          if (part === "nav") return this.tagName === "NAV";
          if (part === '.category-tab nav[role="tablist"]') {
            return this.tagName === "NAV" && this.getAttribute("role") === "tablist" && this.parentNode?.classList?.contains("category-tab");
          }
          if (part === ".slug-status-text") return this.classList.contains("slug-status-text");
          return false;
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches && cur.matches(sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const visit = (node) => {
          for (const c of node.children || []) {
            if (c.matches && c.matches(sel)) out.push(c);
            visit(c);
          }
        };
        visit(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      getBoundingClientRect() {
        return { left: 10, top: 40, width: 80, height: 24, right: 90, bottom: 64 };
      },
    };
    return el;
  };

  const docListeners = new Map();
  const byId = new Map();
  const body = makeEl({ tagName: "body" });
  const appTooltip = makeEl({ tagName: "div", id: "app-tooltip" });
  const appToast = makeEl({ tagName: "div", id: "app-toast" });
  const appToastMessage = makeEl({ tagName: "span", id: "app-toast-message" });
  appToast.append(appToastMessage);
  const slugStatus = makeEl({ tagName: "span", id: "slug-status", dataset: { state: "available" } });
  const slugStatusText = makeEl({ tagName: "span", classes: ["slug-status-text"], textContent: "Available" });
  slugStatus.append(slugStatusText);
  const customUrlField = makeEl({ tagName: "div", id: "customurl-label", classes: ["field", "error"] });
  const verifiedCb = makeEl({ tagName: "input", id: "create-user-verified", type: "checkbox", checked: false });
  const bannedCb = makeEl({ tagName: "input", id: "create-user-banned", type: "checkbox", checked: false });
  const sendLabel = makeEl({ tagName: "label", id: "send-email-label" });
  const sendInput = makeEl({ tagName: "input", id: "create-user-send-email", type: "checkbox", checked: true });

  [appTooltip, appToast, appToastMessage, slugStatus, customUrlField, verifiedCb, bannedCb, sendLabel, sendInput].forEach((el) => {
    if (el.id) byId.set(el.id, el);
  });

  const htmxTriggers = [];
  let execCommandCalls = 0;
  const doc = {
    body,
    activeElement: body,
    documentElement: makeEl({ tagName: "html" }),
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    createElement: (tag) => makeEl({ tagName: tag }),
    execCommand(cmd) {
      if (cmd === "copy") { execCommandCalls += 1; return true; }
      return false;
    },
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    dispatch(ev, evtObj) {
      for (const fn of docListeners.get(ev) || []) fn(evtObj);
    },
  };

  const sandbox = {
    window: {
      location: { origin: "http://example.com", replace() {} },
      innerWidth: 1024,
      addEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {} }),
    },
    document: doc,
    navigator: {}, // intentionally no navigator.clipboard (non-HTTPS fallback path)
    htmx: {
      trigger(target, eventName) { htmxTriggers.push({ target, eventName }); },
    },
    setTimeout: (fn, ms) => {
      const t = setTimeout(fn, ms);
      if (typeof t.unref === "function") t.unref();
      return t;
    },
    clearTimeout,
    URL,
    console,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(mainJs, sandbox);

  // 7a. syncPreservedFieldAria skips .toggle-switch[switch] so #password-enabled is never aria-invalid
  const pwField = makeEl({ tagName: "div", classes: ["field", "error"] });
  const pwSwitch = makeEl({ tagName: "input", id: "password-enabled", type: "checkbox", classes: ["toggle-switch"], attrs: { switch: "" } });
  const pwInput = makeEl({ tagName: "input", id: "password", type: "password" });
  const pwErr = makeEl({ tagName: "p", id: "password-error", classes: ["error"], textContent: "Too short" });
  pwField.append(pwSwitch, pwInput, pwErr);
  body.append(pwField);
  sandbox.syncPreservedFieldAria(pwField);
  assert.equal(pwSwitch.getAttribute("aria-invalid"), null, "toggle-switch must never be marked aria-invalid");
  assert.equal(pwInput.getAttribute("aria-invalid"), "true", "actual password input must be marked aria-invalid");

  // 7b. Non-HTTPS handleCopyLink mounts fallback <textarea> inside open <dialog> & restores focus
  const openDialog = makeEl({ tagName: "dialog", classes: ["dialog"], open: true });
  const copyBtn = makeEl({ tagName: "button", dataset: { url: "http://short.test/abc" } });
  openDialog.append(copyBtn);
  body.append(openDialog);
  copyBtn.focus();
  let appendedParent = null;
  const origAppendChild = openDialog.appendChild.bind(openDialog);
  openDialog.appendChild = (node) => {
    appendedParent = openDialog;
    return origAppendChild(node);
  };
  await sandbox.handleCopyLink(copyBtn);
  assert.equal(execCommandCalls, 1, "execCommand('copy') should run in non-HTTPS fallback");
  assert.equal(appendedParent, openDialog, "fallback textarea must mount inside open ancestor <dialog>, not document.body");
  assert.equal(copyBtn.focused, true, "previous focus must be restored after copy");
  assert.equal(copyBtn.focusOpts?.preventScroll, true, "focus restoration must pass preventScroll: true");

  // 7c. initTooltips ignores pointerType === "touch"
  const tooltipTrigger = makeEl({ tagName: "button", attrs: { "data-tooltip": "Copy link" } });
  doc.dispatch("pointerover", { pointerType: "touch", target: tooltipTrigger });
  assert.equal(appTooltip.textContent, "", "touch pointerover must not open hover tooltip");
  doc.dispatch("pointerover", { pointerType: "mouse", target: tooltipTrigger });
  assert.equal(appTooltip.textContent, "Copy link", "mouse pointerover should open tooltip");

  // 7d. htmx:afterSwap clears stale #slug-status when #customurl-label has .error
  body.dispatch("htmx:afterSwap", { target: customUrlField });
  assert.equal(slugStatus.hidden, true, "stale #slug-status must be hidden when customurl has server error");
  assert.equal(slugStatus.dataset.state, undefined, "stale #slug-status data-state must be cleared");
  assert.equal(slugStatusText.textContent, "", "stale #slug-status text must be cleared when customurl has server error");

  // 7e. handleHtmxRequestError handles #stats-section, .table-card (tab rollback + retry button), and unknown targets
  const statsSection = makeEl({ tagName: "section", id: "stats-section" });
  sandbox.handleHtmxRequestError({ target: statsSection, detail: { target: statsSection } });
  assert.match(statsSection.innerHTML, /Could not load link statistics/i);

  const tableCard = makeEl({ tagName: "div", classes: ["table-card"] });
  const categoryTab = makeEl({ tagName: "div", classes: ["category-tab"] });
  const nav = makeEl({ tagName: "nav", attrs: { role: "tablist" } });
  const tabLinks = makeEl({ tagName: "button", id: "tab-links", attrs: { role: "tab", "aria-selected": "true" }, classes: ["active"] });
  const tabUsers = makeEl({ tagName: "button", id: "tab-users", attrs: { role: "tab", "aria-selected": "false" } });
  byId.set("tab-links", tabLinks);
  byId.set("tab-users", tabUsers);
  nav.append(tabLinks, tabUsers);
  categoryTab.append(nav);
  const tbody = makeEl({ tagName: "tbody" });
  const loadingTr = makeEl({ tagName: "tr", classes: ["loading-placeholder"] });
  const loadingTd = makeEl({ tagName: "td", attrs: { colspan: "5" } });
  loadingTr.append(loadingTd);
  tbody.append(loadingTr);
  tableCard.append(categoryTab, tbody);
  body.append(tableCard);

  // Switch tab to tabUsers, then simulate HTMX error -> tab rolls back to tabLinks & loading row replaced with Retry
  sandbox.setTab({ currentTarget: tabUsers, target: tabUsers });
  assert.equal(tabUsers.getAttribute("aria-selected"), "true");
  sandbox.handleHtmxRequestError({ target: tbody, detail: { target: tbody, elt: tabUsers } });
  assert.equal(tabLinks.getAttribute("aria-selected"), "true", "previous active tab must be restored on table request failure");
  assert.equal(tabUsers.getAttribute("aria-selected"), "false");
  const retryBtn = tbody.querySelector("[data-action]");
  assert.ok(retryBtn && retryBtn.dataset.action === "retry-table", "loading placeholder must be replaced with retry-table button");
  doc.dispatch("click", { target: retryBtn });
  assert.ok(htmxTriggers.some((t) => t.eventName === "reloadMainTable"), "clicking retry-table must trigger reloadMainTable");

  // Unknown target falls back to toast instead of failing silently
  appToastMessage.textContent = "";
  const unknownEl = makeEl({ tagName: "div" });
  sandbox.handleHtmxRequestError({ target: unknownEl, detail: { target: unknownEl } });
  assert.match(appToastMessage.textContent, /An error occurred/i);

  // 7f. canSendVerificationEmail unchecks & disables hidden checkbox
  verifiedCb.checked = true;
  sandbox.canSendVerificationEmail();
  assert.equal(sendLabel.classList.contains("hidden"), true);
  assert.equal(sendInput.checked, false, "hidden verification email checkbox must be unchecked");
  assert.equal(sendInput.disabled, true, "hidden verification email checkbox must be disabled");
  verifiedCb.checked = false;
  sandbox.canSendVerificationEmail();
  assert.equal(sendLabel.classList.contains("hidden"), false);
  assert.equal(sendInput.disabled, false);

  // --- Test stats.js light tooltip contrast & distinct tooltip option objects per chart ---
  const statsSandbox = {
    window: {
      addEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {} }),
    },
    document: {
      documentElement: makeEl({ tagName: "html", attrs: { "data-theme": "light" } }),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
    console,
  };
  statsSandbox.globalThis = statsSandbox;
  vm.createContext(statsSandbox);
  vm.runInContext(statsJs, statsSandbox);

  const lightTheme = statsSandbox.getChartTheme();
  assert.equal(lightTheme.tooltipBody, "#5b46d9", "light-mode tooltipBody must meet WCAG AA contrast (#5b46d9)");

  const browsersChart = {
    options: {
      plugins: { tooltip: { enabled: true } },
      scales: {
        x: { grid: {}, ticks: {} },
        y: { grid: {}, ticks: {} },
      },
    },
    data: { datasets: [{}] },
    update() {},
  };
  const referrersChart = {
    canvas: { dataset: { day: "[]" } }, // empty referrers -> tooltipEnabled: false
    options: {
      plugins: { legend: { labels: {} }, tooltip: { enabled: true } },
    },
    data: { datasets: [{}] },
    update() {},
  };
  vm.runInContext(
    "dyslinksCharts.browsers = __b; dyslinksCharts.referrers = __r; updateChartsTheme();",
    Object.assign(statsSandbox, { __b: browsersChart, __r: referrersChart })
  );
  assert.notEqual(
    browsersChart.options.plugins.tooltip,
    referrersChart.options.plugins.tooltip,
    "updateChartsTheme must assign distinct tooltip option objects per chart"
  );
  assert.equal(referrersChart.options.plugins.tooltip.enabled, false, "empty referrers chart tooltip must be disabled");
  assert.equal(browsersChart.options.plugins.tooltip.enabled, true, "disabling referrers tooltip must not mutate browsers chart tooltip");
});

test("8. Static contracts: CSS fixes, dead file removal, Docker Compose hardening, OpenAPI & .example.env sync", () => {
  const css = fs.readFileSync(path.join(repoRoot, "static/css/styles.css"), "utf8");
  assert.match(css, /dialog\.dialog \.content p:not\(\.error,\s*\.success\)/, "dialog paragraph rule must exclude .error and .success");
  assert.match(css, /@layer base\s*\{[\s\S]*:focus-visible/, "generic :focus-visible must live inside @layer base");
  assert.doesNotMatch(css, /\.slug-input-wrapper input\s*\{[^}]*font-size:[^;]*!important/, "slug input font-size must not use !important");
  assert.doesNotMatch(css, /:root:has\(\s*>\s*head\s*>\s*meta\[name="color-scheme"\]/, "redundant :root:has(meta[name=color-scheme]) selector should be removed");
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*dialog\.dialog\[open\][\s\S]*transition-duration:\s*0\.1s/,
    "prefers-reduced-motion must shorten top-layer transition-duration without stripping display/overlay"
  );
  assert.match(
    css,
    /@media \(prefers-reduced-motion: no-preference\)[\s\S]*dialog\.dialog \.loading svg/,
    "loading spinner animation must be guarded by prefers-reduced-motion: no-preference"
  );

  // Dead files removed
  for (const removedRel of [
    "server/utils/map.json",
    "server/views/partials/icons/send.hbs",
    "server/views/partials/admin/dialog/frame.hbs",
    "server/views/partials/links/dialog/frame.hbs",
    "server/views/partials/settings/apikey_dialog.hbs",
    "server/views/partials/settings/domain/dialog.hbs",
    "server/views/partials/links/dialog/message.hbs",
    "server/views/partials/admin/dialog/message.hbs",
  ]) {
    assert.equal(fs.existsSync(path.join(repoRoot, removedRel)), false, `${removedRel} should be deleted`);
  }

  // No remaining hx-ext="path-params" in any view
  const walkViews = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkViews(full);
      else if (entry.name.endsWith(".hbs")) {
        const content = fs.readFileSync(full, "utf8");
        assert.doesNotMatch(content, /hx-ext=["']path-params["']/, `${full} must not use removed path-params extension`);
      }
    }
  };
  walkViews(path.join(repoRoot, "server/views"));

  // Docker Compose hardening
  const composeDefault = fs.readFileSync(path.join(repoRoot, "docker-compose.yml"), "utf8");
  assert.match(composeDefault, /DB_CLIENT:\s*better-sqlite3/);
  assert.match(composeDefault, /REDIS_ENABLED:\s*["']false["']/);
  for (const composeFile of [
    "docker-compose.postgres.yml",
    "docker-compose.mariadb.yml",
    "docker-compose.sqlite-redis.yml",
  ]) {
    const content = fs.readFileSync(path.join(repoRoot, composeFile), "utf8");
    assert.match(content, /=\s*"PONG"/, `${composeFile} Redis healthcheck must assert exact PONG response`);
    assert.match(content, /tr -d '\\r\\n'/, `${composeFile} must strip CR/LF from REDIS_PASSWORD_FILE`);
  }

  // OpenAPI & .example.env sync
  const apiSpec = require(path.join(repoRoot, "docs/api/api.js"));
  assert.ok(apiSpec.paths["/links/check-slug"]?.get, "OpenAPI must document GET /links/check-slug");
  assert.ok(apiSpec.paths["/auth/login"]?.post, "OpenAPI must document POST /auth/login");
  assert.ok(apiSpec.paths["/auth/change-password"]?.post, "OpenAPI must document POST /auth/change-password");
  assert.ok(apiSpec.paths["/auth/apikey"]?.delete, "OpenAPI must document DELETE /auth/apikey");
  const skipParam = apiSpec.paths["/links"].get.parameters.find((p) => p.name === "skip");
  assert.equal(skipParam?.schema?.maximum, 1000000);
  assert.ok(apiSpec.components.schemas.AdminLink.properties.max_clicks_formatted);
  assert.ok(apiSpec.components.schemas.AdminLink.properties.has_short_or_expired_expiry);
  assert.ok(apiSpec.components.schemas.UpdateLinkBody.properties.clear_expire_in);
  assert.ok(Array.isArray(apiSpec.components.schemas.UpdateLinkBody.properties.max_clicks.oneOf));

  const exampleEnv = fs.readFileSync(path.join(repoRoot, ".example.env"), "utf8");
  assert.match(exampleEnv, /^DB_ROOT_PASSWORD=/m, ".example.env must document DB_ROOT_PASSWORD");
});
