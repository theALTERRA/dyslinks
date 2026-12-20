const crypto = require("node:crypto");

const query = require("./queries");
const redis = require("./redis");
const utils = require("./utils");
const env = require("./env");

const LOCK_KEY = "cron:expired-links";
const LOCK_TTL_SECONDS = 25;
const LOCK_RELEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

let currentRun = null;
let stopped = false;

async function acquireLock(lockValue) {
  if (!env.REDIS_ENABLED || !redis.client) return true;
  try {
    const result = await redis.client.set(LOCK_KEY, lockValue, "EX", LOCK_TTL_SECONDS, "NX");
    return result === "OK";
  } catch (err) {
    console.error("Cron lock acquire error:", err?.message || err);
    return true;
  }
}

async function releaseLock(lockValue) {
  if (!env.REDIS_ENABLED || !redis.client) return;
  try {
    await redis.client.eval(LOCK_RELEASE_SCRIPT, 1, LOCK_KEY, lockValue);
  } catch (err) {
    console.error("Cron lock release error:", err?.message || err);
  }
}

async function runExpiredLinksSweep() {
  if (stopped || currentRun) return;
  const lockValue = crypto.randomUUID();
  currentRun = (async () => {
    const acquired = await acquireLock(lockValue);
    if (!acquired || stopped) return;
    try {
      await query.link.batchRemove({ expire_in: ["<", utils.dateToUTC(new Date())] });
    } catch (error) {
      console.error("Delete expired links error:", error);
    } finally {
      await releaseLock(lockValue);
    }
  })().finally(() => {
    currentRun = null;
  });
  return currentRun;
}

// check and delete expired links every 30 seconds
const expiredLinksInterval = setInterval(() => {
  runExpiredLinksSweep();
}, 30_000);

if (typeof expiredLinksInterval.unref === "function") {
  expiredLinksInterval.unref();
}

async function stop() {
  stopped = true;
  clearInterval(expiredLinksInterval);
  if (currentRun) {
    await currentRun.catch(() => {});
  }
}

module.exports = {
  stop,
};
