function getDialect(knex) {
  const { driverName } = knex.client;
  return {
    isSQLite: driverName === "sqlite3" || driverName === "better-sqlite3",
    isPostgres: driverName === "pg" || driverName === "pgnative" || driverName === "cockroachdb",
    isMySQL: driverName === "mysql" || driverName === "mysql2",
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

/**
 * Drop a column safely across SQLite, PostgreSQL, and MySQL/MariaDB.
 * On SQLite, Knex's table.dropColumn() recreates the table via DROP TABLE, which
 * triggers ON DELETE CASCADE / FK errors when PRAGMA foreign_keys = ON inside a
 * migration transaction. SQLite 3.35+ supports ALTER TABLE DROP COLUMN natively.
 */
async function dropColumnSafe(knex, tableName, columnName) {
  const { isSQLite } = getDialect(knex);
  if (isSQLite) {
    await knex.raw("ALTER TABLE ?? DROP COLUMN ??", [tableName, columnName]);
    return;
  }
  await knex.schema.alterTable(tableName, (table) => {
    table.dropColumn(columnName);
  });
}

module.exports = {
  dropColumnSafe,
  getDialect,
  hasIndex,
};
