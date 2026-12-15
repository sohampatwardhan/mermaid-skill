import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { catalogTypeId, typeStatus } from "../../scripts/lib/status.mjs";

const skill = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const run = (script, args = [], env = {}) =>
  spawnSync(process.execPath, [join(skill, "scripts", script), ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });

function tempRoot() {
  const dir = mkdtempSync(join(tmpdir(), "mermaid-status-"));
  for (const d of ["scripts", "reference"]) cpSync(join(skill, d), join(dir, d), { recursive: true });
  return dir;
}

test("radar is beta on the stable line, keyword radar-beta only", () => {
  const r = typeStatus("radar");
  assert.equal(r.status, "beta");
  assert.deepEqual(r.keywords, ["radar-beta"]);
});

test("flowchart is stable, keywords include flowchart and graph", () => {
  const f = typeStatus("flowchart");
  assert.equal(f.status, "stable");
  assert.ok(f.keywords.includes("flowchart") && f.keywords.includes("graph"));
});

test("c4 is stable on 12.4.1 (page no longer says experimental)", () => {
  assert.equal(typeStatus("c4").status, "stable");
});

test("a syntax page saying experimental makes the type beta", () => {
  const dir = tempRoot();
  try {
    const page = join(dir, "reference", "syntax", "c4.md");
    const lines = readFileSync(page, "utf8").split("\n");
    lines.splice(5, 0, "> This is an experimental diagram.");
    writeFileSync(page, lines.join("\n"));
    const r = run("status.mjs", ["--root", dir]);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(readFileSync(join(dir, "scripts", "status.json"), "utf8"));
    assert.equal(out.types.c4.status, "beta");
    assert.match(readFileSync(join(dir, "reference", "catalog", "c4.md"), "utf8"), /Status: beta on Mermaid 12\.4\.1\./);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cynefin since 11.16.0; since comes from the first H1 only", () => {
  assert.equal(typeStatus("cynefin").since, "11.16.0");
  assert.equal(typeStatus("flowchart").since, null);
});

test("--check passes on a fresh tree and fails after editing status.md", () => {
  const dir = tempRoot();
  try {
    assert.equal(run("status.mjs", ["--check", "--root", dir]).status, 0);
    const md = join(dir, "reference", "status.md");
    writeFileSync(md, readFileSync(md, "utf8") + "\nedited\n");
    const r = run("status.mjs", ["--check", "--root", dir]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /status\.md/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pins --dry-run with MERMAID_SKILL_DIST_TAGS prints both proposed pins and writes nothing", () => {
  const before = ["scripts/channels.json", "scripts/deps/stable/package.json", "scripts/deps/beta/package.json"].map((f) =>
    readFileSync(join(skill, f), "utf8"),
  );
  const r = run("pins.mjs", ["--dry-run"], {
    MERMAID_SKILL_DIST_TAGS: JSON.stringify({ latest: "12.5.0", "v13-beta": "13.0.0-beta.7" }),
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /stable: mermaid 12\.4\.1 -> 12\.5\.0/);
  assert.match(r.stdout, /beta: mermaid 13\.0\.0-beta\.6 -> 13\.0\.0-beta\.7/);
  const after = ["scripts/channels.json", "scripts/deps/stable/package.json", "scripts/deps/beta/package.json"].map((f) =>
    readFileSync(join(skill, f), "utf8"),
  );
  assert.deepEqual(after, before);
});

test("agentflow keywords list the bare twin that parses; radar lists none", () => {
  assert.deepEqual(typeStatus("agentflow").keywords, ["agentflow-beta", "agentflow"]);
  assert.deepEqual(typeStatus("radar").keywords, ["radar-beta"]);
});

test("erDiagram keywords contain no -beta entry", () => {
  assert.deepEqual(typeStatus("entityRelationshipDiagram").keywords, ["erDiagram"]);
});

test("railroad keywords equal its coverage keywords", () => {
  assert.deepEqual(typeStatus("railroad").keywords, ["railroad-ebnf-beta", "railroad-abnf-beta", "railroad-peg-beta", "railroad-beta"]);
});

test("pins restores every file and exits 1 when npm fails", () => {
  const dir = tempRoot();
  const bin = mkdtempSync(join(tmpdir(), "mermaid-fake-npm-"));
  try {
    writeFileSync(join(bin, "npm"), "#!/bin/sh\necho npm-noise\nexit 7\n", { mode: 0o755 });
    const files = ["scripts/channels.json", "scripts/deps/stable/package.json", "scripts/deps/stable/package-lock.json", "scripts/deps/beta/package.json"];
    const before = files.map((f) => readFileSync(join(dir, f), "utf8"));
    const r = spawnSync(process.execPath, [join(skill, "scripts", "pins.mjs"), "--root", dir], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        MERMAID_SKILL_DIST_TAGS: JSON.stringify({ latest: "12.5.0", "v13-beta": "13.0.0-beta.7" }),
      },
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^pins: .*npm install.*failed.*restored/m);
    assert.doesNotMatch(r.stdout, /npm-noise/);
    assert.deepEqual(files.map((f) => readFileSync(join(dir, f), "utf8")), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test("catalogTypeId maps the header keyword to the catalog id", () => {
  assert.equal(catalogTypeId("erDiagram\n  A ||--o{ B : has"), "entityRelationshipDiagram");
  assert.equal(catalogTypeId("graph TD\n  A-->B"), "flowchart");
  assert.equal(catalogTypeId("---\ntitle: x\n---\n%%{init: {}}%%\n\n%% c\nsequenceDiagram\n  A->>B: hi"), "sequenceDiagram");
  assert.equal(catalogTypeId("GANTT\n"), "gantt");
  assert.equal(catalogTypeId("nonsense\n"), null);
  assert.equal(catalogTypeId(""), null);
});
