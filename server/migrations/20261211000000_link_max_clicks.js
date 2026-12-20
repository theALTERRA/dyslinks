const { dropColumnSafe } = require("../utils/migrations");

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
async function up(knex) {
  const hasColumn = await knex.schema.hasColumn("links", "max_clicks");
  if (!hasColumn) {
    await knex.schema.alterTable("links", (table) => {
      table.integer("max_clicks").unsigned().nullable();
    });
  }
}

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
async function down(knex) {
  const hasColumn = await knex.schema.hasColumn("links", "max_clicks");
  if (hasColumn) {
    await dropColumnSafe(knex, "links", "max_clicks");
  }
}

module.exports = {
  up,
  down,
};
