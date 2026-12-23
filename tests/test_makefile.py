"""Tests for `make lint`."""

import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

MAKE = shutil.which("make")
MAKEFILE = Path(__file__).parent.parent / "Makefile"

pytestmark = pytest.mark.skipif(MAKE is None, reason="needs make")

# Every command `make lint` runs, in its order, as the stubs below log them
LINT_COMMANDS = [
    "python -m flown.obfuscate data --check",
    "python -m flown.obfuscate flights --check",
    "python -m flown.obfuscate tests/fixtures/visual --check",
    "python scripts/pre_push.py --range upstream/main HEAD",
    "ruff check .",
    "ruff format --check .",
    "mypy .",
    "npm run typecheck",
    "npm run typecheck:tests",
    "npm run lint",
    "npm run lint:unused",
    "npm run format:check",
    "zizmor --min-severity medium .github",
    "end-of-file-fixer a.txt",
    "trailing-whitespace-fixer --markdown-linebreak-ext=md a.txt",
    "check-merge-conflict --assume-in-merge a.txt",
    "check-toml a.txt",
    "check-yaml a.txt",
    "typos",
    "uv lock --check",
    "python scripts/check_pins.py --online",
]


class TestMakeLint:
    @pytest.fixture
    def lint(self, tmp_path):
        """Run make in a copy of its own, with every tool a stub that logs
        its call and exits with the given status. Returns the status of make
        and the calls."""
        shutil.copy(MAKEFILE, tmp_path / "Makefile")
        tools = tmp_path / "tools"
        tools.mkdir()
        log = tmp_path / "log"

        def stub(name, script):
            path = tools / name
            path.write_text(f"#!/bin/sh\n{script}\n", encoding="utf-8")
            path.chmod(0o755)

        def run(tool_status, *arguments, git=None):
            for name in {command.split()[0] for command in LINT_COMMANDS}:
                stub(name, f'echo "{name} $*" >> "{log}"; exit {tool_status}')
            stub(
                "git",
                f'exec "{git}" "$@"'
                if git
                else r"case $1 in grep | ls-files) printf 'a.txt\0' ;; esac",
            )
            assert MAKE is not None
            result = subprocess.run(  # noqa: S603
                [MAKE, "-C", str(tmp_path), *arguments],
                env={**os.environ, "PATH": f"{tools}{os.pathsep}{os.environ['PATH']}"},
                capture_output=True,
                text=True,
                check=False,
            )
            calls = log.read_text(encoding="utf-8").splitlines()
            return result.returncode, [call.strip() for call in calls]

        return run

    def test_a_failing_check_hides_no_other(self, lint):
        """As in CI, where one run reports all of them."""
        status, calls = lint(1, "lint", "INPUT_DIR=flights", "LINT_BASE=upstream/main")

        assert status != 0
        assert calls == LINT_COMMANDS

    def test_it_passes_when_every_check_does(self, lint):
        status, calls = lint(0, "lint", "INPUT_DIR=flights", "LINT_BASE=upstream/main")

        assert status == 0
        assert calls == LINT_COMMANDS

    def test_one_check_runs_alone(self, lint):
        assert lint(0, "lint-mypy") == (0, ["mypy ."])

    def test_the_fixers_leave_the_aircraft_names_out(self, lint, tmp_path):
        """aircraft.json is written by hand next to the flights, and a copy
        keeps its own outside data/."""
        git = shutil.which("git")
        assert git is not None
        for name in ("data/a.txt", "flights/1_DEABC_DA20.kml", "notes.txt"):
            path = tmp_path / name
            path.parent.mkdir(exist_ok=True)
            path.write_text("text\n", encoding="utf-8")
        (tmp_path / "flights/aircraft.json").write_text("{}", encoding="utf-8")
        for command in (["init", "-q"], ["add", "data", "flights", "notes.txt"]):
            subprocess.run([git, "-C", str(tmp_path), *command], check=True)  # noqa: S603

        status, calls = lint(0, "lint-files", git=git)

        assert status == 0
        assert calls[:2] == [
            "end-of-file-fixer notes.txt",
            "trailing-whitespace-fixer --markdown-linebreak-ext=md notes.txt",
        ]

    def test_no_check_is_left_out_of_the_list(self):
        """A lint-* target LINT_CHECKS does not name would never run."""
        text = MAKEFILE.read_text(encoding="utf-8")
        listed = re.search(r"^LINT_CHECKS := ((?:.*\\\n)*.*)$", text, re.MULTILINE)
        assert listed is not None
        targets = re.findall(r"^(lint-[a-z-]+):", text, re.MULTILINE)

        assert sorted(targets) == sorted(listed.group(1).replace("\\", " ").split())
