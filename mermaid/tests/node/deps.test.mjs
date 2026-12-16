import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const depsUrl = new URL("../../scripts/lib/deps.mjs", import.meta.url);
const depsPath = fileURLToPath(depsUrl);

function pkgVersion(modulesDir) {
  return JSON.parse(readFileSync(join(modulesDir, "mermaid", "package.json"), "utf8")).version;
}

function runEnsure(env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [depsPath, "--ensure"], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function cleanEnv(extra) {
  const env = { ...process.env, ...extra };
  delete env.MERMAID_SKILL_DEPS;
  return { ...env, ...extra };
}

test("ensureDeps installs once into the cache keyed by the lockfiles", async () => {
  const cache = mkdtempSync(join(tmpdir(), "mskill-cache-"));
  process.env.XDG_CACHE_HOME = cache;
  delete process.env.MERMAID_SKILL_DEPS;
  const { ensureDeps } = await import(depsUrl.href);
  const first = await ensureDeps({ quiet: true });
  assert.match(first.beta, /mermaid-skill\/deps\/[0-9a-f]{12}\/beta\/node_modules$/);
  assert.equal(pkgVersion(first.beta), "13.0.0-beta.6");
  assert.equal(pkgVersion(first.stable), "12.4.1");
  const log = join(dirname(dirname(first.beta)), "install.log");
  const m1 = statSync(log).mtimeMs;
  await new Promise((r) => setTimeout(r, 50));
  const second = await ensureDeps({ quiet: true });
  assert.deepEqual(second, first);
  assert.equal(statSync(log).mtimeMs, m1);
});

test("MERMAID_SKILL_DEPS overrides the cache", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mskill-override-"));
  process.env.MERMAID_SKILL_DEPS = dir;
  try {
    const { ensureDeps } = await import(depsUrl.href);
    const r = await ensureDeps({ quiet: true });
    assert.deepEqual(r, { beta: join(dir, "beta", "node_modules"), stable: join(dir, "stable", "node_modules") });
    assert.equal(existsSync(join(dir, "beta")), false);
  } finally {
    delete process.env.MERMAID_SKILL_DEPS;
  }
});

test("concurrent first runs share one install", async () => {
  const cache = mkdtempSync(join(tmpdir(), "mskill-conc-"));
  const env = cleanEnv({ XDG_CACHE_HOME: cache });
  const [a, b] = await Promise.all([runEnsure(env), runEnsure(env)]);
  assert.equal(a.code, 0, a.stderr);
  assert.equal(b.code, 0, b.stderr);
  assert.equal(a.stdout, b.stdout);
  const paths = JSON.parse(a.stdout);
  const log = readFileSync(join(dirname(dirname(paths.beta)), "install.log"), "utf8");
  const ci = log.split("\n").filter((l) => l.includes("npm ci"));
  assert.equal(ci.length, 2, log); // one per line (beta, stable), not four
  for (const l of ci) assert.match(l, /^\$ npm ci/);
});

test("no npm gives exit 3 with one line", async () => {
  const cache = mkdtempSync(join(tmpdir(), "mskill-nonpm-"));
  const emptyBin = mkdtempSync(join(tmpdir(), "mskill-bin-"));
  const env = cleanEnv({ XDG_CACHE_HOME: cache, PATH: emptyBin });
  const r = await runEnsure(env);
  assert.equal(r.code, 3);
  const lines = r.stderr.trim().split("\n");
  assert.equal(lines.length, 1, r.stderr);
  assert.match(lines[0], /install\.log/);
  assert.doesNotMatch(r.stderr, /\bat /);
});

// The cache key deps.mjs uses: first 12 hex of sha256 over both lockfiles.
function cacheKey() {
  const h = createHash("sha256");
  for (const line of ["beta", "stable"]) h.update(readFileSync(join(here, "..", "..", "scripts", "deps", line, "package-lock.json")));
  return h.digest("hex").slice(0, 12);
}

test("a dead owner's lock and tmp dir are cleared instead of waited on", async () => {
  const cache = mkdtempSync(join(tmpdir(), "mskill-stale-"));
  const emptyBin = mkdtempSync(join(tmpdir(), "mskill-bin-"));
  const root = join(cache, "mermaid-skill", "deps");
  const dead = spawnSync(process.execPath, ["-e", ""]).pid; // exited, so its pid is free
  const lock = join(root, `${cacheKey()}.lock`);
  const tmp = join(root, `${cacheKey()}.tmp-${dead}`);
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, "pid"), String(dead));
  mkdirSync(join(tmp, "beta"), { recursive: true });
  const started = Date.now();
  // No npm on PATH: the install fails fast once the lock is taken, which is all this test needs.
  const r = await runEnsure(cleanEnv({ XDG_CACHE_HOME: cache, PATH: emptyBin }));
  assert.equal(r.code, 3, r.stderr);
  assert.ok(Date.now() - started < 30000, "did not wait out the lock timeout");
  assert.equal(existsSync(lock), false, "lock released");
  assert.equal(existsSync(tmp), false, "dead install's tmp dir removed");
});

test("an unusable cache dir gives exit 3 with one line", async () => {
  const parent = mkdtempSync(join(tmpdir(), "mskill-file-"));
  const file = join(parent, "not-a-dir");
  writeFileSync(file, "");
  const r = await runEnsure(cleanEnv({ XDG_CACHE_HOME: file }));
  assert.equal(r.code, 3, r.stderr);
  assert.equal(r.stderr.trim().split("\n").length, 1, r.stderr);
  assert.match(r.stderr, /cannot create the cache dir/);
});
