#!/usr/bin/env node
// Bumps the pinned Mermaid lines to the registry's dist-tags (stable = `latest`, beta = `v13-beta`).
//
//   node pins.mjs --dry-run   print the proposed pins, change nothing
//   node pins.mjs             rewrite channels.json and deps/*/package.json, refresh both
//                             lockfiles (npm install --package-lock-only), then run status.mjs
//
// MERMAID_SKILL_DIST_TAGS (JSON, e.g. {"latest":"12.5.0","v13-beta":"13.0.0-beta.7"}) replaces the
// registry fetch, for tests.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const ri = args.indexOf("--root");
const die = (msg, code = 1) => {
  console.error(`pins: ${msg}`);
  process.exit(code);
};
if (ri >= 0 && (!args[ri + 1] || args[ri + 1].startsWith("--"))) die("--root needs a directory", 2);
// --root names the skill root (holds scripts/); default: this skill.
const here = join(ri >= 0 ? args[ri + 1] : join(dirname(fileURLToPath(import.meta.url)), ".."), "scripts");
const statusScript = join(dirname(fileURLToPath(import.meta.url)), "status.mjs");
const channelsPath = join(here, "channels.json");
let channels;
try {
  channels = JSON.parse(readFileSync(channelsPath, "utf8"));
} catch (e) {
  die(`cannot read ${channelsPath}: ${e.code ?? e.message}`);
}

async function distTags() {
  if (process.env.MERMAID_SKILL_DIST_TAGS) return JSON.parse(process.env.MERMAID_SKILL_DIST_TAGS);
  const res = await fetch("https://registry.npmjs.org/-/package/mermaid/dist-tags");
  if (!res.ok) throw new Error(`npm registry answered ${res.status}`);
  return res.json();
}

let tags;
try {
  tags = await distTags();
  if (!tags || typeof tags !== "object") throw new Error("not a JSON object");
} catch (e) {
  die(`cannot read the mermaid dist-tags: ${String(e.cause?.message ?? e.message).split("\n")[0]}`);
}
const proposed = {};
for (const [name, ch] of Object.entries(channels)) {
  const version = tags[ch.npmTag];
  if (!version) {
    console.error(`pins: dist-tag ${ch.npmTag} not found`);
    process.exit(1);
  }
  proposed[name] = version;
  console.log(`${name}: mermaid ${ch.version} -> ${version}${version === ch.version ? " (unchanged)" : ""}`);
}
if (dryRun) process.exit(0);

// Snapshot everything npm or this script may touch, so a failure leaves the tree as it was.
const files = [channelsPath];
for (const ch of Object.values(channels)) {
  files.push(join(here, ch.deps, "package.json"), join(here, ch.deps, "package-lock.json"));
}
let snapshot;
try {
  snapshot = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));
} catch (e) {
  die(`cannot read ${e.path ?? "a pinned file"}: ${e.code ?? e.message}`);
}
const restore = () => {
  const failed = [];
  for (const [f, text] of snapshot) {
    try {
      writeFileSync(f, text);
    } catch {
      failed.push(f);
    }
  }
  return failed;
};
const fail = (msg) => {
  const failed = restore();
  console.error(`pins: ${msg}; ${failed.length ? `could not restore ${failed.join(", ")}` : "restored the previous pins"}`);
  process.exit(1);
};

try {
  for (const [name, ch] of Object.entries(channels)) {
    ch.version = proposed[name];
    const pkgPath = join(here, ch.deps, "package.json");
    const pkg = JSON.parse(snapshot.get(pkgPath));
    pkg.dependencies.mermaid = proposed[name];
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
  }
  writeFileSync(channelsPath, JSON.stringify(channels, null, 2) + "\n");
} catch (e) {
  fail(`cannot write the new pins (${e.code ?? e.message})`);
}

// Child output goes to stderr: stdout carries only the pins report.
const run = (what, cmd, cmdArgs, cwd) => {
  const r = spawnSync(cmd, cmdArgs, { cwd, stdio: ["ignore", 2, 2] });
  if (r.error) fail(`cannot run ${what}: ${r.error.message}`);
  if (r.status !== 0) fail(`${what} failed (exit ${r.status})`);
};
for (const ch of Object.values(channels)) {
  run(`npm install --package-lock-only in ${ch.deps}`, "npm", ["install", "--package-lock-only"], join(here, ch.deps));
}
run("status.mjs", process.execPath, [statusScript, "--root", join(here, "..")], here);
