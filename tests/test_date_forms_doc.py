"""doc/date-forms.md lists the forms of dates by example: each example is held
to the rules of the code, or the page would promise what they do not do.
"""

import re
from pathlib import Path

import pytest

from flown.date_tokens import find_day_tokens, find_possible_date_tokens, strip_dates

PAGE = Path(__file__).parent.parent / "doc" / "date-forms.md"

# Examples of a paragraph that are no case of it, but the letters, the words
# and the texts its sentences speak of
NOT_A_CASE = {
    # A part of an example next to it, or what is left of one
    *("Summer", "1612/1718", "VIE", "Uhr", "Easter"),
    # A year of four digits in a time
    *("h", "m", "s"),
    # A range with a unit after a date, which goes
    *("2026-08-16 14-30 min", "2026-08-16 18-75 m", "2026-08-16 07-25 RWY"),
    # A date next to a code that stays
    "SZG - VIE 16.08.2026",
}


def _examples(kind: str) -> list[str]:
    """The examples of the paragraphs that start with ``kind``."""
    paragraphs = PAGE.read_text(encoding="utf-8").split("\n\n")
    return [
        example.replace("\n", " ")
        for paragraph in paragraphs
        if re.match(rf"{kind}\b", paragraph)
        for example in re.findall(r"`([^`]+)`", paragraph)
        if example not in NOT_A_CASE
    ]


@pytest.mark.parametrize("example", _examples("Found"))
def test_what_the_page_says_is_found(example):
    assert find_day_tokens(example) != []
    assert strip_dates(example) != example


@pytest.mark.parametrize("example", _examples("Left alone"))
def test_what_the_page_says_is_left_alone(example):
    assert find_day_tokens(example) == []
    assert strip_dates(example) == example


@pytest.mark.parametrize("example", _examples("Possible"))
def test_what_the_page_says_may_be_a_date(example):
    assert find_possible_date_tokens(example) != []
    assert find_day_tokens(example) == []
    assert strip_dates(example) == example


def test_every_kind_of_paragraph_has_examples():
    assert len(_examples("Found")) > 200
    assert len(_examples("Left alone")) > 40
    assert len(_examples("Possible")) > 10
