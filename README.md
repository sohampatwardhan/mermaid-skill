# Mermaid Skill

[![skills.sh](https://skills.sh/b/sohampatwardhan/mermaid-skill)](https://skills.sh/sohampatwardhan/mermaid-skill)

An [Agent Skills](https://agentskills.io/specification)-compatible skill for authoring,
validating, and deterministically generating [Mermaid](https://mermaid.js.org/) diagrams. Built
for Claude Code, and portable to any tool that reads the open `SKILL.md` format. The skill is
named `mermaid`; [`mermaid/SKILL.md`](mermaid/SKILL.md) is a lean index that points at one
catalog file per diagram type.

- **One catalog file per type.** Every open-source Mermaid 12.4.1 diagram type has a file under
  `mermaid/reference/catalog/` with its syntax, every feature, config and theming, traps, and a
  complete worked example. An agent picks a type from the index and loads only that file. The
  cached upstream pages stay in `mermaid/reference/syntax/`, pinned to the `mermaid@12.4.1` tag.
- **Never presented unverified.** Every diagram is validated with `scripts/see.mjs`. It renders
  the source with Mermaid 13.0.0-beta.6 (a PNG the agent can look at) and parses it with the
  stable Mermaid 12.4.1, and it passes only if both succeed. The agent fixes errors from the
  failing line and column, looks at the result once, and puts the fence in the note. CI runs it
  on every example in every catalog file.
- **A live preview for you.** `scripts/preview.mjs` serves the diagrams in a file or folder on
  localhost and reloads them when the files change.
- **Optional, reliable generation from structured data.** When a diagram's content is already
  structured data, `mermaid/scripts/render.py` generates the exact Mermaid source from a small
  JSON intermediate representation (IR) — see [`mermaid/reference/ir.md`](mermaid/reference/ir.md).
  A type keeps a builder only where it is 100% reliable: every accepted IR renders on Mermaid
  13.0.0-beta.6 and parses on 12.4.1, and anything it cannot represent is rejected with a JSON path rather than
  guessed. The checked matrix of every type, its keywords, its builder, and its tests is
  [`mermaid/reference/coverage.md`](mermaid/reference/coverage.md).

## Install

### With the `skills` CLI

The skill is listed on [skills.sh](https://skills.sh/sohampatwardhan/mermaid-skill/mermaid). Install with the [`skills` CLI](https://github.com/vercel-labs/skills) (Node.js 22.20 or later). It records the source, so `npx skills update` keeps the skill current:

```bash
# Global install for every agent the CLI detects
npx skills add sohampatwardhan/mermaid-skill -g

# Or only for chosen agents
npx skills add sohampatwardhan/mermaid-skill -g -a claude-code -a codex

# Update later
npx skills update -g
```

### By hand

The [`mermaid/`](mermaid/) folder in this repository *is* the Agent Skill package — copy it
as-is into your tool's Agent Skills directory (e.g. `~/.claude/skills/mermaid/`,
`~/.agents/skills/mermaid/` — see the [Agent Skills spec](https://agentskills.io/specification)
for every supported tool's path). Nothing outside `mermaid/` (this README, the license, CI) is
part of the installed skill.

## Commands

The examples run from the repository root; from anywhere else, use the absolute path of the
skill folder's `scripts/`. Both need Node 22+. The first
run installs the two pinned Mermaid lines into a per-user cache; set `MERMAID_SKILL_DEPS` to use a
prebuilt tree.

### `see`

```bash
node mermaid/scripts/see.mjs <file.mmd|file.md|-> [--ascii] [--no-compat] [--no-png] [--out DIR]
```

Validates one `.mmd` file, every `mermaid` fence in a `.md` file, or stdin (`-`). Each diagram is
rendered on Mermaid 13.0.0-beta.6 and parsed on 12.4.1; it passes only if both succeed.

- `--ascii` also prints a text view for the types that have one.
- `--no-compat` skips the 12.4.1 parse (the `v12` part).
- `--no-png` renders and parses but writes no PNG (the test suite uses it).
- `--out DIR` writes the PNGs into `DIR` (default: `${XDG_CACHE_HOME:-~/.cache}/mermaid-skill/see/`).

One line per diagram. A pass is `OK <type> · <ms> ms · <png>[ · beta type] · v12 ok`. A failure is
`FAIL <type> · v13 <line>:<col> <message> · v12 …` followed by an excerpt and a caret. An empty
fence prints `FAIL empty · v13 empty diagram`, with no `v12` part. Exit codes: `0` all pass, `1`
any failure, `2` bad input or no fences, `3` no usable renderer.

The skill's content is Mermaid 12 syntax. Syntax that only v13 has is out of scope and tracked in
[issue #6](https://github.com/sohampatwardhan/mermaid-skill/issues/6). Which types are stable or
beta on 12.4.1 is in [`mermaid/reference/status.md`](mermaid/reference/status.md).

### `preview`

```bash
node mermaid/scripts/preview.mjs <file|dir>... [--port N]
```

Serves a live preview on `127.0.0.1` for you to watch, and prints
`preview: http://127.0.0.1:<port> — watching <k> files`. Edits to the watched files re-render in
the browser. Ctrl-C stops it.

## Testing

```bash
node --test mermaid/tests/node/*.test.mjs
node mermaid/scripts/status.mjs --check
cd mermaid && python3 -m pytest tests/ -q
```

The Node tests cover the renderer, `see` and `preview`. `status.mjs --check` fails if
`reference/status.md` or the catalog `Status:` lines are out of date. The pytest suite validates
every builder fixture and every catalog example through `see`. GitHub Actions runs the same
commands on Node 22 from the committed lockfile.

## Versioning

The skill declares its version in [`mermaid/SKILL.md`](mermaid/SKILL.md) frontmatter under
`metadata.version`, as a quoted [SemVer 2.0.0](https://semver.org) string. CI
(`tests/test_version.py`) fails if any `SKILL.md` is missing that version or carries a value
that is not valid SemVer. Bump it with every change that ships:

- **PATCH** (`x.y.Z`) — a fix that changes nothing an agent relies on: a corrected example, a
  typo, a clarified trap, a non-breaking CI or test change.
- **MINOR** (`x.Y.0`) — new guidance that is backwards compatible: a new catalog file, a new
  builder, additional features or keywords, a new diagram type.
- **MAJOR** (`X.0.0`) — a breaking change to the skill's layout or contract: renaming or
  removing catalog files, changing the index shape, or removing a builder an IR relied on.

## License

MIT — see [LICENSE](LICENSE).
