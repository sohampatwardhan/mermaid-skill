---
name: mermaid
description: Write, fix and validate Mermaid diagrams (flowchart, sequence, class, ER, gantt, C4, mindmap, pie, any Mermaid 12 type) in Markdown notes, or a block that fails to render. Renders to a PNG with scripts/see.mjs, parse-checks on v12; scripts/preview.mjs gives users a live preview.
metadata:
  author: sohampatwardhan
  version: "3.0.0"
---

# Mermaid

Mermaid lives in a Markdown ```` ```mermaid ```` fence; the viewer renders it. Resolve this skill folder's absolute path first (the folder holding this file) and run `node <skill>/scripts/see.mjs`, not a relative path. Needs Node 22+.

## Loop

1. Pick the type from the index; open only `<skill>/reference/catalog/<type>.md`. If its Builder section says `builder` and the content is structured data, `<skill>/scripts/render.py` (see [reference/ir.md](reference/ir.md)) is an optional shortcut.
2. Write the diagram to a file, or into the note.
3. Run `node <skill>/scripts/see.mjs <file.mmd|file.md|->`. It renders on Mermaid 13 beta (PNG) and parses on 12.4.1. Fix from the `FAIL` lines alone; do not open images while it fails.
4. On `OK`, look once: add `--ascii` for a text view, or open the PNG if the type has none. Look again only after a layout change.
5. Put the fence in the note. If the user wants to watch diagrams change, run `node <skill>/scripts/preview.mjs <file|dir>...` (`--port N`), give them the printed `http://127.0.0.1:<port>` URL, and open it in a browser pane if the host has one. It is for the user; never read it yourself.

Exit codes: 0 all pass, 1 a failure, 2 bad input or no fences, 3 no usable renderer. If `see` exits 3, deliver the source and say once that it is unverified.

A diagram passes only if v13 renders it and v12 parses it. `OK` lines end with `v12 ok`; a `FAIL` shows the v13 `line:col` and the v12 result. Write v12 syntax only.

## Beta types

Status is for v12.4.1; a `-beta` keyword does not make a type beta, so trust Status. Prefer a stable type. If you use a `beta` type, tell the user once that it is beta in v12 and may not render in older viewers.

## Index

| Type | Keywords | Status | Use for |
|---|---|---|---|
| flowchart | `flowchart`, `graph` | stable | steps, decisions, boxes-and-arrows |
| sequenceDiagram | `sequenceDiagram` | stable | messages between participants over time |
| classDiagram | `classDiagram` | stable | UML classes and relationships |
| stateDiagram | `stateDiagram-v2`, `stateDiagram` | stable | states and transitions |
| entityRelationshipDiagram | `erDiagram` | stable | entities and cardinality |
| gantt | `gantt` | stable | dated schedule with dependencies |
| timeline | `timeline` | stable | chronology of events |
| userJourney | `journey` | stable | task steps with satisfaction scores |
| gitgraph | `gitGraph` | stable | branches, commits, merges |
| kanban | `kanban` | stable | cards in workflow columns |
| mindmap | `mindmap` | stable | ideas around one centre |
| pie | `pie` | stable | proportions of one whole |
| quadrantChart | `quadrantChart` | stable | items on a 2x2 grid |
| xyChart | `xychart`, `xychart-beta` | stable | bar and line charts |
| sankey | `sankey`, `sankey-beta` | stable | quantities flowing source to target |
| radar | `radar-beta` | beta | entities across shared dimensions |
| treemap | `treemap-beta`, `treemap` | beta | sized nested hierarchy |
| venn | `venn-beta` | beta | overlap between sets |
| c4 | `C4Context` … `C4Deployment` | stable | software architecture by C4 level |
| architecture | `architecture-beta` | beta | cloud or CI/CD topology |
| block | `block`, `block-beta` | stable | hand-placed box grid |
| packet | `packet`, `packet-beta` | stable | bit-level packet layout |
| requirementDiagram | `requirementDiagram` | stable | SysML requirements and links |
| agentflow | `agentflow-beta` | stable | agentic workflow of tasks |
| usecase | `usecase-beta` | beta | UML actors and use cases |
| swimlanes | `swimlane-beta` | beta | process split into lanes |
| wardley | `wardley-beta` | beta | value chain by evolution |
| cynefin | `cynefin-beta` | beta | problems by Cynefin domain |
| eventmodeling | `eventmodeling` | stable | Event Modeling timeline frames |
| ishikawa | `ishikawa-beta`, `ishikawa` | beta | fishbone cause and effect |
| treeView | `treeView-beta` | beta | directory-like tree |
| railroad | `railroad-ebnf-beta`, `railroad-abnf-beta` | beta | EBNF/ABNF grammar railroad |
| zenuml | `zenuml` | stable | code-like sequence diagram |
| info | `info` | stable | running Mermaid version |

Full matrix: [reference/coverage.md](reference/coverage.md); status: [reference/status.md](reference/status.md).
