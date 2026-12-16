"""SKILL.md is a lean index (Requirement 2) and README documents install (Requirement 7)."""

from __future__ import annotations

import json
import re
from pathlib import Path

from skill_docs import REFERENCE, REPO_DIR, SKILL_DIR, coverage_rows, split_row, tables, type_set

SKILL = SKILL_DIR / "SKILL.md"
README = REPO_DIR / "README.md"
REMOVED = ("type-cheatsheets.md", "ir-catalog.md", "iso-5807-flowcharts.md")


def frontmatter(text: str) -> dict[str, str]:
    assert text.startswith("---\n")
    block = text.split("---\n", 2)[1]
    out = {}
    for line in block.splitlines():
        if ":" in line and not line.startswith(" "):
            key, value = line.split(":", 1)
            out[key.strip()] = value.strip()
    return out


def index_rows() -> list[list[str]]:
    for table in tables(SKILL.read_text()):
        if table[0] == ["Type", "Keywords", "Status", "Use for"]:
            return table[1:]
    raise AssertionError("SKILL.md has no Type | Keywords | Status | Use for index")


# --- Requirement 2 --------------------------------------------------------------------------


def test_name_is_mermaid_and_folder_is_mermaid() -> None:
    assert frontmatter(SKILL.read_text())["name"] == "mermaid"
    assert SKILL_DIR.name == "mermaid"


def test_skill_within_token_budget() -> None:
    assert len(SKILL.read_text()) <= 4800


def test_description_triggers_on_user_intent() -> None:
    desc = frontmatter(SKILL.read_text())["description"]
    assert len(desc) <= 300, len(desc)
    for word in ("diagrams?", "fix", "validate", "PNG", "fails to render", "flowchart", "sequence",
                 "class", "ER", "gantt"):
        assert re.search(rf"\b{word}\b", desc), f"description lacks {word!r}"
    for script in ("scripts/see.mjs", "scripts/preview.mjs"):
        assert script in desc, f"description lacks {script}"


def test_version_is_3_0_0() -> None:
    match = re.search(r'^  version: "([^"]+)"$', SKILL.read_text(), re.M)
    assert match and match.group(1) == "3.0.0"


def test_index_columns() -> None:
    status = json.loads((SKILL_DIR / "scripts" / "status.json").read_text())["types"]
    rows = index_rows()
    types = [row[0] for row in rows]
    assert len(types) == len(set(types)), "duplicate index rows"
    assert set(types) == type_set(), f"missing: {sorted(type_set() - set(types))}; extra: {sorted(set(types) - type_set())}"
    for row in rows:
        assert len(row) == 4, row
        assert row[2] == status[row[0]]["status"], f"{row[0]}: Status {row[2]!r} != status.json"
        assert row[3] and len(row[3].split()) <= 5, f"{row[0]}: Use for must be 1-5 words: {row[3]!r}"
        assert (SKILL_DIR / "reference" / "catalog" / f"{row[0]}.md").exists(), f"{row[0]}: no catalog file"


def test_index_keywords_match_coverage() -> None:
    by_type = {row.type_id: row for row in coverage_rows()}
    for row in index_rows():
        listed = {k.strip().strip("`") for k in re.split(r",|…", row[1]) if k.strip() and k.strip() != "`"}
        keywords = set(by_type[row[0]].keywords)
        # The index may abbreviate a long keyword list, but every keyword it names must be real.
        bogus = listed - keywords - {"graph"}  # `graph` is the documented flowchart alias
        assert not bogus, f"{row[0]} index names unknown keyword(s): {bogus}"


def test_no_per_type_syntax_beyond_the_index() -> None:
    # No column-0 ```mermaid fence in SKILL.md: it routes, it does not teach syntax.
    assert not re.search(r"^```mermaid\s*$", SKILL.read_text(), re.M)


def test_skill_states_the_loop() -> None:
    text = SKILL.read_text()
    for needle in ("scripts/see.mjs", "--ascii", "scripts/preview.mjs", "unverified", "v12", "beta"):
        assert needle in text, f"SKILL.md does not mention {needle}"


def test_no_check_sh_anywhere() -> None:
    skip = {"node_modules", "deps", "__pycache__", ".pytest_cache"}
    paths = [README] + [
        p for p in SKILL_DIR.rglob("*")
        if p.is_file() and not skip & set(p.relative_to(SKILL_DIR).parts) and p.suffix != ".png"
    ]
    for path in paths:
        if path == Path(__file__):
            continue
        text = path.read_text(errors="ignore")
        for needle in ("check.sh", "setup-mcp"):
            assert needle not in text, f"{path} still mentions {needle}"


def test_removed_files_are_absent_and_unlinked() -> None:
    for name in REMOVED:
        assert not (REFERENCE / name).exists(), f"{name} should be deleted"
    for path in list(SKILL_DIR.rglob("*.md")) + [README]:
        text = path.read_text()
        for name in REMOVED:
            assert name not in text, f"{path} still links {name}"


# --- Requirement 7 --------------------------------------------------------------------------


def test_readme_documents_both_skills_commands() -> None:
    text = README.read_text()
    assert "npx skills add sohampatwardhan/mermaid-skill -g" in text
    assert "npx skills update" in text and "-g" in text


def test_readme_names_the_skill_and_links_index_and_coverage() -> None:
    text = README.read_text()
    assert "`mermaid`" in text
    assert "mermaid/SKILL.md" in text
    assert "mermaid/reference/coverage.md" in text
