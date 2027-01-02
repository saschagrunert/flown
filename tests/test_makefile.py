"""Tests for the targets of the Makefile that a mistake would break unseen."""

import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

MAKE = shutil.which("make")
MAKEFILE = Path(__file__).parent.parent / "Makefile"

pytestmark = pytest.mark.skipif(MAKE is None, reason="needs make")

IMAGE = "mcr.microsoft.com/playwright:v1.2.3-noble@sha256:abc"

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


def _stubs(tools, log, scripts):
    """Executables that log their call, each with its script after that."""
    tools.mkdir()
    for name, script in scripts.items():
        path = tools / name
        path.write_text(
            f'#!/bin/sh\necho "{name} $*" >> "{log}"\n{script}\n', encoding="utf-8"
        )
        path.chmod(0o755)


class TestPlaywrightTargets:
    """`make e2e`, `make visual` and `make visual-update`."""

    @pytest.fixture
    def run(self, tmp_path):
        """The commands of a target, with every tool a stub; the runtime says
        which one it is."""
        shutil.copy(MAKEFILE, tmp_path / "Makefile")
        image = tmp_path / ".github" / "images" / "playwright"
        image.mkdir(parents=True)
        (image / "Dockerfile").write_text(
            f"# The image\nFROM {IMAGE}\n", encoding="utf-8"
        )
        log = tmp_path / "log"

        def run(version, *arguments):
            _stubs(
                tmp_path / "tools",
                log,
                {"npm": "", "python": "", "runtime": f'echo "{version}"'},
            )
            assert MAKE is not None
            subprocess.run(  # noqa: S603
                [MAKE, "-C", str(tmp_path), "CONTAINER_RUNTIME=runtime", *arguments],
                env={
                    **os.environ,
                    "PATH": f"{tmp_path / 'tools'}{os.pathsep}{os.environ['PATH']}",
                },
                capture_output=True,
                check=True,
            )
            calls = log.read_text(encoding="utf-8").splitlines()
            return [call for call in calls if call != "runtime --version"]

        return run

    def test_the_site_is_built_before_the_tests_run(self, run, tmp_path):
        build, site, tests = run("podman version 6.0.0", "e2e")

        assert build == "npm run build"
        assert site == "python -m flown data --output-dir docs"
        assert "--userns=keep-id" in tests
        assert f"-v {tmp_path}:/work" in tests
        assert tests.endswith(
            f" {IMAGE} npx playwright test --project=desktop --project=mobile "
            "--project=webkit --project=webkit-desktop"
        )

    def test_docker_has_no_user_namespace_to_keep(self, run):
        tests = run("Docker version 29.1.0", "e2e", "E2E_ARGS=--project=mobile")[-1]

        assert "--userns" not in tests
        assert f"--user {os.getuid()}:{os.getgid()}" in tests
        assert tests.endswith("playwright test --project=mobile")

    @pytest.mark.parametrize(
        ("target", "options"), [("visual", ""), ("visual-update", "=all")]
    )
    def test_the_snapshots_are_of_the_fixture_site(self, run, target, options):
        build, site, tests = run("podman version 6.0.0", target)

        assert build == "npm run build"
        assert site == "python scripts/build_visual_site.py"
        assert f"{IMAGE} npx playwright test --project=visual --project=visual" in tests
        assert tests.endswith("--update-snapshots=all") == bool(options)

    def test_every_project_has_a_target(self):
        """A project added to playwright.config.ts would never run there."""
        config = (MAKEFILE.parent / "playwright.config.ts").read_text(encoding="utf-8")
        projects = set(re.findall(r'^\s+name: "([\w-]+)"', config, re.MULTILINE))
        text = MAKEFILE.read_text(encoding="utf-8")

        assert projects
        assert set(re.findall(r" --project=([\w-]+)", text)) == projects


class TestWarnWithoutHook:
    """What `make build`, `obfuscate` and `check-obfuscation` say in a clone
    whose pushes nothing checks."""

    WARNING = "warning: no pre-push hook checks the new flights of data"

    @pytest.fixture
    def clone(self, tmp_path, monkeypatch):
        """A repository with a flight the remote has."""
        for path in ("/.dockerenv", "/run/.containerenv"):
            if Path(path).exists():
                pytest.skip("says nothing in a container")
        monkeypatch.delenv("CI", raising=False)
        monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
        monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
        for name in ("AUTHOR", "COMMITTER"):
            monkeypatch.setenv(f"GIT_{name}_NAME", "Test")
            monkeypatch.setenv(f"GIT_{name}_EMAIL", "test@example.com")
        clone = tmp_path / "clone"
        (clone / "data").mkdir(parents=True)
        shutil.copy(MAKEFILE, clone / "Makefile")
        (clone / "data" / "1_DEABC_DA20.kml").write_text("<kml/>", encoding="utf-8")
        self._git(clone, "init", "-q", "-b", "main")
        self._git(clone, "add", "data")
        self._git(clone, "commit", "-qm", "c")
        self._git(clone, "update-ref", "refs/remotes/origin/main", "HEAD")
        return clone

    @staticmethod
    def _git(clone, *args):
        git = shutil.which("git")
        assert git is not None
        subprocess.run([git, "-C", str(clone), *args], check=True)  # noqa: S603

    @staticmethod
    def _warning(clone, *arguments):
        """What the target prints; it never fails."""
        assert MAKE is not None
        result = subprocess.run(  # noqa: S603
            [MAKE, "-sC", str(clone), "warn-without-hook", *arguments],
            capture_output=True,
            text=True,
            check=True,
        )
        assert result.stdout == ""
        return result.stderr

    def _add_a_flight(self, clone, directory="data"):
        flight = clone / directory / "2_DEABC_DA20.KML"
        flight.parent.mkdir(exist_ok=True)
        flight.write_text("<kml/>", encoding="utf-8")

    def test_a_new_flight_is_warned_of_until_it_is_pushed(self, clone):
        self._add_a_flight(clone)
        assert self._warning(clone).startswith(self.WARNING)
        assert self._warning(clone).count("\n") == 1

        self._git(clone, "add", "data")
        self._git(clone, "commit", "-qm", "c")
        assert self._warning(clone).startswith(self.WARNING)

        self._git(clone, "update-ref", "refs/remotes/origin/main", "HEAD")
        assert self._warning(clone) == ""

    def test_a_name_git_quotes_is_warned_of(self, clone):
        (clone / "data" / "Rundflug Köln.kml").write_text("<kml/>", encoding="utf-8")

        assert self._warning(clone).startswith(self.WARNING)

    def test_the_flights_of_a_fresh_clone_are_public_already(self, clone):
        assert self._warning(clone) == ""

    def test_a_directory_of_its_own(self, clone, tmp_path):
        self._add_a_flight(clone, "flights")
        self._add_a_flight(tmp_path, "elsewhere")

        assert "flights of flights for" in self._warning(clone, "INPUT_DIR=flights")
        assert self._warning(clone, "INPUT_DIR=../elsewhere") == ""

    def test_the_hook_of_make_hooks_silences_it(self, clone):
        self._add_a_flight(clone)
        hook = clone / ".git" / "hooks" / "pre-push"
        hook.parent.mkdir(exist_ok=True)
        hook.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        hook.chmod(0o755)
        assert self._warning(clone).startswith(self.WARNING)

        shutil.copy(MAKEFILE.parent / "scripts" / "pre-push-hook", hook)
        hook.chmod(0o755)
        assert self._warning(clone) == ""

        # git runs no hook that is not executable
        hook.chmod(0o644)
        assert self._warning(clone).startswith(self.WARNING)

        # What an older `make hooks` made, and a hook that calls the check
        hook.unlink()
        hook.symlink_to(MAKEFILE.parent / "scripts" / "pre_push.py")
        assert self._warning(clone) == ""
        hook.unlink()
        hook.write_text('#!/bin/sh\n. scripts/pre-push-hook "$@"\n', encoding="utf-8")
        hook.chmod(0o755)
        assert self._warning(clone) == ""

    def test_ci_and_a_copy_without_git_are_left_alone(self, clone, monkeypatch):
        self._add_a_flight(clone)
        monkeypatch.setenv("CI", "true")
        assert self._warning(clone) == ""

        monkeypatch.delenv("CI")
        (clone / ".git").rename(clone / "no-git")
        assert self._warning(clone) == ""

    def test_the_targets_that_read_the_flights_ask(self):
        text = MAKEFILE.read_text(encoding="utf-8")
        asking = re.findall(
            r"^([\w-]+):[^#\n]* warn-without-hook\b", text, re.MULTILINE
        )

        assert asking == ["build", "obfuscate", "check-obfuscation"]
