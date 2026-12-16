// Per-type status on the stable (parse-only) line, derived from data instead of hand-written text.
//
// A type is "beta" when only its `-beta` keyword variants parse on the stable Mermaid, or when its
// cached syntax page calls itself experimental/beta in its first 40 lines. Everything is read under
// a skill root (the directory holding scripts/ and reference/), so tests can point at a copy.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compatCheck } from "./render.mjs";

export const defaultRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Matches prose ("experimental", "beta") and also a `-beta` keyword in the page's examples, on purpose:
// treemap and ishikawa parse unsuffixed on 12.4.1 only because its detectors prefix-match, while
// their pages document `treemap-beta` / `ishikawa-beta`. Upstream still calls them beta that way.
const BETA_PAGE = /\b(experimental|beta)\b/i;
const FENCE = /^```(\w*)[^\n]*\n([\s\S]*?)^```/gm;

export function coverageRows(root) {
  const text = readFileSync(join(root, "reference", "coverage.md"), "utf8");
  const rows = [];
  let inTable = false;
  for (const line of text.split("\n")) {
    if (/^\|\s*Type\s*\|\s*Keywords\s*\|/.test(line)) {
      inTable = true;
      continue;
    }
    if (!inTable) continue;
    if (!line.startsWith("|")) break;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (/^-+$/.test(cells[0])) continue;
    rows.push({
      typeId: cells[0].replace(/^`|`$/g, ""),
      keywords: cells[1].split(",").map((k) => k.trim().replace(/^`|`$/g, "")).filter(Boolean),
    });
  }
  if (rows.length === 0) throw new Error("coverage.md has no Type | Keywords table");
  return rows;
}

const variantsOf = (kw) => {
  const out = new Set([kw]);
  out.add(kw.endsWith("-beta") ? kw.slice(0, -5) : `${kw}-beta`);
  return [...out];
};

const section = (text, heading) => {
  const m = new RegExp(`^## ${heading}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m").exec(text);
  return m ? m[1] : "";
};

// Index of a diagram's header line: the first line after any `---` frontmatter, blank lines and
// `%%` comments.
function headerLine(lines) {
  let i = 0;
  if (lines[0]?.trim() === "---") {
    i = lines.findIndex((l, n) => n > 0 && l.trim() === "---") + 1;
    if (i === 0) return -1;
  }
  while (i < lines.length && (lines[i].trim() === "" || lines[i].trim().startsWith("%%"))) i++;
  return i < lines.length ? i : -1;
}

// The probe body for a type: the first ```mermaid example (Syntax section, then Complete example)
// whose header line starts with one of the type's keywords; else the bare first keyword.
function probeBody(catalogText, keywords) {
  for (const heading of ["Syntax", "Complete example"]) {
    for (const [, lang, body] of section(catalogText, heading).matchAll(FENCE)) {
      if (lang !== "mermaid") continue;
      const lines = body.split("\n");
      const at = headerLine(lines);
      const token = at < 0 ? "" : lines[at].trim().split(/\s+/)[0];
      if (keywords.includes(token)) return { lines, at, token };
    }
  }
  return { lines: [keywords[0]], at: 0, token: keywords[0] };
}

// A probe is the example with only its header keyword swapped for the variant.
function makeProbe({ lines, at, token }, variant) {
  const out = [...lines];
  out[at] = out[at].replace(token, variant);
  return out.join("\n");
}

const pageHead = (root, typeId) => {
  const file = join(root, "reference", "syntax", `${typeId}.md`);
  return existsSync(file) ? readFileSync(file, "utf8").split("\n") : null;
};

export function sinceOf(lines) {
  const h1 = lines?.find((l) => /^# /.test(l));
  const m = h1 && /\(v(\d+\.\d+\.\d+)\+\)/.exec(h1);
  return m ? m[1] : null;
}

// Listed keywords: every coverage keyword, plus the unsuffixed twin of a `-beta` one when it parses.
const listed = (keywords, parsed) => {
  const twins = keywords.filter((k) => k.endsWith("-beta")).map((k) => k.slice(0, -5));
  return [...new Set([...keywords, ...twins.filter((t) => parsed.includes(t))])];
};

// Returns { line, version, types } for the stable line under `root`. One compatCheck call.
export async function computeStatus(root = defaultRoot) {
  const channels = JSON.parse(readFileSync(join(root, "scripts", "channels.json"), "utf8"));
  const rows = coverageRows(root);
  const probes = [];
  const plans = rows.map(({ typeId, keywords }) => {
    const catalogText = readFileSync(join(root, "reference", "catalog", `${typeId}.md`), "utf8");
    const base = probeBody(catalogText, keywords);
    // Coverage keywords first, then their -beta / unsuffixed twins.
    const variants = [...new Set([...keywords, ...keywords.flatMap(variantsOf)])];
    const idx = variants.map((v) => {
      probes.push(makeProbe(base, v));
      return probes.length - 1;
    });
    return { typeId, keywords, variants, idx };
  });
  const results = await compatCheck(probes);

  const types = {};
  for (const { typeId, keywords, variants, idx } of plans) {
    const parsed = variants.filter((_, n) => results[idx[n]].ok);
    if (parsed.length === 0) throw new Error(`${typeId}: no keyword variant parses on ${channels.stable.version}`);
    const onlyBeta = parsed.every((v) => v.endsWith("-beta"));
    const lines = pageHead(root, typeId);
    const flagged = lines ? BETA_PAGE.test(lines.slice(0, 40).join("\n")) : false;
    types[typeId] = { status: onlyBeta || flagged ? "beta" : "stable", keywords: listed(keywords, parsed), since: sinceOf(lines) };
  }
  return { line: "stable", version: channels.stable.version, types };
}

export function statusJson(data) {
  return JSON.stringify(data, null, 2) + "\n";
}

export function statusMd(data) {
  const out = [
    `# Type status on Mermaid ${data.version}`,
    "",
    "Generated by `scripts/status.mjs`; do not edit. A type is beta when only its `-beta` keyword",
    "parses on the stable line or its syntax page calls it experimental or beta.",
    "",
    `| Type | Status on ${data.version} | Keywords | Since |`,
    "|---|---|---|---|",
  ];
  for (const [id, t] of Object.entries(data.types)) {
    out.push(`| \`${id}\` | ${t.status} | ${t.keywords.map((k) => `\`${k}\``).join(", ")} | ${t.since ?? "—"} |`);
  }
  return out.join("\n") + "\n";
}

export const statusSentence = (version, t) =>
  `Status: ${t.status} on Mermaid ${version}${t.since ? `, since v${t.since}` : ""}.`;

// Replaces `Status:` through the end of its sentence (first "." followed by whitespace or EOF).
export function rewriteCatalog(text, sentence) {
  const start = text.indexOf("Status:");
  if (start < 0) throw new Error("catalog file has no Status: sentence");
  const m = /\.(?=\s|$)/.exec(text.slice(start));
  if (!m) throw new Error("Status: sentence has no end");
  return text.slice(0, start) + sentence + text.slice(start + m.index + 1);
}

export function readStatus(root = defaultRoot) {
  return JSON.parse(readFileSync(join(root, "scripts", "status.json"), "utf8"));
}

export function typeStatus(typeId, root = defaultRoot) {
  const t = readStatus(root).types[typeId];
  return t ? { status: t.status, keywords: t.keywords, since: t.since } : null;
}

// Catalog type id of a diagram source, from its header keyword (see headerLine) looked up in the
// keywords of status.json: exact match first, then case-insensitive. null when nothing matches.
export function catalogTypeId(source, root = defaultRoot) {
  const lines = source.split(/\r?\n/);
  const at = headerLine(lines);
  if (at < 0) return null;
  const word = lines[at].trim().split(/\s+/)[0];
  const entries = Object.entries(readStatus(root).types);
  const hit =
    entries.find(([, t]) => t.keywords.includes(word)) ??
    entries.find(([, t]) => t.keywords.some((k) => k.toLowerCase() === word.toLowerCase()));
  return hit ? hit[0] : null;
}
