const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const repoRoot = path.resolve(__dirname, "../..");

test("Dockerfile enforces minimum patched Node.js version (>=26.15.1) and upgrades Alpine packages", () => {
  const dockerfile = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");

  assert.match(dockerfile, /^FROM node:26-alpine$/m);
  assert.match(dockerfile, /^ARG MIN_NODE_VERSION=26\.15\.1$/m);
  assert.match(dockerfile, /apk upgrade --no-cache/);

  const guardMatch = dockerfile.match(/RUN node -e '([^']+)'/);
  assert.ok(guardMatch, "Expected single-quoted node -e version guard in Dockerfile");
  const guardScript = guardMatch[1];

  const runGuard = (minVersion, fakeNodeVersion = null) => {
    const script = fakeNodeVersion
      ? `Object.defineProperty(process.versions, "node", { value: ${JSON.stringify(fakeNodeVersion)} }); Object.defineProperty(process, "version", { value: "v" + ${JSON.stringify(fakeNodeVersion)} }); ${guardScript}`
      : guardScript;
    return spawnSync(process.execPath, ["-e", script], {
      env: { ...process.env, MIN_NODE_VERSION: minVersion },
      encoding: "utf8",
    });
  };

  // Unstubbed runtime passes when MIN_NODE_VERSION matches the host Node version
  // (keeps the test portable across the Node 24 and Node 26 CI test matrix)
  const current = runGuard(process.versions.node.split("-")[0]);
  assert.equal(current.status, 0, current.stderr);

  // Vulnerable versions (<26.15.1) are rejected
  for (const vuln of ["26.15.0", "26.14.9", "24.99.9"]) {
    const res = runGuard("26.15.1", vuln);
    assert.equal(res.status, 1, `Expected ${vuln} to be rejected`);
    assert.match(res.stderr, /docker build --pull/);
  }

  // Patched versions (>=26.15.1) pass
  for (const ok of ["26.15.1", "26.15.2", "26.16.0", "27.0.0"]) {
    const res = runGuard("26.15.1", ok);
    assert.equal(res.status, 0, `Expected ${ok} to pass: ${res.stderr}`);
  }

  // Malformed MIN_NODE_VERSION fails closed
  for (const bad of ["", "26.15.", "invalid"]) {
    const res = runGuard(bad, "26.15.1");
    assert.equal(res.status, 1, `Expected invalid floor "${bad}" to fail closed`);
  }
});

test("docker-publish workflow pulls fresh base images and bypasses cache on tags and manual dispatches", () => {
  const workflow = fs.readFileSync(
    path.join(repoRoot, ".github/workflows/docker-publish.yaml"),
    "utf8"
  );

  const buildSteps = workflow.match(/uses:\s*docker\/build-push-action@/g) || [];
  const pullTrueMatches = workflow.match(/^\s+pull:\s*true$/gm) || [];
  assert.equal(buildSteps.length, 2);
  assert.equal(pullTrueMatches.length, buildSteps.length);

  assert.match(workflow, /^\s+check-latest:\s*true$/m);
  assert.match(workflow, /workflow_dispatch:\r?\n\s+inputs:\r?\n\s+no_cache:/);
  assert.match(
    workflow,
    /no-cache:\s*\$\{\{\s*\(github\.event_name == 'workflow_dispatch' && inputs\.no_cache\) \|\| startsWith\(github\.ref, 'refs\/tags\/v'\)\s*\}\}/
  );
});
