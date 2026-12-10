const knex = require("../knex");
const { driverName } = knex.client;

function escapeLike(value) {
  return String(value).replace(/[!%_]/g, "!$&");
}

function whereLikeEscaped(qb, columnOrRaw, value) {
  const driver = qb?.client?.driverName || driverName;
  const useILike =
    driver === "pg" ||
    driver === "pgnative" ||
    driver === "cockroachdb";
  const pattern = `%${escapeLike(value)}%`;
  const lhs = typeof columnOrRaw === "string" ? "??" : "?";
  const clause = useILike
    ? `${lhs} ILIKE ? ESCAPE '!'`
    : `${lhs} LIKE ? ESCAPE '!'`;
  return qb.andWhereRaw(clause, [columnOrRaw, pattern]);
}

module.exports = {
  escapeLike,
  whereLikeEscaped,
};
