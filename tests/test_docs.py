"""The documentation: its links, its map of the modules and the issue form."""

import functools
import re
import subprocess
from pathlib import Path
from urllib.parse import unquote

import pytest

ROOT = Path(__file__).parent.parent
ISSUE_TEMPLATES = ROOT / ".github" / "ISSUE_TEMPLATE"

FENCE = re.compile(r"^ *(```|~~~).*?^ *\1 *$", re.MULTILINE | re.DOTALL)
LINK = re.compile(r"\]\(([^)\s]+)\)")
HEADING = re.compile(r"^#{1,6} +(.+?) *$", re.MULTILINE)


def _tracked(*patterns: str) -> list[str]:
    """The files git knows or would add, so one left behind by a tool in the
    checkout is none of them."""
    result = subprocess.run(  # noqa: S603
        ["git", "ls-files", "-co", "--exclude-standard", "--", *patterns],  # noqa: S607
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    return [name for name in result.stdout.splitlines() if (ROOT / name).is_file()]


def _anchor(heading: str) -> str:
    """The anchor GitHub gives a heading."""
    text = re.sub(r"!?\[([^\]]*)\]\([^)]*\)|<[^>]+>", r"\1", heading)
    return re.sub(r"[^\w\- ]", "", text.strip().lower()).replace(" ", "-")


@functools.cache
def _anchors(path: Path) -> frozenset[str]:
    """Every anchor of a page; a heading that comes again gets a number."""
    seen: dict[str, int] = {}
    anchors = set()
    for heading in HEADING.findall(FENCE.sub("", path.read_text(encoding="utf-8"))):
        anchor = _anchor(heading)
        count = seen.get(anchor, 0)
        seen[anchor] = count + 1
        anchors.add(f"{anchor}-{count}" if count else anchor)
    return frozenset(anchors)


def _broken(source: Path, target: str) -> bool:
    name, _, anchor = unquote(target).partition("#")
    path = (source.parent / name).resolve() if name else source
    if not path.exists():
        return True
    return bool(anchor) and path.suffix == ".md" and anchor not in _anchors(path)


@pytest.mark.parametrize("name", _tracked("*.md"))
def test_the_links_of_a_page_lead_somewhere(name):
    """A heading that moves to another page takes its anchor along, and GitHub
    opens the old link at the top of the page without a word."""
    source = ROOT / name
    text = FENCE.sub("", source.read_text(encoding="utf-8"))
    links = [link for link in LINK.findall(text) if "://" not in link]

    assert [link for link in links if _broken(source, link)] == []


def test_the_links_of_the_code_to_the_pages_lead_somewhere():
    """The site, the messages and the issue form link to GitHub's main."""
    url = re.compile(
        r"https://github\.com/saschagrunert/flown/blob/main/([^\s\"'`)>]+\.md[#\w-]*)"
    )
    names = _tracked("flown/*.py", "flown/frontend", "flown/templates", ".github")
    links = {
        (name, link)
        for name in names
        for link in url.findall((ROOT / name).read_text(encoding="utf-8"))
    }

    assert [pair for pair in sorted(links) if _broken(ROOT / "x", pair[1])] == []


def test_the_map_of_the_modules_names_every_module():
    guide = (ROOT / "DEVELOPMENT.md").read_text(encoding="utf-8")
    section = guide.split("## The Python modules", 1)[1].split("\n## ", 1)[0]
    modules = {path.stem for path in (ROOT / "flown").glob("*.py")} - {"__init__"}

    named = set(re.findall(r"`(\w+)`", section))

    assert sorted(modules - named) == []
    assert sorted(named - modules) == []


def test_an_issue_can_start_blank():
    """With a form and no such line GitHub offers the form alone."""
    config = (ISSUE_TEMPLATES / "config.yml").read_text(encoding="utf-8")

    assert re.search(r"^blank_issues_enabled: true$", config, re.MULTILINE)


def test_the_issue_form_asks_for_what_a_report_needs():
    """Read as text: the tests have no YAML parser (the pre-commit hooks check
    the syntax). GitHub drops a form it cannot use without a word, so each
    field has to have an id of its own and a label."""
    form = (ISSUE_TEMPLATES / "kml-file.yml").read_text(encoding="utf-8")
    intro, *fields = re.split(r"^  - type: ", form, flags=re.MULTILINE)[1:]
    ids = [re.findall(r"^    id: (\w+)$", field, re.MULTILINE) for field in fields]
    by_id = {name: field for (name,), field in zip(ids, fields, strict=True)}

    assert "python -m flown.obfuscate" in intro
    assert len(by_id) == len(fields)
    assert all("\n      label: " in field for field in fields)
    assert "required: true" in by_id["app"]
    assert "required: true" in by_id["list"]
    assert "python -m flown --list" in by_id["list"]
