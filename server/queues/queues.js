const { Queue, Worker } = require("bullmq");
const path = require("node:path");

const env = require("../env");

const baseConnection = {
  port: env.REDIS_PORT,
  host: env.REDIS_HOST,
  db: env.REDIS_DB,
  ...(env.REDIS_PASSWORD && { password: env.REDIS_PASSWORD }),
};

const producerConnection = {
  ...baseConnection,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
  connectTimeout: 5000,
};

const workerConnection = {
  ...baseConnection,
  maxRetriesPerRequest: null,
};

const visitProcessor = require(path.resolve(__dirname, "visit.js"));
const inFlightInline = new Set();

function trackInlineVisit(data, label) {
  const promise = Promise.resolve()
    .then(() => visitProcessor({ data }))
    .catch((error) => {
      console.error(`${label}:`, error?.message || error);
    })
    .finally(() => {
      inFlightInline.delete(promise);
    });
  inFlightInline.add(promise);
  return promise;
}

function withCloseTimeout(promise, timeoutMs, onTimeout) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(() => {
        if (typeof onTimeout === "function") {
          Promise.resolve().then(onTimeout).catch(() => {});
        }
        resolve();
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
}

let visit;

if (env.REDIS_ENABLED) {
  const visitQueue = new Queue("visit", {
    connection: producerConnection,
    defaultJobOptions: {
      removeOnComplete: true,
      removeOnFail: 1000,
    },
  });

  visitQueue.on("error", (error) => {
    console.error("Visit queue error:", error?.message || error);
  });

  const visitWorker = new Worker(
    "visit",
    async (job) => visitProcessor(job),
    {
      connection: workerConnection,
      concurrency: 6,
    }
  );

  visitWorker.on("error", (error) => {
    console.error("Visit worker error:", error?.message || error);
  });
  visitWorker.on("failed", (job, error) => {
    console.error(`Visit job ${job?.id} failed:`, error?.message || error);
  });

  visit = {
    add(data) {
      return visitQueue.add("visit", data).catch((error) => {
        console.error("Add visit queue error:", error?.message || error);
        return trackInlineVisit(data, "Fallback visit error");
      });
    },
    async close(timeoutMs = 5000) {
      // Drain active worker jobs first while DB and Redis connections are still open;
      // fall back to forced close if Redis is unreachable so shutdown cannot hang.
      await withCloseTimeout(
        visitWorker.close().catch(() => {}),
        timeoutMs,
        () => visitWorker.close(true)
      );
      await withCloseTimeout(
        visitQueue.close().catch(() => {}),
        Math.min(timeoutMs, 2000),
        () => typeof visitQueue.disconnect === "function" && visitQueue.disconnect()
      );
      if (inFlightInline.size > 0) {
        await withCloseTimeout(Promise.allSettled([...inFlightInline]), Math.min(timeoutMs, 2000));
      }
    },
  };
} else {
  visit = {
    add(data) {
      return trackInlineVisit(data, "Add visit error");
    },
    async close(timeoutMs = 5000) {
      if (inFlightInline.size > 0) {
        await withCloseTimeout(Promise.allSettled([...inFlightInline]), timeoutMs);
      }
    },
  };
}



module.exports = {
  visit,
};