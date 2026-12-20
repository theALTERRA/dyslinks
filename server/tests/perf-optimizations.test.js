const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const knexLib = require("knex");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dyslinks-perf-"));
const dbFile = path.join(tmpDir, "perf.sqlite");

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
process.env.NODE_APP_INSTANCE = "1";

const pkg = require("../../package.json");
const WORLD_MAP_VIEW_BOX = "0 0 1008.8549 651.45282";
const knex = require("../knex");
const query = require("../queries");
const utils = require("../utils");
const { app } = require("../server");

let httpServer;
let serverPort;
let baseUrl;
let adminToken;
let apiKey;

function rawGet(pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: serverPort,
        path: pathname,
        method: "GET",
        headers,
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
    body: { email: "perf-admin@example.com", password: "StrongPassword123!" },
  });
  assert.equal(adminRes.status, 201);
  adminToken = adminRes.json.token;

  const keyRes = await jsonRequest("/api/auth/apikey", {
    method: "POST",
    headers: { Cookie: `token=${adminToken}`, Origin: baseUrl },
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

test("visit.queries.find() aggregates nested periods accurately and guards against unsafe keys", async () => {
  const link = await query.link.create({
    address: "visit-perf",
    target: "https://example.com/visit-perf",
    user_id: 1,
    domain_id: null,
  });

  const now = Date.now();
  const oneHourAgo = new Date(now - 60 * 60 * 1000);
  const threeDaysAgo = new Date(now - 3 * 24 * 60 * 60 * 1000);
  const sixtyDaysAgo = new Date(now - 60 * 24 * 60 * 60 * 1000);

  const toBucket = (d) => {
    const iso = d.toISOString();
    return iso.substring(0, 10) + " " + iso.substring(11, 13) + ":00:00";
  };

  for (const row of [
    {
      link_id: link.id,
      user_id: 1,
      total: 2,
      br_chrome: 2,
      os_windows: 2,
      countries: '{"us":2,"__proto__":99,"constructor":5}',
      referrers: '{"news[dot]ycombinator[dot]com":2,"prototype":4}',
      hour_bucket: toBucket(oneHourAgo),
      created_at: utils.dateToUTC(oneHourAgo),
      updated_at: utils.dateToUTC(oneHourAgo),
    },
    {
      link_id: link.id,
      user_id: 1,
      total: 3,
      br_firefox: 3,
      os_linux: 3,
      countries: JSON.stringify({ de: 3 }),
      referrers: JSON.stringify({ direct: 3 }),
      hour_bucket: toBucket(threeDaysAgo),
      created_at: utils.dateToUTC(threeDaysAgo),
      updated_at: utils.dateToUTC(threeDaysAgo),
    },
    {
      link_id: link.id,
      user_id: 1,
      total: 4,
      br_safari: 4,
      os_macos: 4,
      countries: JSON.stringify({ jp: 4 }),
      referrers: JSON.stringify({ direct: 4 }),
      hour_bucket: toBucket(sixtyDaysAgo),
      created_at: utils.dateToUTC(sixtyDaysAgo),
      updated_at: utils.dateToUTC(sixtyDaysAgo),
    },
  ]) {
    await knex("visits").insert(row);
  }

  const result = await query.visit.find({ link_id: link.id });

  assert.equal(result.lastDay.total, 2);
  assert.equal(result.lastWeek.total, 5);
  assert.equal(result.lastMonth.total, 5);
  assert.equal(result.lastYear.total, 9);

  const byName = (arr) => Object.fromEntries(arr.map((item) => [item.name, item.value]));

  assert.equal(byName(result.lastDay.stats.browser).chrome, 2);
  assert.equal(byName(result.lastDay.stats.browser).firefox, 0);
  assert.equal(byName(result.lastWeek.stats.browser).firefox, 3);
  assert.equal(byName(result.lastYear.stats.browser).safari, 4);

  assert.equal(byName(result.lastYear.stats.os).windows, 2);
  assert.equal(byName(result.lastYear.stats.os).linux, 3);
  assert.equal(byName(result.lastYear.stats.os).macos, 4);

  const dayCountries = byName(result.lastDay.stats.country);
  assert.equal(dayCountries.us, 2);
  assert.equal(Object.hasOwn(dayCountries, "__proto__"), false);
  assert.equal(Object.hasOwn(dayCountries, "constructor"), false);

  const dayReferrers = byName(result.lastDay.stats.referrer);
  assert.equal(dayReferrers["news[dot]ycombinator[dot]com"], 2);
  assert.equal(Object.hasOwn(dayReferrers, "prototype"), false);

  assert.deepEqual(byName(result.lastYear.stats.country), { jp: 4, de: 3, us: 2 });
  assert.deepEqual(byName(result.lastYear.stats.referrer), { direct: 7, "news[dot]ycombinator[dot]com": 2 });
  assert.equal({}.polluted, undefined);
});

test("host.queries.findBanned() deduplicates, lowercases, and returns banned host or null", async () => {
  await query.host.add({ address: "198.51.100.10", banned: false, banned_by_id: 1 });
  await query.host.add({ address: "198.51.100.20", banned: true, banned_by_id: 1 });
  await query.host.add({ address: "2001:db8::1", banned: true, banned_by_id: 1 });

  assert.equal(await query.host.findBanned([]), null);
  assert.equal(await query.host.findBanned(null), null);
  assert.equal(await query.host.findBanned(["", "   "]), null);
  assert.equal(await query.host.findBanned(["198.51.100.10", "198.51.100.99"]), null);

  const bannedV4 = await query.host.findBanned(["198.51.100.10", " 198.51.100.20 ", "198.51.100.20"]);
  assert.ok(bannedV4);
  assert.equal(bannedV4.address, "198.51.100.20");
  assert.equal(Boolean(bannedV4.banned), true);

  const bannedV6 = await query.host.findBanned(["2001:DB8::1"]);
  assert.ok(bannedV6);
  assert.equal(bannedV6.address, "2001:db8::1");
  assert.equal(Boolean(bannedV6.banned), true);
});

test("20261210000000_visits_created_at_index migration is idempotent across up/down/up", async () => {
  const migDb = path.join(tmpDir, "mig-visits-idx.sqlite");
  const migKnex = knexLib({
    client: "better-sqlite3",
    connection: { filename: migDb },
    useNullAsDefault: true,
  });

  const hasVisitCreatedAtIdx = async () => {
    const rows = await migKnex.raw(
      "SELECT 1 FROM sqlite_master WHERE type = 'index' AND tbl_name = 'visits' AND name = 'visits_link_id_created_at_index'"
    );
    return Array.isArray(rows) && rows.length > 0;
  };

  try {
    await migKnex.migrate.latest({
      directory: path.resolve(__dirname, "../migrations"),
    });
    assert.equal(await hasVisitCreatedAtIdx(), true);

    const mig = require("../migrations/20261210000000_visits_created_at_index");
    await mig.up(migKnex);
    assert.equal(await hasVisitCreatedAtIdx(), true);

    await mig.down(migKnex);
    assert.equal(await hasVisitCreatedAtIdx(), false);

    await mig.down(migKnex);
    assert.equal(await hasVisitCreatedAtIdx(), false);

    await mig.up(migKnex);
    assert.equal(await hasVisitCreatedAtIdx(), true);
  } finally {
    await migKnex.destroy();
  }
});

test("versioned static assets send immutable cache headers while unversioned root files use 1h", async () => {
  const jsRes = await rawGet(`/scripts/main.js?v=${encodeURIComponent(pkg.version)}`, {
    Host: "localhost:3000",
  });
  assert.equal(jsRes.status, 200);
  assert.match(String(jsRes.headers["cache-control"] || ""), /max-age=31536000/i);
  assert.match(String(jsRes.headers["cache-control"] || ""), /immutable/i);

  const mapRes = await rawGet(`/images/world-map.svg?v=${encodeURIComponent(pkg.version)}`, {
    Host: "localhost:3000",
  });
  assert.equal(mapRes.status, 200);
  assert.match(String(mapRes.headers["cache-control"] || ""), /max-age=31536000/i);
  assert.match(String(mapRes.headers["cache-control"] || ""), /immutable/i);

  const robotsRes = await rawGet("/robots.txt", { Host: "localhost:3000" });
  assert.equal(robotsRes.status, 200);
  assert.match(String(robotsRes.headers["cache-control"] || ""), /max-age=3600/i);
  assert.doesNotMatch(String(robotsRes.headers["cache-control"] || ""), /immutable/i);
});

test("HTMX row refreshes return lightweight rows while admin tab switches return full tables", async () => {
  const created = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": apiKey },
    body: { target: "https://example.com/htmx-rows", customurl: "htmx-rows" },
  });
  assert.equal(created.status, 201);

  const userRowsRes = await rawGet("/api/links", {
    Host: "localhost:3000",
    Accept: "text/html",
    "hx-request": "true",
    Cookie: `token=${adminToken}`,
  });
  assert.equal(userRowsRes.status, 200);
  assert.match(userRowsRes.body, /<tbody>/);
  assert.match(userRowsRes.body, /<input id="total" name="total" type="hidden"/);
  assert.match(userRowsRes.body, /htmx-rows/);
  assert.doesNotMatch(userRowsRes.body, /<thead/);
  assert.doesNotMatch(userRowsRes.body, /<dialog/);

  for (const adminPath of ["/api/links/admin", "/api/users/admin", "/api/domains/admin"]) {
    const rowsOnly = await rawGet(adminPath, {
      Host: "localhost:3000",
      Accept: "text/html",
      "hx-request": "true",
      "hx-target": "admin-table-body",
      Cookie: `token=${adminToken}`,
    });
    assert.equal(rowsOnly.status, 200);
    assert.match(rowsOnly.body, /<tbody id="admin-table-body">/);
    assert.match(rowsOnly.body, /<input id="total" name="total" type="hidden"/);
    assert.match(rowsOnly.body, /<p id="category-total">/);
    assert.doesNotMatch(rowsOnly.body, /<thead/);

    const fullTab = await rawGet(adminPath, {
      Host: "localhost:3000",
      Accept: "text/html",
      "hx-request": "true",
      Cookie: `token=${adminToken}`,
    });
    assert.equal(fullTab.status, 200);
    assert.match(fullTab.body, /<thead/);
    assert.match(fullTab.body, /<tbody id="admin-table-body">/);
  }
});

test("static world-map.svg serves map paths and /api/links/:id/stats renders 4 canvases without inline SVG bloat", async () => {
  const mapRes = await rawGet(`/images/world-map.svg?v=${encodeURIComponent(pkg.version)}`, {
    Host: "localhost:3000",
  });
  assert.equal(mapRes.status, 200);
  assert.match(mapRes.body, new RegExp(`<svg[^>]+viewBox="${WORLD_MAP_VIEW_BOX}"`));
  const svgPaths = mapRes.body.match(/<path data-id="/g) || [];
  assert.ok(svgPaths.length > 150, `Expected >150 country paths in world-map.svg, got ${svgPaths.length}`);

  const created = await jsonRequest("/api/links", {
    method: "POST",
    headers: { "x-api-key": apiKey },
    body: { target: "https://example.com/stats-partial", customurl: "stats-partial" },
  });
  assert.equal(created.status, 201);

  const statsHtmlRes = await rawGet(`/api/links/${created.json.id}/stats`, {
    Host: "localhost:3000",
    Accept: "text/html",
    "hx-request": "true",
    Cookie: `token=${adminToken}`,
  });
  assert.equal(statsHtmlRes.status, 200);

  const canvases = statsHtmlRes.body.match(/<canvas\b/g) || [];
  assert.equal(canvases.length, 4);
  for (const cls of ["visits", "referrers", "browsers", "os"]) {
    assert.match(statsHtmlRes.body, new RegExp(`<canvas[\\s\\S]*?class="${cls}"`));
  }
  assert.match(statsHtmlRes.body, /data-day=/);
  assert.match(statsHtmlRes.body, /data-week=/);
  assert.match(statsHtmlRes.body, /data-month=/);
  assert.match(statsHtmlRes.body, /data-year=/);
  assert.match(
    statsHtmlRes.body,
    new RegExp(`data-map-src="/images/world-map\\.svg\\?v=${pkg.version.replace(/\./g, "\\.")}"`)
  );
  assert.doesNotMatch(statsHtmlRes.body, /<path data-id=/);
  assert.doesNotMatch(statsHtmlRes.body, /<script\b/i);
});
