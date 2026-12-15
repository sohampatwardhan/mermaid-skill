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

const here = dirname(fileURLToPath(import.meta.url));
const dryRun = process.argv.includes("--dry-run");
const channelsPath = join(here, "channels.json");
const channels = JSON.parse(readFileSync(channelsPath, "utf8"));

async function distTags() {
  if (process.env.MERMAID_SKILL_DIST_TAGS) return JSON.parse(process.env.MERMAID_SKILL_DIST_TAGS);
  const res = await fetch("https://registry.npmjs.org/-/package/mermaid/dist-tags");
  if (!res.ok) throw new Error(`npm registry answered ${res.status}`);
  return res.json();
}

const tags = await distTags();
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

for (const [name, ch] of Object.entries(channels)) {
  ch.version = proposed[name];
  const pkgPath = join(here, ch.deps, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  pkg.dependencies.mermaid = proposed[name];
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
}
writeFileSync(channelsPath, JSON.stringify(channels, null, 2) + "\n");

const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
for (const ch of Object.values(channels)) run("npm", ["install", "--package-lock-only"], join(here, ch.deps));
run(process.execPath, [join(here, "status.mjs")], here);
