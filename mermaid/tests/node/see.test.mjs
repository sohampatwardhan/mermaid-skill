import { test, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { failParts, shiftLineRefs } from "../../scripts/lib/see-format.mjs";
const here = dirname(fileURLToPath(import.meta.url));
const see = join(here, "..", "..", "scripts", "see.mjs");
const fx = (name) => join(here, "fixtures", name);
let out;
before(() => {
  out = mkdtempSync(join(tmpdir(), "see-test-"));
});

function run(args, input) {
  const r = spawnSync(process.execPath, [see, ...args, "--out", out], { encoding: "utf8", input });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, lines: r.stdout.split("\n").filter(Boolean) };
}

const BETA_RADAR = "radar-beta\n  axis a, b, c\n  curve x{1, 2, 3}\n";
const V12_ONLY = "architecture\n  group api(cloud)[API]\n  service db(database)[DB] in api\n";

test("ok prints exactly one line and writes the png", () => {
  const r = run([fx("flow-ok.mmd")]);
  assert.equal(r.code, 0);
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0], /^OK flowchart · \d+ ms · .+\.png · v12 ok$/);
  const png = r.lines[0].split(" · ")[2];
  assert.ok(existsSync(png));
  assert.ok(png.startsWith(join(out, "see")));
  assert.equal(readFileSync(png).subarray(1, 4).toString(), "PNG");
});

test("bad gantt names v13 position and v12 ok", () => {
  const r = run([fx("gantt-bad-date.mmd")]);
  assert.equal(r.code, 1);
  assert.equal(r.lines.length, 3);
  assert.ok(r.lines[0].startsWith("FAIL gantt · v13 4:8 Invalid date:2024-13-45"), r.lines[0]);
  assert.ok(r.lines[0].includes("· v12 ok"));
  assert.equal(r.lines[1], "    Task :a1, 2024-13-45, 3d");
  assert.match(r.lines[2], /^ {2} *\^+$/);
});

test("v12-only failure", () => {
  const r = run(["-"], V12_ONLY);
  assert.equal(r.code, 1);
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0], /^FAIL architecture · v13 ok · v12 line 1: /);
});

test("beta type suffix", () => {
  const r = run(["-"], BETA_RADAR);
  assert.equal(r.code, 0);
  assert.match(r.lines[0], /^OK radar · \d+ ms · .+\.png · beta type · v12 ok$/);
});

test("type is the catalog id from the header keyword", () => {
  const r = run(["-"], "---\ntitle: t\n---\n%% c\nerDiagram\n  A ||--o{ B : has\n");
  assert.match(r.lines[0], /^OK entityRelationshipDiagram · /);
});

test("markdown prefixes path:line", () => {
  const md = fx("edge.md");
  const r = run([md]);
  assert.equal(r.code, 1);
  assert.equal(r.lines.length, 3);
  assert.match(r.lines[0], new RegExp(`^${md.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:4: OK flowchart · `));
  assert.match(r.lines[1], new RegExp(`:13: OK pie · `));
  assert.match(r.lines[2], new RegExp(`:22: FAIL `));
});

test("markdown error lines map into the file", () => {
  const md = "text\n\n```mermaid\nflowchart TD\n  A-->B\n```\n\n```mermaid\ngantt\n  title T\n  dateFormat YYYY-MM-DD\n  Task :a1, 2024-13-45, 3d\n```\n";
  const r = run(["-"], md);
  assert.equal(r.code, 1);
  assert.match(r.lines[0], /^-:4: OK flowchart/);
  assert.match(r.lines[1], /^-:12: FAIL gantt · v13 12:8 /);
});

test("crlf markdown works", () => {
  const r = run([fx("crlf.md")]);
  assert.ok(r.lines.length >= 1);
  assert.match(r.lines[0], /:\d+: (OK|FAIL) /);
});

test("no fences gives exit 2", () => {
  const md = join(out, "plain.md");
  writeFileSync(md, "hello\n```bash\nls\n```\n");
  const r = run([md]);
  assert.equal(r.code, 2);
  assert.equal(r.stdout.trim(), `no mermaid diagrams in ${md}`);
});

test("missing file gives exit 2", () => {
  const r = run([join(out, "nope.mmd")]);
  assert.equal(r.code, 2);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /nope\.mmd/);
});

test("stdin works with -", () => {
  const r = run(["-"], "flowchart TD\n  A-->B\n");
  assert.equal(r.code, 0);
  assert.match(r.lines[0], /^OK flowchart · \d+ ms · .+\.png · v12 ok$/);
});

test("--ascii prints the drawing for flowchart and the hint for pie", () => {
  const f = run([fx("flow-ok.mmd"), "--ascii"]);
  assert.equal(f.code, 0);
  assert.ok(f.lines.length > 2);
  assert.ok(f.lines.slice(1).every((l) => l.startsWith("  ")));
  const p = run(["-", "--ascii"], 'pie\n  "a" : 1\n  "b" : 2\n');
  assert.equal(p.lines.length, 2);
  assert.equal(p.lines[1], "  no text view for pie; open the PNG");
});

test("--no-compat omits v12", () => {
  const r = run([fx("flow-ok.mmd"), "--no-compat"]);
  assert.match(r.lines[0], /^OK flowchart · \d+ ms · .+\.png$/);
  const g = run([fx("gantt-bad-date.mmd"), "--no-compat"]);
  assert.ok(!g.lines[0].includes("v12"));
  const a = run(["-", "--no-compat"], V12_ONLY);
  assert.equal(a.code, 0);
});

test("--no-png keeps both checks, drops the png segment and writes no PNG", () => {
  const dir = mkdtempSync(join(tmpdir(), "see-nopng-"));
  const go = (file) =>
    spawnSync(process.execPath, [see, file, "--no-png", "--out", dir], { encoding: "utf8" });
  const ok = go(fx("flow-ok.mmd"));
  assert.equal(ok.status, 0);
  assert.match(ok.stdout.trim(), /^OK flowchart · \d+ ms · v12 ok$/);
  assert.ok(!existsSync(join(dir, "see")) || readdirSync(join(dir, "see")).length === 0);
  const bad = go(fx("gantt-bad-date.mmd"));
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^FAIL gantt/);
  assert.ok(!existsSync(join(dir, "see")) || readdirSync(join(dir, "see")).length === 0);
});

test("empty fence fails without position or excerpt", () => {
  const r = run([fx("edge.md")]);
  assert.match(r.lines[2], /:22: FAIL empty · v13 empty diagram$/);
  assert.equal(r.lines.length, 3);
});

test("stdout never contains <svg", () => {
  for (const f of ["flow-ok.mmd", "gantt-bad-date.mmd", "arch-missing-group.mmd"]) {
    const r = run([fx(f), "--ascii"]);
    assert.ok(!r.stdout.includes("<svg"));
  }
});

test("usage errors exit 2", () => {
  const r = spawnSync(process.execPath, [see], { encoding: "utf8" });
  assert.equal(r.status, 2);
});

test("markdown output uses one line base everywhere", () => {
  const md = join(out, "bases.md");
  writeFileSync(md, "intro\n\n```mermaid\nflowchart TD\n  A-->B\n```\n\n```mermaid\nflowchart TD\n  A-- x\n```\n");
  const r = run([md]);
  assert.equal(r.code, 1);
  const line = r.lines.find((l) => l.includes("FAIL"));
  // second fence starts at file line 9; its source line 2 is file line 10
  const nums = [
    ...[...line.matchAll(/:(\d+): FAIL/g)].map((m) => Number(m[1])),
    ...[...line.matchAll(/v13 (\d+):\d+/g)].map((m) => Number(m[1])),
    ...[...line.matchAll(/v12 line (\d+)/g)].map((m) => Number(m[1])),
    ...[...line.matchAll(/\bat line (\d+)/g)].map((m) => Number(m[1])),
  ];
  assert.ok(nums.length >= 4, line);
  assert.deepEqual([...new Set(nums)], [10], line);
  // v12 describes the next line in its own message; still a file line
  assert.match(line, /Parse error on line 11:/);
});

test("crlf markdown reports the same lines as its LF twin", () => {
  const lf = join(out, "lf.md");
  writeFileSync(lf, readFileSync(fx("crlf.md"), "utf8").replace(/\r\n/g, "\n"));
  const nums = (r) => r.lines.map((l) => /:(\d+): (OK|FAIL)/.exec(l)?.slice(1).join(" "));
  const a = nums(run([fx("crlf.md")]));
  assert.ok(a.length > 0 && a.every(Boolean));
  assert.deepEqual(a, nums(run([lf])));
});

test("tilde fences are picked up with the right line", () => {
  const r = run(["-"], "x\n~~~mermaid\nflowchart TD\n  A-->B\n~~~\n");
  assert.equal(r.code, 0);
  assert.match(r.lines[0], /^-:3: OK flowchart/);
});

test("missing dependencies give exit 3 and one stderr line", () => {
  const cache = mkdtempSync(join(tmpdir(), "see-nocache-"));
  const empty = mkdtempSync(join(tmpdir(), "see-nopath-"));
  const env = { ...process.env, XDG_CACHE_HOME: cache, PATH: empty };
  delete env.MERMAID_SKILL_DEPS;
  const r = spawnSync(process.execPath, [see, "-", "--out", out], { encoding: "utf8", input: "flowchart TD\n  A-->B\n", env });
  assert.equal(r.status, 3);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr.trim().split("\n").length, 1);
});

test("failParts: line without column, unknown position, and line-ref shifting", () => {
  const base = { ok: false, type: "x" };
  const noCol = failParts({ r: { ...base, error: { line: 2, column: null, message: "bad at line 2", excerpt: "  foo bar" } }, offset: 10 });
  assert.equal(noCol.v13Part, "v13 12 bad at line 12");
  assert.deepEqual(noCol.detail, ["    foo bar", "  ^"]);
  const unknown = failParts({ r: { ...base, error: { line: 1, column: null, message: "boom", excerpt: null } }, offset: 10 });
  assert.equal(unknown.v13Part, "v13 boom");
  assert.deepEqual(unknown.detail, []);
  assert.equal(unknown.at, null);
  assert.equal(shiftLineRefs("Line 3, column 5 and on line 4: 7 items", 10), "Line 13, column 5 and on line 14: 7 items");
  assert.equal(shiftLineRefs("line 3", 0), "line 3");
});
