# See Command and Live Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace `check.sh` with a local `see` command that renders each diagram with Mermaid v13 and parses it with stable Mermaid v12.4.1. Both must pass. `see` gives the agent a PNG or text view. A localhost `preview` server hot-reloads diagrams for the user.

**Architecture:** One shared Node module (`scripts/lib/render.mjs`) is the only code that calls Mermaid. `see.mjs` (agent command) and `preview.mjs` (localhost SSE server) both use it. Two pinned dependency sets (beta line = v13 renderer + resvg; stable line = v12 parser + jsdom + zenuml) are installed once from committed lockfiles into a per-lockfile cache. A generator writes per-type stable/beta status for the stable line.

**Tech Stack:** Node ≥ 22 (ESM, `node:test`, built-in `http`/`fs`), `mermaid@13.0.0-beta.6`, `@resvg/resvg-js@2.6.2`, `mermaid@12.4.1` + `jsdom@29.1.1` + `@mermaid-js/mermaid-zenuml@1.0.1`. The existing Python 3.11 + pytest suite stays for the IR builders.

**Spec:** `docs/superpowers/specs/2026-12-15-see-and-live-preview-design.md`

## Global Constraints

- Node ≥ 22. `see` and `preview` need no Python.
- Exact pins only. Beta line: `mermaid` `13.0.0-beta.6`, `@resvg/resvg-js` `2.6.2`. Stable line: `mermaid` `12.4.1`, `jsdom` `29.1.1`, `@mermaid-js/mermaid-zenuml` `1.0.1`. The lockfiles are committed.
- No network after the first install. No paid or hosted service (Mermaid AI, Mermaid Chart MCP).
- A diagram passes only if it **renders with v13 and parses with v12.4.1**. Exit 1 if either fails.
- Skill content documents **v12 syntax only**. v13-only features are deferred to issue #6.
- PNGs are rendered from literal-colour SVG (`config: { output: { cssVariables: false } }`), by resvg, on a white background, 900 px wide by default.
- Cache root: `${XDG_CACHE_HOME:-~/.cache}/mermaid-skill/`. Dependencies go in `deps/<first 12 hex of sha256(lockfiles)>/`, PNGs in `see/`. `MERMAID_SKILL_DEPS` overrides the deps dir; it holds `beta/node_modules` and `stable/node_modules`.
- `see` exit codes: 0 all pass, 1 any failure, 2 bad input, 3 no usable renderer.
- `preview` binds `127.0.0.1` only. The default port is 4870, it tries the next ports when one is taken, and `--port 0` picks a random port.
- `SKILL.md` ≤ 1,200 tokens (about 4,800 characters). Skill version becomes `"3.0.0"`.
- Output is quiet: one line per passing diagram; never SVG or npm logs on stdout.

## Review Focus

1. **Markdown edge cases:** a file with no mermaid fences, an empty fence, CRLF line endings, `~~~mermaid` fences. Expected: no fences gives exit 2 with `no mermaid diagrams in <file>`. An empty fence is a FAIL at its line. CRLF files report the same line numbers as LF. `~~~` fences are checked too. Test lives in Task 2.
2. **Two first-run installs at once** (the agent's `see` while `preview` starts). Expected: one process installs, the other waits on the lock and then uses the cache. The cache is never half-written. Test lives in Task 1.
3. **First run offline, or with no npm.** Expected: exit 3 with one line naming the install log path, and no stack trace. Test lives in Task 1.
4. **Editors that save by rename** (vim, JetBrains "safe write") while `preview` watches. Expected: the page keeps updating after the save, and a deleted file shows `file missing` until it returns. Test lives in Task 6.
5. **A machine without the SVG's fonts** (Linux CI, containers). Expected: PNG labels still draw with a fallback font, not blank boxes. Test lives in Task 2 (dark pixels inside a label-only diagram).

---

## File structure

```
mermaid/
  scripts/
    channels.json                  release lines: role, npm tag, version, deps dir
    deps/beta/package.json         exact pins, beta line
    deps/beta/package-lock.json
    deps/stable/package.json       exact pins, stable line
    deps/stable/package-lock.json
    lib/deps.mjs                   locate or install the pinned deps (cache, lock, log)
    lib/render.mjs                 the only module that imports mermaid or resvg
    lib/status.mjs                 read scripts/status.json
    see.mjs                        agent command
    preview.mjs                    live-preview server (serves an inline HTML page)
    status.mjs                     generator: probes the stable line, writes status.json + reference/status.md + catalog Status lines
    pins.mjs                       bump tool: read npm dist-tags, rewrite channels/deps, regenerate status
    mermaid-parse.mjs              kept unchanged; render.mjs runs it for the stable line
    refresh.sh                     default tag becomes mermaid@12.4.1
    render.py                      unchanged
    status.json                    generated
    check.sh, setup-mcp.sh         deleted (Task 7)
  reference/status.md              generated
  tests/node/*.test.mjs            Node tests (node --test)
  tests/*.py                       existing pytest suite, rewired to see (Task 7)
.github/workflows/tests.yml        installs both lines from lockfiles, runs node --test and pytest
```

---

### Task 1: Pinned dependency lines and installer

**Files:**
- Create: `mermaid/scripts/channels.json`, `mermaid/scripts/deps/beta/package.json` (+ lock), `mermaid/scripts/deps/stable/package.json` (+ lock), `mermaid/scripts/lib/deps.mjs`
- Test: `mermaid/tests/node/deps.test.mjs`

**Interfaces:**
- Produces:
  - `ensureDeps({ quiet?: boolean }): Promise<{ beta: string, stable: string }>`, the absolute `node_modules` paths. On failure it throws `DepsError` with `{ code: 3, message, logPath }`.
  - `importFrom(modulesDir: string, specifier: string): Promise<any>`, which ESM-imports a package resolved from that dir.
  - CLI: `node scripts/lib/deps.mjs --ensure` prints the two paths as JSON. It exits 3 with one line on failure.
  - `channels.json`:
    ```json
    { "stable": { "npmTag": "latest", "version": "12.4.1", "role": "compat", "deps": "deps/stable" },
      "beta":   { "npmTag": "v13-beta", "version": "13.0.0-beta.6", "role": "render", "deps": "deps/beta" } }
    ```

- [ ] **Step 1: Write the two `package.json` files with exact pins** (see Global Constraints), `"private": true`. Then run `npm install --package-lock-only` in each dir to produce the lockfiles. Commit both lockfiles.
- [ ] **Step 2: Write failing tests** in `deps.test.mjs`:
  - `ensureDeps installs once into the cache keyed by the lockfiles`: with `XDG_CACHE_HOME` set to a temp dir, the first call creates `mermaid-skill/deps/<12 hex>/beta/node_modules/mermaid/package.json` with version `13.0.0-beta.6`, and `stable/…/mermaid` with `12.4.1`. A second call does not run npm; assert that through an `install.log` mtime that doesn't change.
  - `MERMAID_SKILL_DEPS overrides the cache`: it returns `<dir>/beta/node_modules` and `<dir>/stable/node_modules` without installing.
  - `concurrent first runs share one install`: two child processes run `deps.mjs --ensure` at once. Both exit 0 with identical JSON, and `install.log` shows exactly one `npm ci` per line.
  - `no npm gives exit 3 with one line`: run with `PATH` stripped of npm. Exit code 3. Stderr is a single line containing `install.log` and no `at ` stack frames.
- [ ] **Step 3: Run** `node --test mermaid/tests/node/deps.test.mjs`. Expected: FAIL (module missing).
- [ ] **Step 4: Implement `lib/deps.mjs`.**
  - The cache key is sha256 over both lockfiles' bytes, first 12 hex characters.
  - Install by copying each `package.json` and lock into `<key>/<line>/`, then running `npm ci --omit=dev --no-audit --no-fund`, appending output to `<key>/install.log`.
  - Write into `<key>.tmp-<pid>` and rename into place, so the cache is never half-written.
  - The lock is an `mkdir <key>.lock` with polling, a 10-minute bound, and stale-lock removal when the owning PID is gone.
  - `quiet: false` prints exactly `installing pinned Mermaid (first run only)…` to stderr once.
  - `importFrom` uses `createRequire(join(modulesDir, '_.cjs')).resolve(specifier)`, then `import(pathToFileURL(...))`.
- [ ] **Step 5: Run the tests.** Expected: PASS.
- [ ] **Step 6: Gate check.** Run a one-off script (not committed) that parses every catalog fence with the stable line through `scripts/mermaid-parse.mjs` and renders each with the beta line. Expected: 100/100 parse and 100/100 render. Measured before planning: all 100 catalog examples and 117 builder fixtures pass both. If anything fails now, stop and report it.
- [ ] **Step 7: Commit:**
  ```bash
  git add mermaid/scripts/channels.json mermaid/scripts/deps mermaid/scripts/lib/deps.mjs mermaid/tests/node/deps.test.mjs
  git commit -m "feat(deps): pinned v13 render and v12.4.1 compat lines with a cached installer"
  ```

---

### Task 2: Shared renderer

**Files:**
- Create: `mermaid/scripts/lib/render.mjs`
- Test: `mermaid/tests/node/render.test.mjs`, `mermaid/tests/node/fixtures/` (`gantt-bad-date.mmd`, `seq-deactivate.mmd`, `arch-missing-group.mmd`, `flow-ok.mmd`, `labels-only.mmd`, `edge.md`, `crlf.md`)

**Interfaces:**
- Consumes: `ensureDeps`, `importFrom` (Task 1).
- Produces:
  - `renderDiagram(source: string, { svgFlavor: 'themable'|'literal', ascii?: boolean }): Promise<RenderResult>`, where `RenderResult = { ok: boolean, type: string, ms: number, svg?: string, ascii?: string|null, error?: { line: number, column: number|null, message: string, excerpt: string|null } }`. `type` is v13's detected diagram id, or the first word of the source when detection fails. `ascii` is `null` when the type has no text view. `line` is relative to the diagram (1-based).
  - `toPng(literalSvg: string, { width = 900 } = {}): Promise<Buffer>`.
  - `extractFences(markdown: string): Array<{ source: string, startLine: number }>`. `startLine` is the 1-based file line of the first source line. Handles ```` ``` ```` and `~~~` fences and CRLF.
  - `compatCheck(sources: string[]): Promise<Array<{ ok: boolean, line: number|null, message: string|null }>>`. It runs `scripts/mermaid-parse.mjs` once per batch as a child process, with `MERMAID_PARSE_NODE_MODULES` set to the stable line, and maps its `OK`/`FAIL`/`BATCHERROR` lines.
  - `hasTextView(type: string): boolean`.

- [ ] **Step 1: Write failing tests** in `render.test.mjs`:
  - `gantt bad date fails at 4:8`: `renderDiagram(gantt-bad-date)` gives `ok:false`, `error.line===4`, `error.column===8`, and the message includes `Invalid date:2024-13-45`.
  - `sequence deactivate fails at its real line`: `error.line===3`.
  - `architecture missing group fails at 3:31`.
  - `flowchart renders with literal colours`: `svgFlavor:'literal'` gives `ok:true`, and the svg does not contain `var(--`.
  - `themable svg keeps css variables`: the svg contains `var(--`.
  - `ascii view for flowchart, null for pie`.
  - `toPng is not all one colour`: decode the PNG through resvg's `render().pixels` in the test, counting distinct RGB triples (> 3) and requiring at least one non-black, non-white pixel. This is the black-fill regression.
  - `labels draw without the SVG's fonts` (Review Focus 5): render `labels-only.mmd` and count dark pixels (luma < 100) inside the label's bounding box. There must be more than 50.
  - `extractFences`: `edge.md` holds a backtick fence, a `~~~` fence, an empty fence and prose. Expect 3 fences with the right `startLine`. `crlf.md` gives the same `startLine` values as its LF twin.
  - `compatCheck`: `["flowchart TD\n A-->B", "pie\n Dogs : 3"]` gives `[{ok:true}, {ok:false, line:2}]`.
- [ ] **Step 2: Run** `node --test mermaid/tests/node/render.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement `render.mjs`.**
  - Import `mermaid` and `@resvg/resvg-js` lazily from the beta line via `importFrom`, and cache them per process.
  - Literal flavour: `mermaid.render(id, src, { config: { output: { cssVariables: false } } })`. Themable: `mermaid.render(id, src)`. Text view: `{ format: 'ascii' }`, run only when `ascii:true` and `hasTextView(type)`.
  - Error line and column come from the v13 error (properties, or the message's `line N, column M` text). `excerpt` is that source line.
  - `hasTextView` reads `exports['./ascii']` from `@mermaid-js/diagram-<pkg>/package.json` in the beta deps. The v13 type id maps to the package suffix through the deps' own names; do not hard-code a list.
  - `toPng`: `new Resvg(svg, { fitTo: { mode: 'width', value: width }, background: 'white', font: { loadSystemFonts: true, defaultFontFamily: 'sans-serif' } }).render().asPng()`.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "feat(render): shared v13 renderer, PNG, fences and v12 compat batch"` (the files above).

---

### Task 3: Move the stable reference to 12.4.1 and derive the type set from shipped diagrams

**Files:**
- Modify: `mermaid/scripts/refresh.sh` (default `MERMAID_REF=mermaid@12.4.1`; the comment that names `check.sh` now names `see.mjs`), `mermaid/reference/diagram-types.md` and `mermaid/reference/syntax/*` (regenerated), `mermaid/tests/skill_docs.py` (`type_set`), `mermaid/tests/test_catalog.py`
- Modify (text only, "12.0.0" → "12.4.1" where it names the stable pin): `README.md`, `mermaid/reference/coverage.md`, `mermaid/reference/ir.md`, catalog files that cite "12.0.0" as the validated version

**Interfaces:**
- Produces: `type_set() -> set[str]` in `skill_docs.py`, computed as `{DIR_TO_TYPE[d] for d in shipped_dirs()} | {"zenuml"}`. `shipped_dirs()` parses the bullet list in `reference/diagram-types.md`.
  - `DIR_TO_TYPE` = `agentflow:agentflow, architecture:architecture, block:block, c4:c4, class:classDiagram, cynefin:cynefin, er:entityRelationshipDiagram, eventmodeling:eventmodeling, flowchart:flowchart, gantt:gantt, git:gitgraph, info:info, ishikawa:ishikawa, kanban:kanban, mindmap:mindmap, packet:packet, pie:pie, quadrant-chart:quadrantChart, radar:radar, railroad:railroad, requirement:requirementDiagram, sankey:sankey, sequence:sequenceDiagram, state:stateDiagram, swimlanes:swimlanes, timeline:timeline, treeView:treeView, treemap:treemap, usecase:usecase, user-journey:userJourney, venn:venn, wardley:wardley, xychart:xyChart`.

- [ ] **Step 1: Write failing tests** in `test_catalog.py`:
  - `test_every_shipped_dir_is_mapped`: every dir in `diagram-types.md` is a key of `DIR_TO_TYPE`.
  - `test_diagram_types_cached_at_stable_pin`: `diagram-types.md` contains `mermaid@12.4.1`.
  - Keep `test_catalog_stems_equal_the_type_set`, now against the new `type_set()`.
- [ ] **Step 2: Run** `cd mermaid && python3 -m pytest tests/test_catalog.py -q -k "mapped or stable_pin"`. Expected: FAIL (cache says 12.0.0).
- [ ] **Step 3: Change the `refresh.sh` default and run `scripts/refresh.sh`.** Expected: same 33 dirs as 12.0.0 (verified before planning). `syntax/` gains `all-examples.md` and `grid-layout.md` and loses `examples.md`. **If any new diagram dir appears, stop and report:** new v12 types are out of this plan's scope.
- [ ] **Step 4: Implement** `shipped_dirs`, `DIR_TO_TYPE` and the new `type_set`, and update the text that names the stable pin.
- [ ] **Step 5: Run** `cd mermaid && python3 -m pytest tests/test_catalog.py tests/test_coverage.py -q`. Expected: PASS. (The catalog check-fence test still uses `check.sh` until Task 7, so it is allowed to keep running at the old pin here.)
- [ ] **Step 6: Commit:** `git commit -m "chore(reference): cache Mermaid docs at 12.4.1; derive type set from shipped diagrams"`.

---

### Task 4: Stable-line status generator and pin bump tool

**Files:**
- Create: `mermaid/scripts/status.mjs`, `mermaid/scripts/lib/status.mjs`, `mermaid/scripts/pins.mjs`, generated `mermaid/scripts/status.json` and `mermaid/reference/status.md`
- Modify: the `Status:` sentence in the Keywords section of every `mermaid/reference/catalog/*.md` (generated)
- Test: `mermaid/tests/node/status.test.mjs`

**Interfaces:**
- Consumes: `compatCheck` (Task 2), `channels.json` (Task 1).
- Produces:
  - `scripts/status.json`:
    ```json
    { "line": "stable", "version": "12.4.1",
      "types": { "<typeId>": { "status": "stable"|"beta", "keywords": ["..."], "since": "11.16.0"|null } } }
    ```
  - `typeStatus(typeId: string): { status, keywords, since } | null`, exported from `lib/status.mjs`.
  - `node scripts/status.mjs` writes the three outputs. `node scripts/status.mjs --check` exits 1 and names the stale file when any output differs from what it would write.
  - `node scripts/pins.mjs [--dry-run]` reads dist-tags `latest` and `v13-beta` from the registry. `MERMAID_SKILL_DIST_TAGS` (a JSON string) replaces the fetch, for tests. It prints proposed pins. Without `--dry-run` it rewrites `channels.json` and both `deps/*/package.json`, runs `npm install --package-lock-only` in each, then runs `status.mjs`.

- [ ] **Step 1: Write failing tests** in `status.test.mjs`:
  - `radar is beta on the stable line, keyword radar-beta only`.
  - `flowchart is stable, keywords include flowchart and graph`.
  - `c4 is beta because its syntax page says experimental`.
  - `cynefin since 11.16.0`.
  - `--check passes on a fresh tree and fails after editing status.md`: edit a temp copy and point the generator at it with `--root <dir>`.
  - `pins --dry-run with MERMAID_SKILL_DIST_TAGS prints both proposed pins and writes nothing`.
- [ ] **Step 2: Run** `node --test mermaid/tests/node/status.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement the generator.**
  - **Keyword variants per type:** the coverage keywords, plus each keyword's `-beta` twin, plus its unsuffixed twin.
  - **Probes:** for each variant, write a minimal probe body. Reuse the first line-1 keyword's example from the type's catalog `## Syntax` fence, swapping only the keyword. Batch all probes through one `compatCheck`.
  - **A type is `beta` if either:**
    - only `-beta` variants parse, or
    - the type's cached `reference/syntax/<type>.md` matches `/\b(experimental|beta)\b/i` in its first 40 lines.
  - **`since`:** the first `\(v(\d+\.\d+\.\d+)\+\)` on that page.
  - **`status.md`:** a table `| Type | Status on 12.4.1 | Keywords | Since |`.
  - **Catalog rewrite:** in each catalog file, replace the text from `Status:` up to the end of that sentence (the first `. ` or end of line) with `Status: <status> on Mermaid 12.4.1[, since v<since>].`
- [ ] **Step 4: Run** `node scripts/status.mjs`, then the tests. Expected: PASS. Review the catalog diff by eye: only `Status:` sentences may change.
- [ ] **Step 5: Commit:** `git commit -m "feat(status): generated stable-line type status and a pin bump tool"`.

---

### Task 5: The `see` command

**Files:**
- Create: `mermaid/scripts/see.mjs`
- Test: `mermaid/tests/node/see.test.mjs`

**Interfaces:**
- Consumes: `ensureDeps` (Task 1), `renderDiagram`, `toPng`, `extractFences`, `compatCheck`, `hasTextView` (Task 2), `typeStatus` (Task 4).
- Produces: the CLI contract below, which Task 7 (pytest harness) and Task 8 (`SKILL.md`) rely on.

  ```
  node scripts/see.mjs <file.mmd|file.md|-> [--ascii] [--no-compat] [--out DIR]
  ```

  Line formats (`·` is U+00B7, separated by single spaces):

  ```
  OK <type> · <ms> ms · <png path>[ · beta type] · v12 ok
  FAIL <type> · v13 <line>:<col> <message> · v12 ok|v12 line <n>: <message>
  FAIL <type> · v13 ok · v12 line <n>: <message>
    <excerpt line>
    <caret line>
  ```

  - For a Markdown input, each line is prefixed `<path>:<file line>: `. The file line is the error line mapped into the file, or the fence's first line for OK.
  - Excerpt and caret lines follow a FAIL only when v13 gave a line. The caret spans the column to the end of the token, or a single `^` when unknown.
  - `--no-compat` drops the `· v12 …` part and skips the parse. `--ascii` prints the text view after an OK line, indented 2 spaces, or `  no text view for <type>; open the PNG`.
  - PNG path: `<out or cache>/see/<first 12 hex of sha256(source)>.png`.
  - Exit codes as in Global Constraints. An input with no fences gives `no mermaid diagrams in <file>` and exit 2.

- [ ] **Step 1: Write failing tests** in `see.test.mjs`, spawning `node scripts/see.mjs`:
  - `ok prints exactly one line and writes the png`: `flow-ok.mmd` prints one stdout line matching `/^OK flowchart · \d+ ms · .+\.png · v12 ok$/`, exit 0, and the file exists.
  - `bad gantt names v13 position and v12 ok`: line 1 equals `FAIL gantt · v13 4:8 Invalid date:2024-13-45 …` (prefix match up to the message), contains `· v12 ok`, has two indented excerpt lines, exit 1.
  - `v12-only failure`: a source v13 renders but v12 rejects. Pick it in Step 1 by probing, for example `architecture` without `-beta`. Expect `FAIL architecture · v13 ok · v12 line 1:` and exit 1.
  - `beta type suffix`: a valid `radar-beta` diagram's OK line contains `· beta type ·`.
  - `markdown prefixes path:line`: `edge.md` lines start with `<path>:<n>: ` with the right `n` per fence, and the empty fence FAILs.
  - `no fences gives exit 2`, `missing file gives exit 2`, `stdin works with -`.
  - `--ascii prints the drawing for flowchart and the hint for pie`.
  - `--no-compat omits v12`.
  - `stdout never contains <svg`.
- [ ] **Step 2: Run** `node --test mermaid/tests/node/see.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement `see.mjs`** with `node:util` `parseArgs`.
  - Render every diagram first, then run one `compatCheck` batch over all diagrams, including v13 failures, so every FAIL names both lines. Then print in input order.
  - Catch a `DepsError` and print its one line with exit 3.
- [ ] **Step 4: Run the tests.** Expected: PASS. Time `node scripts/see.mjs tests/node/fixtures/flow-ok.mmd` on a warm cache: under 1 s.
- [ ] **Step 5: Commit:** `git commit -m "feat(see): agent command — v13 render + v12 compat, PNG, quiet output"`.

---

### Task 6: The `preview` server

**Files:**
- Create: `mermaid/scripts/preview.mjs` (server plus the inline HTML/JS page as a template string)
- Test: `mermaid/tests/node/preview.test.mjs`

**Interfaces:**
- Consumes: `renderDiagram` (themable), `extractFences`, `compatCheck` (Task 2), `typeStatus` (Task 4).
- Produces:
  - `node scripts/preview.mjs <file|dir>... [--port N]` prints exactly one line, `preview: http://127.0.0.1:<port> — watching <k> files`.
  - `GET /` serves the page.
  - `GET /state` returns JSON `{ files: [{ path, missing: boolean, diagrams: [{ index, line, type, ok, ms, svg?, error?, compat: { ok, line, message }, beta: boolean }] }] }`.
  - `GET /events` is SSE: one `event: file` with that file's object on each re-render, and `: ping` every 15 s.

- [ ] **Step 1: Write failing tests** in `preview.test.mjs`. Start the server with `--port 0` on a temp dir, then:
  - `prints one line with the url`.
  - `state lists every diagram`.
  - `write → event within 1 s`: overwrite a watched `.mmd` with the bad gantt. A `file` event arrives within 1,000 ms with `ok:false` and `error.line:4`.
  - `atomic rename save still updates` (Review Focus 4): write `x.tmp`, rename it over the watched file, and expect an event. Then delete the file and expect `missing:true`. Recreate it and expect `missing:false`.
  - `binds 127.0.0.1 only`: the address the server reports is `127.0.0.1`.
  - `busy port falls back`: occupy 4870 in the test, start without `--port`, and the URL port is 4871.
  - `no output after the start line` across these changes.
- [ ] **Step 2: Run** `node --test mermaid/tests/node/preview.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Watching:** `fs.watch` on each file's *directory*, filtered by name, so rename-saves are seen. Debounce per file at 50 ms. Directories are scanned for `.mmd` and `.md` files that contain mermaid fences.
  - **Page:**
    - It subscribes to `/events` and swaps each diagram's SVG in place.
    - It shows `type · ms · v12 ok|v12 line n` and a `beta type` tag.
    - On an error it shows `✗ line L:C message` plus the excerpt, keeping the last good SVG dimmed underneath.
    - It follows `prefers-color-scheme` (the SVG is themable).
    - A file header shows `● live`, or `○ reconnecting` while SSE is down.
- [ ] **Step 4: Run the tests.** Expected: PASS. Then open the page by hand once, edit a diagram, and confirm the swap is visible in under 300 ms.
- [ ] **Step 5: Commit:** `git commit -m "feat(preview): localhost live preview with SSE hot reload"`.

---

### Task 7: Rewire the pytest suite and CI to `see`; delete `check.sh` and `setup-mcp.sh`

**Files:**
- Modify: `mermaid/tests/skill_docs.py` (replace `CHECK`/`run_check_markdown`/`HAVE_CLI` with `SEE`/`run_see_markdown`/`HAVE_SEE`), `mermaid/tests/builder_harness.py` (`run_batch`), `mermaid/tests/conftest.py` (provision via `node scripts/lib/deps.mjs --ensure`), `mermaid/tests/test_catalog.py`, `mermaid/tests/test_builders.py` (docstrings: the bar is "renders on v13 and parses on v12.4.1"), `.github/workflows/tests.yml`
- Delete: `mermaid/scripts/check.sh`, `mermaid/scripts/setup-mcp.sh`, `mermaid/tests/test_check.py` (its cases are covered by `see.test.mjs`)
- Modify: `mermaid/tests/test_validator.py`, only if it shells out to `check.sh`; otherwise leave it

**Interfaces:**
- Consumes: the `see` CLI contract (Task 5).
- Produces:
  - `run_see_markdown(*files: Path, timeout: int = 600) -> CompletedProcess` runs `node scripts/see.mjs` once per file.
  - `run_batch` parses lines matching `^<path>:(\d+): FAIL (.*)$`.

- [ ] **Step 1: Make the failing change first.** Delete `check.sh` and run `cd mermaid && python3 -m pytest tests/ -q`. Expected: FAIL in `test_catalog`, `test_builders` and `conftest`.
- [ ] **Step 2: Rewire** the helpers above. `conftest.pytest_configure` runs `deps.mjs --ensure` once (unless `MERMAID_SKILL_DEPS` is set) and exports `MERMAID_SKILL_DEPS` to the parent dir of the returned paths. When there is no node, the parse-dependent tests skip through `HAVE_SEE`, as they do today. `see` passes `--out` to a temp dir so the suite never writes to the user cache.
- [ ] **Step 3: Update CI.**
  - Install both lines with `npm ci` from `mermaid/scripts/deps/{beta,stable}` into `$RUNNER_TEMP/deps/{beta,stable}` and set `MERMAID_SKILL_DEPS=$RUNNER_TEMP/deps`.
  - Run `node --test mermaid/tests/node/`, then `node mermaid/scripts/status.mjs --check`, then pytest.
  - Remove the mermaid@12.0.0 install step and `MERMAID_CHECK_TIMEOUT`.
  - Keep `timeout-minutes: 20`.
- [ ] **Step 4: Run** `node --test mermaid/tests/node/ && (cd mermaid && python3 -m pytest tests/ -q)`. Expected: all PASS, and `test_every_catalog_fence_passes_check` (renamed `…_passes_see`) checks all 100 fences.
- [ ] **Step 5: Commit:** `git commit -m "refactor(tests,ci): validate through see; remove check.sh and setup-mcp.sh"`.

---

### Task 8: Rewrite `SKILL.md`, update docs, bump to 3.0.0

**Files:**
- Modify: `mermaid/SKILL.md` (rewrite), `README.md`, `mermaid/reference/ir.md`, `mermaid/reference/coverage.md`, every `mermaid/reference/catalog/*.md` line that mentions `check.sh` (mechanical → `scripts/see.mjs`), `mermaid/tests/test_docs.py`
- Test: `mermaid/tests/test_docs.py`

**Interfaces:**
- Consumes: the `see` and `preview` CLI contracts, and `reference/status.md`.

- [ ] **Step 1: Write failing tests** in `test_docs.py`:
  - `test_skill_within_token_budget`: `len(SKILL.md text) <= 4800`.
  - `test_version_is_3_0_0`: frontmatter `metadata.version == "3.0.0"`.
  - `test_index_columns`: the index header is `| Type | Keywords | Status | Use for |`, there is one row per type in `type_set()`, and each Status cell equals `status.json` for that type.
  - `test_skill_states_the_loop`: the text contains `scripts/see.mjs`, `--ascii`, `scripts/preview.mjs`, `unverified`, `v12`, and `beta`.
  - `test_no_check_sh_anywhere`: no file under `mermaid/` or `README.md` mentions `check.sh` or `setup-mcp`, excluding `docs/` history.
  - Replace `test_skill_states_the_check_rule` and `test_skill_is_at_most_120_lines`, and update `test_index_has_one_row_per_type_linking_an_existing_catalog_file` (there is no link column now; the file `reference/catalog/<type>.md` must exist).
- [ ] **Step 2: Run** `cd mermaid && python3 -m pytest tests/test_docs.py -q`. Expected: FAIL.
- [ ] **Step 3: Write `SKILL.md`.**
  - **Frontmatter:** `name: mermaid`. A description of ≤ 300 characters that names validated, rendered Mermaid for Markdown and the `see`/`preview` commands, plus `metadata.version: "3.0.0"`.
  - **Body:**
    - Resolve this skill's folder's absolute path first.
    - The five-step loop from the spec ("Agent workflow"), verbatim in meaning.
    - Exit codes 0/1/2/3, and "if `see` exits 3, deliver the source and say once it is unverified".
    - One line on the `v12` part.
    - The beta rule (prefer a stable type; tell the user once when using a beta type).
    - The index (Type, Keywords, Status, Use for of ≤ 5 words).
    - One line pointing to `reference/ir.md` for the optional builders.
  - Nothing else.
- [ ] **Step 4: Update the other docs.**
  - `README.md`: install unchanged. Testing becomes `node --test mermaid/tests/node/` plus pytest. New sections for `see` and `preview`. Add a note that v13-only syntax is tracked in #6.
  - `ir.md` and `coverage.md`: "pipe through `scripts/see.mjs`", and the reliability bar wording.
  - Catalog: replace `check.sh` mentions.
- [ ] **Step 5: Run the full suite:** `node --test mermaid/tests/node/ && node mermaid/scripts/status.mjs --check && (cd mermaid && python3 -m pytest tests/ -q)`. Expected: all PASS.
- [ ] **Step 6: Commit:** `git commit -m "docs(skill): see/preview loop, stable-line status index, v3.0.0"`.
