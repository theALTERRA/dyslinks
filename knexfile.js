// this configuration is for migrations only
// and since jwt secret is not required, generate a temporary random secret to satisfy env validation
const crypto = require("node:crypto");

if (!process.env.JWT_SECRET && !process.env.JWT_SECRET_FILE) {
  process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
}

const env = require("./server/env");

const isSQLite = env.DB_CLIENT === "sqlite3" || env.DB_CLIENT === "better-sqlite3";
const isMySQL = env.DB_CLIENT === "mysql" || env.DB_CLIENT === "mysql2";

module.exports = {
  client: env.DB_CLIENT,
  connection: isSQLite
    ? { filename: env.DB_FILENAME }
    : {
        host: env.DB_HOST,
        database: env.DB_NAME,
        user: env.DB_USER,
        port: env.DB_PORT,
        password: env.DB_PASSWORD,
        ssl: env.DB_SSL ? (isMySQL ? {} : true) : false,
        ...(isMySQL && { timezone: "Z" }),
      },
  ...(isSQLite
    ? {
        pool: {
          min: 1,
          max: 1,
          afterCreate(conn, done) {
            try {
              if (typeof conn.pragma === "function") {
                conn.pragma("foreign_keys = ON");
                conn.pragma("busy_timeout = 5000");
                done(null, conn);
              } else if (typeof conn.run === "function") {
                conn.run("PRAGMA foreign_keys = ON", err => {
                  if (err) return done(err, conn);
                  conn.run("PRAGMA busy_timeout = 5000", err2 => done(err2, conn));
                });
              } else {
                done(null, conn);
              }
            } catch (err) {
              done(err, conn);
            }
          },
        },
      }
    : isMySQL
      ? {
          pool: {
            afterCreate(conn, done) {
              conn.query("SET time_zone = '+00:00'", err => done(err, conn));
            },
          },
        }
      : {}),
  useNullAsDefault: true,
  migrations: {
    tableName: "knex_migrations",
    directory: "server/migrations",
    disableMigrationsListValidation: true,
  }
};
