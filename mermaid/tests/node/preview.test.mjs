import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { get } from "node:http";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const preview = join(here, "..", "..", "scripts", "preview.mjs");
const fx = (name) => join(here, "fixtures", name);
const BAD_GANTT = "gantt\n  title T\n  dateFormat YYYY-MM-DD\n  Task :a1, 2024-13-45, 3d\n";
const OK_FLOW = "flowchart TD\n  A-->B\n";
const tmp = () => mkdtempSync(join(tmpdir(), "preview-test-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const children = new Set();
const cleanups = [];
after(() => {
  for (const c of children) c.kill("SIGKILL");
  for (const d of cleanups) rmSync(d, { recursive: true, force: true });
});

// Starts the server; resolves once the start line is printed. Always tracked for cleanup.
async function start(args) {
  const child = spawn(process.execPath, [preview, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  children.add(child);
  const s = { child, stdout: "", stderr: "", events: [], sse: null };
  child.stdout.on("data", (d) => (s.stdout += d));
  child.stderr.on("data", (d) => (s.stderr += d));
  const exited = new Promise((r) => child.on("exit", (code) => r(code)));
  s.exited = exited;
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no start line; stderr: ${s.stderr}`)), 60000);
    const check = () => {
      if (s.stdout.includes("\n")) (clearTimeout(t), resolve());
    };
    child.stdout.on("data", check);
    exited.then(() => (clearTimeout(t), reject(new Error(`exited early; stderr: ${s.stderr}`))));
    check();
  });
  s.line = s.stdout.split("\n")[0];
  s.url = /http:\/\/127\.0\.0\.1:(\d+)/.exec(s.line)?.[0];
  s.port = Number(/:(\d+)/.exec(s.url)?.[1]);
  return s;
}
const stop = async (s) => {
  s.sse?.destroy();
  s.child.kill("SIGTERM");
  const code = await Promise.race([s.exited, sleep(5000).then(() => "timeout")]);
  if (code === "timeout") s.child.kill("SIGKILL");
  return code;
};
const getText = (url) =>
  new Promise((resolve, reject) => {
    get(url, (res) => {
      let b = "";
      res.on("data", (d) => (b += d));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    }).on("error", reject);
  });
const state = async (s) => JSON.parse((await getText(s.url + "/state")).body);

// Subscribes to /events; waitFor(pred, ms) resolves with the first matching file object (past or future).
function subscribe(s) {
  return new Promise((resolve) => {
    const waiters = [];
    const api = {
      waitFor(pred, ms = 5000) {
        const hit = s.events.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { pred, res };
          waiters.push(w);
          setTimeout(() => {
            const i = waiters.indexOf(w);
            if (i >= 0) (waiters.splice(i, 1), rej(new Error("timeout waiting for event")));
          }, ms);
        });
      },
    };
    get(s.url + "/events", (res) => {
      s.sse = res;
      let buf = "";
      res.on("data", (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (/^event: file$/m.test(block)) {
            const ev = JSON.parse(/^data: (.*)$/m.exec(block)[1]);
            ev.at = performance.now();
            s.events.push(ev);
            for (const w of [...waiters]) if (w.pred(ev)) (waiters.splice(waiters.indexOf(w), 1), w.res(ev));
          } else if (block.startsWith(": ready")) resolve(api);
        }
      });
    });
  });
}

test("prints one line with the url", async () => {
  const dir = tmp();
  cleanups.push(dir);
  writeFileSync(join(dir, "a.mmd"), OK_FLOW);
  const s = await start([dir, "--port", "0"]);
  try {
    assert.match(s.line, /^preview: http:\/\/127\.0\.0\.1:\d+ — watching 1 files$/);
    assert.equal(s.stdout, s.line + "\n");
    const page = await getText(s.url + "/");
    assert.equal(page.status, 200);
    assert.match(page.headers["content-type"], /text\/html/);
    assert.ok(!/https?:\/\/(?!127\.0\.0\.1)/.test(page.body.replace(/http:\/\/www\.w3\.org\/\d+\/svg/g, "")), "page fetches nothing external");
  } finally {
    assert.equal(await stop(s), 0);
  }
});

test("state lists every diagram", async () => {
  const dir = tmp();
  cleanups.push(dir);
  copyFileSync(fx("flow-ok.mmd"), join(dir, "flow.mmd"));
  copyFileSync(fx("edge.md"), join(dir, "edge.md"));
  writeFileSync(join(dir, "notes.md"), "no diagrams here\n");
  const s = await start([dir, "--port", "0"]);
  try {
    assert.match(s.line, /watching 2 files$/);
    const st = await state(s);
    assert.equal(st.files.length, 2);
    const flow = st.files.find((f) => f.path.endsWith("flow.mmd"));
    assert.equal(flow.missing, false);
    assert.equal(flow.diagrams.length, 1);
    const d = flow.diagrams[0];
    assert.equal(d.index, 0);
    assert.equal(d.line, 1);
    assert.equal(d.type, "flowchart");
    assert.equal(d.ok, true);
    assert.equal(d.beta, false);
    assert.ok(d.svg.startsWith("<svg"));
    assert.equal(typeof d.ms, "number");
    assert.equal(d.compat.ok, true);
    const edge = st.files.find((f) => f.path.endsWith("edge.md"));
    assert.deepEqual(edge.diagrams.map((x) => [x.index, x.line, x.type, x.ok]), [
      [0, 4, "flowchart", true],
      [1, 13, "pie", true],
      [2, 22, "empty", false],
    ]);
    assert.equal(edge.diagrams[2].error.message, "empty diagram");
    assert.equal(edge.diagrams[2].svg, undefined);
  } finally {
    await stop(s);
  }
});

test("markdown lines are file lines; beta flag", async () => {
  const dir = tmp();
  cleanups.push(dir);
  writeFileSync(join(dir, "m.md"), `intro\n\n\`\`\`mermaid\n${BAD_GANTT}\`\`\`\n\n\`\`\`mermaid\nradar-beta\n  axis a, b, c\n  curve x{1, 2, 3}\n\`\`\`\n`);
  const s = await start([join(dir, "m.md"), "--port", "0"]);
  try {
    const [g, r] = (await state(s)).files[0].diagrams;
    assert.equal(g.line, 4);
    assert.equal(g.ok, false);
    assert.equal(g.type, "gantt");
    assert.equal(g.error.line, 4 + 3); // diagram line 4 -> file line 7
    assert.equal(g.error.excerpt, "  Task :a1, 2024-13-45, 3d");
    assert.equal(g.svg, undefined);
    assert.equal(r.type, "radar");
    assert.equal(r.beta, true);
  } finally {
    await stop(s);
  }
});

test("write → event within 1 s", async () => {
  const dir = tmp();
  cleanups.push(dir);
  const file = join(dir, "x.mmd");
  writeFileSync(file, OK_FLOW);
  const s = await start([file, "--port", "0"]);
  try {
    const sub = await subscribe(s);
    const t0 = performance.now();
    writeFileSync(file, BAD_GANTT);
    const ev = await sub.waitFor((e) => e.path.endsWith("x.mmd") && e.diagrams[0].ok === false, 1000);
    const ms = Math.round(ev.at - t0);
    console.log(`# measured write->first-event latency: ${ms} ms`);
    assert.ok(ms < 1000);
    assert.equal(ev.diagrams[0].error.line, 4);
    assert.equal(ev.diagrams[0].type, "gantt");
  } finally {
    await stop(s);
  }
});

test("atomic rename save still updates; delete and recreate", async () => {
  const dir = tmp();
  cleanups.push(dir);
  const file = join(dir, "x.mmd");
  writeFileSync(file, OK_FLOW);
  const s = await start([file, "--port", "0"]);
  try {
    const sub = await subscribe(s);
    writeFileSync(join(dir, "x.tmp"), BAD_GANTT);
    renameSync(join(dir, "x.tmp"), file);
    await sub.waitFor((e) => e.diagrams[0]?.ok === false);
    rmSync(file);
    await sub.waitFor((e) => e.missing === true);
    assert.equal((await state(s)).files[0].missing, true);
    s.events.length = 0;
    writeFileSync(file, OK_FLOW);
    const back = await sub.waitFor((e) => e.missing === false);
    assert.equal(back.diagrams[0].ok, true);
  } finally {
    await stop(s);
  }
});

test("directory picks up new .mmd and .md-with-fences only", async () => {
  const dir = tmp();
  cleanups.push(dir);
  writeFileSync(join(dir, "a.mmd"), OK_FLOW);
  const s = await start([dir, "--port", "0"]);
  try {
    const sub = await subscribe(s);
    writeFileSync(join(dir, "plain.md"), "nothing\n");
    writeFileSync(join(dir, "new.mmd"), OK_FLOW);
    writeFileSync(join(dir, "doc.md"), "```mermaid\npie\n  \"a\" : 1\n```\n");
    await sub.waitFor((e) => e.path.endsWith("new.mmd"));
    await sub.waitFor((e) => e.path.endsWith("doc.md"));
    const paths = (await state(s)).files.map((f) => f.path.split("/").pop()).sort();
    assert.deepEqual(paths, ["a.mmd", "doc.md", "new.mmd"]);
  } finally {
    await stop(s);
  }
});

test("a file argument ignores its siblings", async () => {
  const dir = tmp();
  cleanups.push(dir);
  writeFileSync(join(dir, "a.mmd"), OK_FLOW);
  const s = await start([join(dir, "a.mmd"), "--port", "0"]);
  try {
    await sleep(100);
    writeFileSync(join(dir, "b.mmd"), OK_FLOW);
    await sleep(400);
    assert.equal((await state(s)).files.length, 1);
  } finally {
    await stop(s);
  }
});

test("binds 127.0.0.1 only", async () => {
  const dir = tmp();
  cleanups.push(dir);
  writeFileSync(join(dir, "a.mmd"), OK_FLOW);
  const s = await start([dir, "--port", "0"]);
  try {
    const lsof = spawnSync("lsof", ["-nP", "-a", "-p", String(s.child.pid), "-iTCP", "-sTCP:LISTEN"], { encoding: "utf8" });
    if (lsof.status === 0) {
      assert.match(lsof.stdout, /127\.0\.0\.1:\d+ \(LISTEN\)/);
      assert.ok(!/\*:\d+|\[::\]/.test(lsof.stdout), lsof.stdout);
    }
    assert.match(s.url, /^http:\/\/127\.0\.0\.1:/);
  } finally {
    await stop(s);
  }
});

const probe = (port) =>
  new Promise((resolve) => {
    const srv = createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, "127.0.0.1", () => srv.close(() => resolve(true)));
  });

test("busy port falls back to the next free one", async () => {
  const dir = tmp();
  cleanups.push(dir);
  writeFileSync(join(dir, "a.mmd"), OK_FLOW);
  const blocker = createServer();
  const held = await new Promise((resolve) => {
    blocker.once("error", () => resolve(false)); // 4870 already taken by something else: still busy
    blocker.listen(4870, "127.0.0.1", () => resolve(true));
  });
  let s;
  try {
    let expected = 4871;
    while (!(await probe(expected))) expected++;
    s = await start([dir]);
    assert.equal(s.port, expected, `4870 ${held ? "held by test" : "held by environment"}`);
  } finally {
    if (s) await stop(s);
    if (held) blocker.close();
  }
});

test("no output after the start line", async () => {
  const dir = tmp();
  cleanups.push(dir);
  const file = join(dir, "x.mmd");
  writeFileSync(file, OK_FLOW);
  const s = await start([dir, "--port", "0"]);
  try {
    const sub = await subscribe(s);
    writeFileSync(file, BAD_GANTT);
    await sub.waitFor((e) => e.diagrams[0]?.ok === false);
    writeFileSync(file, "");
    await sub.waitFor((e) => e.diagrams[0]?.type === "empty");
    rmSync(file);
    await sub.waitFor((e) => e.missing === true);
    await sleep(200);
    assert.equal(s.stdout, s.line + "\n");
    assert.equal(s.stderr, "");
  } finally {
    await stop(s);
  }
});

test("bad input exits 2 with one stderr line", () => {
  for (const args of [[], ["/definitely/not/here.mmd"], ["--port", "nope", fx("flow-ok.mmd")]]) {
    const r = spawnSync(process.execPath, [preview, ...args], { encoding: "utf8", timeout: 60000 });
    assert.equal(r.status, 2, args.join(" "));
    assert.equal(r.stdout, "");
    assert.equal(r.stderr.trim().split("\n").length, 1);
  }
});

test("SIGINT exits 0", async () => {
  const dir = tmp();
  cleanups.push(dir);
  writeFileSync(join(dir, "a.mmd"), OK_FLOW);
  const s = await start([dir, "--port", "0"]);
  await subscribe(s);
  s.child.kill("SIGINT");
  assert.equal(await Promise.race([s.exited, sleep(5000).then(() => "timeout")]), 0);
});

test("a change sends compat:null first, then the full object", async () => {
  const dir = tmp();
  cleanups.push(dir);
  const file = join(dir, "x.mmd");
  writeFileSync(file, OK_FLOW);
  const s = await start([file, "--port", "0"]);
  try {
    const sub = await subscribe(s);
    writeFileSync(file, "pie\n  \"a\" : 1\n");
    const first = await sub.waitFor((e) => e.diagrams[0]?.type === "pie");
    assert.equal(first.diagrams[0].compat, null);
    assert.ok(first.diagrams[0].svg.startsWith("<svg"));
    const full = await sub.waitFor((e) => e.diagrams[0]?.type === "pie" && e.diagrams[0].compat !== null);
    assert.equal(full.diagrams[0].compat.ok, true);
    assert.ok(s.events.indexOf(first) < s.events.indexOf(full));
    assert.equal((await state(s)).files[0].diagrams[0].compat.ok, true);
  } finally {
    await stop(s);
  }
});

test("a malformed request target gets 400 and the server survives", async () => {
  const dir = tmp();
  cleanups.push(dir);
  writeFileSync(join(dir, "a.mmd"), OK_FLOW);
  const s = await start([dir, "--port", "0"]);
  try {
    const reply = await new Promise((resolve, reject) => {
      const sock = connect(s.port, "127.0.0.1", () => sock.write(`GET //[ HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nConnection: close\r\n\r\n`));
      let b = "";
      sock.on("data", (d) => (b += d));
      sock.on("close", () => resolve(b));
      sock.on("error", reject);
    });
    assert.match(reply, /^HTTP\/1\.1 400/);
    assert.equal((await state(s)).files.length, 1);
    assert.equal(s.stderr, "");
  } finally {
    await stop(s);
  }
});

test("page themes the SVG variables for dark mode and resyncs on open", async () => {
  const dir = tmp();
  cleanups.push(dir);
  writeFileSync(join(dir, "a.mmd"), OK_FLOW);
  const s = await start([dir, "--port", "0"]);
  try {
    const { body } = await getText(s.url + "/");
    const dark = /@media\(prefers-color-scheme:dark\)\{\.svg\{([^}]*)\}/.exec(body);
    assert.ok(dark, "dark block that targets the svg container");
    for (const v of ["mainBkg", "primaryBorderColor", "primaryTextColor", "textColor", "lineColor"]) assert.ok(dark[1].includes(`--mermaid-${v}:`), v);
    // the variables the rendered SVG actually reads
    const { svg } = (await state(s)).files[0].diagrams[0];
    for (const v of ["mainBkg", "primaryBorderColor", "lineColor"]) assert.ok(svg.includes(`--mermaid-${v}`), v);
    assert.match(body, /es\.onopen=\(\)=>\{[^}]*resync\(\)/);
  } finally {
    await stop(s);
  }
});

test("dark block recolours the per-slot pastel palette that light text would sit on", async () => {
  const dir = tmp();
  cleanups.push(dir);
  writeFileSync(join(dir, "seq.mmd"), "sequenceDiagram\n  participant Alice\n  Alice->>Alice: hi\n");
  writeFileSync(join(dir, "mm.mmd"), "mindmap\n  root((r))\n    a\n");
  writeFileSync(join(dir, "g.mmd"), "gantt\n  dateFormat YYYY-MM-DD\n  A :done, a1, 2024-01-01, 2d\n");
  const s = await start([dir, "--port", "0"]);
  try {
    const { body } = await getText(s.url + "/");
    const dark = body.slice(body.indexOf("@media(prefers-color-scheme:dark){.svg{"));
    const svgOf = async (name) => (await state(s)).files.find((f) => f.path.endsWith(name)).diagrams[0].svg;
    // literal actor fill: must be overridden by a dark selector, with a dark box colour
    const actorFill = /<rect class="actor" fill="(#[0-9a-f]{6})"/.exec(await svgOf("seq.mmd"))?.[1];
    assert.ok(actorFill, "actor rect has a literal palette fill");
    assert.ok(dark.includes(`[fill="${actorFill}"]`), `dark block overrides fill ${actorFill}`);
    assert.match(dark, /\{fill:var\(--mermaid-mainBkg\)\}/);
    // variable-driven slots: every pastel variable the SVGs read is set in the dark block
    const mm = await svgOf("mm.mmd");
    assert.match(mm, /--mermaid-mindmapSectionFill1,#/);
    assert.ok(dark.includes("--mermaid-mindmapSectionFill1:"));
    assert.ok(dark.includes("--mermaid-timelineSlotFill0:") && dark.includes("--mermaid-kanbanColumn2:"));
    assert.ok(dark.includes("--mermaid-quadrant1Fill:") && dark.includes("--mermaid-taskBkgColor:"));
    assert.match(await svgOf("g.mmd"), /--mermaid-doneTaskBkgColor,/);
    assert.ok(dark.includes("--mermaid-doneTaskBkgColor:"));
  } finally {
    await stop(s);
  }
});

test("CSP allows the page script by hash only: no 'unsafe-inline' in script-src", async () => {
  const dir = tmp();
  cleanups.push(dir);
  writeFileSync(join(dir, "a.mmd"), OK_FLOW);
  const s = await start([dir, "--port", "0"]);
  try {
    const page = await getText(s.url + "/");
    const csp = page.headers["content-security-policy"];
    const directives = Object.fromEntries(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
    assert.deepEqual(directives["default-src"], ["'none'"]);
    const scriptSrc = directives["script-src"];
    assert.ok(scriptSrc, csp);
    assert.ok(!scriptSrc.includes("'unsafe-inline'"), csp);
    assert.ok(!scriptSrc.includes("'unsafe-eval'") && !scriptSrc.includes("'unsafe-hashes'"), csp);
    // exactly one inline script, and the policy's hash is that script's
    const scripts = [...page.body.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.equal(scripts.length, 1);
    assert.equal((page.body.match(/<script/g) || []).length, 1);
    assert.deepEqual(scriptSrc, [`'sha256-${createHash("sha256").update(scripts[0]).digest("base64")}'`]);
    for (const d of ["base-uri", "form-action", "frame-ancestors"]) assert.deepEqual(directives[d], ["'none'"], d);
  } finally {
    await stop(s);
  }
});

test("a broken symlink in a watched directory is skipped", async () => {
  const dir = tmp();
  cleanups.push(dir);
  writeFileSync(join(dir, "a.mmd"), OK_FLOW);
  symlinkSync(join(dir, "gone.mmd"), join(dir, "dangling.mmd"));
  const s = await start([dir, "--port", "0"]);
  try {
    assert.match(s.line, /watching 1 files$/);
  } finally {
    assert.equal(await stop(s), 0);
  }
});
