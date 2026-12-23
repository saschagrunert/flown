"""Tests for the shell of .github/workflows/test.yml that nothing else runs.

Against real repositories, as a shallow checkout is what these steps are for.
"""

import os
import shutil
import subprocess
import textwrap
from pathlib import Path

import pytest

WORKFLOW = Path(__file__).parent.parent / ".github" / "workflows" / "test.yml"

GIT = shutil.which("git")
BASH = shutil.which("bash")
pytestmark = pytest.mark.skipif(
    GIT is None or BASH is None, reason="needs git and bash"
)


def _script(step: str) -> str:
    """The ``run`` of a step, by its name.

    Read line by line, as no YAML parser is among the test dependencies: the
    lines under ``run: |`` that are indented deeper than it.
    """
    lines = iter(WORKFLOW.read_text(encoding="utf-8").splitlines())
    for line in lines:
        if line.strip() == f"- name: {step}":
            break
    for line in lines:
        assert not line.strip().startswith("- name:"), f"{step} runs no script"
        if line.strip() == "run: |":
            indent = len(line) - len(line.lstrip())
            break
    script = []
    for line in lines:
        if line.strip() and len(line) - len(line.lstrip()) <= indent:
            break
        script.append(line)
    return textwrap.dedent("\n".join(script))


def git(repo: Path, *args: str) -> str:
    assert GIT is not None
    return subprocess.run(  # noqa: S603
        [GIT, *args], cwd=repo, capture_output=True, text=True, check=True
    ).stdout.strip()


class TestFetchTheCommitThePushIsMadeTo:
    """What the checks of the lint job compare a push with (BASE)."""

    @pytest.fixture(autouse=True)
    def isolated_git(self, monkeypatch):
        """Keep the user's git configuration (signing, hooks) out of the tests."""
        monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
        monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
        for name in ("AUTHOR", "COMMITTER"):
            monkeypatch.setenv(f"GIT_{name}_NAME", "Test")
            monkeypatch.setenv(f"GIT_{name}_EMAIL", "test@example.com")

    @pytest.fixture
    def commits(self, tmp_path):
        """The commits of the remote, the oldest first."""
        remote = tmp_path / "remote"
        (remote / ".github").mkdir(parents=True)
        git(remote, "init", "-q", "-b", "main")
        (remote / ".github" / "test.yml").write_text("on: push\n", encoding="utf-8")
        shas = []
        for number in range(5):
            (remote / "notes.md").write_text(f"{number}\n", encoding="utf-8")
            git(remote, "add", ".")
            git(remote, "commit", "-qm", str(number))
            shas.append(git(remote, "rev-parse", "HEAD"))
        return shas

    @pytest.fixture
    def checkout(self, tmp_path, commits):
        """The checkout of the lint job, two commits deep."""
        url = (tmp_path / "remote").as_uri()
        git(tmp_path, "clone", "-q", "--depth=2", url, "checkout")
        return tmp_path / "checkout"

    @staticmethod
    def _fetch(checkout, base):
        """Run the step as a runner does; what it printed."""
        assert BASH is not None
        script = _script("Fetch the commit the push is made to")
        return subprocess.run(  # noqa: S603
            [BASH, "-e", "-c", script],
            cwd=checkout,
            env={
                **os.environ,
                "BASE": base,
                "GH_TOKEN": "token",
                "GITHUB_SERVER_URL": "https://github.com",
            },
            capture_output=True,
            text=True,
            check=True,
        ).stdout

    def test_a_push_of_several_commits(self, commits, checkout):
        """The step used to be missing: the pins and the workflows were checked
        as if everything had changed, which the calendar alone can fail."""
        base = commits[1]

        assert self._fetch(checkout, base) == ""

        # What the audit of the workflows and check_pins.py --base ask
        git(checkout, "diff", "--quiet", base, "HEAD", "--", ".github")
        assert git(checkout, "show", f"{base}:notes.md") == "1"
        # The check of every commit pushed gets the history after it
        git(checkout, "fetch", "-q", "--unshallow", "origin", commits[-1], base)
        assert git(checkout, "rev-list", "--count", f"{base}..HEAD") == "3"

    def test_a_push_of_one_commit_fetches_nothing(self, tmp_path, commits, checkout):
        (tmp_path / "remote").rename(tmp_path / "gone")

        assert self._fetch(checkout, commits[-2]) == ""

    def test_a_commit_the_remote_does_not_have_only_warns(self, checkout):
        base = "1" * 40

        printed = self._fetch(checkout, base)

        assert printed.startswith(f"::warning::{base} could not be fetched")


class TestCheckAgainThatTheCommitIsTheHeadOfMain:
    """The first step of the deploy job, which a re-run of it runs again."""

    STEP = "Check again that the commit is the head of main"

    @staticmethod
    def _check(tmp_path, answer):
        """Run the step as a runner does, with a gh that runs ``answer``."""
        assert BASH is not None
        gh = tmp_path / "gh"
        gh.write_text(f"#!/bin/sh\n{answer}\n", encoding="utf-8")
        gh.chmod(0o755)
        script = _script(TestCheckAgainThatTheCommitIsTheHeadOfMain.STEP)
        return subprocess.run(  # noqa: S603
            [BASH, "-e", "-c", script],
            env={
                "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}",
                "GITHUB_REPOSITORY": "owner/flown",
                "GITHUB_SHA": "a" * 40,
            },
            capture_output=True,
            text=True,
            check=False,
        )

    def test_the_head_of_main_is_published(self, tmp_path):
        assert self._check(tmp_path, f"echo {'a' * 40}").returncode == 0

    def test_a_re_run_of_an_older_run_fails(self, tmp_path):
        """It published the older site over the newer one."""
        result = self._check(tmp_path, f"echo {'b' * 40}")

        assert result.returncode == 1
        assert result.stdout.startswith(f"::error::main moved on to {'b' * 40}")

    def test_an_unanswered_question_fails(self, tmp_path):
        assert self._check(tmp_path, "exit 1").returncode != 0

    def test_it_comes_before_anything_is_deployed(self):
        workflow = WORKFLOW.read_text(encoding="utf-8")
        steps = workflow[workflow.index("\n  deploy:\n") :].split("- name: ")[1:]

        assert steps[0].splitlines()[0] == self.STEP
        assert "actions/deploy-pages@" in steps[-1]
