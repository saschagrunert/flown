"""Helper functions for common operations."""

import math
import re
from array import array
from datetime import UTC, datetime
from itertools import pairwise
from pathlib import Path
from typing import TYPE_CHECKING, cast

from .constants import (
    STALE_MIDNIGHT_GAP_INTERVALS,
    STALE_MIDNIGHT_GAP_SECONDS,
    STALE_MIDNIGHT_RUN_SECONDS,
    STALE_MIDNIGHT_START_SECONDS,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence

    from .types import TrackPoint

__all__ = [
    "CODE_SEPARATOR",
    "DATE_PATTERN",
    "PLAIN_ROUTE_SEPARATOR",
    "ROUTE_SEPARATOR",
    "calculate_duration_seconds",
    "has_nan",
    "last_stamps_after_gap",
    "leading_stamps_before_gap",
    "nan_to_none",
    "normalize_timestamp_text",
    "numeric_filename_key",
    "packed_points",
    "parse_iso_timestamp",
    "parse_timestamp_epoch",
    "stale_midnight_end",
    "stale_midnight_stamps",
    "utc_offset_seconds",
]

# A date as flight logs write it into names: "16 Aug 2026", "6 Aug 2026" or
# "2026-08-16"
DATE_PATTERN = re.compile(r"(?<!\d)(\d{1,2}\s+\w{3}\s+\d{4}|\d{4}-\d{2}-\d{2})")
# What separates the two airports of a route name, as patterns that
# airport_lookup splits a name at and date_tokens reads the side of a route
# from: a hyphen or a "to" between spaces ("EDDS - EDDP", "EDDS to EDDP"),
# which a name is split at first; else an en or em dash, an arrow ("->",
# ">", U+2192) or a "to" in any case between spaces; and between two codes
# any of the dashes and arrows or a slash, with or without the spaces, as
# in "EDDF-EDDM", "EDDF->EDDM" and "EDDF/EDDM". The spaces in front are
# matched from the first of them only: tried from every one, a name with a
# long run of spaces took a time that grows with the square of the run.
PLAIN_ROUTE_SEPARATOR = r"(?<!\s)\s+(?:-|to)\s+"
ROUTE_SEPARATOR = r"(?<!\s)\s+(?:->|[-\u2013\u2014>\u2192]|(?i:to))\s+"
CODE_SEPARATOR = r"\s*(?:->|[-\u2013\u2014>/\u2192])\s*"
# "2024-03-14 09:12:00": a space instead of the "T", which some tools write
# and others read, or a lowercase "t", which RFC 3339 allows
_LOOSE_TIMESTAMP_PATTERN = re.compile(r"^(\d{4}-\d{2}-\d{2})[ t](\d)")
_SECONDS_PER_DAY = 24 * 60 * 60


def normalize_timestamp_text(text: str) -> str:
    """The canonical form of a loosely written ISO timestamp.

    A space or a lowercase "t" between date and time becomes the "T" and a
    lowercase "z" the "Z"; anything else is left as it is. The parser and
    the obfuscator both read timestamps through this, so they accept the
    same ones.
    """
    text = text.strip()
    # Checked first: the parser runs this for every <when> of a track
    if text[10:11] in (" ", "t"):
        text = _LOOSE_TIMESTAMP_PATTERN.sub(r"\1T\2", text, count=1)
    if text.endswith("z"):
        text = text[:-1] + "Z"
    return text


def parse_iso_timestamp(timestamp_str: str | None) -> datetime | None:
    """Parse ISO format timestamp string to datetime object.

    Only a timestamp with a time is accepted: a date on its own is not a
    point in time. See ``normalize_timestamp_text`` for the loose forms.
    """
    if not timestamp_str:
        return None
    text = normalize_timestamp_text(timestamp_str)
    if "T" not in text:
        return None

    try:
        return datetime.fromisoformat(text)
    except ValueError, TypeError:
        return None


def parse_timestamp_epoch(timestamp_str: str | None) -> float | None:
    """Parse an ISO timestamp to Unix epoch seconds (naive values are UTC)."""
    dt = parse_iso_timestamp(timestamp_str)
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt.timestamp()


def utc_offset_seconds(timestamp_str: str | None) -> float:
    """How far the clock of an ISO timestamp is ahead of UTC (naive ones are UTC)."""
    dt = parse_iso_timestamp(timestamp_str)
    offset = dt.utcoffset() if dt is not None else None
    return offset.total_seconds() if offset is not None else 0


def calculate_duration_seconds(
    start_timestamp: str | None, end_timestamp: str | None
) -> float:
    """Calculate duration in seconds between two ISO timestamp strings."""
    if not start_timestamp or not end_timestamp:
        return 0.0

    start = parse_timestamp_epoch(start_timestamp)
    end = parse_timestamp_epoch(end_timestamp)

    if start is not None and end is not None:
        return end - start

    return 0.0


def leading_stamps_before_gap(
    stamps: Sequence[float], gap: float, longest: float = STALE_MIDNIGHT_RUN_SECONDS
) -> int:
    """How many stamps a track starts with before the first gap of its clock.

    ``stamps`` are the times of a track in seconds, in its order. 0 when the
    ones before the gap take more than ``longest`` seconds, or when the gap is
    no longer than ``gap`` seconds or than ``STALE_MIDNIGHT_GAP_INTERVALS`` of
    the usual intervals of the rest: a trail with a point every quarter of an
    hour has no gap there. A track with a single stamp after them has no usual
    interval to tell it by, and one stamp from the future is no gap.
    """
    count = next((i for i, (a, b) in enumerate(pairwise(stamps), 1) if b - a > gap), 0)
    if not count or not 0 <= stamps[count - 1] - stamps[0] <= longest:
        return 0
    before, rest = stamps[count - 1], stamps[count:]
    intervals = sorted(b - a for a, b in pairwise(rest))
    if not intervals or sorted(rest)[len(rest) // 2] - before <= gap:
        return 0
    usual = intervals[len(intervals) // 2]
    if rest[0] - before <= STALE_MIDNIGHT_GAP_INTERVALS * usual:
        return 0
    return count


def _is_jan_first(ts: float) -> bool:
    try:
        day = datetime.fromtimestamp(ts, UTC)
    except ValueError, OverflowError:
        # A local time of the first or the last day a datetime can hold, such
        # as an empty date written with an offset, is outside of them in UTC
        return False
    return (day.month, day.day) == (1, 1)


def stale_midnight_stamps(stamps: Sequence[float], utc_offset: float = 0) -> int:
    """How many stamps at the start of a track are from before its clock was set.

    A logger that knows the date before the time writes 00:00:00 of the day
    until then, or counts from there (see ``STALE_MIDNIGHT_GAP_SECONDS``):
    with those as the start, every time of the track is its time of day. The
    midnight is that of UTC or, ``utc_offset`` seconds ahead of it, the one of
    the stamps as written. Never on January 1st, where the obfuscator puts the
    start of every flight: the gap after it is one of the recording there, or
    cannot be told from one. The parser drops these stamps, and the obfuscator
    moves them to the start of the flight.
    """
    if not stamps:
        return 0
    for start in {stamps[0], stamps[0] + utc_offset}:
        after_midnight = start % _SECONDS_PER_DAY
        if after_midnight >= STALE_MIDNIGHT_START_SECONDS or _is_jan_first(start):
            continue
        count = leading_stamps_before_gap(stamps, STALE_MIDNIGHT_GAP_SECONDS)
        if count > 1 or after_midnight < 1:
            return count
    return 0


def stale_midnight_end(stamps: Sequence[float], utc_offset: float = 0) -> int:
    """How many stamps at the end of a track are the end of the day.

    ``stale_midnight_stamps`` for the other end: the same 23:59:59 or 00:00:00
    after a long gap is no landing, and the time to it would tell when the
    flight was. Not in a track from midnight on January 1st on, whose times
    count from the start of the flight.
    """
    if not stamps or (_is_jan_first(stamps[0]) and stamps[0] % _SECONDS_PER_DAY < 1):
        return 0
    if all(
        (end + 1) % _SECONDS_PER_DAY >= 2
        for end in (stamps[-1], stamps[-1] + utc_offset)
    ):
        return 0
    return last_stamps_after_gap(stamps, STALE_MIDNIGHT_GAP_SECONDS)


def last_stamps_after_gap(stamps: Sequence[float], gap: float) -> int:
    """How many equal stamps a track ends with after a gap of its clock.

    See ``leading_stamps_before_gap``.
    """
    return leading_stamps_before_gap([-ts for ts in reversed(stamps)], gap, longest=0)


def numeric_filename_key(path: str) -> tuple[int, int, str]:
    """Sort key that orders files numerically by leading digits in the filename."""
    name = Path(path).name
    match = re.match(r"(\d+)", name)
    if match:
        return (0, int(match.group(1)), name)
    return (1, 0, name)


def packed_points(points: Iterable[TrackPoint]) -> array[float]:
    """The latitude, longitude, altitude and time of every point, in turn.

    NaN for the altitude or the time of a point without one (see
    ``nan_to_none``), which no point of a parse has otherwise.
    """
    return array(
        "d",
        [math.nan if value is None else value for point in points for value in point],
    )


def has_nan(values: list[float]) -> bool:
    """Whether a column of floats holds a NaN."""
    # The sum is NaN when a value is (or two infinities cancel, which only
    # costs the slower way): one pass in C rather than one call per value
    return math.isnan(sum(values)) and any(map(math.isnan, values))


def nan_to_none(values: list[float]) -> list[float | None]:
    """A column of altitudes or times, None for NaN."""
    if has_nan(values):
        return [None if math.isnan(value) else value for value in values]
    # No None in it: the list itself, as list is invariant to mypy
    return cast("list[float | None]", values)
