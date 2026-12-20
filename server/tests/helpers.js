const { spawn } = require("node:child_process");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "../..");

const STRIPPED_ENV_REGEX =
  /^(DYSLINKS_|NODE_ENV|JWT_SECRET|DB_|REDIS_|MAIL_|OIDC_|TRUST_|PORT|DEFAULT_DOMAIN|LINK_|DISALLOW_|ENABLE_RATE_LIMIT|ALLOWED_CUSTOM_PROTOCOLS|ADMIN_BOOTSTRAP_SECRET|REPORT_EMAIL|CONTACT_EMAIL|NODE_APP_INSTANCE|CUSTOM_DOMAIN_USE_HTTPS|DOTENV_)/;

function buildCleanChildEnv(extraEnv = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (STRIPPED_ENV_REGEX.test(k)) {
      continue;
    }
    clean[k] = v;
  }
  clean.DYSLINKS_DISABLE_DOTENV = "true";
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v === undefined) delete clean[k];
    else clean[k] = String(v);
  }
  return clean;
}

function runIsolatedNode(script, extraEnv = {}, extraArgs = []) {
  return new Promise((resolve, reject) => {
    const args = extraArgs.length > 0 ? ["-e", script, "--", ...extraArgs] : ["-e", script];
    const child = spawn(process.execPath, args, {
      cwd: repoRoot,
      env: buildCleanChildEnv(extraEnv),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString(); });
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function waitFor(predicate, { timeoutMs = 2000, intervalMs = 15 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await predicate();
      if (result) return result;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  if (lastError) throw lastError;
  return predicate();
}

module.exports = {
  buildCleanChildEnv,
  repoRoot,
  runIsolatedNode,
  waitFor,
};
