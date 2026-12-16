#!/usr/bin/env node
// preview: live view of .mmd / .md diagrams for a human. Watches files, re-renders with Mermaid v13
// (themable SVG) and pushes each changed file to the page over SSE. Binds 127.0.0.1 only.
//
//   node preview.mjs <file|dir>... [--port N]
//
// stdout carries one start line and nothing else. Exit codes: 0 clean stop, 2 bad input, 3 dependencies.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, watch } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { DepsError } from "./lib/deps.mjs";
import { compatCheck, extractFences, init, renderDiagram } from "./lib/render.mjs";
import { shiftLineRefs } from "./lib/see-format.mjs";
import { catalogTypeId, typeStatus } from "./lib/status.mjs";

const USAGE = "usage: preview.mjs <file|dir>... [--port N]";
const die = (message, code = 2) => {
  process.stderr.write(message + "\n");
  process.exit(code);
};

let args;
try {
  args = parseArgs({ allowPositionals: true, options: { port: { type: "string" } } });
} catch (e) {
  die(`${e.message.split("\n")[0]} (${USAGE})`);
}
if (args.positionals.length === 0) die(USAGE);
const portArg = args.values.port === undefined ? null : Number(args.values.port);
if (portArg !== null && !(Number.isInteger(portArg) && portArg >= 0 && portArg < 65536)) die(`bad --port ${args.values.port}`);

const isMmd = (p) => extname(p).toLowerCase() === ".mmd";
const isMd = (p) => /\.(md|markdown)$/i.test(p);
const hasFences = (p) => {
  try {
    return extractFences(readFileSync(p, "utf8")).length > 0;
  } catch {
    return false;
  }
};

// Roots: a file argument watches only itself; a directory also picks up new files.
const fileRoots = new Set();
const dirRoots = new Set();
for (const a of args.positionals) {
  const p = resolve(a);
  let st;
  try {
    st = statSync(p);
  } catch {
    die(`cannot read ${a}: no such file or directory`);
  }
  (st.isDirectory() ? dirRoots : fileRoots).add(p);
}

const files = new Map(); // path -> { path, missing, diagrams }
const clients = new Set();
const gen = new Map(); // path -> latest refresh generation, so a slow render never overwrites a newer one

// Phase one renders with v13 (diagrams carry compat: null); finish() adds the v12 parse check.
async function build(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "EISDIR") return { file: { path, missing: true, diagrams: [] }, finish: null };
    throw e;
  }
  const md = isMd(path);
  const items = md ? extractFences(text) : [{ source: text, startLine: 1 }];
  const offset = (item) => (md ? item.startLine - 1 : 0);
  const rendered = [];
  for (const item of items) {
    const blank = item.source.trim() === "";
    const r = blank
      ? { ok: false, type: "empty", ms: 0, error: { line: 1, column: null, message: "empty diagram", excerpt: null } }
      : await renderDiagram(item.source, { svgFlavor: "themable" });
    rendered.push({ ...item, blank, r, typeId: catalogTypeId(item.source) });
  }
  const diagrams = rendered.map((it, index) => {
    const off = offset(it);
    const d = {
      index,
      line: it.startLine,
      type: it.typeId ?? (it.r.type || "unknown"),
      ok: it.r.ok,
      ms: it.r.ms,
      compat: null,
      beta: typeStatus(it.typeId)?.status === "beta",
    };
    if (it.r.ok) d.svg = it.r.svg;
    else {
      const { line, column, message, excerpt } = it.r.error;
      d.error = { line: line === null ? null : line + off, column, message: shiftLineRefs(message, off), excerpt };
    }
    return d;
  });
  const file = { path, missing: false, diagrams };
  const finish = async () => {
    const checked = rendered.filter((i) => !i.blank);
    const results = await compatCheck(checked.map((i) => i.source)).catch((e) =>
      checked.map(() => ({ ok: null, line: null, message: `v12 check unavailable: ${String(e.message).split("\n")[0]}` })),
    );
    return {
      ...file,
      diagrams: diagrams.map((d, n) => {
        const c = rendered[n].blank ? null : results[checked.indexOf(rendered[n])];
        const off = offset(rendered[n]);
        return { ...d, compat: c && { ok: c.ok, line: c.line === null ? null : c.line + off, message: c.message && shiftLineRefs(c.message, off) } };
      }),
    };
  };
  return { file, finish };
}

async function refresh(path, { emit = true } = {}) {
  const g = (gen.get(path) ?? 0) + 1;
  gen.set(path, g);
  const publish = (file) => {
    files.set(path, file);
    if (emit) for (const res of clients) res.write(`event: file\ndata: ${JSON.stringify(file)}\n\n`);
  };
  try {
    const { file, finish } = await build(path);
    if (gen.get(path) !== g) return;
    if (!finish) return publish(file);
    if (emit) publish(file);
    const full = await finish();
    if (gen.get(path) === g) publish(full);
  } catch (e) {
    process.stderr.write(`preview: ${path}: ${String(e.message).split("\n")[0]}\n`);
  }
}

// Tracked files from the roots, scanned once at start.
for (const p of fileRoots) files.set(p, null);
for (const d of dirRoots) {
  for (const name of readdirSync(d).sort()) {
    const p = join(d, name);
    if (!(isMmd(p) || (isMd(p) && hasFences(p)))) continue;
    try {
      if (statSync(p).isFile()) files.set(p, null);
    } catch {
      /* broken symlink or vanished file: skip it */
    }
  }
}

let port;
const timers = new Map();
const watchers = [];
const onChange = (path) => {
  clearTimeout(timers.get(path));
  timers.set(path, setTimeout(() => (timers.delete(path), refresh(path)), 50));
};
function watchDir(dir, accept) {
  try {
    const w = watch(dir, (_event, name) => {
      if (!name) return;
      const p = join(dir, String(name));
      if (!accept(p)) return;
      if (!files.has(p)) {
        if (isMd(p) && !hasFences(p)) return;
        if (!isMmd(p) && !isMd(p)) return;
        files.set(p, null);
      }
      onChange(p);
    });
    w.on("error", (e) => process.stderr.write(`preview: watch ${dir}: ${e.message}\n`));
    watchers.push(w);
  } catch (e) {
    process.stderr.write(`preview: watch ${dir}: ${e.message}\n`);
  }
}

// The themable SVG reads `--mermaid-<name>` variables with light defaults. v13 paints per-slot pastel
// fills (Tailwind-50 palette) either through variables (mindmap, timeline, kanban, ...) or as literal
// fill attributes (actors, classes, entities, ...). In dark mode both are pointed at the dark box
// colour, since the text inside is light. User styles (classDef, style, inline) are left alone.
const PALETTE_50 = "#fdf4ff #f0fdfa #fff7ed #ecfeff #f0fdf4 #f5f3ff #fef2f2 #fefce8 #eef2ff #f7fee7 #f0f9ff #fff1f2".split(" ");
const BOX = "#2b2f3d";
const SLOT_VARS = { mindmapSectionFill: [1, 12], timelineSlotFill: [0, 11], kanbanColumn: [1, 12], treemapSectionFill: [0, 11], gitBranchLabelBkg: [0, 7], fillType: [0, 7] };
const DARK_VARS = [
  `--mermaid-mainBkg:${BOX}`,
  "--mermaid-primaryBorderColor:#8e94f2",
  "--mermaid-primaryTextColor:#e6e8eb",
  "--mermaid-textColor:#e6e8eb",
  "--mermaid-lineColor:#c3c8d2",
  "--mermaid-background:#14161a",
  "--mermaid-dropShadow:none",
  "--mermaid-taskBkgColor:#3b4070",
  "--mermaid-activeTaskBkgColor:#4a5190",
  "--mermaid-doneTaskBkgColor:#4b5060",
  ...["#2b2f3d", "#303549", "#353b52", "#3a415b"].map((c, i) => `--mermaid-quadrant${i + 1}Fill:${c}`),
  ...["emReadModelFill", "emCommandFill", "emEventFill", "packetBlockFillColor", "usecaseActorBkg", "usecaseBkg"].map((n) => `--mermaid-${n}:${BOX}`),
  ...Object.entries(SLOT_VARS).flatMap(([n, [a, b]]) => Array.from({ length: b - a + 1 }, (_, i) => `--mermaid-${n}${a + i}:${BOX}`)),
].join(";");

// The page's only script. It is allowed by its hash, so the CSP carries no 'unsafe-inline' for scripts:
// event-handler attributes or <script> elements inside a rendered SVG never run.
const SCRIPT = `
const root=document.getElementById("root"),hdr=document.getElementById("hdr");
const good=new Map(),secs=new Map();
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!==undefined)e.textContent=x;return e};
function card(path,d){
  const k=path+"#"+d.index;if(d.ok)good.set(k,d.svg);
  const c=el("div","card"),m=el("div","meta");
  m.append(el("span","",d.type),el("span","",d.ms+" ms"));
  if(d.compat){const v12=d.compat,v=el("span","",v12.ok===null?"v12 unchecked":v12.ok?"v12 ok":"v12 "+(v12.line===null?"":"line "+v12.line+": ")+v12.message);
    if(v12.ok===null)v.title=v12.message;m.append(v);}
  else if(d.type!=="empty")m.append(el("span","","v12 \\u2026"));
  if(d.beta)m.append(el("span","beta","beta type"));
  m.append(el("span","","line "+d.line));
  c.append(m);
  if(!d.ok){const e=d.error;
    c.append(el("div","err","\\u2717 "+(e.line===null?"":"line "+e.line+(e.column?":"+e.column:"")+" ")+e.message+(e.excerpt?"\\n"+e.excerpt:"")));}
  if(good.has(k)){const s=el("div","svg"+(d.ok?"":" stale"));s.innerHTML=good.get(k);c.append(s);}
  return c;
}
function show(f){
  let s=secs.get(f.path);
  if(!s){s=el("section");secs.set(f.path,s);root.querySelector(".empty")?.remove();root.append(s);}
  const h=el("h2","",f.path);if(f.missing)h.append(el("span","gone","missing"));
  s.replaceChildren(h,...f.diagrams.map(d=>card(f.path,d)));
}
function resync(){fetch("/state").then(r=>r.json()).then(st=>{root.replaceChildren();secs.clear();st.files.forEach(show);
  if(!st.files.length)root.append(el("p","empty","no diagrams yet"));});}
const es=new EventSource("/events");
es.onopen=()=>{hdr.textContent="\\u25cf live";hdr.className="live";resync()};
es.onerror=()=>{hdr.textContent="\\u25cb reconnecting";hdr.className="live down"};
es.addEventListener("file",e=>show(JSON.parse(e.data)));
`;
const SCRIPT_HASH = `'sha256-${createHash("sha256").update(SCRIPT).digest("base64")}'`;
const CSP = [
  "default-src 'none'",
  `script-src ${SCRIPT_HASH}`,
  // Mermaid's SVG carries its own <style> element and style attributes.
  "style-src 'unsafe-inline'",
  "connect-src 'self'",
  "img-src data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>mermaid preview</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1c2024;--mut:#6b7280;--card:#f6f7f9;--line:#d9dde3;--bad:#c0392b;--ok:#1a7f4b;--tag:#b45309}
@media(prefers-color-scheme:dark){:root{--bg:#14161a;--fg:#e6e8eb;--mut:#9aa3ae;--card:#1c1f25;--line:#2f343c;--bad:#ff7b6b;--ok:#4cc38a;--tag:#f0a35e}}
body{margin:0;padding:1rem 1.5rem 3rem;background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,sans-serif}
h2{font:600 15px ui-monospace,monospace;margin:2rem 0 .5rem;display:flex;gap:.75rem;align-items:baseline}
.live{font:12px system-ui;color:var(--ok)}.live.down{color:var(--mut)}.gone{color:var(--bad);font:12px system-ui}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:.75rem 1rem;margin:.75rem 0}
.meta{font:12px ui-monospace,monospace;color:var(--mut);display:flex;gap:.5rem;flex-wrap:wrap}.beta{color:var(--tag)}
.svg{overflow:auto;margin-top:.5rem}.svg svg{max-width:100%;height:auto}.stale svg{opacity:.35}
.err{color:var(--bad);font:13px ui-monospace,monospace;white-space:pre-wrap;margin-top:.5rem}
.empty{color:var(--mut);margin-top:2rem}
@media(prefers-color-scheme:dark){.svg{${DARK_VARS}}
.svg :is(${PALETTE_50.map((h) => `[fill="${h}"]`).join(",")}){fill:var(--mermaid-mainBkg)}}
</style>
<body><div id="hdr" class="live down">○ reconnecting</div><div id="root"><p class="empty">loading…</p></div>
<script>${SCRIPT}</script></html>`;

const server = createServer((req, res) => {
  const host = req.headers.host ?? "";
  if (!new RegExp(`^(127\\.0\\.0\\.1|localhost)(:${port})?$`).test(host)) return void res.writeHead(403).end();
  let url;
  try {
    url = new URL(req.url, "http://x").pathname;
  } catch {
    return void res.writeHead(400).end();
  }
  const base = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (url === "/") {
    res.writeHead(200, {
      ...base,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": CSP,
    });
    res.end(PAGE);
  } else if (url === "/state") {
    res.writeHead(200, { ...base, "content-type": "application/json" });
    res.end(JSON.stringify({ files: [...files.values()].filter(Boolean) }));
  } else if (url === "/events") {
    res.writeHead(200, { ...base, "content-type": "text/event-stream", connection: "keep-alive" });
    res.write(": ready\n\n");
    clients.add(res);
    req.on("close", () => clients.delete(res));
  } else res.writeHead(404).end();
});
server.on("clientError", (_e, socket) => socket.destroy());

function listen(p, triesLeft) {
  return new Promise((ok, fail) => {
    server.once("error", (e) => {
      if (e.code === "EADDRINUSE" && portArg === null && triesLeft > 0) listen(p + 1, triesLeft - 1).then(ok, fail);
      else fail(e);
    });
    server.listen(p, "127.0.0.1", () => ok(server.address().port));
  });
}

const shutdown = () => {
  clearInterval(ping);
  for (const t of timers.values()) clearTimeout(t);
  for (const w of watchers) w.close();
  for (const res of clients) res.end();
  server.close(() => process.exit(0));
  server.closeAllConnections();
  setTimeout(() => process.exit(0), 1000).unref();
};
const ping = setInterval(() => {
  for (const res of clients) res.write(": ping\n\n");
}, 15000);
ping.unref();

try {
  await init();
  await Promise.all([...files.keys()].map((p) => refresh(p, { emit: false })));
  port = await listen(portArg ?? 4870, 50);
} catch (e) {
  if (e instanceof DepsError) die(String(e.message).replace(/\s*\n\s*/g, " "), 3);
  die(String(e?.message ?? e).split("\n")[0], e.code === "EADDRINUSE" ? 2 : 1);
}
for (const d of dirRoots) watchDir(d, (p) => isMmd(p) || isMd(p));
for (const d of new Set([...fileRoots].map(dirname))) if (!dirRoots.has(d)) watchDir(d, (p) => fileRoots.has(p));
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.stdout.write(`preview: http://127.0.0.1:${port} — watching ${files.size} files\n`);
