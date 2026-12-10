const TABLE_NAME = "visits";
const INDEX_NAME = "visits_link_id_created_at_index";

function getDialect(knex) {
  const { driverName } = knex.client;
  return {
    isMySQL: driverName === "mysql" || driverName === "mysql2",
  };
}

async function hasMySQLIndex(knex, tableName, indexName) {
  const [rows] = await knex.raw("SHOW INDEX FROM ?? WHERE Key_name = ?", [tableName, indexName]);
  return Array.isArray(rows) && rows.length > 0;
}

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
async function up(knex) {
  const { isMySQL } = getDialect(knex);

  if (isMySQL) {
    if (!(await hasMySQLIndex(knex, TABLE_NAME, INDEX_NAME))) {
      await knex.raw(`CREATE INDEX ${INDEX_NAME} ON ${TABLE_NAME} (link_id, created_at);`);
    }
  } else {
    await knex.raw(`CREATE INDEX IF NOT EXISTS ${INDEX_NAME} ON ${TABLE_NAME} (link_id, created_at);`);
  }
}

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
async function down(knex) {
  const { isMySQL } = getDialect(knex);

  if (isMySQL) {
    if (await hasMySQLIndex(knex, TABLE_NAME, INDEX_NAME)) {
      await knex.raw(`DROP INDEX ${INDEX_NAME} ON ${TABLE_NAME};`);
    }
  } else {
    await knex.raw(`DROP INDEX IF EXISTS ${INDEX_NAME};`);
  }
}

module.exports = {
  up,
  down,
};
