const { isAfter, subMonths } = require("date-fns");

const utils = require("../utils");
const redis = require("../redis");
const knex = require("../knex");
const env = require("../env");

const MAX_REFERRER_KEYS = 200;
const VALID_BROWSERS = new Set(["chrome", "edge", "firefox", "ie", "opera", "other", "safari"]);
const VALID_OS = new Set(["android", "ios", "linux", "macos", "other", "windows"]);

function getHourBucket(date) {
  const iso = date.toISOString();
  return iso.substring(0, 10) + " " + iso.substring(11, 13) + ":00:00";
}

async function add(params, { incrementLink = false } = {}) {
  const rawCountry = String(params.country || "unknown").toLowerCase().slice(0, 16);
  const rawReferrer = String(params.referrer || "direct").toLowerCase().slice(0, 128);
  const browser = VALID_BROWSERS.has(params.browser) ? params.browser : "other";
  const os = VALID_OS.has(params.os) ? params.os : "other";
  const data = {
    ...params,
    country: utils.isUnsafeObjectKey(rawCountry) ? "unknown" : rawCountry,
    referrer: utils.isUnsafeObjectKey(rawReferrer) ? "direct" : rawReferrer
  };

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await knex.transaction(async (trx) => {
        const now = new Date();
        const hourBucket = getHourBucket(now);
        const createdAt = utils.dateToUTC(now);

        if (incrementLink) {
          const updated = await trx("links").where("id", data.link_id).increment("visit_count", 1);
          if (!updated) return null;
        } else {
          const exists = await trx("links").select("id").where("id", data.link_id).first();
          if (!exists) return null;
        }

        const selectQuery = trx("visits").where({
          link_id: data.link_id,
          hour_bucket: hourBucket,
        });
        if (!knex.isSQLite) {
          selectQuery.forUpdate();
        }

        const visit = await selectQuery.first();

        if (visit) {
          const countries = typeof visit.countries === "string" ? JSON.parse(visit.countries) : (visit.countries || {});
          const referrers = typeof visit.referrers === "string" ? JSON.parse(visit.referrers) : (visit.referrers || {});
          const referrerKey =
            Object.hasOwn(referrers, data.referrer) ||
            Object.keys(referrers).length < MAX_REFERRER_KEYS
              ? data.referrer
              : "other";
          const currentCountryCount = Object.hasOwn(countries, data.country) ? countries[data.country] : 0;
          const currentReferrerCount = Object.hasOwn(referrers, referrerKey) ? referrers[referrerKey] : 0;
          await trx("visits")
            .where({ id: visit.id })
            .increment(`br_${browser}`, 1)
            .increment(`os_${os}`, 1)
            .increment("total", 1)
            .update({
              updated_at: createdAt,
              countries: JSON.stringify({
                ...countries,
                [data.country]: (currentCountryCount ?? 0) + 1
              }),
              referrers: JSON.stringify({
                ...referrers,
                [referrerKey]: (currentReferrerCount ?? 0) + 1
              })
            });
        } else {
          await trx("visits").insert({
            [`br_${browser}`]: 1,
            countries: JSON.stringify({ [data.country]: 1 }),
            referrers: JSON.stringify({ [data.referrer]: 1 }),
            [`os_${os}`]: 1,
            total: 1,
            link_id: data.link_id,
            user_id: data.user_id,
            hour_bucket: hourBucket,
            created_at: createdAt,
            updated_at: createdAt,
          });
        }

        return visit;
      });
    } catch (err) {
      if (utils.isForeignKeyError(err)) {
        return null;
      }
      if (utils.isUniqueConstraintError(err) && attempt < 2) {
        continue;
      }
      throw err;
    }
  }
}

async function find(match) {
  const isPureLinkLookup =
    match &&
    typeof match === "object" &&
    Object.keys(match).length === 1 &&
    match.link_id !== undefined &&
    match.link_id !== null;

  if (isPureLinkLookup && env.REDIS_ENABLED) {
    const key = redis.key.stats(match.link_id);
    const cached = await redis.safeGetJSON(key);
    if (cached) return cached;
  }

  const stats = {
    lastDay: {
      stats: utils.getInitStats(),
      views: new Array(24).fill(0),
      total: 0
    },
    lastWeek: {
      stats: utils.getInitStats(),
      views: new Array(7).fill(0),
      total: 0
    },
    lastMonth: {
      stats: utils.getInitStats(),
      views: new Array(30).fill(0),
      total: 0
    },
    lastYear: {
      stats: utils.getInitStats(),
      views: new Array(12).fill(0),
      total: 0
    }
  };

  const now = new Date();
  const visitsStream = knex("visits")
    .where(match)
    .where("created_at", ">=", utils.dateToUTC(subMonths(now, 12)))
    .stream();

  const periods = utils.getStatsPeriods(now).map(([type, fromDate]) => [
    type,
    fromDate,
    utils.getDifferenceFunction(type),
  ]);

  for await (const visit of visitsStream) {
    const createdAt = utils.parseDatetime(visit.created_at);
    const countriesObj = typeof visit.countries === "string" ? JSON.parse(visit.countries) : visit.countries;
    const referrersObj = typeof visit.referrers === "string" ? JSON.parse(visit.referrers) : visit.referrers;
    const countryEntries = countriesObj
      ? Object.entries(countriesObj).filter(([country]) => !utils.isUnsafeObjectKey(country))
      : [];
    const referrerEntries = referrersObj
      ? Object.entries(referrersObj).filter(([referrer]) => !utils.isUnsafeObjectKey(referrer))
      : [];

    // Periods are ordered narrowest -> widest (lastDay ⊂ lastWeek ⊂ lastMonth ⊂ lastYear),
    // so once a row falls inside a period it is included in all subsequent wider periods.
    let included = false;
    for (const [type, fromDate, diffFunction] of periods) {
      if (!included && !isAfter(createdAt, fromDate)) continue;
      included = true;

      const diff = diffFunction(now, createdAt);
      const clampedDiff = diff < 0 ? 0 : diff;
      const bucket = stats[type];
      const index = bucket.views.length - clampedDiff - 1;
      const periodStats = bucket.stats;

      periodStats.browser.chrome += visit.br_chrome;
      periodStats.browser.edge += visit.br_edge;
      periodStats.browser.firefox += visit.br_firefox;
      periodStats.browser.ie += visit.br_ie;
      periodStats.browser.opera += visit.br_opera;
      periodStats.browser.other += visit.br_other;
      periodStats.browser.safari += visit.br_safari;

      periodStats.os.android += visit.os_android;
      periodStats.os.ios += visit.os_ios;
      periodStats.os.linux += visit.os_linux;
      periodStats.os.macos += visit.os_macos;
      periodStats.os.other += visit.os_other;
      periodStats.os.windows += visit.os_windows;

      for (const [country, count] of countryEntries) {
        periodStats.country[country] = (periodStats.country[country] || 0) + count;
      }

      for (const [referrer, count] of referrerEntries) {
        periodStats.referrer[referrer] = (periodStats.referrer[referrer] || 0) + count;
      }

      if (index >= 0 && index < bucket.views.length) {
        bucket.views[index] += visit.total;
      }
      bucket.total += visit.total;
    }
  }

  const response = {
    lastYear: {
      stats: utils.statsObjectToArray(stats.lastYear.stats),
      views: stats.lastYear.views,
      total: stats.lastYear.total
    },
    lastDay: {
      stats: utils.statsObjectToArray(stats.lastDay.stats),
      views: stats.lastDay.views,
      total: stats.lastDay.total
    },
    lastMonth: {
      stats: utils.statsObjectToArray(stats.lastMonth.stats),
      views: stats.lastMonth.views,
      total: stats.lastMonth.total
    },
    lastWeek: {
      stats: utils.statsObjectToArray(stats.lastWeek.stats),
      views: stats.lastWeek.views,
      total: stats.lastWeek.total
    },
    updatedAt: new Date().toISOString()
  };

  if (isPureLinkLookup && env.REDIS_ENABLED) {
    const key = redis.key.stats(match.link_id);
    redis.safeSet(key, response, 60);
  }

  return response;
};


module.exports = {
  add,
  find
};