async function createLinkTable(knex) {
  const hasTable = await knex.schema.hasTable("links");

  if (!hasTable) {
    await knex.schema.createTable("links", table => {
      table.increments("id").primary();
      table.string("address").notNullable();
      table.string("description", 2040);
      table
        .boolean("banned")
        .notNullable()
        .defaultTo(false);
      table
        .integer("banned_by_id")
        .unsigned()
        .references("id")
        .inTable("users")
        .onDelete("SET NULL");
      table
        .integer("domain_id")
        .unsigned()
        .references("id")
        .inTable("domains");
      table.string("password");
      table.dateTime("expire_in");
      table.integer("max_clicks").unsigned();
      table.string("target", 2040).notNullable();
      table
        .integer("user_id")
        .unsigned();
      table
        .foreign("user_id")
        .references("id")
        .inTable("users")
        .onDelete("CASCADE")
        .withKeyName("links_user_id_foreign");
      table
        .integer("visit_count")
        .notNullable()
        .defaultTo(0);
      table
        .uuid("uuid")
        .notNullable()
        .defaultTo(knex.fn.uuid());
      table.timestamps(false, true);
    });
  }

  const { driverName } = knex.client;
  const isSQLite = driverName === "sqlite3" || driverName === "better-sqlite3";

  const hasUUID = await knex.schema.hasColumn("links", "uuid");
  if (!hasUUID) {
    await knex.schema.alterTable("links", table => {
      if (isSQLite) {
        table.uuid("uuid").nullable();
      } else {
        table
          .uuid("uuid")
          .notNullable()
          .defaultTo(knex.fn.uuid());
      }
    });
  }

  const hasMaxClicks = await knex.schema.hasColumn("links", "max_clicks");
  if (!hasMaxClicks) {
    await knex.schema.alterTable("links", table => {
      table.integer("max_clicks").unsigned().nullable();
    });
  }
}

module.exports = {
  createLinkTable
}