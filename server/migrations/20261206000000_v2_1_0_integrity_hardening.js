const BANNED_BY_TABLES = ["users", "domains", "hosts", "links"];

function getDialect(knex) {
  const { driverName } = knex.client;
  return {
    isSQLite: driverName === "sqlite3" || driverName === "better-sqlite3",
    isPostgres: driverName === "pg" || driverName === "pgnative" || driverName === "cockroachdb",
    isMySQL: driverName === "mysql" || driverName === "mysql2",
  };
}

async function hasMySQLIndex(knex, tableName, indexName) {
  const [rows] = await knex.raw("SHOW INDEX FROM ?? WHERE Key_name = ?", [tableName, indexName]);
  return Array.isArray(rows) && rows.length > 0;
}

async function setBannedByOnDelete(knex, tableName, onDeleteSetNull) {
  const { isPostgres, isMySQL } = getDialect(knex);
  const fkName = `${tableName}_banned_by_id_foreign`;

  if (isPostgres) {
    const res = await knex.raw(
      `SELECT c.conname, c.confdeltype
       FROM pg_constraint c
       JOIN pg_class t ON c.conrelid = t.oid
       JOIN pg_namespace n ON t.relnamespace = n.oid
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(c.conkey)
       WHERE c.contype = 'f'
         AND n.nspname = current_schema()
         AND t.relname = ?
         AND a.attname = 'banned_by_id'`,
      [tableName]
    );
    const rows = res?.rows || [];
    const targetDelType = onDeleteSetNull ? "n" : "a";

    if (rows.length === 1 && rows[0].conname === fkName && rows[0].confdeltype === targetDelType) {
      return;
    }

    for (const row of rows) {
      await knex.raw(`ALTER TABLE ?? DROP CONSTRAINT IF EXISTS ??`, [tableName, row.conname]);
    }

    const onDeleteClause = onDeleteSetNull ? " ON DELETE SET NULL" : "";
    await knex.raw(
      `ALTER TABLE ?? ADD CONSTRAINT ?? FOREIGN KEY (banned_by_id) REFERENCES users(id)${onDeleteClause}`,
      [tableName, fkName]
    );
    return;
  }

  if (isMySQL) {
    const [rows] = await knex.raw(
      `SELECT kcu.CONSTRAINT_NAME AS constraint_name, rc.DELETE_RULE AS delete_rule
       FROM information_schema.KEY_COLUMN_USAGE kcu
       JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
         ON rc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA
         AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
         AND rc.TABLE_NAME = kcu.TABLE_NAME
       WHERE kcu.TABLE_SCHEMA = DATABASE()
         AND kcu.TABLE_NAME = ?
         AND kcu.COLUMN_NAME = 'banned_by_id'
         AND kcu.REFERENCED_TABLE_NAME = 'users'`,
      [tableName]
    );
    const list = Array.isArray(rows) ? rows : [];
    const targetRule = onDeleteSetNull ? "SET NULL" : "RESTRICT";

    if (
      list.length === 1 &&
      list[0].constraint_name === fkName &&
      (list[0].delete_rule === targetRule || (!onDeleteSetNull && list[0].delete_rule === "NO ACTION"))
    ) {
      return;
    }

    for (const row of list) {
      await knex.raw("ALTER TABLE ?? DROP FOREIGN KEY ??", [tableName, row.constraint_name]);
    }

    const onDeleteClause = onDeleteSetNull ? " ON DELETE SET NULL" : "";
    await knex.raw(
      `ALTER TABLE ?? ADD CONSTRAINT ?? FOREIGN KEY (banned_by_id) REFERENCES users(id)${onDeleteClause}`,
      [tableName, fkName]
    );
  }
}

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
async function up(knex) {
  const { isPostgres, isMySQL } = getDialect(knex);

  if (isPostgres || isMySQL) {
    for (const tableName of BANNED_BY_TABLES) {
      await setBannedByOnDelete(knex, tableName, true);
    }
  }

  if (isPostgres) {
    await knex.raw("ALTER TABLE links ALTER COLUMN description TYPE VARCHAR(2040)");
    await knex.raw("ALTER TABLE domains ALTER COLUMN homepage TYPE VARCHAR(2040)");
  } else if (isMySQL) {
    await knex.raw("ALTER TABLE links MODIFY COLUMN description VARCHAR(2040) NULL");
    await knex.raw("ALTER TABLE domains MODIFY COLUMN homepage VARCHAR(2040) NULL");
  }

  if (isMySQL) {
    if (!(await hasMySQLIndex(knex, "links", "links_uuid_unique"))) {
      await knex.raw("CREATE UNIQUE INDEX links_uuid_unique ON links (uuid)");
    }
    if (!(await hasMySQLIndex(knex, "domains", "domains_uuid_unique"))) {
      await knex.raw("CREATE UNIQUE INDEX domains_uuid_unique ON domains (uuid)");
    }

    if (await knex.schema.hasColumn("users", "oidc_sub")) {
      await knex.raw(
        "ALTER TABLE users MODIFY COLUMN oidc_sub VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL"
      );
    }
    await knex.raw(
      "ALTER TABLE links MODIFY COLUMN address VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL"
    );
  } else {
    await knex.raw("CREATE UNIQUE INDEX IF NOT EXISTS links_uuid_unique ON links (uuid);");
    await knex.raw("CREATE UNIQUE INDEX IF NOT EXISTS domains_uuid_unique ON domains (uuid);");
  }

  const hasHourBucket = await knex.schema.hasColumn("visits", "hour_bucket");
  if (!hasHourBucket) {
    await knex.schema.alterTable("visits", (table) => {
      table.string("hour_bucket", 19).nullable();
    });
  }

  if (isMySQL) {
    if (!(await hasMySQLIndex(knex, "visits", "visits_link_id_hour_bucket_unique"))) {
      await knex.raw(
        "CREATE UNIQUE INDEX visits_link_id_hour_bucket_unique ON visits (link_id, hour_bucket)"
      );
    }
  } else {
    await knex.raw(
      "CREATE UNIQUE INDEX IF NOT EXISTS visits_link_id_hour_bucket_unique ON visits (link_id, hour_bucket) WHERE hour_bucket IS NOT NULL;"
    );
  }
}

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
async function down(knex) {
  const { isPostgres, isMySQL } = getDialect(knex);

  if (isMySQL) {
    if (await hasMySQLIndex(knex, "visits", "visits_link_id_hour_bucket_unique")) {
      await knex.raw("DROP INDEX visits_link_id_hour_bucket_unique ON visits");
    }
  } else {
    await knex.raw("DROP INDEX IF EXISTS visits_link_id_hour_bucket_unique;");
  }

  const hasHourBucket = await knex.schema.hasColumn("visits", "hour_bucket");
  if (hasHourBucket) {
    await knex.schema.alterTable("visits", (table) => {
      table.dropColumn("hour_bucket");
    });
  }

  if (isMySQL) {
    // Preserve binary collations on oidc_sub/address on rollback so any case-variant
    // post-upgrade rows do not fail ALTER TABLE with ER_DUP_ENTRY.
    if (await hasMySQLIndex(knex, "links", "links_uuid_unique")) {
      await knex.raw("DROP INDEX links_uuid_unique ON links");
    }
    if (await hasMySQLIndex(knex, "domains", "domains_uuid_unique")) {
      await knex.raw("DROP INDEX domains_uuid_unique ON domains");
    }
  } else {
    await knex.raw("DROP INDEX IF EXISTS links_uuid_unique;");
    await knex.raw("DROP INDEX IF EXISTS domains_uuid_unique;");
  }

  // Preserve VARCHAR(2040) column widths on links.description and domains.homepage
  // so post-upgrade rows longer than 255 characters are never rejected or truncated.

  if (isPostgres || isMySQL) {
    for (const tableName of BANNED_BY_TABLES) {
      await setBannedByOnDelete(knex, tableName, false);
    }
  }
}

module.exports = {
  up,
  down,
};
