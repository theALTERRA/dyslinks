async function hasIndex(knex, tableName, indexName) {
  const { driverName } = knex.client;
  const isMySQL = driverName === "mysql" || driverName === "mysql2";
  if (isMySQL) {
    const [rows] = await knex.raw("SHOW INDEX FROM ?? WHERE Key_name = ?", [tableName, indexName]);
    return Array.isArray(rows) && rows.length > 0;
  }
  return false;
}

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
async function up(knex) {
  const { driverName } = knex.client;
  const isMySQL = driverName === "mysql" || driverName === "mysql2";

  if (isMySQL) {
    if (!(await hasIndex(knex, "visits", "visits_user_id_index"))) {
      await knex.raw("CREATE INDEX visits_user_id_index ON visits (user_id);");
    }
  } else {
    await knex.raw("CREATE INDEX IF NOT EXISTS visits_user_id_index ON visits (user_id);");
  }
}

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
async function down(knex) {
  const { driverName } = knex.client;
  const isMySQL = driverName === "mysql" || driverName === "mysql2";

  if (isMySQL) {
    if (await hasIndex(knex, "visits", "visits_user_id_index")) {
      await knex.raw("DROP INDEX visits_user_id_index ON visits;");
    }
  } else {
    await knex.raw("DROP INDEX IF EXISTS visits_user_id_index;");
  }
}

module.exports = {
  up, 
  down,
}