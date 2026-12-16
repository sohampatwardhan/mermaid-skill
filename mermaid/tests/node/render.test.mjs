import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureDeps, importFrom } from "../../scripts/lib/deps.mjs";
import { init, renderDiagram, toPng, extractFences, compatCheck, hasTextView, describeError } from "../../scripts/lib/render.mjs";

const fx = (name) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", name), "utf8");

async function pixels(png) {
  const { beta } = await ensureDeps();
  const { Resvg } = await importFrom(beta, "@resvg/resvg-js");
  const b64 = Buffer.from(png).toString("base64");
  // Wrap the PNG in an SVG <image> so resvg decodes it back to RGBA pixels.
  const w = png.readUInt32BE(16);
  const h = png.readUInt32BE(20);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}"><image width="${w}" height="${h}" xlink:href="data:image/png;base64,${b64}"/></svg>`;
  const r = new Resvg(svg).render();
  return { data: r.pixels, width: r.width, height: r.height };
}

test("gantt bad date fails at 4:8", async () => {
  const r = await renderDiagram(fx("gantt-bad-date.mmd"), { svgFlavor: "literal" });
  assert.equal(r.ok, false);
  assert.equal(r.type, "gantt");
  assert.equal(r.error.line, 4);
  assert.equal(r.error.column, 8);
  assert.match(r.error.message, /Invalid date:2024-13-45/);
  assert.equal(r.error.excerpt, "  Task :a1, 2024-13-45, 3d");
});

test("sequence deactivate fails at its real line", async () => {
  const r = await renderDiagram(fx("seq-deactivate.mmd"), { svgFlavor: "literal" });
  assert.equal(r.ok, false);
  assert.equal(r.error.line, 3);
});

test("architecture missing group fails at 3:31", async () => {
  const r = await renderDiagram(fx("arch-missing-group.mmd"), { svgFlavor: "literal" });
  assert.equal(r.ok, false);
  assert.equal(r.error.line, 3);
  assert.equal(r.error.column, 31);
});

test("unknown diagram type reports the first word as type", async () => {
  const r = await renderDiagram("notadiagram\n x", { svgFlavor: "literal" });
  assert.equal(r.ok, false);
  assert.equal(r.type, "notadiagram");
  assert.ok(r.error.message.length > 0);
});

test("flowchart renders with literal colours", async () => {
  const r = await renderDiagram(fx("flow-ok.mmd"), { svgFlavor: "literal" });
  assert.equal(r.ok, true);
  assert.equal(r.type, "flowchart-v2");
  assert.ok(typeof r.ms === "number");
  assert.ok(r.svg.startsWith("<svg"));
  assert.ok(!r.svg.includes("var(--"));
});

test("themable svg keeps css variables", async () => {
  const r = await renderDiagram(fx("flow-ok.mmd"), { svgFlavor: "themable" });
  assert.equal(r.ok, true);
  assert.ok(r.svg.includes("var(--"));
});

test("ascii view for flowchart, null for pie", async () => {
  const f = await renderDiagram(fx("flow-ok.mmd"), { svgFlavor: "literal", ascii: true });
  assert.equal(typeof f.ascii, "string");
  assert.ok(f.ascii.includes("Start"));
  const p = await renderDiagram('pie\n  "a" : 1\n  "b" : 2', { svgFlavor: "literal", ascii: true });
  assert.equal(p.ok, true);
  assert.equal(p.ascii, null);
  const n = await renderDiagram(fx("flow-ok.mmd"), { svgFlavor: "literal" });
  assert.equal(n.ascii, undefined);
});

test("hasTextView follows the diagram packages", async () => {
  await init();
  assert.equal(hasTextView("flowchart-v2"), true);
  assert.equal(hasTextView("sequence"), true);
  assert.equal(hasTextView("pie"), false);
  assert.equal(hasTextView("gantt"), false);
  assert.equal(hasTextView("nonsense"), false);
});

test("toPng is not all one colour", async () => {
  const r = await renderDiagram(fx("flow-ok.mmd"), { svgFlavor: "literal" });
  const png = await toPng(r.svg);
  assert.deepEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47]);
  assert.equal(png.readUInt32BE(16), 900);
  const { data } = await pixels(png);
  const colours = new Set();
  let coloured = false;
  for (let i = 0; i < data.length; i += 4) {
    const [R, G, B] = [data[i], data[i + 1], data[i + 2]];
    colours.add(`${R},${G},${B}`);
    const black = R < 8 && G < 8 && B < 8;
    const white = R > 247 && G > 247 && B > 247;
    if (!black && !white) coloured = true;
  }
  assert.ok(colours.size > 3, `only ${colours.size} distinct colours`);
  assert.ok(coloured);
});

test("toPng honours width", async () => {
  const r = await renderDiagram(fx("flow-ok.mmd"), { svgFlavor: "literal" });
  const png = await toPng(r.svg, { width: 400 });
  assert.equal(png.readUInt32BE(16), 400);
});

test("labels draw without the SVG's fonts", async () => {
  const r = await renderDiagram(fx("labels-only.mmd"), { svgFlavor: "literal" });
  assert.equal(r.ok, true);
  const png = await toPng(r.svg);
  const { data } = await pixels(png);
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) {
    const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    if (luma < 100) dark++;
  }
  assert.ok(dark > 50, `only ${dark} dark pixels`);
});

test("extractFences finds only mermaid fences (backtick, tilde, empty) with file lines", () => {
  const f = extractFences(fx("edge.md"));
  assert.equal(f.length, 3);
  assert.deepEqual(f.map((x) => x.startLine), [4, 13, 22]);
  assert.equal(f[0].source, "flowchart TD\n  A-->B");
  assert.equal(f[1].source, 'pie\n  "a" : 1');
  assert.equal(f[2].source, "");
});

test("extractFences does not leak across nested or non-mermaid fences", () => {
  const md = "~~~mermaid\nflowchart TD\n```bash\nA-->B\n~~~\n\n```bash\n~~~mermaid\npie\n```\n\n```mermaid title\npie\n```\n";
  const f = extractFences(md);
  assert.equal(f.length, 2);
  assert.equal(f[0].source, "flowchart TD\n```bash\nA-->B");
  assert.equal(f[0].startLine, 2);
  assert.equal(f[1].source, "pie");
  assert.equal(f[1].startLine, 13);
});

test("extractFences treats CRLF like LF", () => {
  const lf = extractFences(fx("edge.md"));
  const crlf = extractFences(fx("crlf.md"));
  assert.deepEqual(crlf.map((x) => x.startLine), lf.map((x) => x.startLine));
  assert.deepEqual(crlf.map((x) => x.source), lf.map((x) => x.source));
});

test("compatCheck maps parse results from the stable line", async () => {
  const out = await compatCheck(["flowchart TD\n A-->B", "pie\n Dogs : 3"]);
  assert.equal(out.length, 2);
  assert.equal(out[0].ok, true);
  assert.equal(out[1].ok, false);
  assert.equal(out[1].line, 2);
  assert.ok(out[1].message.length > 0);
  assert.deepEqual(await compatCheck([]), []);
});

test("extractFences finds fences indented inside list items and de-indents their body", () => {
  const md = "- item\n\n  ```mermaid\n  flowchart TD\n    A-->B\n  ```\n\n1. step\n\n    ~~~mermaid\n    pie\n      \"a\" : 1\n    ~~~\n";
  const f = extractFences(md);
  assert.deepEqual(f.map((x) => x.startLine), [4, 11]);
  assert.equal(f[0].source, "flowchart TD\n  A-->B");
  assert.equal(f[1].source, 'pie\n  "a" : 1');
});

test("describeError gives no line, column or excerpt when the error has no real position", () => {
  assert.deepEqual(describeError(new Error("boom"), "pie\n x"), { line: null, column: null, message: "boom", excerpt: null });
  // a position past the end of the source is not a real one either
  assert.equal(describeError(new Error("Error at line 9, column 2: bad"), "pie").line, null);
  assert.deepEqual(describeError(new Error("Error at line 2, column 3: bad"), "pie\n x y"), { line: 2, column: 3, message: "bad", excerpt: " x y" });
});

test("extractFences: an indented code block outside a list is code, not a fence", () => {
  // an unclosed fence shown inside an indented code block must not swallow the real diagram
  const hide = "Example:\n\n    ```js\n    foo()\n\nText.\n\n```mermaid\npie\n  \"a\" : 1\n```\n";
  assert.deepEqual(extractFences(hide).map((f) => [f.startLine, f.source]), [[9, 'pie\n  "a" : 1']]);
  // fence syntax shown as an indented code block is not checked as a diagram
  const show = "Write it like this:\n\n    ```mermaid\n    flowchart TD\n      A-->\n    ```\n";
  assert.deepEqual(extractFences(show), []);
  // a body line indented 4+ spaces past the opener does not close the fence
  const deep = "```mermaid\nflowchart TD\n        ```\n  A-->B\n```\n";
  assert.equal(extractFences(deep)[0].source, "flowchart TD\n        ```\n  A-->B");
});
