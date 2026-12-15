#!/usr/bin/env node
// Installs the two pinned Mermaid dependency lines (beta = render, stable = compat) once into a
// per-user cache and exposes their node_modules paths. Everything else imports Mermaid through
// ensureDeps() / importFrom(), never directly.
//
// Cache: ${XDG_CACHE_HOME:-~/.cache}/mermaid-skill/deps/<12 hex of sha256(both lockfiles)>/
//   {beta,stable}/node_modules, install.log
// MERMAID_SKILL_DEPS=<dir> overrides it: <dir>/beta/node_modules and <dir>/stable/node_modules
// are used as-is, with no install.
//
// CLI: node deps.mjs --ensure   prints {"beta":...,"stable":...}; exits 3 with one line on failure.

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import {
  appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const LINES = ["beta", "stable"];
const depsRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "deps");
const LOCK_TIMEOUT_MS = 10 * 60 * 1000;
const LOCK_POLL_MS = 200;

export class DepsError extends Error {
  constructor(message, logPath) {
    super(message);
    this.name = "DepsError";
    this.code = 3;
    this.logPath = logPath;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ${XDG_CACHE_HOME:-~/.cache}/mermaid-skill: the per-user cache root shared by deps and see's PNGs.
export function cacheBase() {
  return join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "mermaid-skill");
}

function cacheRoot() {
  return join(cacheBase(), "deps");
}

function cacheKey() {
  const h = createHash("sha256");
  for (const line of LINES) h.update(readFileSync(join(depsRoot, line, "package-lock.json")));
  return h.digest("hex").slice(0, 12);
}

function pathsIn(dir) {
  return { beta: join(dir, "beta", "node_modules"), stable: join(dir, "stable", "node_modules") };
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

async function acquireLock(lockDir, isDone) {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      mkdirSync(lockDir);
      writeFileSync(join(lockDir, "pid"), String(process.pid));
      return true;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    if (isDone()) return false;
    let owner = NaN;
    try { owner = Number(readFileSync(join(lockDir, "pid"), "utf8")); } catch { /* lock just created or removed */ }
    if (owner && !pidAlive(owner)) {
      rmSync(lockDir, { recursive: true, force: true });
      continue;
    }
    if (Date.now() > deadline) throw new DepsError(`timed out waiting for another install (lock ${lockDir})`, join(lockDir, ".."));
    await sleep(LOCK_POLL_MS);
  }
}

function runNpmCi(cwd, line, logPath, onSpawn) {
  appendFileSync(logPath, `$ npm ci --omit=dev --no-audit --no-fund  # ${line}\n`);
  return new Promise((resolve, reject) => {
    const fd = openSync(logPath, "a");
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      closeSync(fd);
      err ? reject(err) : resolve();
    };
    const child = spawn("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], { cwd, stdio: ["ignore", fd, fd] });
    child.on("spawn", onSpawn);
    child.on("error", finish);
    child.on("close", (code) => finish(code === 0 ? null : new Error(`npm ci exited ${code}`)));
  });
}

async function install(finalDir, onSpawn) {
  const tmp = `${finalDir}.tmp-${process.pid}`;
  const logPath = join(tmp, "install.log");
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  try {
    for (const line of LINES) {
      const dir = join(tmp, line);
      mkdirSync(dir);
      for (const f of ["package.json", "package-lock.json"]) copyFileSync(join(depsRoot, line, f), join(dir, f));
      await runNpmCi(dir, line, logPath, onSpawn);
    }
    renameSync(tmp, finalDir);
  } catch (e) {
    appendFileSync(logPath, `error: ${e.message}\n`);
    throw new DepsError(`could not install pinned Mermaid (${e.message}); see ${logPath}`, logPath);
  }
}

export async function ensureDeps({ quiet = true } = {}) {
  const override = process.env.MERMAID_SKILL_DEPS;
  if (override) return pathsIn(override);

  const finalDir = join(cacheRoot(), cacheKey());
  const done = () => existsSync(join(finalDir, "install.log")) && LINES.every((l) => existsSync(pathsIn(finalDir)[l]));
  if (done()) return pathsIn(finalDir);

  mkdirSync(cacheRoot(), { recursive: true });
  const lockDir = `${finalDir}.lock`;
  if (await acquireLock(lockDir, done)) {
    try {
      if (!done()) {
        // Announced once, and only when npm actually starts, so a missing npm yields one error line.
        let announced = quiet;
        await install(finalDir, () => {
          if (!announced) process.stderr.write("installing pinned Mermaid (first run only)…\n");
          announced = true;
        });
      }
    } finally {
      rmSync(lockDir, { recursive: true, force: true });
    }
  }
  return pathsIn(finalDir);
}

// ESM-imports a package resolved from `modulesDir`. Mermaid's packages ship `exports` with only an
// `import` condition, so require.resolve can fail; fall back to reading the entry from package.json.
export async function importFrom(modulesDir, specifier) {
  const req = createRequire(join(modulesDir, "_.cjs"));
  let file;
  try {
    file = req.resolve(specifier);
  } catch {
    const parts = specifier.split("/");
    const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
    const pkgDir = join(modulesDir, ...name.split("/"));
    const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
    const sub = specifier.slice(name.length);
    let entry;
    if (sub) {
      entry = pkg.exports?.["." + sub];
    } else {
      const root = pkg.exports?.["."] ?? pkg.exports;
      entry = typeof root === "string" ? root : root?.import ?? root?.default ?? pkg.module ?? pkg.main;
    }
    if (entry && typeof entry === "object") entry = entry.import ?? entry.default;
    if (!entry) entry = sub ? "." + sub : "index.js";
    file = join(pkgDir, entry);
  }
  return import(pathToFileURL(file).href);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--ensure")) {
  try {
    process.stdout.write(JSON.stringify(await ensureDeps({ quiet: false })) + "\n");
  } catch (e) {
    process.stderr.write(`${String(e.message).replace(/\s*\n\s*/g, " ")}\n`);
    process.exit(e.code === 3 ? 3 : 1);
  }
}
