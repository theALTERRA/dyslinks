const { dropColumnSafe } = require("../utils/migrations");

async function up(knex) {
  for (const column of ["cooldowns", "cooldown", "malicious_attempts"]) {
    if (await knex.schema.hasColumn("users", column)) {
      await dropColumnSafe(knex, "users", column);
    }
  }
}

async function down(knex) {}

module.exports = {
  up,
  down
};

