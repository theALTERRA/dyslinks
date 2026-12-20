const { getDialect, hasIndex } = require("../utils/migrations");

const INDEXES = [
  ["links", "links_domain_id_index", "domain_id"],
  ["links", "links_user_id_index", "user_id"],
  ["links", "links_address_index", "address"],
  ["links", "links_expire_in_index", "expire_in"],
  ["domains", "domains_user_id_index", "user_id"],
];

// Kept in down() so databases migrated by earlier versions still roll back cleanly
const LEGACY_REDUNDANT_INDEXES = [
  ["domains", "domains_address_index"],
  ["hosts", "hosts_address_index"],
  ["visits", "visits_link_id_index"],
];

async function hasUniqueApikey(knex) {
  const { isMySQL } = getDialect(knex);
  if (isMySQL) {
    const [rows] = await knex.raw(
      "SHOW INDEX FROM users WHERE Column_name = 'apikey' AND Non_unique = 0"
    );
    return Array.isArray(rows) && rows.length > 0;
  }
  return hasIndex(knex, "users", "users_apikey_unique");
}

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
async function up(knex) {
  if (!(await hasUniqueApikey(knex))) {
    await knex.schema.alterTable("users", function(table) {
      table.unique("apikey");
    });
  }

  const { isMySQL } = getDialect(knex);

  for (const [tableName, indexName, columnName] of INDEXES) {
    if (isMySQL) {
      if (!(await hasIndex(knex, tableName, indexName))) {
        await knex.raw(`CREATE INDEX ${indexName} ON ${tableName} (${columnName});`);
      }
    } else {
      await knex.raw(`CREATE INDEX IF NOT EXISTS ${indexName} ON ${tableName} (${columnName});`);
    }
  }
}

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
async function down(knex) {
  if (await hasUniqueApikey(knex)) {
    await knex.schema.alterTable("users", function(table) {
      table.dropUnique(["apikey"]);
    });
  }

  const { isMySQL } = getDialect(knex);

  for (const [tableName, indexName] of [...INDEXES, ...LEGACY_REDUNDANT_INDEXES]) {
    if (isMySQL) {
      if (await hasIndex(knex, tableName, indexName)) {
        await knex.raw(`DROP INDEX ${indexName} ON ${tableName};`);
      }
    } else {
      await knex.raw(`DROP INDEX IF EXISTS ${indexName};`);
    }
  }
}

module.exports = {
  up,
  down,
};