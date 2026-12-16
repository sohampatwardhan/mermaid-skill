"""Shared parsers for the skill's Markdown: type set, coverage matrix, catalog files."""

from __future__ import annotations

import importlib.util
import re
import os
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parents[1]
REPO_DIR = SKILL_DIR.parent
REFERENCE = SKILL_DIR / "reference"
SYNTAX_DIR = REFERENCE / "syntax"
CATALOG_DIR = REFERENCE / "catalog"
COVERAGE = REFERENCE / "coverage.md"
SEE = SKILL_DIR / "scripts" / "see.mjs"
NODE = shutil.which("node")

# `see` validates a diagram only if it renders on Mermaid 13.0.0-beta.6 and parses on 12.4.1. Both
# lines are Node packages that scripts/lib/deps.mjs installs once (conftest provisions them, or
# MERMAID_SKILL_DEPS points at a prebuilt tree), so the parse-dependent tests need Node, plus npm unless MERMAID_SKILL_DEPS is set.
HAVE_SEE = bool(NODE and (os.environ.get("MERMAID_SKILL_DEPS") or shutil.which("npm")))

SECTIONS = (
    "Keywords",
    "When to use",
    "Syntax",
    "Features",
    "Configuration and theming",
    "Traps",
    "Complete example",
    "Builder",
)
BUILDER_STATES = ("builder", "hand-author-only")


def load_render():
    """Import scripts/render.py once as module `render` (dataclasses need it in sys.modules)."""
    if "render" in sys.modules:
        return sys.modules["render"]
    spec = importlib.util.spec_from_file_location("render", SKILL_DIR / "scripts" / "render.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["render"] = module
    spec.loader.exec_module(module)
    return module


DIAGRAM_TYPES = REFERENCE / "diagram-types.md"

# Upstream diagram directory -> the skill's type name (the catalog and coverage key).
DIR_TO_TYPE = {
    "agentflow": "agentflow",
    "architecture": "architecture",
    "block": "block",
    "c4": "c4",
    "class": "classDiagram",
    "cynefin": "cynefin",
    "er": "entityRelationshipDiagram",
    "eventmodeling": "eventmodeling",
    "flowchart": "flowchart",
    "gantt": "gantt",
    "git": "gitgraph",
    "info": "info",
    "ishikawa": "ishikawa",
    "kanban": "kanban",
    "mindmap": "mindmap",
    "packet": "packet",
    "pie": "pie",
    "quadrant-chart": "quadrantChart",
    "radar": "radar",
    "railroad": "railroad",
    "requirement": "requirementDiagram",
    "sankey": "sankey",
    "sequence": "sequenceDiagram",
    "state": "stateDiagram",
    "swimlanes": "swimlanes",
    "timeline": "timeline",
    "treeView": "treeView",
    "treemap": "treemap",
    "usecase": "usecase",
    "user-journey": "userJourney",
    "venn": "venn",
    "wardley": "wardley",
    "xychart": "xyChart",
}


def shipped_dirs() -> list[str]:
    """Diagram directories listed as bullets in reference/diagram-types.md."""
    return re.findall(r"^- `([^`]+)`\s*$", DIAGRAM_TYPES.read_text(), re.MULTILINE)


def type_set() -> set[str]:
    """Skill types: one per shipped diagram directory, plus zenuml (an external plugin)."""
    return {DIR_TO_TYPE[d] for d in shipped_dirs()} | {"zenuml"}


def split_row(line: str) -> list[str]:
    """Split one Markdown table row on unescaped pipes."""
    body = line.strip()
    assert body.startswith("|") and body.endswith("|"), line
    cells = re.split(r"(?<!\\)\|", body[1:-1])
    return [cell.strip().replace("\\|", "|") for cell in cells]


def tables(text: str) -> list[list[list[str]]]:
    """Every Markdown table in text, as rows of cells, header first, separator dropped."""
    found: list[list[list[str]]] = []
    current: list[list[str]] = []
    for line in text.splitlines() + [""]:
        if line.strip().startswith("|"):
            cells = split_row(line)
            if all(re.fullmatch(r":?-{3,}:?", cell) for cell in cells):
                continue
            current.append(cells)
        elif current:
            found.append(current)
            current = []
    return found


def unticked(cell: str) -> str:
    return cell.strip().strip("`")


@dataclass
class CoverageRow:
    type_id: str
    keywords: list[str]
    catalog: str
    builder: str
    tests: str
    gaps: str


def coverage_rows() -> list[CoverageRow]:
    text = COVERAGE.read_text()
    for table in tables(text):
        if table[0] == ["Type", "Keywords", "Catalog", "Builder", "Tests", "Gaps"]:
            rows = []
            for cells in table[1:]:
                assert len(cells) == 6, cells
                link = re.fullmatch(r"\[[^\]]+\]\(([^)]+)\)", cells[2])
                rows.append(
                    CoverageRow(
                        type_id=unticked(cells[0]),
                        keywords=[unticked(k) for k in cells[1].split(",") if k.strip()],
                        catalog=link.group(1) if link else cells[2],
                        builder=cells[3],
                        tests=cells[4],
                        gaps=cells[5],
                    )
                )
            return rows
    raise AssertionError("coverage.md has no Type | Keywords | Catalog | Builder | Tests | Gaps table")


def sections(text: str) -> dict[str, str]:
    """H2 sections of a catalog file, in order, keyed by heading."""
    out: dict[str, str] = {}
    current = None
    in_fence = False
    for line in text.splitlines():
        if line.startswith("```"):
            in_fence = not in_fence
        if not in_fence and line.startswith("## "):
            current = line[3:].strip()
            out[current] = ""
            continue
        if current is not None:
            out[current] += line + "\n"
    return out


def feature_ids(text: str) -> list[str]:
    """Feature ids from the first table of the Features section."""
    body = sections(text).get("Features", "")
    found = tables(body)
    assert found, "Features section has no table"
    header, *rows = found[0]
    assert header[:3] == ["Feature id", "Construct", "Snippet"], header
    return [unticked(row[0]) for row in rows]


def builder_state(text: str) -> str:
    """First backticked word of the Builder section."""
    body = sections(text).get("Builder", "")
    match = re.search(r"`([a-z-]+)`", body)
    return match.group(1) if match else ""


def run_see_markdown(*files: Path, timeout: int = 600) -> subprocess.CompletedProcess:
    """Run `node scripts/see.mjs` once per file; the result merges stdout and stderr in order.

    --no-png skips rasterising (about 85% of see's time) while keeping the v13 render and v12 parse;
    --out is a throwaway directory, so the suite never writes to the user's cache. The
    return code is the highest per-file code (0 only if every file passed).
    """
    stdout, stderr, code = [], [], 0
    with tempfile.TemporaryDirectory() as out:
        for file in files:
            result = subprocess.run(
                [NODE or "node", str(SEE), str(file), "--no-png", "--out", out],
                capture_output=True, text=True, timeout=timeout,
            )
            stdout.append(result.stdout)
            stderr.append(result.stderr)
            code = max(code, result.returncode)
    return subprocess.CompletedProcess(["see", *map(str, files)], code, "".join(stdout), "".join(stderr))
