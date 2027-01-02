#!/usr/bin/env python3
"""Check what has to agree across files and that no one tool checks: that
uv.lock pins what build-system.requires asks for, that no
exclude-newer-package entry of pyproject.toml has fallen behind the cutoff
of exclude-newer, that CI and the container image run the same uv, that this
uv can install the Python of .python-version, that the Playwright image is
pinned by digest and matches the pinned library (the workflow and the
Makefile read it from one file), that the package
version is the same on both sides of the project, that every file that names
the Python or Node.js version names the same one, and that the gitleaks
image of CI is the release of the pre-commit hook.

With --online it also asks the registries whether the digest of each of the
two images, and of the uv image of the Dockerfile, is still the one of its
tag, which a tag edited by hand alone leaves behind: docker pulls by the
digest, whatever the tag next to it says.
A registry that cannot be reached is a warning, not a failure. With --base a
digest that no longer is the one of its tag is a warning too, where that
commit names the same image already: the registry moved the tag to another
build, which no commit here did.

An exclude-newer-package entry the cutoff of exclude-newer has passed is a
warning too: it goes stale with the calendar, not with a commit, and as an
error it would block every merge and deployment from one day to the next.
--strict-dates makes it an error, for the weekly run, which gates neither.

--releases asks python.org and nodejs.org whether the exact releases of
.python-version and .nvmrc have fallen behind: a patch release of that
Python, or a security release of that major version of Node.js, that has been
out for a week. It asks PyPI and the npm registry as well whether the uv of
CI and the image, and the TypeScript the type checks run (typescript7), are
behind a release that has been out for a month. All of them are taken by hand
and Dependabot moves none, so without this nothing says that one was missed.
For the weekly run alone.

--fix writes the tag the library and the hook ask for into the two image
files, with the digest the registry gives for it, then checks as --online
does.
--uv-requirement prints the uv release of the composite action (or of a copy
of it) as a requirement, for the security job to audit, and checks nothing.

Whether uv.lock matches pyproject.toml is uv's to tell: `uv lock --check`
runs in the CI lint job and `make lint`, and `uv sync --locked` fails the
other jobs that install from it. build-system.requires is not part of that:
the build dependency group has uv.lock pin it, and nothing but this script
compares the two. The
version in flown/__init__.py is what `--version` and the wheel report, and
package.json and package-lock.json carry it again for the npm side; nothing
reads all of them, so they drift apart unnoticed until the two sides name
two different versions. Of the pre-commit hooks only gitleaks has a
revision of its own (the linters, formatters and file checks run from the
project environment): the secrets job runs the gitleaks image of its
Dockerfile, and checks the release it reports against the hook's, but only
once it has pulled the image, so a hook edited alone fails there without
saying which pin to change. Here the tag of the image is compared
with the hook's release, in the lint job. Run by `make lint` and the CI lint
job, both with --online.
"""

import argparse
import functools
import http.client
import json
import os
import re
import shutil
import subprocess
import sys
import tomllib
import urllib.error
import urllib.parse
import urllib.request
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

if TYPE_CHECKING:
    from collections.abc import Callable

ROOT = Path(__file__).resolve().parent.parent
# The dependency group of pyproject.toml that has uv.lock pin
# build-system.requires
BUILD_GROUP = "build"
# What to do about an exclude-newer-package entry the cutoff has passed
PASSED_ENTRY_HINT = (
    "Remove the exclude-newer-package entries of pyproject.toml that the "
    "cutoff has passed, with their comment, then run `uv lock`, which "
    "keeps every pin (`make lock` would move every package as well)."
)
# The composite action that installs uv in CI, and the release it installs:
# the version input of its setup-uv step, up to the next step, quoted or not
# (YAML reads a bare 0.13.0 as a string too)
UV_ACTION = ".github/actions/setup-toolchain/action.yml"
UV_ACTION_VERSION = re.compile(
    r"uses: astral-sh/setup-uv@.*\n(?:(?![ \t]*- ).*\n)*?"
    r"[ \t]+version:[ \t]*([\"']?)([^\"'\s#]+)\1[ \t]*(?:#.*)?$",
    re.MULTILINE,
)
# The uv image of the Dockerfile, with its tag and its digest; the digest is
# optional here so that a missing one is reported as such
DOCKER_UV_IMAGE = re.compile(
    r"^FROM\s+(?:--\S+\s+)*ghcr\.io/astral-sh/uv:([^\s@]+)(@sha256:[0-9a-f]{64})?",
    re.MULTILINE,
)
# The __version__ assignment at the top of flown/__init__.py
PACKAGE_VERSION = re.compile(r'^__version__\s*=\s*"([^"]+)"', re.MULTILINE)
# The images the jobs of the test workflow run, each the FROM line of a
# Dockerfile of its own, which nothing builds: the jobs and the Makefile
# read the reference from there, so it is written in one place, and
# Dependabot's docker ecosystem can bump the tag and the digest together
# (see dependabot.yml)
PLAYWRIGHT_DOCKERFILE = ".github/images/playwright/Dockerfile"
GITLEAKS_DOCKERFILE = ".github/images/gitleaks/Dockerfile"
# The reference of such a Dockerfile, its only FROM line
IMAGE_FROM = re.compile(r"^FROM[ \t]+(\S+)[ \t]*$", re.MULTILINE)
# A reference in full, registry/repository:tag@digest; the digest is
# optional here so that a missing or malformed one is reported as such
IMAGE_REFERENCE = re.compile(
    r"(?P<registry>[^/\s]+)/(?P<repository>[^:@\s]+):(?P<tag>[^@\s]+)"
    r"(?:@(?P<digest>sha256:[0-9a-f]{64}))?"
)
# Any reference to the Playwright image, in a job of the test workflow or in
# the Makefile
PLAYWRIGHT_IMAGE_REFERENCE = re.compile(r"mcr\.microsoft\.com/playwright:[^\s`]+")
# One of them in full, a tag and a digest (v1.2.3-noble@sha256:...). The
# groups are the version and the digest; the digest is optional here so that
# a missing or malformed one is reported as such.
PLAYWRIGHT_IMAGE = re.compile(
    r"mcr\.microsoft\.com/playwright:v(\S+?)-[a-z]+(?:@(sha256:[0-9a-f]{64}))?"
)
# What runs the image locally: `make e2e`, `make visual`, `make visual-update`
PLAYWRIGHT_IMAGE_USERS = ("Makefile",)
# The workflow whose jobs run the images checked here
WORKFLOW = ".github/workflows/test.yml"
# The gitleaks image of the secrets job, by tag and digest
GITLEAKS_IMAGE = re.compile(
    r"ghcr\.io/gitleaks/gitleaks:([^@\s]+)(?:@(sha256:[0-9a-f]{64}))?"
)
# What a registry may answer for a tag: the index of a multi-arch image, or
# the manifest of an image of one platform
MANIFEST_TYPES = ", ".join(
    (
        "application/vnd.oci.image.index.v1+json",
        "application/vnd.docker.distribution.manifest.list.v2+json",
        "application/vnd.oci.image.manifest.v1+json",
        "application/vnd.docker.distribution.manifest.v2+json",
    )
)
# How long a registry gets to answer, in seconds
REGISTRY_TIMEOUT = 15
# How long uv gets to say what it is and what it can install, in seconds
UV_TIMEOUT = 30
# The challenge of a registry that wants an anonymous token first (ghcr.io,
# Docker Hub): Bearer realm="...",service="...",scope="..."
BEARER_CHALLENGE = re.compile(r'(\w+)="([^"]*)"')
# A span of [tool.uv] exclude-newer ("7 days", "1 week", "24 hours"), or
# the same as an ISO 8601 duration (P7D, P1W, PT24H)
EXCLUDE_NEWER_SPAN = re.compile(r"(\d+)\s*(hour|day|week)s?", re.IGNORECASE)
ISO_SPAN = re.compile(r"P(?:(\d+)W|(\d+)D|T(\d+)H)", re.IGNORECASE)
# The rev of the gitleaks hook of .pre-commit-config.yaml, a commit with its
# release in a "# frozen:" comment (`pre-commit autoupdate --freeze`), or a
# tag; the release is the comment's, or the rev itself without one
PRE_COMMIT_CONFIG = ".pre-commit-config.yaml"
GITLEAKS_HOOK = re.compile(
    r"^[ \t]*-[ \t]*repo:[ \t]*https://github\.com/gitleaks/gitleaks[ \t]*\n"
    r"[ \t]*rev:[ \t]*(\S+)(?:[ \t]*#[ \t]*frozen:[ \t]*(\S+))?",
    re.MULTILINE,
)
# Every release of Python and of Node.js, with the day it came out
PYTHON_RELEASES = "https://www.python.org/api/v2/downloads/release/"
NODE_RELEASES = "https://nodejs.org/dist/index.json"
# How long a release is out before it counts as missed: the time Dependabot
# waits as well (see dependabot.yml)
RELEASE_DELAY = timedelta(days=7)
# Every release of uv and of TypeScript, likewise
UV_RELEASES = "https://pypi.org/pypi/uv/json"
TYPESCRIPT_RELEASES = "https://registry.npmjs.org/typescript"
# The alias of package.json the type checks run
TYPESCRIPT_ALIAS = "typescript7"
# How long one of those two is out before it counts as missed. Longer, since
# uv has a release a week: with a week, the weekly run would fail every time.
TOOL_DELAY = timedelta(days=30)
# An exact release, as .python-version and .nvmrc name one
EXACT_RELEASE = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")
# A base image of the Dockerfile and the version of its tag, the part before
# the first hyphen: python of "FROM docker.io/library/python:3.14.11-slim@...",
# also after options such as "FROM --platform=$BUILDPLATFORM"
DOCKER_BASE_IMAGE = re.compile(
    r"^FROM\s+(?:--\S+\s+)*(?:\S+/)?(python|node):([0-9][0-9.]*)", re.MULTILINE
)


@functools.cache
def read_package_lock() -> dict[str, Any]:
    """package-lock.json, parsed once. Two checks below read it, and it is
    the largest file this script opens. Callers only read the result."""
    with open(ROOT / "package-lock.json", encoding="utf-8") as f:
        lock: dict[str, Any] = json.load(f)
    return lock


def read_npm_version(name: str) -> str | None:
    """The version of a package pinned in package-lock.json."""
    packages = read_package_lock()["packages"]
    version = packages.get(f"node_modules/{name}", {}).get("version")
    return str(version) if version else None


def read_python_version() -> str | None:
    """The version flown/__init__.py declares."""
    text = (ROOT / "flown/__init__.py").read_text(encoding="utf-8")
    match = PACKAGE_VERSION.search(text)
    return match.group(1) if match else None


def npm_versions() -> dict[str, str | None]:
    """The package version the npm files declare, by where it is written.

    package-lock.json carries it twice, at the top level and in the entry of
    the root package. npm writes both, so a bump by hand that only edits
    package.json leaves them behind until the next install rewrites the lock,
    where the change then turns up as noise in an unrelated pull request.
    """
    with open(ROOT / "package.json", encoding="utf-8") as f:
        package = json.load(f)
    lock = read_package_lock()
    root_entry = lock.get("packages", {}).get("", {})
    return {
        "package.json": package.get("version"),
        'package-lock.json "version"': lock.get("version"),
        'package-lock.json packages[""]': root_entry.get("version"),
    }


def version_mismatches() -> list[str]:
    """Describe every place the package version differs from __init__.py.

    flown/__init__.py is the one pyproject.toml reads (its version is
    dynamic), so it is what the others have to agree with.
    """
    expected = read_python_version()
    if expected is None:
        return ["flown/__init__.py declares no __version__"]

    problems = []
    for source, version in npm_versions().items():
        if version is None:
            problems.append(f"{source} declares no version")
        elif version != expected:
            problems.append(f"flown/__init__.py is {expected}, {source} {version}")
    return problems


def read_image(dockerfile: str) -> tuple[str | None, list[str]]:
    """The image reference of one of the image files, and what is wrong.

    The file holds a single FROM line: a second one would leave it unclear
    which of the two the jobs run.
    """
    try:
        text = (ROOT / dockerfile).read_text(encoding="utf-8")
    except OSError as e:
        return None, [f"{dockerfile} cannot be read ({e.strerror or e})"]
    references = IMAGE_FROM.findall(text)
    if len(references) != 1:
        return None, [
            f"{dockerfile} has {len(references)} FROM lines, not the one image"
        ]
    return references[0], []


def workflow_reads(dockerfile: str, image: re.Pattern[str]) -> list[str]:
    """Check that the workflow takes an image from its file alone.

    A reference written into the workflow as well is a second place to
    bump, which Dependabot does not know about.
    """
    text = (ROOT / WORKFLOW).read_text(encoding="utf-8")
    problems = []
    if dockerfile not in text:
        problems.append(f"{WORKFLOW} does not read its image from {dockerfile}")
    problems.extend(
        f"{WORKFLOW} names the image {quoted} itself instead of reading {dockerfile}"
        for quoted in dict.fromkeys(match.group(0) for match in image.finditer(text))
    )
    return problems


def playwright_image_mismatches() -> list[str]:
    """Check the Playwright container against the pinned @playwright/test.

    The visual job compares screenshots inside that image, and the committed
    snapshots were generated in it; the e2e jobs run in it too. An image a
    version ahead of the library renders differently, which reads as a page
    regression rather than as the version drift it is.
    """
    image, problems = read_image(PLAYWRIGHT_DOCKERFILE)
    pinned = read_npm_version("@playwright/test")
    if pinned is None:
        problems.append("package-lock.json does not pin @playwright/test")
    if image is not None:
        match = PLAYWRIGHT_IMAGE.fullmatch(image)
        # A tag alone can be moved to another build; the digest cannot
        if match is None or match.group(2) is None:
            problems.append(
                f"{PLAYWRIGHT_DOCKERFILE} does not pin the Playwright image "
                f"{image} by its @sha256 digest"
            )
        if match is not None and pinned is not None and match.group(1) != pinned:
            problems.append(
                f"{PLAYWRIGHT_DOCKERFILE} names the Playwright image "
                f"v{match.group(1)}, package-lock.json pins {pinned}"
            )
    problems.extend(workflow_reads(PLAYWRIGHT_DOCKERFILE, PLAYWRIGHT_IMAGE_REFERENCE))
    # `make visual-update` is how the snapshots get regenerated, so an image
    # other than the one CI compares in produces snapshots that fail. It reads
    # the image file as the jobs do; a file that quotes the image has to quote
    # that one. One that is gone, or no longer names the file, is reported
    # too: skipped, a move of the command to another file left it unchecked.
    for name in PLAYWRIGHT_IMAGE_USERS:
        path = ROOT / name
        if not path.is_file():
            problems.append(f"{name} is missing")
            continue
        text = path.read_text(encoding="utf-8")
        if PLAYWRIGHT_DOCKERFILE not in text:
            problems.append(f"{name} does not run the image of {PLAYWRIGHT_DOCKERFILE}")
        problems.extend(
            f"{name} quotes the Playwright image {quoted}, "
            f"{PLAYWRIGHT_DOCKERFILE} names {image}"
            for quoted in PLAYWRIGHT_IMAGE_REFERENCE.findall(text)
            if quoted != image
        )
    return problems


def read_gitleaks_release() -> tuple[str | None, list[str]]:
    """The gitleaks release the pre-commit hook pins, and what is wrong."""
    try:
        config = (ROOT / PRE_COMMIT_CONFIG).read_text(encoding="utf-8")
    except OSError as e:
        return None, [f"{PRE_COMMIT_CONFIG} cannot be read ({e.strerror or e})"]
    hook = GITLEAKS_HOOK.search(config)
    if hook is None:
        return None, [f"{PRE_COMMIT_CONFIG} has no gitleaks hook"]
    return hook.group(2) or hook.group(1), []


def gitleaks_mismatches() -> list[str]:
    """Check the gitleaks image of the secrets job against the hook's rev.

    Dependabot bumps the rev of the pre-commit hook and the image in the
    same pull request (a multi-ecosystem group, see dependabot.yml), but a
    hand edit of one of them still drifts. The secrets job finds the two
    apart only once it has pulled the image; here the tag of the image is
    compared with the hook's release, in the lint job, beside the other
    pins. That the digest is that release is --online's to tell, and the
    secrets job's.
    """
    image, problems = read_image(GITLEAKS_DOCKERFILE)
    pinned = None
    if image is not None:
        match = GITLEAKS_IMAGE.fullmatch(image)
        if match is None or match.group(2) is None:
            problems.append(
                f"{GITLEAKS_DOCKERFILE} does not pin the gitleaks image {image} "
                "by its tag and @sha256 digest"
            )
        if match is not None:
            pinned = match.group(1)
    problems.extend(workflow_reads(GITLEAKS_DOCKERFILE, GITLEAKS_IMAGE))
    release, hook_problems = read_gitleaks_release()
    problems.extend(hook_problems)
    if (
        pinned is not None
        and release is not None
        and pinned.removeprefix("v") != release.removeprefix("v")
    ):
        problems.append(
            f"{GITLEAKS_DOCKERFILE} runs gitleaks {pinned}, the pre-commit hook "
            f"pins {release}"
        )
    return problems


def parse_cutoff(value: str, now: datetime) -> datetime | None:
    """The moment an exclude-newer value stands for: a date or a timestamp
    as it is (UTC unless it says otherwise), a span counted back from now.
    None for what neither reads."""
    span = EXCLUDE_NEWER_SPAN.fullmatch(value.strip())
    if span:
        amount, unit = int(span.group(1)), span.group(2).lower()
        return now - timedelta(**{f"{unit}s": amount})
    iso = ISO_SPAN.fullmatch(value.strip())
    if iso:
        weeks, days, hours = (int(group or 0) for group in iso.groups())
        return now - timedelta(weeks=weeks, days=days, hours=hours)
    try:
        moment = datetime.fromisoformat(value.strip())
    except ValueError:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def _as_text(value: object) -> str | None:
    """An exclude-newer value as text: a string as it is, a TOML date or
    timestamp in ISO 8601, anything else (false) None."""
    if isinstance(value, str):
        return value
    if isinstance(value, date):
        return value.isoformat()
    return None


def exclude_newer_mismatches(
    pyproject: dict[str, Any], now: datetime | None = None
) -> tuple[list[str], list[str]]:
    """Check that every exclude-newer-package entry still lets a release in.

    Returns the values that cannot be read, and the entries the cutoff has
    passed. The two apart, as the second depends on the day it is asked and
    fails the check with --strict-dates alone.

    An entry with a date lets its package take a release younger than the
    cutoff of exclude-newer, such as a security fix that cannot wait for it.
    Once the cutoff passes that date the entry holds the package further
    back than every other: each release after the date stays out of uv.lock
    for good, and Dependabot's bumps of it fail to lock or open nothing,
    without an error anywhere. An entry the cutoff has passed is reported
    so that it is removed.
    """
    uv = pyproject.get("tool", {}).get("uv", {})
    entries = uv.get("exclude-newer-package", {})
    if not entries or "exclude-newer" not in uv:
        return [], []
    now = now or datetime.now(UTC)
    # A value written as a TOML date rather than a string reads as one
    window = _as_text(uv["exclude-newer"])
    cutoff = parse_cutoff(window, now) if window is not None else None
    if cutoff is None:
        setting = uv["exclude-newer"]
        return [
            f'pyproject.toml: [tool.uv] exclude-newer "{setting}" cannot be read'
        ], []
    unreadable, passed = [], []
    for name, entry in entries.items():
        value = _as_text(entry)
        # false and the like take a package out of the cutoff; no date to pass
        if value is None:
            continue
        moment = parse_cutoff(value, now)
        if moment is None:
            unreadable.append(
                f'pyproject.toml: exclude-newer-package "{name} = {value}" '
                "cannot be read"
            )
        elif moment < cutoff:
            passed.append(
                f"pyproject.toml: exclude-newer-package holds {name} at {value}, "
                f'which the cutoff of exclude-newer ("{window}", now '
                f"{cutoff:%Y-%m-%d %H:%M} UTC) has passed: it keeps every newer "
                f"release of {name} out"
            )
    return unreadable, passed


def cutoff_problems_or_warn(pyproject: dict[str, Any], strict: bool) -> list[str]:
    """What exclude_newer_mismatches finds that fails the check: the entries
    the cutoff has passed only when ``strict``, else they are printed as
    warnings, with what to do about them."""
    unreadable, passed = exclude_newer_mismatches(pyproject)
    if strict:
        return unreadable + passed
    for entry in passed:
        print(f"warning: {entry}", file=sys.stderr)
    if passed:
        print(PASSED_ENTRY_HINT, file=sys.stderr)
    return unreadable


def toolchain_mismatches(
    pyproject: dict[str, Any], releases: bool = False
) -> list[str]:
    """Check every place that names the Python or Node.js version.

    CI sets up the versions of .python-version and .nvmrc, the container
    image builds on the tags of its FROM lines, and pyproject.toml and
    package.json state the oldest version the code is written for. A bump
    of one of them alone passes every job that does not read the others
    (the image kept building on the old Python), so they are compared here.

    Both files name an exact release, so a new one CI picked up on its own
    cannot turn main red without a change: a Python patch release has broken
    a test before, and the gzipped size budgets of build.js depend on the
    zlib Node.js bundles and are nearly full. pyproject.toml names the minor
    release of Python, ``engines`` the major version of Node.js or newer.
    With ``releases`` a newer release that was missed is reported as well.
    """
    problems: list[str] = []
    versions: dict[str, str] = {}
    for name, file in (("python", ".python-version"), ("node", ".nvmrc")):
        try:
            version = (ROOT / file).read_text(encoding="utf-8").strip()
        except OSError as e:
            problems.append(f"{file} cannot be read ({e.strerror or e})")
            continue
        if not version:
            problems.append(f"{file} is empty")
            continue
        versions[name] = version
    python = versions.get("python")
    node = versions.get("node")
    tool = pyproject.get("tool", {})
    with open(ROOT / "package.json", encoding="utf-8") as f:
        engines = json.load(f).get("engines", {})
    expected: dict[str, tuple[Any, str]] = {}
    if python is not None:
        if not EXACT_RELEASE.fullmatch(python):
            problems.append(
                f".python-version names Python {python}, not an exact release "
                "such as 3.14.11"
            )
        minor = ".".join(python.split(".")[:2])
        expected["pyproject.toml requires-python"] = (
            pyproject["project"].get("requires-python"),
            f">={minor}",
        )
        expected["pyproject.toml [tool.mypy] python_version"] = (
            tool.get("mypy", {}).get("python_version"),
            minor,
        )
        expected["pyproject.toml [tool.ruff] target-version"] = (
            tool.get("ruff", {}).get("target-version"),
            "py" + minor.replace(".", ""),
        )
    if node is not None:
        if not EXACT_RELEASE.fullmatch(node):
            problems.append(
                f".nvmrc names Node.js {node}, not an exact release such as 26.12.1"
            )
        major = node.split(".", 1)[0]
        expected['package.json engines "node"'] = (engines.get("node"), f">={major}")
    problems.extend(
        f'{source} is "{actual}", .python-version and .nvmrc ask for "{wanted}"'
        for source, (actual, wanted) in expected.items()
        if actual != wanted
    )
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    images = DOCKER_BASE_IMAGE.findall(dockerfile)
    for name, wanted in versions.items():
        tags = [tag for image, tag in images if image == name]
        if not tags:
            problems.append(f"the Dockerfile builds on no {name} image")
        problems.extend(
            f"the Dockerfile builds on {name}:{tag}, the version file asks for {wanted}"
            for tag in tags
            if tag != wanted
        )
    if releases:
        problems.extend(missed_releases())
    return problems


def python_releases(index: Any) -> dict[str, str]:
    """The day each final release of Python came out, by its version."""
    return {
        str(entry["name"]).removeprefix("Python "): str(entry["release_date"])
        for entry in index
        if not entry["pre_release"]
    }


def node_security_releases(index: Any) -> dict[str, str]:
    """The day each security release of Node.js came out, by its version."""
    return {
        str(entry["version"]).removeprefix("v"): str(entry["date"])
        for entry in index
        if entry["security"]
    }


def uv_releases(index: Any) -> dict[str, str]:
    """The day each release of uv came out, by its version, without the ones
    that were withdrawn."""
    return {
        str(version): str(files[0]["upload_time_iso_8601"])
        for version, files in index["releases"].items()
        if not all(file["yanked"] for file in files)
    }


def typescript_releases(index: Any) -> dict[str, str]:
    """The day each release of TypeScript came out, by its version. The
    index lists the nightly builds too, and "created" and "modified", none
    of which is an exact release."""
    return {str(version): str(time) for version, time in index["time"].items()}


def ask_index(url: str) -> Any:
    """One of the release indexes above, parsed. Raises OSError when it
    cannot be reached, ValueError when it is no JSON."""
    try:
        # https:// only
        with urllib.request.urlopen(url, timeout=REGISTRY_TIMEOUT) as response:  # noqa: S310
            return json.load(response)
    except urllib.error.HTTPError as e:
        e.close()
        raise OSError(f"it answered {e.code}") from None
    except http.client.HTTPException as e:
        raise OSError(f"the answer was cut short ({e!r})") from None


def newer_release(
    pinned: str,
    url: str,
    read: Callable[[Any], dict[str, str]],
    parts: int,
    last_day: str,
) -> tuple[str | None, str]:
    """The newest release that was out by ``last_day``, is newer than
    ``pinned`` and has the same first ``parts`` numbers, with its day, or
    None; and why the index does not say, which is empty when it does."""
    current = [int(part) for part in pinned.split(".")]
    try:
        releases = read(ask_index(url))
    except (OSError, ValueError, LookupError, TypeError, AttributeError) as e:
        return None, f"{url} does not say which releases are out ({e!r})"
    if not releases:
        return None, f"{url} lists no release"
    newer = [
        [int(part) for part in version.split(".")]
        for version, day in releases.items()
        # A day or a timestamp, both of which start with the day
        if EXACT_RELEASE.fullmatch(version) and day[:10] <= last_day
    ]
    missed = max(
        (v for v in newer if v[:parts] == current[:parts] and v > current),
        default=None,
    )
    if missed is None:
        return None, ""
    release = ".".join(map(str, missed))
    return f"{release} has been out since {releases[release][:10]}", ""


def missed_tools(now: datetime | None = None) -> list[str]:
    """Check that the uv and the TypeScript pinned by hand are not behind a
    release that has been out for a month, whatever its version. An index
    that cannot be asked is a problem, as in missed_releases."""
    last_day = ((now or datetime.now(UTC)) - TOOL_DELAY).date().isoformat()
    try:
        uv = read_uv_release((ROOT / UV_ACTION).read_text(encoding="utf-8"))
    except OSError:
        uv = None
    typescript = read_npm_version(TYPESCRIPT_ALIAS)
    problems = []
    if typescript is None:
        problems.append(f"package-lock.json does not pin {TYPESCRIPT_ALIAS}")
    for name, pinned, url, read in (
        (f"{UV_ACTION} installs uv", uv, UV_RELEASES, uv_releases),
        (
            f"package-lock.json pins {TYPESCRIPT_ALIAS}",
            typescript,
            TYPESCRIPT_RELEASES,
            typescript_releases,
        ),
    ):
        # uv without a release is said by uv_mismatches
        if pinned is None or not EXACT_RELEASE.fullmatch(pinned):
            continue
        missed, trouble = newer_release(pinned, url, read, 0, last_day)
        if trouble:
            problems.append(trouble)
        elif missed is not None:
            problems.append(f"{name} {pinned}, and {missed}")
    return problems


def missed_releases(now: datetime | None = None) -> list[str]:
    """Check that no release .python-version and .nvmrc should name by now
    was missed.

    For Python any newer patch release, as python.org does not say which of
    them fix a security problem; for Node.js only the ones it marks as
    security releases, of the same major version. An index that cannot be
    asked or read is a problem too, not a warning: this gates nothing, and
    read as up to date it would hide the very thing it is here to show.
    """
    last_day = ((now or datetime.now(UTC)) - RELEASE_DELAY).date().isoformat()
    problems = []
    for file, url, read, parts in (
        (".python-version", PYTHON_RELEASES, python_releases, 2),
        (".nvmrc", NODE_RELEASES, node_security_releases, 1),
    ):
        try:
            pinned = (ROOT / file).read_text(encoding="utf-8").strip()
        except OSError:
            # Said by toolchain_mismatches, as is a release that is not exact
            continue
        if not EXACT_RELEASE.fullmatch(pinned):
            continue
        missed, trouble = newer_release(pinned, url, read, parts, last_day)
        if trouble:
            problems.append(trouble)
        elif missed is not None:
            problems.append(
                f"{file} names {pinned}, and {missed}"
                + (" with security fixes" if file == ".nvmrc" else "")
            )
    return problems


def read_pins() -> dict[str, list[str]]:
    """Map each package uv.lock pins to its versions.

    uv.lock may pin two versions of one package where they resolve apart by
    a marker; the project itself, which it lists without a version, is left
    out.
    """
    with open(ROOT / "uv.lock", "rb") as f:
        lock = tomllib.load(f)
    pins: dict[str, list[str]] = {}
    for package in lock.get("package", []):
        if "version" in package:
            name = canonicalize_name(package["name"])
            pins.setdefault(name, []).append(package["version"])
    return pins


def build_mismatches(pyproject: dict[str, Any]) -> list[str]:
    """Check uv.lock against build-system.requires.

    CI builds the wheel without build isolation, from the build group that
    uv.lock pins. Dependabot raises the range of the group and
    build-system.requires in the same pull request, but a range raised by
    hand in build-system.requires alone that the pin no longer meets would
    build with a setuptools it claims not to work with. A requirement left
    out of the group is not pinned at all. A requirement whose marker does
    not hold here (another platform, an older Python) is skipped, as the
    build here never installs it.
    """
    requires: list[str] = pyproject.get("build-system", {}).get("requires", [])
    if not requires:
        return []
    if not (ROOT / "uv.lock").is_file():
        return ["uv.lock is missing"]
    # An entry may also be a table ({include-group = ...}), which names no
    # package of its own
    group = pyproject.get("dependency-groups", {}).get(BUILD_GROUP, [])
    in_group = {
        canonicalize_name(Requirement(line).name)
        for line in group
        if isinstance(line, str)
    }
    pins = read_pins()
    problems = []
    for line in requires:
        requirement = Requirement(line)
        if requirement.marker is not None and not requirement.marker.evaluate():
            continue
        name = canonicalize_name(requirement.name)
        if name not in in_group:
            problems.append(
                f"the {BUILD_GROUP} dependency group of pyproject.toml does not "
                f"ask for {requirement.name}, which build-system.requires does"
            )
        pinned = pins.get(name, [])
        if not pinned:
            problems.append(f"uv.lock does not pin {requirement.name}")
        problems.extend(
            f"uv.lock pins {requirement.name}=={version}, "
            f'build-system.requires asks for "{line}"'
            for version in pinned
            if not requirement.specifier.contains(version, prereleases=True)
        )
    return problems


def read_uv_release(action: str) -> str | None:
    """The uv release the setup-uv step of the composite action installs."""
    match = UV_ACTION_VERSION.search(action)
    return match.group(2) if match else None


def print_uv_requirement(path: Path) -> int:
    """Print the uv release a copy of the composite action installs, as a
    requirement, for the security job to audit: Dependabot moves no uv pin
    (see dependabot.yml) and pip-audit reads only uv.lock, so an advisory for
    the uv that CI and the image run showed nowhere."""
    try:
        release = read_uv_release(path.read_text(encoding="utf-8"))
    except OSError as e:
        print(f"error: {path} cannot be read ({e.strerror or e})", file=sys.stderr)
        return 1
    if release is None:
        print(f"error: {path} installs no uv release by version", file=sys.stderr)
        return 1
    print(f"uv=={release}")
    return 0


def uv_mismatches() -> list[str]:
    """Check that CI and the container image run the same uv.

    Both install from uv.lock, and a uv a release apart may read or resolve
    it differently: the image would then fail to build, or install other
    versions, on a lock CI passed. Dependabot moves neither of the two to
    another release (see dependabot.yml), so they are moved by hand, together.
    """
    problems = []
    try:
        action = (ROOT / UV_ACTION).read_text(encoding="utf-8")
    except OSError as e:
        action = ""
        problems.append(f"{UV_ACTION} cannot be read ({e.strerror or e})")
    ci = read_uv_release(action)
    if ci is None and action:
        problems.append(f"{UV_ACTION} installs no uv release by version")
    images = DOCKER_UV_IMAGE.findall((ROOT / "Dockerfile").read_text(encoding="utf-8"))
    if not images:
        problems.append("the Dockerfile takes uv from no ghcr.io/astral-sh/uv image")
    for tag, digest in images:
        # A tag alone can be moved to another build; the digest cannot
        if not digest:
            problems.append(
                f"the Dockerfile does not pin the uv image {tag} by its @sha256 digest"
            )
        if ci is not None and tag != ci:
            problems.append(f"the Dockerfile takes uv {tag}, {UV_ACTION} installs {ci}")
    return problems


def uv_python_mismatches() -> list[str] | None:
    """Check that the pinned uv can install the Python of .python-version.

    Each release of uv knows the Pythons that were out before it. CI and the
    image get theirs elsewhere, so an older uv passes there, while the setup
    of CONTRIBUTING.md fails: `uv python install`, `uv sync` and `uv lock`
    find no such Python. Only the uv itself tells, so None, for not checked,
    unless the one on PATH is the pinned release, as in the CI lint job.
    """
    uv = shutil.which("uv")
    try:
        pinned = read_uv_release((ROOT / UV_ACTION).read_text(encoding="utf-8"))
        python = (ROOT / ".python-version").read_text(encoding="utf-8").strip()
    except OSError:
        # Said by the checks of each file
        return None
    if uv is None or pinned is None or not EXACT_RELEASE.fullmatch(python):
        return None

    def ask(*args: str) -> str:
        return subprocess.run(  # noqa: S603
            [uv, *args],
            # Where the environment asks for no Python of uv's own, the list
            # would be empty for any uv
            env={k: v for k, v in os.environ.items() if k != "UV_PYTHON_PREFERENCE"},
            capture_output=True,
            text=True,
            check=True,
            timeout=UV_TIMEOUT,
        ).stdout

    try:
        # The word after "uv", ahead of the platform in brackets
        if ask("--version").split()[1:2] != [pinned]:
            return None
        offered = ask("python", "list", "--only-downloads", python)
    except (OSError, subprocess.SubprocessError) as e:
        return [f"uv {pinned} does not say which Pythons it can install ({e})"]
    if f"cpython-{python}-" in offered:
        return []
    problem = (
        f"uv {pinned} does not know Python {python} of .python-version: move it, "
        f"in {UV_ACTION} and the Dockerfile, to a release whose "
        f"`uv python list --only-downloads {python}` prints it"
    )
    return [problem]


def head_digest(url: str, headers: dict[str, str]) -> str:
    """The Docker-Content-Digest a registry answers a HEAD request with.
    The URL is always https://, built by registry_digest."""
    request = urllib.request.Request(url, method="HEAD", headers=headers)  # noqa: S310
    with urllib.request.urlopen(request, timeout=REGISTRY_TIMEOUT) as response:  # noqa: S310
        digest = response.headers.get("Docker-Content-Digest")
    if not digest:
        raise OSError(f"{url} answered without a Docker-Content-Digest")
    return str(digest)


def registry_digest(reference: str) -> str:
    """The digest the registry gives for the tag of an image reference.

    Anonymous: a registry that wants a token first (ghcr.io, Docker Hub)
    names where to get one in its challenge, and hands one out for a
    public image without credentials. Raises LookupError when the registry
    does not know the tag, OSError when it cannot be reached.
    """
    match = IMAGE_REFERENCE.fullmatch(reference)
    if match is None:
        raise LookupError(f"{reference} is no registry/repository:tag reference")
    registry = match.group("registry")
    host = "registry-1.docker.io" if registry == "docker.io" else registry
    url = (
        f"https://{host}/v2/{match.group('repository')}/manifests/{match.group('tag')}"
    )
    headers = {"Accept": MANIFEST_TYPES}
    try:
        try:
            return head_digest(url, headers)
        except urllib.error.HTTPError as e:
            challenge = e.headers.get("WWW-Authenticate", "")
            if e.code != 401 or not challenge.lower().startswith("bearer"):
                raise
            e.close()
        params = dict(BEARER_CHALLENGE.findall(challenge))
        realm = params.pop("realm", "")
        if not realm.startswith("https://"):
            raise OSError(f"{registry} asks for a token from {realm or 'nowhere'}")
        token_url = f"{realm}?{urllib.parse.urlencode(params)}"
        # https:// only, checked above
        with urllib.request.urlopen(  # noqa: S310
            token_url, timeout=REGISTRY_TIMEOUT
        ) as response:
            answer = json.load(response)
        token = answer.get("token") or answer.get("access_token")
        if not token:
            raise OSError(f"{realm} handed out no token")
        return head_digest(url, {**headers, "Authorization": f"Bearer {token}"})
    except urllib.error.HTTPError as e:
        e.close()
        # The tag is unknown only when the manifest is: a token service that
        # answers 404 is the registry's trouble, not the reference's
        if e.code == 404 and e.filename == url:
            raise LookupError(f"{registry} has no {reference}") from None
        raise OSError(f"{e.filename} answered {e.code}") from None
    except (ValueError, http.client.HTTPException) as e:
        # A token answer that is no JSON, or a response cut short: the
        # registry could not be asked, as with one that cannot be reached
        raise OSError(f"{registry} answered what cannot be read ({e!r})") from None


def wanted_references() -> dict[str, str]:
    """Each image file, with the reference without a digest that it should
    name: the Playwright image of the pinned library, the gitleaks image of
    the hook's release. A file, library or hook that cannot be read is left
    out, which the other checks report."""
    wanted = {}
    image, _ = read_image(PLAYWRIGHT_DOCKERFILE)
    pinned = read_npm_version("@playwright/test")
    match = IMAGE_REFERENCE.fullmatch(image) if image else None
    suffix = re.fullmatch(r"v[^-]+(-.+)", match.group("tag")) if match else None
    if match is not None and suffix is not None and pinned is not None:
        wanted[PLAYWRIGHT_DOCKERFILE] = (
            f"{match.group('registry')}/{match.group('repository')}:"
            f"v{pinned}{suffix.group(1)}"
        )
    image, _ = read_image(GITLEAKS_DOCKERFILE)
    release, _ = read_gitleaks_release()
    match = IMAGE_REFERENCE.fullmatch(image) if image else None
    if match is not None and release is not None:
        prefix = "v" if match.group("tag").startswith("v") else ""
        wanted[GITLEAKS_DOCKERFILE] = (
            f"{match.group('registry')}/{match.group('repository')}:"
            f"{prefix}{release.removeprefix('v')}"
        )
    return wanted


def image_file_references() -> list[tuple[str, str | None]]:
    """The reference each image file names, by the file."""
    return [
        (dockerfile, read_image(dockerfile)[0])
        for dockerfile in (PLAYWRIGHT_DOCKERFILE, GITLEAKS_DOCKERFILE)
    ]


def uv_image_references() -> list[tuple[str, str | None]]:
    """The uv image of the Dockerfile. It is moved by hand, along with the
    release of CI (uv_mismatches), and the security job audits it as that
    release: a tag edited alone would build the image with the old uv."""
    text = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    return [
        ("Dockerfile", f"ghcr.io/astral-sh/uv:{tag}{digest}")
        for tag, digest in DOCKER_UV_IMAGE.findall(text)
    ]


def named_at(base: str | None, dockerfile: str, image: str) -> bool:
    """Whether a file names an image, digest included, at a commit already.
    False for a commit git does not know, so the check stays an error."""
    git = shutil.which("git")
    if not base or git is None:
        return False
    try:
        text = subprocess.run(  # noqa: S603
            [git, "show", f"{base}:{dockerfile}"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=True,
        ).stdout
    except OSError, subprocess.SubprocessError:
        return False
    return image in text


def digest_mismatches(
    images: list[tuple[str, str | None]], base: str | None = None
) -> tuple[list[str], list[str]]:
    """Check the digest of each image, by the file that names it, against
    its registry.

    The jobs pull by the digest, so a tag edited by hand alone keeps the
    old image running: in a bump of @playwright/test whose browsers did
    not change, every check passed against the release before. Returns the
    problems, and the warnings for a registry that could not be reached and
    for an image ``base`` names already, whose tag the registry moved or
    dropped since.
    """
    problems: list[str] = []
    warnings: list[str] = []
    for dockerfile, image in images:
        match = IMAGE_REFERENCE.fullmatch(image) if image else None
        if image is None or match is None or match.group("digest") is None:
            continue
        reference = image.split("@", 1)[0]
        try:
            digest = registry_digest(reference)
        except LookupError as e:
            found = warnings if named_at(base, dockerfile, image) else problems
            found.append(f"{dockerfile}: {e}")
            continue
        except OSError as e:
            warnings.append(
                f"{dockerfile}: the digest of {reference} was not checked ({e})"
            )
            continue
        if digest != match.group("digest"):
            found = warnings if named_at(base, dockerfile, image) else problems
            found.append(
                f"{dockerfile} pins {reference} by {match.group('digest')}, the "
                f"registry gives {digest} for that tag"
            )
    return problems, warnings


def fix_images() -> tuple[list[str], list[str]]:
    """Write the tag each image file should name, with its digest.

    Returns what was changed, and the warnings for a registry that could
    not be reached or does not know the tag (that file is left as it was).
    """
    changed, warnings = [], []
    for dockerfile, reference in wanted_references().items():
        try:
            digest = registry_digest(reference)
        except (LookupError, OSError) as e:
            warnings.append(f"{dockerfile} was not updated ({e})")
            continue
        path = ROOT / dockerfile
        text = path.read_text(encoding="utf-8")
        pinned = f"{reference}@{digest}"
        updated = IMAGE_FROM.sub(f"FROM {pinned}", text, count=1)
        if updated != text:
            path.write_text(updated, encoding="utf-8")
            changed.append(f"{dockerfile} now runs {pinned}")
    return changed, warnings


def main(argv: list[str] | None = None) -> int:
    """Print the mismatches and return the exit status."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n", 1)[0])
    parser.add_argument(
        "--online",
        action="store_true",
        help="also check the digest of each image against its registry",
    )
    parser.add_argument(
        "--base",
        metavar="COMMIT",
        help="only warn about the digest of an image this commit already "
        "names: its tag was moved by the registry",
    )
    parser.add_argument(
        "--fix",
        action="store_true",
        help="write the tag the library and the hook ask for into the image "
        "files, with its digest, then check as --online does",
    )
    parser.add_argument(
        "--strict-dates",
        action="store_true",
        help="fail on an exclude-newer-package entry the cutoff has passed "
        "rather than warn about it",
    )
    parser.add_argument(
        "--releases",
        action="store_true",
        help="fail when .python-version, .nvmrc, the pinned uv or the "
        "TypeScript of the type checks has missed a release",
    )
    parser.add_argument(
        "--uv-requirement",
        nargs="?",
        const=ROOT / UV_ACTION,
        type=Path,
        metavar="ACTION",
        help=f"print the uv release a copy of {UV_ACTION} installs (by default "
        "this one) as a requirement for pip-audit, and check nothing else",
    )
    args = parser.parse_args([] if argv is None else argv)
    if args.uv_requirement is not None:
        return print_uv_requirement(args.uv_requirement)
    warnings: list[str] = []
    if args.fix:
        changed, warnings = fix_images()
        for line in changed:
            print(line)
    with open(ROOT / "pyproject.toml", "rb") as f:
        pyproject = tomllib.load(f)
    build_problems = build_mismatches(pyproject)
    cutoff_problems = cutoff_problems_or_warn(pyproject, args.strict_dates)
    uv_problems = uv_mismatches()
    uv_python_problems = uv_python_mismatches()
    image_problems = playwright_image_mismatches()
    version_problems = version_mismatches()
    toolchain_problems = toolchain_mismatches(pyproject, args.releases)
    tool_problems = missed_tools() if args.releases else []
    gitleaks_problems = gitleaks_mismatches()
    digest_problems: list[str] = []
    if args.online or args.fix:
        digest_problems, digest_warnings = digest_mismatches(
            image_file_references(), args.base
        )
        warnings += digest_warnings
        # --fix leaves the uv image alone, so its hint is uv's own
        uv_digest_problems, uv_digest_warnings = digest_mismatches(
            uv_image_references(), args.base
        )
        uv_problems += uv_digest_problems
        warnings += uv_digest_warnings
    for warning in warnings:
        print(f"warning: {warning}", file=sys.stderr)

    everything = (
        build_problems
        + cutoff_problems
        + uv_problems
        + (uv_python_problems or [])
        + image_problems
        + version_problems
        + toolchain_problems
        + tool_problems
        + gitleaks_problems
        + digest_problems
    )
    if not everything:
        print(
            "uv.lock satisfies build-system.requires, the exclude-newer entries "
            "can be read, CI and the image run the same uv, the Playwright "
            "image matches, the package version agrees, the Python and Node.js "
            "versions agree and CI runs the gitleaks of the pre-commit hook"
            + (
                ", each image by the digest of its tag."
                if (args.online or args.fix) and not warnings
                else "."
            )
            + (
                " Whether that uv can install this Python was not checked: the uv "
                "on PATH is not the pinned release."
                if uv_python_problems is None
                else ""
            )
        )
        return 0
    for problem in everything:
        print(f"error: {problem}", file=sys.stderr)
    hints = (
        (
            build_problems,
            (
                f"Ask for every package of build-system.requires in the "
                f"{BUILD_GROUP} dependency group, with a range the pin meets, then run "
                "`uv lock` and commit uv.lock."
            ),
        ),
        (cutoff_problems, PASSED_ENTRY_HINT),
        (
            uv_problems,
            (
                f"Set the same uv release in {UV_ACTION} and the uv image of the "
                "Dockerfile, with the digest of its multi-arch index."
            ),
        ),
        (
            image_problems + digest_problems,
            (
                f"The Playwright image of {PLAYWRIGHT_DOCKERFILE} (tag and digest) "
                "and the @playwright/test version in package-lock.json have to "
                "agree, and the gitleaks image of "
                f"{GITLEAKS_DOCKERFILE} and the hook's release likewise: "
                "`python scripts/check_pins.py --fix` writes the tags with their "
                "digests."
            ),
        ),
        (
            version_problems,
            (
                "Set the same version in flown/__init__.py and package.json, "
                "then run `npm install` to carry it into package-lock.json."
            ),
        ),
        (
            toolchain_problems,
            (
                "Move .python-version, .nvmrc, the FROM lines of the Dockerfile, "
                "requires-python, the mypy and ruff target versions and the "
                "engines of package.json together."
            ),
        ),
        (
            tool_problems,
            (
                f"Move uv in {UV_ACTION} and the Dockerfile, the image with its "
                "digest, and TypeScript with `npm install -D --save-exact "
                f"{TYPESCRIPT_ALIAS}@npm:typescript@<version>`."
            ),
        ),
        (
            gitleaks_problems,
            (
                f"Set the image of {GITLEAKS_DOCKERFILE} to the release the "
                "pre-commit hook pins, with the digest of its multi-arch index "
                "(`python scripts/check_pins.py --fix`)."
            ),
        ),
    )
    for problems, hint in hints:
        if problems:
            print(hint, file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
