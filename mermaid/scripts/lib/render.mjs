// Shared renderer: the only module that imports Mermaid v13 or resvg. Both come from the pinned
// "beta" dependency line (see deps.mjs); the "stable" line (v12) is only reached through the
// parse-only child process in compatCheck().
//
// Mermaid v13 renders in plain Node with no DOM. PNGs are drawn by resvg from a literal-colour SVG
// (output.cssVariables=false), because resvg cannot resolve CSS variables.

import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureDeps, importFrom } from "./deps.mjs";

const parseScript = join(dirname(fileURLToPath(import.meta.url)), "..", "mermaid-parse.mjs");

let libs = null; // { mermaid, Resvg, betaDir, textViews: Map<type, boolean>, stableDir }
let loading = null;

function buildTextViewIndex(betaDir) {
  // The diagram packages describe themselves: package.json "mermaid.types" lists the diagram ids
  // each package renders and exports["./ascii"] exists when it has a text view.
  const index = new Map();
  const scope = join(betaDir, "@mermaid-js");
  for (const dir of readdirSync(scope)) {
    if (!dir.startsWith("diagram-")) continue;
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(join(scope, dir, "package.json"), "utf8"));
    } catch {
      continue;
    }
    const hasAscii = Boolean(pkg.exports && pkg.exports["./ascii"]);
    for (const t of pkg.mermaid?.types ?? []) index.set(t, hasAscii);
  }
  return index;
}

// Loads Mermaid and resvg once per process. Call (and await) before using hasTextView().
export function init() {
  loading ??= (async () => {
    const { beta, stable } = await ensureDeps();
    const mermaid = (await importFrom(beta, "mermaid")).default;
    const { Resvg } = await importFrom(beta, "@resvg/resvg-js");
    mermaid.initialize({ startOnLoad: false });
    libs = { mermaid, Resvg, betaDir: beta, stableDir: stable, textViews: buildTextViewIndex(beta) };
    return libs;
  })();
  return loading;
}

export function hasTextView(type) {
  if (!libs) throw new Error("hasTextView() needs init() or a prior renderDiagram() to have completed");
  return libs.textViews.get(type) === true;
}

const firstWord = (source) => (source.trim().split(/\s+/)[0] || "").replace(/[^\w-].*$/, "");

// Mermaid's renderer keeps module-level state, so renders are serialised.
let queue = Promise.resolve();
let counter = 0;
const serial = (fn) => {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
};

export function describeError(err, source) {
  let line = Number.isInteger(err?.line) ? err.line : null;
  let column = Number.isInteger(err?.column) ? err.column : null;
  const raw = String(err?.message ?? err);
  if (line === null) {
    const m = /line (\d+)(?:, column (\d+))?/.exec(raw);
    if (m) {
      line = Number(m[1]);
      column = m[2] ? Number(m[2]) : column;
    }
  }
  const message = raw.split("\n")[0].replace(/^Error at line \d+, column \d+:\s*/, "");
  const lines = source.split(/\r?\n/);
  const excerpt = line !== null && lines[line - 1] !== undefined ? lines[line - 1] : null;
  // No real position: line stays null, so callers print the message without a line or caret.
  return { line: excerpt === null ? null : line, column: excerpt === null ? null : column, message, excerpt };
}

export async function renderDiagram(source, { svgFlavor = "literal", ascii = false } = {}) {
  const { mermaid } = await init();
  return serial(async () => {
    const started = performance.now(); // render time only, not time spent queued behind other renders
    let type = firstWord(source);
    try {
      type = await mermaid.detectType(source);
    } catch {
      /* unknown type: the render below reports the error */
    }
    const ms = () => Math.round(performance.now() - started);
    try {
      const id = `mmd${++counter}`;
      const opts = svgFlavor === "literal" ? { config: { output: { cssVariables: false } } } : undefined;
      const { svg } = await mermaid.render(id, source, opts);
      const result = { ok: true, type, ms: 0, svg };
      if (ascii) {
        result.ascii = null;
        if (hasTextView(type)) {
          try {
            result.ascii = (await mermaid.render(`${id}a`, source, { format: "ascii" })).text ?? null;
          } catch {
            result.ascii = null;
          }
        }
      }
      result.ms = ms();
      return result;
    } catch (err) {
      return { ok: false, type, ms: ms(), error: describeError(err, source) };
    }
  });
}

export async function toPng(literalSvg, { width = 900 } = {}) {
  const { Resvg } = await init();
  const resvg = new Resvg(literalSvg, {
    fitTo: { mode: "width", value: width },
    background: "white",
    font: { loadSystemFonts: true, defaultFontFamily: "sans-serif" },
  });
  return resvg.render().asPng();
}

// Mermaid fences (``` or ~~~ with "mermaid" as the first word of the info string) of a Markdown
// file. Other fences are consumed up to their closing fence but not returned. startLine is the
// 1-based file line of the first source line (the line after the opening fence).
//
// A fence may sit at 0-3 spaces, or deeper only inside a list item, at the item's content column
// (plus up to 3): skipping such a fence would leave a diagram silently unchecked, while a 4-space
// indented code block outside a list is code, not a fence. As in CommonMark, each body line loses up
// to as many leading spaces as the opening fence had, and the closing fence may be indented at most
// 3 spaces more than the opening one.
export function extractFences(markdown) {
  const lines = markdown.split(/\r?\n/);
  const fences = [];
  let item = null; // content column of the innermost open list item, or null outside lists
  for (let i = 0; i < lines.length; i++) {
    const marker = /^( *)([-*+]|\d{1,9}[.)])( +)\S/.exec(lines[i]);
    if (marker) {
      const gap = marker[3].length > 4 ? 1 : marker[3].length;
      item = marker[1].length + marker[2].length + gap;
    } else if (item !== null && lines[i].trim() !== "" && /^ */.exec(lines[i])[0].length < item) {
      item = null;
    }
    const open = /^( *)(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (!open || (open[2][0] === "`" && open[3].includes("`"))) continue;
    const indent = open[1].length;
    if (indent > 3 && !(item !== null && indent >= item && indent <= item + 3)) continue;
    const [fenceChar, fenceLen] = [open[2][0], open[2].length];
    const body = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const close = /^( *)(`{3,}|~{3,})\s*$/.exec(lines[j]);
      if (close && close[1].length <= indent + 3 && close[2][0] === fenceChar && close[2].length >= fenceLen) break;
      body.push(lines[j].replace(new RegExp(`^ {0,${indent}}`), ""));
    }
    if (open[3].trim().split(/\s+/)[0] === "mermaid") fences.push({ source: body.join("\n"), startLine: i + 2 });
    i = j;
  }
  return fences;
}

// Parse-checks sources against the stable (v12) line in one child process per batch.
export async function compatCheck(sources) {
  if (sources.length === 0) return [];
  const { stableDir } = await init();
  const input = JSON.stringify({ diagrams: sources.map((source, id) => ({ id, source })) });
  const { stdout, stderr } = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [parseScript], {
      env: { ...process.env, MERMAID_PARSE_NODE_MODULES: stableDir },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", () => resolve({ stdout: out, stderr: err }));
    child.stdin.end(input);
  });
  const results = sources.map(() => null);
  let batchError = null;
  for (const text of stdout.split("\n")) {
    let m;
    if ((m = /^OK (\d+)$/.exec(text))) results[Number(m[1])] = { ok: true, line: null, message: null };
    else if ((m = /^FAIL (\d+) (\S+) (.*)$/.exec(text)))
      results[Number(m[1])] = { ok: false, line: m[2] === "-" ? null : Number(m[2]), message: m[3] };
    else if ((m = /^BATCHERROR (.*)$/.exec(text))) batchError = m[1];
  }
  const fallback = batchError ?? (stderr.trim().split("\n")[0] || "v12 parse produced no result");
  return results.map((r) => r ?? { ok: false, line: null, message: fallback });
}
