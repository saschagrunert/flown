"""Tests for the shell of .github/workflows/test.yml that nothing else runs.

Against real repositories, as a shallow checkout is what these steps are for.
"""

import json
import os
import re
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


def _run(step, **env):
    """Run a step as a runner does."""
    assert BASH is not None
    return subprocess.run(  # noqa: S603
        [BASH, "-e", "-c", _script(step)],
        env={"PATH": os.environ["PATH"], **env},
        capture_output=True,
        text=True,
        check=False,
    )


TEST_JOBS = ("unit", "packaging", "e2e-sites", "e2e (desktop-1)", "visual")
ACTIONS = {"slug": "github-actions"}


@pytest.mark.skipif(shutil.which("jq") is None, reason="needs jq")
class TestLookForTheRunThatTestedTheseSources:
    """Which pushes to main skip the test jobs (the tested job)."""

    STEP = "Look for the run that tested these sources"
    MERGED = "a" * 40
    HEAD = "c" * 40
    TREE = "1" * 40
    REPORTS = f"actions/runs/99/artifacts?name=coverage-{TREE}"

    @pytest.fixture
    def answers(self):
        """What GitHub's API says of the merge of a pull request whose run
        tested the same sources, by the path asked for."""
        return {
            f"commits/{self.MERGED}/pulls": [
                {
                    "merged_at": "2026-12-31T21:16:18Z",
                    "merge_commit_sha": self.MERGED,
                    "base": {"ref": "main"},
                    "head": {"sha": self.HEAD},
                }
            ],
            f"git/commits/{self.MERGED}": {"tree": {"sha": self.TREE}},
            f"commits/{self.HEAD}/check-runs": {
                "check_runs": [
                    {
                        "id": 2,
                        "conclusion": "success",
                        "app": ACTIONS,
                        "check_suite": {"id": 77},
                        "details_url": "https://github.com/o/r/actions/runs/99/job/2",
                    }
                ]
            },
            "check-suites/77/check-runs": {
                "check_runs": [
                    {"name": name, "conclusion": "success", "app": ACTIONS}
                    for name in (*TEST_JOBS, "checks")
                ]
            },
            self.REPORTS: {"artifacts": [{"expired": False}]},
        }

    def _find(self, tmp_path, answers):
        """The outputs of the step and what it printed, with a gh that gives
        ``answers``, or the body of an error as the real one does, and a sleep
        that does not wait."""
        for path, answer in answers.items():
            file = tmp_path / "api" / path / "answer.json"
            file.parent.mkdir(parents=True)
            file.write_text(json.dumps(answer), encoding="utf-8")
        tools = tmp_path / "tools"
        tools.mkdir()
        (tools / "gh").write_text(
            "#!/bin/sh\n"
            'test "$1 $3" = "api --jq" || exit 2\n'
            "path=${2#repos/owner/flown/}\n"
            # The name of an artifact is part of the question
            'case "$path" in *artifacts*) ;; *) path=${path%%\\?*} ;; esac\n'
            f'answer="{tmp_path}/api/$path/answer.json"\n'
            """test -f "$answer" || { echo '{"message":"Not Found"}'; exit 1; }\n"""
            'exec jq -r "$4" "$answer"\n',
            encoding="utf-8",
        )
        (tools / "sleep").write_text("#!/bin/sh\n", encoding="utf-8")
        for tool in tools.iterdir():
            tool.chmod(0o755)
        output = tmp_path / "output"
        output.touch()
        result = _run(
            self.STEP,
            PATH=f"{tools}{os.pathsep}{os.environ['PATH']}",
            GITHUB_REPOSITORY="owner/flown",
            GITHUB_SHA=self.MERGED,
            GITHUB_OUTPUT=str(output),
        )
        assert result.returncode == 0, result.stderr
        return output.read_text(encoding="utf-8").splitlines(), result.stdout

    def test_the_merge_of_a_tested_pull_request(self, tmp_path, answers):
        outputs, _ = self._find(tmp_path, answers)

        assert outputs == ["run=99", "tested=true"]

    def test_a_push_without_a_pull_request_is_tested(self, tmp_path, answers):
        answers[f"commits/{self.MERGED}/pulls"] = []

        outputs, printed = self._find(tmp_path, answers)

        assert outputs == []
        assert "no pull request merged" in printed

    @pytest.mark.parametrize(
        "change",
        [
            # A commit of an open branch, the end of another merge, a merge
            # into another branch
            {"merged_at": None},
            {"merge_commit_sha": "d" * 40},
            {"base": {"ref": "next"}},
        ],
    )
    def test_another_pull_request_proves_nothing(self, tmp_path, answers, change):
        answers[f"commits/{self.MERGED}/pulls"][0].update(change)

        assert self._find(tmp_path, answers)[0] == []

    def test_other_files_are_tested(self, tmp_path, answers):
        """The run tested the merge into a main that has moved on since, or
        into another branch."""
        answers[f"git/commits/{self.MERGED}"] = {"tree": {"sha": "2" * 40}}

        outputs, printed = self._find(tmp_path, answers)

        assert outputs == []
        assert "tested other files" in printed

    @pytest.mark.parametrize(
        "run",
        [
            {"id": 3, "conclusion": "failure"},
            {"id": 3, "conclusion": None},
            # A green one of another app beside one of ours that failed
            {"id": 2, "conclusion": "success", "app": {"slug": "other"}},
        ],
    )
    def test_the_newest_checks_have_to_pass(self, tmp_path, answers, run):
        runs = answers[f"commits/{self.HEAD}/check-runs"]["check_runs"]
        other = {**runs[0], **run}
        answers[f"commits/{self.HEAD}/check-runs"]["check_runs"] = (
            [runs[0], other] if run["id"] == 3 else [other]
        )

        outputs, printed = self._find(tmp_path, answers)

        assert outputs == []
        assert "did not pass" in printed

    @pytest.mark.parametrize("job", range(len(TEST_JOBS)))
    @pytest.mark.parametrize("conclusion", ["skipped", "missing"])
    def test_a_job_the_run_skipped_is_tested(self, tmp_path, answers, job, conclusion):
        """`checks` passes on the skips of a Playwright bump as well."""
        runs = answers["check-suites/77/check-runs"]["check_runs"]
        if conclusion == "missing":
            del runs[job]
        else:
            runs[job]["conclusion"] = conclusion

        outputs, printed = self._find(tmp_path, answers)

        assert outputs == []
        assert "skipped a test job" in printed

    def test_expired_coverage_reports_are_made_again(self, tmp_path, answers):
        answers[self.REPORTS]["artifacts"][0]["expired"] = True

        outputs, printed = self._find(tmp_path, answers)

        assert outputs == []
        assert "coverage reports are gone" in printed

    def test_the_reports_are_named_after_the_files_tested(self, tmp_path, monkeypatch):
        """By the unit job, from its checkout."""
        monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
        monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
        git(tmp_path, "init", "-q")
        (tmp_path / "a").write_text("a", encoding="utf-8")
        git(tmp_path, "add", "a")
        identity = ("-c", "user.name=Test", "-c", "user.email=test@example.com")
        git(tmp_path, *identity, "commit", "-qm", "c")
        output = tmp_path / "output"
        subprocess.run(  # noqa: S603
            [str(BASH), "-e", "-c", _script("Look up the tree of the sources")],
            cwd=tmp_path,
            env={"PATH": os.environ["PATH"], "GITHUB_OUTPUT": str(output)},
            check=True,
        )
        workflow = WORKFLOW.read_text(encoding="utf-8")

        assert (
            output.read_text(encoding="utf-8")
            == f"tree={git(tmp_path, 'write-tree')}\n"
        )
        assert "name: coverage-${{ steps.sources.outputs.tree }}\n" in workflow
        assert "pattern: coverage-*\n" in workflow

    def test_every_unanswered_question_is_tested(self, tmp_path, answers):
        for number, path in enumerate(answers):
            directory = tmp_path / str(number)
            directory.mkdir()
            rest = {key: value for key, value in answers.items() if key != path}

            assert self._find(directory, rest)[0] == [], path

    def test_the_jobs_it_names_are_the_ones_skipped(self):
        """Those whose condition asks for its answer, or that need one that
        does."""
        workflow = WORKFLOW.read_text(encoding="utf-8")
        jobs = re.findall(
            r"^  ([\w-]+):\n((?:(?:    .*|  #.*)?\n)+)", workflow, re.MULTILINE
        )
        skipped = [
            name
            for name, body in jobs
            if re.search(r"if: (&|\*)test-the-sources", body)
            or "needs.e2e-sites.result == 'success'" in body
        ]

        assert skipped == ["unit", "packaging", "e2e-sites", "e2e", "visual"]
        quoted = ", ".join(f'"{name}"' for name in skipped)
        assert f"[({quoted}) as $job" in _script(self.STEP)


@pytest.mark.skipif(shutil.which("jq") is None, reason="needs jq")
class TestCheckThatEveryTestJobPassed:
    """The one status a merge and a deployment wait for (the checks job)."""

    SKIPPABLE = ("unit", "packaging", "e2e-sites", "e2e", "visual")

    def _check(self, tested="", own_flights="", playwright="false", **results):
        jobs = dict.fromkeys(("lint", "secrets", *self.SKIPPABLE), "success")
        jobs["tested"] = "success" if tested else "skipped"
        jobs.update(results)
        return _run(
            "Check that every test job passed",
            RESULTS=json.dumps({name: {"result": r} for name, r in jobs.items()}),
            SKIPS_ALLOWED=playwright,
            OWN_FLIGHTS=own_flights,
            TESTED=tested,
        )

    def test_passes_when_every_job_did(self):
        assert self._check().returncode == 0

    def test_the_jobs_a_pull_request_has_run_may_skip(self):
        skipped = dict.fromkeys(self.SKIPPABLE, "skipped")

        assert self._check(tested="true", **skipped).returncode == 0
        assert self._check(**skipped).returncode == 1

    @pytest.mark.parametrize("job", ["lint", "secrets"])
    @pytest.mark.parametrize("result", ["skipped", "failure", "cancelled"])
    def test_no_other_job_may_skip(self, job, result):
        checked = self._check(tested="true", **{job: result})

        assert checked.returncode == 1
        assert f"::error::did not pass: {job}" in checked.stdout

    @pytest.mark.parametrize("result", ["failure", "cancelled"])
    def test_a_skippable_job_may_not_fail(self, result):
        assert self._check(tested="true", unit=result).returncode == 1

    def test_the_other_skips_are_as_before(self):
        assert self._check(own_flights="1", e2e="skipped").returncode == 0
        assert self._check(own_flights="1", unit="skipped").returncode == 1
        assert self._check(playwright="true", visual="skipped").returncode == 0


class TestListTheSlowestTests:
    """The last step of each e2e job."""

    STEP = "List the slowest tests"

    def _list(self, tmp_path, reports):
        node = shutil.which("node")
        if node is None:
            pytest.skip("needs node")
        assert BASH is not None
        (tmp_path / "scripts").symlink_to(WORKFLOW.parents[2] / "scripts")
        for name, duration in reports.items():
            result = {"duration": duration, "status": "passed", "retry": 0}
            test = {"projectName": "desktop", "timeout": 1000, "results": [result]}
            spec = {"title": name, "file": "a.spec.ts", "line": 1, "tests": [test]}
            (tmp_path / name).mkdir()
            (tmp_path / name / "e2e-timings.json").write_text(
                json.dumps({"suites": [{"title": "a.spec.ts", "specs": [spec]}]}),
                encoding="utf-8",
            )
        summary = tmp_path / "summary"
        summary.touch()
        printed = subprocess.run(  # noqa: S603
            [BASH, "-e", "-c", _script(self.STEP)],
            cwd=tmp_path,
            env={"PATH": os.environ["PATH"], "GITHUB_STEP_SUMMARY": str(summary)},
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        return printed, summary.read_text(encoding="utf-8")

    def test_both_runs_are_listed_and_a_slow_test_warned_of(self, tmp_path):
        printed, summary = self._list(
            tmp_path, {"test-results": 710, "test-results-no-key": 700}
        )

        assert printed.count("::warning") == 1
        assert "71%25" in printed
        assert summary.startswith("```text\n")
        assert "2 attempts in 2 file(s)\n```\n" in summary

    def test_a_job_that_ran_no_test_says_nothing(self, tmp_path):
        assert self._list(tmp_path, {}) == ("", "")
