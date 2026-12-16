#!/usr/bin/env node
// Generates per-type status on the stable line: scripts/status.json, reference/status.md, and the
// `Status:` sentence in every reference/catalog/*.md.
//
//   node status.mjs                 write the outputs
//   node status.mjs --check         exit 1 naming each stale output, write nothing
//   node status.mjs --root <dir>    skill root (holds scripts/ and reference/); default: this skill
//
// Dependencies install into the shared cache, whatever the root.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { computeStatus, defaultRoot, rewriteCatalog, statusJson, statusMd, statusSentence } from "./lib/status.mjs";

const args = process.argv.slice(2);
const check = args.includes("--check");
const ri = args.indexOf("--root");
const root = ri >= 0 ? args[ri + 1] : defaultRoot;
if (ri >= 0 && (!root || root.startsWith("--"))) {
  console.error("status.mjs: --root needs a directory");
  process.exit(2);
}

const data = await computeStatus(root);
const outputs = new Map([
  [join(root, "scripts", "status.json"), statusJson(data)],
  [join(root, "reference", "status.md"), statusMd(data)],
]);
for (const [id, t] of Object.entries(data.types)) {
  const file = join(root, "reference", "catalog", `${id}.md`);
  outputs.set(file, rewriteCatalog(readFileSync(file, "utf8"), statusSentence(data.version, t)));
}

const current = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};
const stale = [...outputs].filter(([file, text]) => current(file) !== text).map(([file]) => file);

if (check) {
  for (const file of stale) console.error(`stale: ${file}`);
  process.exit(stale.length ? 1 : 0);
}
for (const [file, text] of outputs) if (stale.includes(file)) writeFileSync(file, text);
console.log(`status: ${Object.keys(data.types).length} types on ${data.version}, ${stale.length} file(s) updated`);
