/**
 * Return true if `match` contains only plain scalar values on unprefixed column names.
 */
function isPlainScalarMatch(match) {
  if (!match || typeof match !== "object") return false;
  return Object.entries(match).every(([k, v]) => {
    if (k.includes(".")) return false;
    if (v === undefined) return false;
    if (v === null) return true;
    return typeof v === "string" || typeof v === "number" || typeof v === "boolean";
  });
}

/**
 * Verify a cached Redis record satisfies every field in `match`.
 */
function matchesCachedRecord(cached, match) {
  return Object.entries(match).every(([k, v]) => {
    if (typeof v === "boolean") return Boolean(cached[k]) === v;
    if (v === null) return cached[k] === null || cached[k] === undefined;
    if (typeof v === "number") {
      return cached[k] !== null && cached[k] !== undefined && Number(cached[k]) === v;
    }
    if (typeof cached[k] === "number" && typeof v === "string" && v !== "") {
      return Number(v) === cached[k];
    }
    return cached[k] === v;
  });
}

/**
 * Parse a positive signed 32-bit integer string/number, or return null.
 */
function parsePositiveInt32(value) {
  const trimmed = String(value).trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 2_147_483_647 ? parsed : null;
}

module.exports = {
  isPlainScalarMatch,
  matchesCachedRecord,
  parsePositiveInt32,
};
