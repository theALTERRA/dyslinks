const INDEXES = [
  ["links", "links_domain_id_index", "domain_id"],
  ["links", "links_user_id_index", "user_id"],
  ["links", "links_address_index", "address"],
  ["links", "links_expire_in_index", "expire_in"],
  ["domains", "domains_address_index", "address"],
  ["domains", "domains_user_id_index", "user_id"],
  ["hosts", "hosts_address_index", "address"],
  ["visits", "visits_link_id_index", "link_id"],
];

function getDialect(knex) {
  const { driverName } = knex.client;
  return {
    isMySQL: driverName === "mysql" || driverName === "mysql2",
    isPostgres: driverName === "pg" || driverName === "pgnative" || driverName === "cockroachdb",
  };
}

async function hasIndex(knex, tableName, indexName) {
  const { isMySQL, isPostgres } = getDialect(knex);
  if (isMySQL) {
    const [rows] = await knex.raw("SHOW INDEX FROM ?? WHERE Key_name = ?", [tableName, indexName]);
    return Array.isArray(rows) && rows.length > 0;
  }
  if (isPostgres) {
    const res = await knex.raw(
      "SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND tablename = ? AND indexname = ?",
      [tableName, indexName]
    );
    return Array.isArray(res?.rows) && res.rows.length > 0;
  }
  const rows = await knex.raw(
    "SELECT 1 FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND name = ?",
    [tableName, indexName]
  );
  return Array.isArray(rows) && rows.length > 0;
}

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

  for (const [tableName, indexName] of INDEXES) {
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
}