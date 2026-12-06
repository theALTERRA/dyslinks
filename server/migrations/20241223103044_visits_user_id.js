/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
async function up(knex) {
  const hasUserIDColumn = await knex.schema.hasColumn("visits", "user_id");

  if (hasUserIDColumn) return;

  await knex.schema.alterTable("visits", function(table) {
    table
      .integer("user_id")
      .unsigned();
    table
      .foreign("user_id")
      .references("id")
      .inTable("users")
      .onDelete("CASCADE")
      .withKeyName("visits_user_id_foreign");
  });

  const [{ count }] = await knex("visits").count("* as count");

  const count_number = parseInt(count);
  if (Number.isNaN(count_number) || count_number === 0) return;
    
  if (count_number < 1_000_000) {
    const last_visit = await knex("visits").orderBy("id", "desc").first();
    if (!last_visit) return;

    const size = 100_000;
    const loops = Math.floor(last_visit.id / size) + 1;
    const { driverName } = knex.client;
    const isPostgres = driverName === "pg" || driverName === "pgnative" || driverName === "cockroachdb";
    const isMySQL = driverName === "mysql" || driverName === "mysql2";

    for (let i = 0; i < loops; i++) {
      const minId = i * size;
      const maxId = (i + 1) * size;

      if (isPostgres) {
        await knex("visits")
          .fromRaw(knex.raw("visits v"))
          .update({ user_id: knex.ref("links.user_id") })
          .updateFrom("links")
          .where("links.id", knex.ref("v.link_id"))
          .andWhere("v.id", ">", minId)
          .andWhere("v.id", "<=", maxId);
      } else if (isMySQL) {
        await knex.raw(
          "UPDATE visits INNER JOIN links ON links.id = visits.link_id SET visits.user_id = links.user_id WHERE visits.id > ? AND visits.id <= ?",
          [minId, maxId]
        );
      } else {
        await knex.raw(
          "UPDATE visits SET user_id = (SELECT user_id FROM links WHERE links.id = visits.link_id) WHERE id > ? AND id <= ?",
          [minId, maxId]
        );
      }
    }
  } else {
    console.warn(
      "MIGRATION WARN:" +
      "Skipped adding user_id to visits due to high volume of visits and the potential risk of locking the database.\n" + 
      "Please refer to the migration guide for more information."
    );
  } 
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
async function down(knex) {};

module.exports = {
  up, 
  down,
}