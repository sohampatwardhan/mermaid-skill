# See command and live preview for the mermaid skill — design

Date: 2026-12-15 · Branch: `feat/see-and-live-preview` · Skill version after this work: `3.0.0`

## Why

Making a diagram with the skill today is slow and uses too many tokens. The agent reads about
10k tokens of reference before writing anything (for a flowchart: `SKILL.md` ~2k + `flowchart.md`
~7.5k). It then checks with `check.sh`, which only *parses* with Mermaid 12, so some broken
diagrams pass. A gantt with the date `2024-13-45` prints `PASS`, then fails to render with
`Invalid date`. Some errors also point at the wrong line: a bad `deactivate B` on line 3 is
reported as line 1. And the agent never sees the result, so layout problems take extra rounds.

The goal is **efficiency, getting it right in fewer iterations, and letting both the agent and
the user see the diagram**, using only open-source Mermaid tooling that runs locally. No paid or
hosted service (Mermaid AI, Mermaid Chart MCP) is involved.

## What we found

- **Mermaid v13** (`mermaid@v13-beta`, MIT, by `@mermaid-js`) renders in Node with **no browser**.
  It produces SVG for every type, and text drawings for 15 types (agentflow, block, c4, er,
  flowchart, info, ishikawa, json, kanban, packet, railroad, requirement, sequence, treeview,
  usecase).
- It catches what `check.sh` misses, with exact line and column: the gantt date error, an
  architecture service with a missing parent group, and the `deactivate` error on its real line,
  with a fix hint.
- Speed: about 0.08 s for one diagram via `node`; 1–2 ms per diagram once loaded. A warm
  `check.sh` takes 0.4–0.6 s, and its first run took about 38 s to install.
- **All 100 examples in `reference/catalog/` render under v13 13.0.0-beta.6**, zenuml included,
  in 0.5 s total.
- The v13 SVG colours itself with CSS custom properties. Browsers handle that; `@resvg/resvg-js`
  (an open-source SVG-to-PNG renderer that needs no browser) does not, and paints every fill
  black. Rendering with `config: { output: { cssVariables: false } }` writes literal colours, and
  the PNG is then correct. This was verified by eye on a flowchart and a pie chart.
- v13 is a beta. Its docs warn that APIs change between builds, so pin an exact version.
- GitHub, Obsidian and VS Code display Mermaid with v11 or v12 today, so a diagram v13 accepts may
  not display where the note is read.

## Goals

1. One command an agent runs after each edit, which says in very few tokens whether the diagram
   renders, exactly where it fails if not, and gives it a way to see the result.
2. A live preview for the user that re-renders on every save (hot reload).
3. The agent and the user see the same rendering, from one shared rendering module.
4. Fewer tokens per diagram, from a short `SKILL.md`, quiet output and a look-once rule.
5. Everything is local and open source, and the versions are pinned.

## Non-goals

- Changing the JSON IR builders in `scripts/render.py`. Whether to keep them is a later decision.
  This work only changes how their output is validated (see Tests and CI).
- Slimming the 34 per-type catalog files. That is phase 2 (below) and gets its own plan.
- PDF output, editing the diagram in the browser, or exporting from the preview page.
- Supporting v13-only features (types, keywords, plugins). The skill targets v12 syntax now; v13
  is only the renderer. This is deferred to a feature issue ([#6](https://github.com/sohampatwardhan/mermaid-skill/issues/6)).

## Anti-goals (it fails even if it technically works)

- The agent depends on a background process: starting it, checking it is alive, or reading output
  that might be stale.
- Output noisy enough to cost real tokens: npm logs, full SVG on stdout, a text drawing every
  round.
- An image read on every round.
- Any network call after the first install, or any paid or hosted service.

## Approaches considered

| | Approach | Trade-off | Outcome |
|---|---|---|---|
| **A** | **A `see` command for the agent, plus a live-preview server for the user, sharing one renderer** | Two entry points. The agent's loop has no background process, so nothing can go stale or die. Each check pays about 0.1–0.3 s for Node to start. | **Chosen by the user** |
| B | One background watcher that re-renders on save, writes output next to each diagram, and serves the page | Saves under 0.1 s per check and no tokens, since the agent still needs a tool call to read the result. In exchange it adds start, health-check, cleanup and staleness handling: the failure modes we want to avoid. | Rejected |
| C | Mermaid language server plus the editor's own preview | Depends on the user's editor, and the agent gets no picture. | Dropped |
| D | Browser-only live preview | The agent cannot see it. | Dropped |

## Design

### Layout (inside `mermaid/`, the installed package)

```
scripts/
  channels.json         the two Mermaid release lines and their exact pins (see below)
  package.json          exact pins: mermaid 13.0.0-beta.6 (beta line), @resvg/resvg-js <exact>,
  package-lock.json       mermaid 12.4.1 + jsdom + @mermaid-js/mermaid-zenuml 1.0.1 (stable line)
  lib/render.mjs        the shared renderer (the only code that calls mermaid)
  see.mjs               agent command
  preview.mjs           live-preview server
  mermaid-parse.mjs     existing Mermaid 12 parse, kept as the compatibility check
```

Removed: `scripts/check.sh` and `scripts/setup-mcp.sh`. `render.py`, `refresh.sh`, `reference/`
and the IR tests stay.

### Release lines and type status (stable vs beta)

The skill tracks two levels of "beta", and treats them separately.

**1. Mermaid release lines.** `scripts/channels.json` names two lines, each pinned to an exact
version:

```json
{
  "stable": { "npmTag": "latest",   "version": "12.4.1",        "role": "compat" },
  "beta":   { "npmTag": "v13-beta", "version": "13.0.0-beta.6", "role": "render" }
}
```

- **beta (v13)** does the rendering for `see` and `preview`, because it is the only line that
  renders without a browser and reports render-time errors with line and column.
- **stable (v12)** is what GitHub, Obsidian and VS Code show today. Without a browser, v12 can only
  parse, so for this line the skill runs a compatibility parse, not a render.
- The stable pin moves from 12.0.0 to the current stable release, 12.4.1. Every result says which
  line produced it (`v13`, or the `v12` suffix).
- `scripts/refresh.sh` gains a mode that reads the npm dist-tags, proposes new pins for both lines,
  rewrites `channels.json` and the lockfile, and regenerates the status table below. CI runs on
  the committed pins only. Nothing floats.
- **When v13 becomes stable** (`latest` is 13.x), roles change by editing `channels.json`, not code:
  13.x becomes the stable line and renders. The compatibility parse either retires or points at
  the last 12.x, a choice made at that time.

**2. Diagram-type status, for v12 (stable).** The skill's content targets **v12 syntax only** (user
decision). v13 is used as the rendering engine, not as a source of syntax. Whether a type is beta
depends on the version: on 13.0.0-beta.6, `architecture` and `xychart` work without `-beta`, while
v12 still treats them as beta. So the skill records status **for the stable line**: per type,
which keywords v12.4.1 accepts, and whether the type is stable or beta there.

- A generator parses a tiny probe diagram for every keyword variant on the stable line and writes
  `reference/status.md`. The `SKILL.md` index shows the status as a compact column (`stable` or
  `beta`). This replaces the hand-written `Status:` line in each catalog file, which would drift.
- `see` adds the type status to the OK line when the type is beta on the stable line, for example
  `OK radar · 3 ms · beta type · v12 ok`.
- Agent rule in `SKILL.md`: when a stable type fits as well, prefer it. When using a beta type,
  tell the user once that it may not display in their viewer.
- CI fails if `reference/status.md` is out of date for the pinned stable version.
- **Deferred:** support for things only v13 has (v13-only types such as `json`, keywords v13
  accepts without `-beta`, v13 plugins, and v13 status columns) is tracked in a separate feature
  issue ([#6](https://github.com/sohampatwardhan/mermaid-skill/issues/6)). Until then, the skill never suggests v13-only syntax.

### Dependencies and first run

- Node 22+ (as today). No Python is needed for `see` or `preview`.
- On first use, the scripts install the pinned dependencies once with `npm ci` from the
  committed lockfile, into a per-version cache dir (`${XDG_CACHE_HOME:-~/.cache}/mermaid-skill/<lockfile hash>/`).
  `MERMAID_SKILL_NODE_MODULES` overrides this, as CI does.
- Install output goes to a log file. The agent sees one line (`installing pinned Mermaid (first
  run only)…`), and on failure one line plus the log path.
- With no Node or no install possible, `see` exits 3 with one line. The skill then delivers the
  source and says once that it is unverified.

### Shared renderer (`lib/render.mjs`)

- `renderDiagram(source, { svgFlavor })` returns `{ ok, type, ms, svg, ascii?, error? }`.
  `error` is `{ line, column, message, excerpt }`, with line and column relative to the diagram.
- `svgFlavor: 'themable'` (CSS variables on, for the browser) or `'literal'`
  (`config.output.cssVariables: false`, for PNG).
- `toPng(literalSvg, { width })` uses resvg on a white background, 900 px wide by default.
- `extractFences(markdown)` returns each ` ```mermaid ` fence with its starting line in the
  file, so errors map to `file:line`.
- `compatCheck(sources[])` runs the existing Mermaid 12 parse in one batch and returns
  pass or fail per diagram, with a line where it has one.
- Nothing else in the package imports mermaid directly.

### Agent command: `see`

```
scripts/see.mjs <file.mmd | file.md | -> [--ascii] [--png] [--compat|--no-compat] [--out DIR]
```

Behaviour:

- Takes a `.mmd` file, stdin, or a Markdown file (every mermaid fence is checked, and output is
  per fence as `file:line`).
- Always renders with v13. On success it writes the PNG and prints **one line per diagram**:

  ```
  OK flowchart · 4 ms · /…/see/3f2a91.png
  ```

- On failure it prints **only** the location, the message and a one-line excerpt with a caret:

  ```
  FAIL gantt · line 4:8 · Invalid date:2024-13-45 (not a YYYY-MM-DD date)
    Task :a1, 2024-13-45, 3d
         ^^^^^^^^^^
  ```

- `--ascii` prints the text drawing after the OK line (for types that have one; otherwise it says
  `no text view for <type>; open the PNG`). `--png` is on by default; the flag exists for symmetry
  and future control.
- **Compatibility.** The Mermaid 12 parse runs on every diagram, and its result is part of each
  line: `· v12 ok`, or `· v12 line N: <message>`. Both lines must pass (see "When the two lines
  disagree"). `--no-compat` skips the v12 parse for a quick check while drafting. The
  final check before delivery always includes it.
- PNG files are named by a hash of the source, under `${XDG_CACHE_HOME:-~/.cache}/mermaid-skill/see/`
  (my call: it keeps the user's repo clean; `--out` overrides).
- Exit codes: 0 all render (and pass compat when on), 1 any failure, 2 bad input, 3 no usable
  renderer.
- No output beyond what is described here, and never SVG on stdout.

### Live preview: `preview`

```
scripts/preview.mjs <file|dir>... [--port 4870]
```

- A Node built-in `http` server bound to `127.0.0.1` only. If the port is taken it tries the next
  ones and prints the URL it got. No dependencies beyond the pinned renderer.
- It watches the given files (`.mmd`, and `.md` with mermaid fences) with `fs.watch`. On change it
  re-renders that file through the shared renderer and pushes the result over Server-Sent Events.
  The page swaps in the new SVG without a full reload. Target: under 300 ms from save to visible.
- The page lists each file and each diagram in it:

  ```
  ┌ architecture.md ─────────────────── ● live ┐
  │ diagram 1 · flowchart · 4 ms · v12 ok      │
  │   [rendered SVG]                           │
  │ diagram 2 · gantt                          │
  │   ✗ line 4:8  Invalid date: 2024-13-45     │
  │     Task :a1, 2024-13-45, 3d               │
  └────────────────────────────────────────────┘
  ```

- The SVG is the `themable` flavour, so it follows the browser's light or dark mode. The last good
  render stays visible, dimmed, under an error until the diagram renders again.
- It prints one line at start (`preview: http://127.0.0.1:4870 — watching 2 files`) and nothing per
  change. Ctrl-C stops it.
- It is for the user. The agent starts it when the user wants to watch, and never reads it to make
  decisions. In a host with a browser pane (for example the Claude desktop app), the agent opens
  the URL there.

### Agent workflow in `SKILL.md` (rewritten, target ≤ 800 tokens)

1. Pick the type from the index and open only `reference/catalog/<type>.md`.
2. Write the diagram to a file (or in the note).
3. Run `scripts/see.mjs <file>`. Fix from the `FAIL` lines alone; do not look at images while it
   fails.
4. When it says `OK`, **look once**: `--ascii` if the type has a text view, otherwise open the PNG.
   Look again only if the layout needs another change.
5. Put the fence in the note. If the user wants to watch diagrams as they change, start
   `scripts/preview.mjs` and give them the URL.

`SKILL.md` keeps the type index (one short row per type), the loop above, the exit codes, and one
line on the v12 compatibility suffix. Commands are given relative to the skill's own folder, with
an instruction to resolve that folder's absolute path first. Agents usually run in the user's
project, not the skill folder.

### Tests and CI

- New Node tests (`node --test`) for `lib/render.mjs`, `see.mjs` and `preview.mjs`:
  - the three probe diagrams fail with the right line and column;
  - OK output is exactly one line;
  - PNGs are written and are not all one colour (a check against the black-fill regression);
  - Markdown fences map to the right `file:line`;
  - exit codes;
  - preview pushes an update after a file write.
- **Every catalog example must pass `see`** (v13 render plus v12 compat) in CI, with no
  exemptions (the catalog holds v12 syntax only).
- `reference/status.md` is regenerated in CI and must match the committed file.
- The existing Python builder tests keep running, but validate builder output through `see`'s
  renderer instead of `check.sh`. They call `see.mjs` in batch on a temporary Markdown or `.mmd`
  set.
- CI installs from the committed lockfile and sets `MERMAID_SKILL_NODE_MODULES`.
- `tests/test_version.py` keeps working, and `metadata.version` becomes `3.0.0` (MAJOR: `check.sh`
  is removed).

### Docs to update

`SKILL.md` (rewrite), `README.md` (install, testing and the new commands), `reference/ir.md`
(validate with `see`, not `check.sh`), `reference/coverage.md` (CI wording), and every catalog
file's mentions of `check.sh` (a mechanical replace).

## Phase 2 (separate plan, after this ships)

Slim each catalog file to a lean authoring file of about 1–2k tokens: keywords, when to use,
syntax, common features, traps, one typical example, and builder status. The every-feature
examples and full config tables move into a deeper file per type or into test fixtures. CI
still checks every example. `flowchart.md` (30 KB) goes first.

## Decided by the user

- Approach A: the `see` command plus a live-preview server.
- The preview is for both the agent and the user; hot reload serves the user's view.
- Open-source and local only; no paid Mermaid services.
- The priorities are speed, fewer iterations and fewer tokens.
- The skill takes stable and beta status into account (both Mermaid release lines and per-type
  status). How that works above is my design.
- When v12 and v13 disagree, both must pass.
- Focus on v12 now: the skill documents and suggests v12 syntax only. v13-only feature support
  is deferred to a feature issue ([#6](https://github.com/sohampatwardhan/mermaid-skill/issues/6)).
- Design approved on 2026-12-15, with the v13 deferral above.

## My calls (correct any of these)

- `--no-compat` exists for drafting only; the final check always runs both lines.
- The stable pin moves from 12.0.0 to 12.4.1. Type status is generated from the real packages, not
  hand-written.
- PNG output in a user cache dir, not next to the source.
- `check.sh` and `setup-mcp.sh` removed rather than kept as wrappers; version bumped to `3.0.0`.
- `render.py` left as it is.
- Port 4870, localhost only.
- Look-once rule and a `SKILL.md` budget of ≤ 800 tokens.

## Settled after the builder check (my calls)

- **Scope of the 12.4.1 move.** The stable pin, the compatibility parse and the cached reference all
  move to 12.4.1 in this phase: `refresh.sh` runs at the new tag, and docs that say "12.0.0" are
  updated.
  - The test type set stops coming from syntax-page file names, which change between releases
    (12.4.1 adds `grid-layout.md` and `all-examples.md` and drops `examples.md`). It comes from the
    shipped diagram list in `reference/diagram-types.md` instead. `grid-layout` is a layout feature,
    not a type.
  - Types only v13 has (for example `json`) are out of this phase entirely ([#6](https://github.com/sohampatwardhan/mermaid-skill/issues/6)).
- **`SKILL.md` budget.** ≤ 1,200 tokens instead of 800. The index keeps one row per type, but:
  - The Catalog link column goes, because the path is always `reference/catalog/<type>.md`.
  - "Use for" is cut to about five words.
  - A short status column is added.
  - `tests/test_docs.py` is updated to the new columns. The index stays in `SKILL.md`, so there is
    no extra file to read per diagram.
- **What "beta" means in `reference/status.md`.** A type is `beta` on a line if either of these
  holds:
  - only its `-beta` keyword is accepted on that line (from the probe), or
  - the cached upstream syntax page for that line labels it beta or experimental (scraped
    from the page, as C4 and zenuml are).
  
  The generator writes the table, and also rewrites the `Status:` line in each catalog file's
  Keywords section. "Since" versions are kept when the upstream page states them. Nothing about
  status stays hand-written.
- **Builder reliability bar.** It becomes "every accepted IR renders with the beta line and parses
  with the stable line". Checked before writing this: all 117 builder fixtures render under
  13.0.0-beta.6 (and the 100 catalog examples). So `render.py` needs no change for this phase. If
  a later v13 pin breaks a builder, that builder is marked `hand-author-only` under the existing
  rule, rather than changing the pin silently.

## When the two lines disagree (decided by the user: both must pass)

A diagram passes only if it **renders on the beta line and parses on the stable line**. Exit 1 if
either fails.

- The v12 parse runs on every diagram, including those v13 rejects, so a failure always names
  both lines. For example: `FAIL gantt · v13 line 4:8 Invalid date… · v12 ok`, or
  `FAIL radar · v13 ok · v12 line 1: …`. The agent then rewrites into syntax both accept.
- There are no exceptions: the skill documents v12 syntax only.
- The same rule is the reliability bar for the IR builders and the gate for every catalog example
  in CI.

## Left to the builder

- Internal structure of `lib/render.mjs` and the SSE client code.
- The exact text of `SKILL.md`, within the budget and loop above.
- Debounce timing for file events, and how directories are walked.
- The resvg version pin (latest stable at build time).
