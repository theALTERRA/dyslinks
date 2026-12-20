const { getDialect } = require("../utils/migrations");

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
async function up(knex) {
  const { isSQLite } = getDialect(knex);
  await knex.transaction(async (trx) => {
    const hasColumn = await trx.schema.hasColumn("users", "default_domain_id");
    if (!hasColumn) {
      if (isSQLite) {
        // SQLite supports ADD COLUMN with an inline REFERENCES constraint natively;
        // using Knex's alterTable().references() triggers table recreation (DROP TABLE users),
        // which cascades deletes to links and visits when PRAGMA foreign_keys = ON.
        await trx.raw(
          'ALTER TABLE "users" ADD COLUMN "default_domain_id" integer REFERENCES "domains"("id") ON DELETE SET NULL'
        );
      } else {
        await trx.schema.alterTable("users", table => {
          table
            .integer("default_domain_id")
            .unsigned()
            .references("id")
            .inTable("domains")
            .onDelete("SET NULL");
        });
      }
    }
  });
}

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
async function down(knex) {
  const { isSQLite } = getDialect(knex);
  const hasColumn = await knex.schema.hasColumn("users", "default_domain_id");
  if (!hasColumn) return;

  if (isSQLite) {
    // SQLite refuses ALTER TABLE DROP COLUMN on a column with a FOREIGN KEY constraint,
    // so table recreation is required. PRAGMA foreign_keys = OFF only takes effect outside
    // a transaction, preventing DROP TABLE users from cascading deletes to links/visits.
    await knex.raw("PRAGMA foreign_keys = OFF");
    try {
      await knex.transaction(async (trx) => {
        await trx.schema.alterTable("users", table => {
          table.dropColumn("default_domain_id");
        });
      });
    } finally {
      await knex.raw("PRAGMA foreign_keys = ON");
    }
    return;
  }

  await knex.transaction(async (trx) => {
    await trx.schema.alterTable("users", table => {
      table.dropForeign("default_domain_id");
      table.dropColumn("default_domain_id");
    });
  });
}

module.exports = {
  config: { transaction: false },
  up,
  down,
};
