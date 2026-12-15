#!/usr/bin/env node
// see: render each diagram with Mermaid v13 (beta line) to a PNG the agent can look at, and
// parse-check it on v12 (stable line). A diagram passes only if both succeed. Output is terse by
// design: one line per passing diagram, never SVG, never npm logs on stdout.
//
//   node see.mjs <file.mmd|file.md|-> [--ascii] [--no-compat] [--out DIR]
//
// Exit codes: 0 all diagrams pass, 1 a diagram failed, 2 usage or input error, 3 dependencies.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { DepsError, cacheBase } from "./lib/deps.mjs";
import { compatCheck, extractFences, hasTextView, init, renderDiagram, toPng } from "./lib/render.mjs";
import { catalogTypeId, typeStatus } from "./lib/status.mjs";

const USAGE = "usage: see.mjs <file.mmd|file.md|-> [--ascii] [--no-compat] [--out DIR]";
const out = (line) => process.stdout.write(line + "\n");
const die = (message, code = 2) => {
  process.stderr.write(message + "\n");
  process.exit(code);
};

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: { ascii: { type: "boolean" }, "no-compat": { type: "boolean" }, out: { type: "string" } },
  });
} catch (e) {
  die(`${e.message}\n${USAGE}`);
}
if (args.positionals.length !== 1) die(USAGE);
const [input] = args.positionals;
const { ascii = false, "no-compat": noCompat = false } = args.values;
const outDir = join(args.values.out ?? cacheBase(), "see");

let text;
try {
  text = readFileSync(input === "-" ? 0 : input, "utf8");
} catch (e) {
  die(`cannot read ${input}: ${e.code === "ENOENT" ? "no such file" : e.message}`);
}

// A Markdown file yields its mermaid fences (and prefixes lines with path:line). Anything else, and
// stdin without fences, is one bare diagram.
const isMarkdown = /\.(md|markdown)$/i.test(input);
let diagrams = extractFences(text);
const prefixed = isMarkdown || diagrams.length > 0;
if (!prefixed) diagrams = text.trim() === "" ? [] : [{ source: text, startLine: 1 }];
if (diagrams.length === 0) {
  out(`no mermaid diagrams in ${input}`);
  process.exit(2);
}

// Pads `^` under the error column, spanning to the end of the token; one `^` when unknown.
function caret(excerpt, column) {
  if (!column) return "  ^";
  const rest = excerpt.slice(column - 1);
  const token = /^[^\s,;:)\]}]+/.exec(rest)?.[0].length || 1;
  return `  ${" ".repeat(column - 1)}${"^".repeat(token)}`;
}

try {
  await init();
  const items = [];
  for (const { source, startLine } of diagrams) {
    const blank = source.trim() === "";
    const r = blank
      ? { ok: false, type: "empty", error: { line: 1, column: null, message: "empty diagram", excerpt: null } }
      : await renderDiagram(source, { ascii });
    const typeId = catalogTypeId(source);
    const item = { source, startLine, r, typeId, blank, type: typeId ?? (r.type || "unknown") };
    if (r.ok) {
      try {
        const png = join(outDir, `${createHash("sha256").update(source).digest("hex").slice(0, 12)}.png`);
        mkdirSync(outDir, { recursive: true });
        writeFileSync(png, await toPng(r.svg));
        item.png = png;
      } catch (e) {
        item.pngError = String(e.message).split("\n")[0];
      }
    }
    items.push(item);
  }
  // One v12 batch over every non-empty diagram, v13 failures included, so a FAIL names both lines.
  let compat = null;
  if (!noCompat) {
    const checked = items.filter((i) => !i.blank);
    const results = await compatCheck(checked.map((i) => i.source));
    compat = items.map((i) => (i.blank ? null : results[checked.indexOf(i)]));
  }

  let failed = false;
  items.forEach((item, n) => {
    const { r, startLine, type } = item;
    const lineNo = (line) => (prefixed ? startLine + line - 1 : line);
    const v12 = compat?.[n];
    const ok = r.ok && !item.pngError && (v12 === null || v12 === undefined || v12.ok);
    const v12Part = !v12 ? null : v12.ok ? "v12 ok" : v12.line === null ? `v12 ${v12.message}` : `v12 line ${lineNo(v12.line)}: ${v12.message}`;
    const detail = [];
    let at = startLine;
    if (ok) {
      const parts = ["OK " + type, `${r.ms} ms`, item.png];
      if (typeStatus(item.typeId)?.status === "beta") parts.push("beta type");
      if (v12Part) parts.push(v12Part);
      out((prefixed ? `${input}:${at}: ` : "") + parts.join(" · "));
      if (ascii) {
        if (r.ascii) for (const l of r.ascii.split("\n")) out(l === "" ? "" : "  " + l);
        else out(`  no text view for ${type}; open the PNG`);
      }
      return;
    }
    failed = true;
    let v13Part;
    if (r.ok) {
      v13Part = item.pngError ? `png ${item.pngError}` : "v13 ok";
      if (v12 && !v12.ok && v12.line !== null) at = lineNo(v12.line);
    } else {
      const { line, column, message, excerpt } = r.error;
      if (excerpt === null) v13Part = `v13 ${message}`;
      else {
        at = lineNo(line);
        v13Part = `v13 ${column ? `${at}:${column}` : at} ${message}`;
        detail.push(`  ${excerpt}`, caret(excerpt, column));
      }
    }
    out((prefixed ? `${input}:${at}: ` : "") + ["FAIL " + type, v13Part, v12Part].filter(Boolean).join(" · "));
    for (const l of detail) out(l);
  });
  process.exit(failed ? 1 : 0);
} catch (e) {
  if (e instanceof DepsError) die(String(e.message).replace(/\s*\n\s*/g, " "), 3);
  die(String(e?.message ?? e).split("\n")[0], 1);
}
