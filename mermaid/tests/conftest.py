"""Provision the two pinned Mermaid dependency lines once for the whole test session.

`see` renders with Mermaid 13.0.0-beta.6 and parses with 12.4.1 (both Node packages). Installing
them once here, before any test runs, keeps the parse-dependent tests fast and race-free: it runs
`node scripts/lib/deps.mjs --ensure`, then exports MERMAID_SKILL_DEPS so every `see` subprocess
reads the same <dir>/{beta,stable}/node_modules and skips its own install. If MERMAID_SKILL_DEPS
is already set (CI points it at its `npm ci` install), this does nothing.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

SKILL_DIR = Path(__file__).resolve().parents[1]
DEPS = SKILL_DIR / "scripts" / "lib" / "deps.mjs"


def pytest_configure(config) -> None:
    if os.environ.get("MERMAID_SKILL_DEPS"):
        return
    node = shutil.which("node")
    if not node or not shutil.which("npm"):
        return  # Parse-dependent tests skip themselves via HAVE_SEE.
    result = subprocess.run([node, str(DEPS), "--ensure"], capture_output=True, text=True, timeout=900)
    if result.returncode != 0:
        # Stop here with the installer's own message instead of letting every `see` retry it.
        message = (result.stderr or result.stdout).strip() or "deps.mjs --ensure failed"
        pytest.exit(f"mermaid deps install failed (exit {result.returncode}): {message}", returncode=result.returncode)
    paths = json.loads(result.stdout.strip().splitlines()[-1])
    beta, stable = Path(paths["beta"]), Path(paths["stable"])
    os.environ["MERMAID_SKILL_DEPS"] = str(beta.parent.parent)
