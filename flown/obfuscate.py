"""KML date and timestamp obfuscation for privacy.

Shifts the timestamps of a file so that every flight starts at midnight
(00:00:00 UTC) on January 1st of its actual (UTC) year: neither the date nor
the time of day of a flight is kept. The flight starts with its first track,
and the time of a view, a marker or a TimeSpan in none of its tracks moves to
the end of the one before, or to its start (see ``_Flight``), but for a
TimeSpan that a path without a time of its own takes its times from (see
``_inherited_spans``). A time of a track that the parser drops, such as the
midnight that a logger writes until its clock is set, is held to those it keeps
(see ``_with_consistent_times``).
A flight moves by one offset of whole seconds, so everything computed from its
timestamps stays exactly as it was: the intervals between its points, the gaps
between its tracks, their order, its durations, speeds, landings and flight
time, and its year. The timestamps are grouped into flights (see
``_timestamp_groups``); a file usually holds one and moves by one offset,
while a file with flights on several dates puts each of them at midnight on
January 1st of its own year.
Covered are ``<when>`` (gx:Track and TimeStamp) and
``<TimeSpan><begin>/<end>``, with or without a namespace prefix. The check
holds every flight to that start (see ``_timestamp_violations``).

Dates without a timestamp move to January 1st of their own year: date-only
timestamps, Charterware description dates ("Flight Jan 12 2026 03:01PM"
becomes "Flight Jan 01 2026 12:00AM"), route names with dates ("EDDS to
EDDP - 16 Aug 2026", "EDDS to EDDP - 2026-08-16") and the SkyDemon marker
names (Log Start, Takeoff, Landing, Log Stop), which lose their time. A
date in a name that the parser reads a year from ("16 Aug 2026",
"2026-08-16", or the first in another form, "16.08.2026") moves to January
1st as well; every other date, part of a date, time of day, weekday, holiday
and Unix time in a name, a description or another element of free text (a
Snippet, an address, the value of a Data, ``TEXT_ELEMENT_PATTERN``) is taken out
(``date_tokens.stray_date_spans``), as the check would report it, until
nothing of it is left. The check reports the parts of dates in the text
of every element, and those outside the free text have to go by hand, as
the dates, times of day and weekdays there do. Every ``creator`` attribute
is replaced with a generic value. Files are rewritten atomically and in
place; ``rename_dated_files`` removes the date and time from Charterware
file names ("2026-01-12_1513h_OE-AKI_LOAV-LOAV.kml") and the dates from
other file names ("1_DEHYL_DA40_16Aug.kml").
"""

import argparse
import html
import os
import re
import sys
from bisect import bisect_left, bisect_right
from datetime import UTC, datetime, time, timedelta
from enum import Enum, auto
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING, NamedTuple
from urllib.parse import unquote

# As in __main__.py: this module is a command of its own, and an older Python
# fails in one of those below with an error that says nothing of the reason
if sys.version_info < (3, 14):  # noqa: UP036
    sys.exit(
        f"Error: flown needs Python 3.14 or newer, this is {sys.version.split()[0]}"
    )

from .aircraft import parse_aircraft_from_filename
from .cache import atomic_write
from .constants import (
    MAX_TIMESTAMP_DISTANCE_SECONDS,
    STALE_MIDNIGHT_GAP_SECONDS,
)
from .date_tokens import (
    CHARTERWARE_DATE_PATTERN,
    EPOCH_PATTERN,
    MAX_DAYS_AFTER_JAN_1,
    MOST_PASSES,
    any_month_number,
    charterware_datetime,
    dated_name,
    epoch_is_obfuscated,
    epoch_spans,
    field_may_be_date,
    find_date_tokens,
    find_day_tokens,
    find_holiday_tokens,
    find_named_date_parts,
    find_partial_date_tokens,
    find_possible_date_tokens,
    find_recorder_names,
    find_time_tokens,
    find_times_after_jan_first,
    find_weekday_tokens,
    flight_log_date,
    glider_year,
    is_style_of_a_flight_word,
    merged_spans,
    month_number,
    stray_date_spans,
    without_spans,
)
from .date_words import MONTHS_LONG, MONTHS_SHORT
from .helpers import (
    last_stamps_after_gap,
    leading_stamps_before_gap,
    normalize_timestamp_text,
    parse_iso_timestamp,
    utc_offset_seconds,
)
from .logger import escape_unencodable, logger
from .parser_gx_track import consistent_timestamps
from .validation import KmlListing, list_kml_files

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Iterator

__all__ = [
    "ObfuscationCheck",
    "check_directory",
    "check_kml",
    "obfuscate_kml_content",
    "obfuscate_kml_file",
    "obfuscate_kml_files",
    "rename_charterware_files",
    "rename_dated_files",
]

# An optional namespace prefix of an element name ("kml:when")
_PREFIX = r"(?:[\w.-]+:)?"

# gx:Track/TimeStamp <when> and TimeSpan <begin>/<end>, plain or in CDATA,
# and with a comment or a processing instruction inside, which the parser
# drops as well
TIMESTAMP_PATTERN = re.compile(
    r"(<(" + _PREFIX + r"(?:when|begin|end))\b[^>]*>)"
    r"((?:<!\[CDATA\[.*?\]\]>|<!--(?s:.*?)-->|<\?(?s:.*?)\?>|[^<])*)(</\2\s*>)"
)
CDATA_PATTERN = re.compile(r"^\s*<!\[CDATA\[(.*?)\]\]>\s*$", re.DOTALL)
# Comments and processing instructions, which the parser drops
COMMENT_PATTERN = re.compile(r"<!--.*?-->|<\?.*?\?>", re.DOTALL)
# The marks around a CDATA section, and a section that stands in the middle
# of a text rather than around all of it ("16.<![CDATA[08]]>.2026"): the
# text a reader sees runs across it
CDATA_MARK_PATTERN = re.compile(r"<!\[CDATA\[|\]\]>")
_SPLIT_CDATA = re.compile(r"[^>\s]<!\[CDATA\[|\]\]>[^<\s]")
# The declaration a document starts with, the one processing instruction
# every KML file has
XML_DECLARATION_PATTERN = re.compile(r"\A\ufeff?\s*<\?xml\b.*?\?>", re.DOTALL)
# ISO 8601 writes a fraction of a second with a dot or a comma, and Python
# reads both ("09:12:00,5Z")
FRACTION_PATTERN = re.compile(r"[.,](\d+)")
UTC_OFFSET_PATTERN = re.compile(r"[+-]\d{2}:?\d{2}$")
# Valid KML timestamps without a time: xsd:date and xsd:gYearMonth
DATE_ONLY_PATTERN = re.compile(r"(\d{4})-\d{2}-\d{2}(Z|[+-]\d{2}:\d{2})?")
YEAR_MONTH_PATTERN = re.compile(r"(\d{4})-(\d{2})(Z|[+-]\d{2}:\d{2})?")
# xsd:gYear: a year alone gives nothing away the export does not keep
YEAR_ONLY_PATTERN = re.compile(r"\d{4}(?:Z|[+-]\d{2}:\d{2})?")

# SkyDemon marker: "Takeoff: 04 Feb 2025 10:08 Z", with or without seconds
_MARKER_DATE_RE = r"(Log Start|Takeoff|Landing|Log Stop):\s*\d{1,2}\s+\w{3}\s+"
_MARKER_TIME_RE = r"\d{2}:\d{2}(?::\d{2})?\s+Z"
NAME_DATE_PATTERN = re.compile(
    r"(<("
    + _PREFIX
    + r"name)\b[^>]*>)\s*"
    + _MARKER_DATE_RE
    + r"(\d{4})\s+"
    + _MARKER_TIME_RE
    + r"\s*(</\2\s*>)"
)
CHECK_NAME_DATE_PATTERN = re.compile(_MARKER_DATE_RE + r"\d{4}\s+" + _MARKER_TIME_RE)

# Route name with date: "<name>EDDS to EDDP - 16 Aug 2026</name>", or in the
# ISO form the parser reads too ("EDDS to EDDP - 2026-08-16", see
# helpers.DATE_PATTERN)
ROUTE_DATE_PATTERN = re.compile(
    r"(?P<head><(?P<tag>" + _PREFIX + r"name)\b[^>]*>[^<]*?\s-\s)"
    r"(?:(?P<day>\d{1,2})\s+(?P<month>[A-Za-z]{3})\s+(?P<year>\d{4})"
    r"|(?P<iso_year>\d{4})-(?P<iso_month>\d{2})-(?P<iso_day>\d{2}))"
    r"(?P<tail>\s*</(?P=tag)\s*>)"
)
# A date in a name that the parser reads the year of a flight from: what
# helpers.DATE_PATTERN matches ("EDDS 16 Aug 2026", "16 Mai 2026", "6 Aug
# 2026", "2026-08-16"). The same two shapes (TestProperties checks that each
# date DATE_PATTERN finds is one of them), but without its lookbehind, so it
# matches after a digit too ("116 Aug 2026")
NAME_YEAR_DATE_PATTERN = re.compile(
    r"(?P<day>\d{1,2})\s+(?P<month>\w{3})\s+(?P<year>\d{4})|(?P<iso_year>\d{4})-\d{2}-\d{2}"
)
# The elements of KML whose text is free text, which the rewrite scrubs: a
# name and a description, a Snippet (snippet in KML 2.0), an address and a
# phone number, the value and the displayName of a Data, a SimpleData, the
# text of a BalloonStyle, and the linkName, linkDescription, linkSnippet and
# message of a NetworkLinkControl. Not the gx:value of a gx:SimpleArrayData,
# which holds a number for each point of a track as the coordinates do.
_FREE_TEXT_ELEMENTS = (
    "name",
    "description",
    "Snippet",
    "snippet",
    "address",
    "phoneNumber",
    "value",
    "displayName",
    "SimpleData",
    "text",
    "linkName",
    "linkDescription",
    "linkSnippet",
    "message",
)
_FREE_TEXT_TAG = (
    r"(?!gx:)" + _PREFIX + r"(" + "|".join(_FREE_TEXT_ELEMENTS) + r")(?![\w.:-])"
)
_FREE_TEXT_TAG_PATTERN = re.compile(_FREE_TEXT_TAG)
# What an element holds when it has no element inside: its text, plain, in
# CDATA or with a comment or a processing instruction inside, which a reader
# drops
_ELEMENT_BODY = r"((?:<!\[CDATA\[(?s:.*?)\]\]>|<!--(?s:.*?)-->|<\?(?s:.*?)\?>|[^<])*)"
# A free-text element (_FREE_TEXT_ELEMENTS): its start tag, its name, the
# name without the prefix, its text and its end tag
TEXT_ELEMENT_PATTERN = re.compile(
    r"(<(" + _FREE_TEXT_TAG + r")\b[^>]*>)" + _ELEMENT_BODY + r"(</\2\s*>)"
)
# Any element with text and no element inside, for the check's scan of the
# parts of dates: its name and its text. A quoted attribute value may hold a
# ">"; a start tag that closes itself has no text.
_LEAF_ELEMENT_PATTERN = re.compile(
    r"<(?P<tag>" + _PREFIX + r"[A-Za-z_][\w.-]*)"
    r"""(?:\s(?:[^<>"']|"[^"<]*"|'[^'<]*')*)?(?<!/)>"""
    + _ELEMENT_BODY
    + r"</(?P=tag)\s*>"
)
# A field of an ExtendedData, a Data or a SimpleData: its name and its text
_FIELD_PATTERN = re.compile(
    r"<" + _PREFIX + r"(?:Simple)?Data\b[^<>]*?\sname\s*=\s*(?P<quote>[\"'])"
    r"(?P<name>[^\"'<>]*)(?P=quote)[^<>]*>"
    r"(?:\s*<" + _PREFIX + r"displayName>[^<]*</" + _PREFIX + r"displayName>)?"
    r"(?:\s*<" + _PREFIX + r"value>)?(?:\s*<!\[CDATA\[)?(?P<value>[^<\]]*)"
)
# The values of a track's points, one for each (gx:SimpleArrayData): its name
# and all of them
_ARRAY_PATTERN = re.compile(
    r"<(?P<tag>" + _PREFIX + r"SimpleArrayData)\b[^<>]*?\sname\s*=\s*(?P<quote>[\"'])"
    r"(?P<name>[^\"'<>]*)(?P=quote)[^<>]*(?<!/)>(?P<values>(?s:.*?))</(?P=tag)\s*>"
)
_ARRAY_VALUE_PATTERN = re.compile(r"value>\s*([^<\s][^<]*)")
# The name of a field, which is text for a reader as its value is. Not an id or
# a reference (id, styleUrl, schemaUrl), which may look like a date.
_FIELD_NAME_PATTERN = re.compile(
    r"<" + _PREFIX + r"(?:Data|SimpleData|SimpleArrayData|SimpleField)\b[^<>]*?"
    r"\sname\s*=\s*(?:\"([^\"<]*)\"|'([^'<]*)')"
)
# A number and nothing else: in an element other than a name or a
# description, a decimal ("16.8", "12.10") is the speed of a point or the
# heading of a view rather than a day and a month
_PLAIN_NUMBER = re.compile(r"\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)\s*")
TEXT_PART_PATTERN = re.compile(
    r"<!\[CDATA\[(?P<cdata>(?s:.*?))\]\]>|<!--(?s:.*?)-->|<\?(?s:.*?)\?>|(?P<text>[^<]+)"
)
# Either quote: creator="SkyDemon" or creator='SkyDemon'
CREATOR_PATTERN = re.compile(r"""(\screator\s*=\s*(?P<quote>["']))(.*?)((?P=quote))""")
GENERIC_CREATOR = "flown"

# Charterware file name: YYYY-MM-DD_HHMMh_REGISTRATION_ROUTE (see aircraft.py)
CHARTERWARE_NAME_PATTERN = re.compile(
    r"(?P<year>\d{4})-(?P<month>\d{2})-(?P<day>\d{2})"
    r"_(?P<hour>[01]\d|2[0-3])(?P<minute>[0-5]\d)h_(?P<rest>.+)"
)
MINUTES_PER_DAY = 24 * 60

# The temp file of _write_atomic (cache.atomic_write): ".<name>.kml.XXXXXXXX.tmp"
TEMP_FILE_PATTERN = re.compile(r"^\..*\.kml\.[^.]+\.tmp$", re.IGNORECASE)

# Timestamps further apart than this belong to different flights, unless they
# are in the same track (see _timestamp_groups)
FLIGHT_GAP = timedelta(hours=12)
# Closer than this, a timestamp outside every track joins the flight before it
# even across New Year
CONTINUOUS_GAP = timedelta(hours=2)

# So many different times of point markers, over so long, say when a flight was
# where, and the rewrite may not make them a single time (see
# _point_times_lost). A few seconds before the start of a line are no flight.
POINTS_THAT_TIME_A_FLIGHT = 10
SPAN_THAT_TIMES_A_FLIGHT = timedelta(minutes=2)

# So long a gap right after the start of a track that is at midnight on January
# 1st already may be the time of day of a flight whose clock was not set at
# first, which an earlier version kept: the check warns of it
STALE_START_GAP = timedelta(hours=2)

# Coordinate lists: most of a track's text, and numbers only, with the
# indent before each, which the catch-all scan skips as well. The indent
# starts where the blank run does, or a long run that leads to no such tag
# would be scanned again from each of its characters.
COORDINATES_PATTERN = re.compile(
    r"(?<!\s)\s*<(" + _PREFIX + r"(?:coordinates|coord))\b[^>]*>[^<]*</\1\s*>"
)

# A timestamp in the form the rewrite writes, on one of the days a flight
# moved to January 1st runs into: nothing in it fails the catch-all scan
# for dates (it passes those days) or for times of day (which leaves the
# timestamps out), and a track is little else once its coordinates are out,
# so the scan skips them, with the indent before each. _timestamp_violations
# checks them all. The indent from the start of its run, as above.
CANONICAL_TIMESTAMP_PATTERN = re.compile(
    r"(?<!\s)\s*<("
    + _PREFIX
    + r"(?:when|begin|end))>\d{4}-01-0[1-"
    + str(1 + MAX_DAYS_AFTER_JAN_1)
    + r"]T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?Z</\1>"
)

PLACEMARK_PATTERN = re.compile(r"<(" + _PREFIX + r"Placemark)\b.*?</\1\s*>", re.DOTALL)
# What the parser makes one path of: a gx:MultiTrack, else a gx:Track (see
# parser_gx_track._flights)
MULTI_TRACK_PATTERN = re.compile(
    r"<(" + _PREFIX + r"MultiTrack)\b.*?</\1\s*>", re.DOTALL
)
TRACK_PATTERN = re.compile(r"<(" + _PREFIX + r"Track)\b.*?</\1\s*>", re.DOTALL)
# A point marker: a Placemark with a Point and no path, whose TimeStamp is no
# track but joins the flight it belongs to (see _timestamp_groups)
POINT_PATTERN = re.compile(r"<" + _PREFIX + r"Point\b")
PATH_GEOMETRY_PATTERN = re.compile(
    r"<" + _PREFIX + r"(?:LineString|Track|MultiTrack)\b"
)
# A saved view, whose times say what the viewer shows and not when the flight
# was: the parser ignores them (parser_common._view_time)
VIEW_PATTERN = re.compile(
    r"<(" + _PREFIX + r"(?:LookAt|Camera))\b.*?</\1\s*>", re.DOTALL
)
# The start and the end tags around the times of a Folder or a Document: of
# those two, and of what may hold a time in them that is not their own
_CONTAINER_TAG_PATTERN = re.compile(
    r"<(?P<end>/?)"
    + _PREFIX
    + r"(?P<tag>Document|Folder|Placemark|NetworkLink|GroundOverlay|PhotoOverlay"
    r"|ScreenOverlay|LookAt|Camera|TimeSpan|TimeStamp)\b[^<>]*(?<!/)>"
)
# The TimeSpan of a Folder or a Document is that of a flight in it when it is
# shorter than this: one of the whole day, or of a trip, is not
LONGEST_FLIGHT_SPAN = timedelta(hours=23)
# What tells the containers of _give_to_paths from those of _scan_timestamps,
# which are numbered from 0
_CONTAINERS = -1


def _timestamp_text(raw: str) -> str:
    """The timestamp of a <when> element in the form the rewrite emits.

    A comment or a processing instruction is dropped and a CDATA section
    unwrapped, a space between date and time becomes the "T" and a
    lowercase "z" the "Z"; anything else is left as it is.
    """
    has_markup = "<!--" in raw or "<?" in raw
    text = COMMENT_PATTERN.sub("", raw).strip() if has_markup else raw.strip()
    cdata = CDATA_PATTERN.match(text)
    if cdata:
        text = cdata.group(1).strip()
    # "2024-03-14 09:12:00" and a lowercase "z" are read by the parsers of
    # some tools, so they are read here too (the same rule as the parser's);
    # the rewrite emits the canonical form
    return normalize_timestamp_text(text)


def _parse_full_timestamp(ts_str: str) -> datetime | None:
    """Parse an ISO timestamp as an aware UTC datetime (naive values are UTC)."""
    dt = parse_iso_timestamp(ts_str)
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    try:
        return dt.astimezone(UTC)
    except OverflowError:
        # "0001-01-01T00:00:00+01:00" is no time in UTC: the check asks for
        # its removal, as for any other timestamp it cannot read
        return None


def _extract_frac(ts_str: str) -> str:
    """The fraction of a second of a timestamp ('.5848380'), '' without one.

    With a dot, the way the rewrite writes it, also when the timestamp had
    a comma: dropping that fraction changed the intervals of the flight.
    """
    match = FRACTION_PATTERN.search(ts_str)
    return f".{match.group(1)}" if match else ""


def _format_timestamp(dt: datetime, frac: str = "") -> str:
    """Format a UTC datetime back to KML timestamp format."""
    return f"{dt.strftime('%Y-%m-%dT%H:%M:%S')}{frac}Z"


def _format_description_date(prefix: str, dt: datetime, long_month: bool) -> str:
    month = MONTHS_LONG[dt.month - 1] if long_month else MONTHS_SHORT[dt.month - 1]
    hour12 = dt.hour % 12 or 12
    meridiem = "AM" if dt.hour < 12 else "PM"
    return (
        f"{prefix}{month} {dt.day:02d} {dt.year} {hour12:02d}:{dt.minute:02d}{meridiem}"
    )


def _parse_route_date(match: re.Match[str]) -> datetime | None:
    """Parse a route name date match ("16 Aug 2026", "2026-08-16") in UTC."""
    if match["iso_year"] is not None:
        year, day = int(match["iso_year"]), int(match["iso_day"])
        month: int | None = int(match["iso_month"])
    else:
        year, day = int(match["year"]), int(match["day"])
        month = month_number(match["month"])
    if month is None:
        return None
    try:
        return datetime(year, month, day, tzinfo=UTC)
    except ValueError:
        return None


def _is_jan_first(dt: datetime | None) -> bool:
    return dt is not None and dt.month == 1 and dt.day == 1


def _is_canonical_start(dt: datetime | None) -> bool:
    """Whether a time is midnight on January 1st, the start of every flight.

    A fraction of a second may follow: the shift is one of whole seconds, so
    that every timestamp keeps the fraction it was written with.
    """
    return (
        dt is not None
        and _is_jan_first(dt)
        and dt.time().replace(microsecond=0) == time()
    )


def _timestamp_groups(
    timestamps: Iterable[datetime], tracks: Iterable[Iterable[datetime]]
) -> list[list[datetime]]:
    """Group timestamps into flights, each sorted, in the order of their start.

    A track is one piece of a flight however long it runs, and so is each
    timestamp outside one. A track is what the parser makes a path of, and
    gives the year of its start: a gx:Track, the tracks of a gx:MultiTrack
    together, a Placemark for the timestamps of no track in it (the
    TimeSpan of a LineString), and the TimeSpan of a Folder or a Document
    that a LineString in it takes its times from; a point marker's TimeStamp
    (a Placemark with a Point and no path) is outside every track. Pieces in
    time order join the flight before them when they overlap it, or when they
    follow it within ``FLIGHT_GAP`` in the same UTC year: a track that starts
    on January 1st must not move into the year of the flight that ended the
    night before, since the parser keeps it in its own. Only a timestamp
    outside every track joins within ``CONTINUOUS_GAP`` across New Year too:
    no path takes its year from it. A flight is never split: one that runs
    past the days after January 1st keeps its intervals and fails the check
    instead of running backwards in time.

    A timestamp of a track more than ``MAX_TIMESTAMP_DISTANCE_SECONDS`` from
    the median of the track is a clock error, as the parser has it (a
    logger's clock at its default date until the GPS fix): it is a piece of
    its own, so it neither holds the flight back from moving nor stays
    behind with a date of its own.
    """
    pieces: list[list[datetime]] = []
    for track in tracks:
        piece = sorted(set(track))
        if not piece:
            continue
        median = piece[len(piece) // 2]
        limit = timedelta(seconds=MAX_TIMESTAMP_DISTANCE_SECONDS)
        pieces.append([dt for dt in piece if abs(dt - median) <= limit])
        pieces.extend([dt] for dt in piece if abs(dt - median) > limit)
    in_track = {dt for piece in pieces for dt in piece}
    loose = set(timestamps) - in_track
    pieces.extend([dt] for dt in loose)
    pieces.sort()

    groups: list[list[datetime]] = []
    group_end: datetime | None = None
    for piece in pieces:
        start = piece[0]
        if group_end is not None and (
            start <= group_end
            or (start - group_end <= FLIGHT_GAP and start.year == groups[-1][0].year)
            or (start in loose and start - group_end <= CONTINUOUS_GAP)
        ):
            groups[-1].extend(piece)
            group_end = max(group_end, piece[-1])
        else:
            groups.append(list(piece))
            group_end = piece[-1]
    return [sorted(set(group)) for group in groups]


class _Role(Enum):
    """What a timestamp says about the flight it belongs to, the best first."""

    # A <when> of a gx:Track: when the aircraft was where
    TRACK = auto()
    # The time of a Placemark with a path and no gx:Track times, which the
    # parser gives that path (the TimeSpan of a LineString), or the TimeSpan
    # of the Folder or the Document that such a path without a time of its
    # own takes its times from (see _inherited_spans)
    PATH = auto()
    # A point marker's, or any other TimeSpan of a Document, a Folder or the
    # Placemark around a gx:Track
    LOOSE = auto()
    # A saved view's
    VIEW = auto()


class _Stamp(NamedTuple):
    """A full timestamp of a document, in UTC."""

    # When it counts as: the midnight a track starts with before its clock is
    # set counts as the first time after it (see _with_consistent_times)
    time: datetime
    role: _Role
    # The container that holds it (see _scan_timestamps), None for none
    source: tuple[int, int] | None
    # The gx:Track that holds it: which of those of the gx:MultiTrack
    # that ``source`` may be
    track: int | None = None


class _Flight(NamedTuple):
    """How the timestamps of one group (see _timestamp_groups) move.

    The flight starts with its first gx:Track, not with the first timestamp
    of any kind: a view, a marker or a TimeSpan often holds the day of the
    flight from 00:00:00 on, and a flight moved by that offset kept its
    time of day. A flight without a gx:Track starts with the first time of
    the best ``_Role`` it has.
    """

    # The first time of its tracks, or of what stands in for them
    start: datetime
    # Where its tracks and paths, or what stands in for them, start and
    # end, in order and joined where they overlap; the starts on the whole
    # second
    starts: list[datetime]
    ends: list[datetime]
    # Where it moves to: midnight on January 1st of the year of the group
    target: datetime
    # The paths that start before the first gx:Track, and the first time of
    # them: they move to midnight on their own, or a LineString with a
    # TimeSpan of the whole day would give the track's time of day away
    early: frozenset[tuple[int, int] | None]
    early_start: datetime | None

    def held(self, stamp: _Stamp) -> datetime:
        """The time of a timestamp, or the nearest before it that tells nothing.

        One of a view, a marker or a TimeSpan can be before the flight,
        after it or between two of its tracks: its distance from the start
        would say when that was ("00:00:00" and "23:59:59" of the day, or
        the midnight between an evening and a morning). It moves to the end
        of the track before it, or to the start of the flight.
        """
        if stamp.role in (_Role.TRACK, _Role.PATH):
            return stamp.time
        index = bisect_right(self.starts, stamp.time) - 1
        if index < 0:
            return self.starts[0]
        end = self.ends[index]
        return stamp.time if stamp.time <= end else end.replace(microsecond=0)

    def moved(self, stamp: _Stamp) -> datetime:
        """Where a timestamp of the flight moves, by whole seconds."""
        start = self.start
        if self.early_start is not None and stamp.source in self.early:
            start = self.early_start
        return self.held(stamp) + (self.target - start.replace(microsecond=0))


def _joined(
    spans: list[tuple[datetime, datetime]],
) -> tuple[list[datetime], list[datetime]]:
    """The starts, on the whole second, and the ends of spans of time.

    In order, and those that overlap as one. A time held to the end of a span
    is on the whole second as well, which may be the one that a short span
    starts in.
    """
    starts: list[datetime] = []
    ends: list[datetime] = []
    for first, last in sorted(spans):
        start = first.replace(microsecond=0)
        if ends and start <= ends[-1]:
            ends[-1] = max(ends[-1], last)
        else:
            starts.append(start)
            ends.append(last)
    return starts, ends


def _flights(
    stamps: list[_Stamp], groups: list[list[datetime]]
) -> dict[datetime, _Flight]:
    """The flight of every timestamp of a document (see ``_Flight``).

    The shift is one of whole seconds (see ``_is_canonical_start``). A second
    pass finds every flight at midnight on January 1st already. The flights
    of one file may overlap in time then, and count as one from there on. It
    starts at midnight as well, but goes on for as long as its tracks and
    paths: the times of a view or of point markers that were a group of their
    own may be outside them, and are held to them by that pass (see
    ``_shifted_timestamps``).
    """
    group_of = {dt: index for index, group in enumerate(groups) for dt in group}
    # The first and the last time of each track and path, and of the rest, by
    # group and role. Each gx:Track of a gx:MultiTrack on its own: the gap
    # between two of them may hold the midnight of a view.
    spans: dict[
        tuple[int, _Role],
        dict[tuple[tuple[int, int] | None, int | None], tuple[datetime, datetime]],
    ] = {}
    for dt, role, source, track in stamps:
        sources = spans.setdefault((group_of[dt], role), {})
        first, last = sources.get((source, track), (dt, dt))
        sources[source, track] = (min(first, dt), max(last, dt))

    flights: dict[datetime, _Flight] = {}
    for index, group in enumerate(groups):
        best = next(found for role in _Role if (found := spans.get((index, role))))
        start = min(first for first, _ in best.values())
        paths = spans.get((index, _Role.PATH), {})
        early = {
            source: first for (source, _), (first, _) in paths.items() if first < start
        }
        # Those of the paths twice where they are the best there is
        starts, ends = _joined(
            [*best.values(), *(span for span in paths.values() if span[0] >= start)]
        )
        flight = _Flight(
            start,
            starts,
            ends,
            datetime(group[0].year, 1, 1, tzinfo=UTC),
            frozenset(early),
            min(early.values(), default=None),
        )
        flights.update(dict.fromkeys(group, flight))
    return flights


def _date_only_on_jan_first(text: str) -> str | None:
    """Move a date-only timestamp to January of its year (None if it is none)."""
    match = DATE_ONLY_PATTERN.fullmatch(text)
    if match:
        return f"{match.group(1)}-01-01{match.group(2) or ''}"
    match = YEAR_MONTH_PATTERN.fullmatch(text)
    if match:
        return f"{match.group(1)}-01{match.group(3) or ''}"
    return None


def _is_date_only(text: str) -> bool:
    """Whether a timestamp without a time of day tells the year of a flight."""
    return (
        YEAR_ONLY_PATTERN.fullmatch(text) is not None
        or _date_only_on_jan_first(text) is not None
    )


class _Timestamps(NamedTuple):
    """What one pass over the timestamp elements of a document found."""

    # Every full timestamp in UTC, with the text it first appeared as
    first_text: dict[datetime, str]
    # The flights the timestamps form (see _timestamp_groups)
    groups: list[list[datetime]]
    # The full timestamps in the order of the document
    stamps: list[_Stamp]
    # The times of a track before its start or after its end, such as a midnight
    # its clock was not set at (see _with_consistent_times)
    outside_tracks: list[str]
    # The first time after a gap of hours at the start of a track on January
    # 1st, and the last after one at its end (see STALE_START_GAP)
    after_long_gaps: list[datetime]
    at_long_ends: list[datetime]
    # The two times of each path without a gx:Track of which one alone is at
    # midnight, unless it is on January 1st (see _day_end_warnings)
    to_midnight: list[str]
    # A full timestamp with a UTC offset other than Z: its local date may not
    # be the UTC date that the check expects, so it is rewritten even unshifted
    has_utc_offset: bool
    # Date-only timestamps that are not on January 1st
    dates_to_move: list[str]
    # A timestamp not written the way the rewrite writes it (CDATA, a space
    # instead of the "T"): rewritten so the parsers read it like the check
    has_loose_text: bool
    # Timestamps neither a full one nor a date: the rewrite cannot move them
    # ("1710406320", "14.03.2024 09:12"), so they would keep what they hold
    not_understood: list[str]


def _is_point_marker(placemark: str) -> bool:
    """Whether a Placemark is a point marker (a Point and no path)."""
    return (
        POINT_PATTERN.search(placemark) is not None
        and PATH_GEOMETRY_PATTERN.search(placemark) is None
    )


class _Spans:
    """The spans of the matches of an element, to find the one at a position."""

    def __init__(self, matches: Iterable[re.Match[str]]) -> None:
        self.spans = [match.span() for match in matches]
        self.starts = [start for start, _ in self.spans]

    def holding(self, position: int) -> int | None:
        """The index of the span that holds ``position``, None for none."""
        index = bisect_right(self.starts, position) - 1
        if index >= 0 and position < self.spans[index][1]:
            return index
        return None


def _held_to_track(times: list[datetime], keep: list[bool]) -> list[datetime]:
    """The times of a track, those outside the ones to ``keep`` held to them.

    Each to the one before it, or to the first, so that the order of the rest
    says the same afterwards. One days away is a clock error with a date of its
    own, which ``_timestamp_groups`` moves on its own.
    """
    kept = [dt for dt, is_kept in zip(times, keep, strict=True) if is_kept]
    first, last = kept[0].replace(microsecond=0), kept[-1]
    limit = timedelta(seconds=MAX_TIMESTAMP_DISTANCE_SECONDS)
    before = kept[0]
    held = []
    for dt, is_kept in zip(times, keep, strict=True):
        if is_kept:
            before = dt
        # Differences, as a week more or less may be past the last year or
        # before the first
        is_outside = (dt < first and first - dt <= limit) or (
            dt > last and dt - last <= limit
        )
        held.append(before if is_outside else dt)
    return held


def _with_consistent_times(
    first_text: dict[datetime, str],
    stamps: list[_Stamp],
    tracks: dict[tuple[int, int], list[datetime]],
) -> tuple[list[_Stamp], list[str]]:
    """The stamps, with those before the start of a track or after its end held.

    ``tracks`` are the times of each gx:Track, in its order. The parser starts
    a flight at the first time that ``consistent_timestamps`` keeps. The
    midnight of a clock that is not set yet, or that lost its fix, is before
    that: with it as the start, every time of the flight would be its time of
    day. It counts as the time before it in the track that the parser keeps,
    and goes from ``tracks`` and, unless another timestamp has it, from
    ``first_text``. Also returns the texts of those.
    """
    held: dict[tuple[int, int], Iterator[datetime]] = {}
    for source, times in tracks.items():
        keep = consistent_timestamps(
            [dt.timestamp() for dt in times], utc_offset_seconds(first_text[times[0]])
        )
        if not all(keep):
            times[:] = _held_to_track(times, keep)
            held[source] = iter(times)
    if not held:
        return stamps, []
    # The stamps of a track are in its order as well
    moved = [
        stamp._replace(time=next(held[stamp.source])) if stamp.source in held else stamp
        for stamp in stamps
    ]
    counted = {stamp.time for stamp in moved}
    outside = {
        stamp.time: first_text[stamp.time]
        for stamp, inside in zip(stamps, moved, strict=True)
        if stamp.time != inside.time
    }
    for dt in outside:
        if dt not in counted:
            del first_text[dt]
    return moved, list(outside.values())


def _times_at_long_gaps(
    tracks: Iterable[list[datetime]],
) -> tuple[list[datetime], list[datetime]]:
    """The times after a gap at the start of a track, and at its end.

    Only of a track at midnight on January 1st, where the rewrite cannot tell
    a stale midnight or the end of the day from a gap in the recording (see
    ``STALE_START_GAP``).
    """
    gap = STALE_START_GAP.total_seconds()
    starts, ends = [], []
    for times in tracks:
        if not _is_canonical_start(times[0]):
            continue
        seconds = [dt.timestamp() for dt in times]
        if count := leading_stamps_before_gap(seconds, gap):
            starts.append(times[count])
        if last_stamps_after_gap(seconds, gap):
            ends.append(times[-1])
    return starts, ends


def _touches_midnight(text: str) -> bool:
    """Whether a timestamp is the start or the end of a day, there or in UTC."""
    dt = parse_iso_timestamp(text)
    return dt is not None and any(
        (at.hour, at.minute, at.second) in ((0, 0, 0), (23, 59, 59))
        for at in (dt, dt - (dt.utcoffset() or timedelta()))
    )


class _Container:
    """A Folder or a Document, and its own time (see ``_inherited_spans``)."""

    def __init__(self, parent: _Container | None) -> None:
        self.parent = parent
        # The timestamps of its TimeStamp and of its TimeSpan, as positions in
        # the document, None without one
        self.stamp: list[int] | None = None
        self.span: list[int] | None = None

    def time(self) -> list[int]:
        """The timestamps a path in it takes, as the parser has them."""
        container: _Container | None = self
        while container is not None:
            if own := container.stamp or container.span:
                return own
            container = container.parent
        return []


def _inherited_spans(
    content: str, understood: list[int], untimed: set[int]
) -> set[tuple[int, int]]:
    """The TimeSpans of the Folders and Documents that paths take their times from.

    A feature without a time of its own has that of the nearest container
    with one (``parser_common._inherited_time_range``): the only thing that
    says how long the flight of a LineString took, then. ``understood`` are
    the positions of the timestamps the parser can read, in order, and
    ``untimed`` those of the Placemarks with a path and no time. Each span
    is returned as the positions of its two timestamps.
    """
    # The open elements: their tag, where they start, and the container that
    # they are or are in
    open_elements: list[tuple[str, int, _Container | None]] = []
    inside: set[_Container] = set()
    for match in _CONTAINER_TAG_PATTERN.finditer(content):
        tag, start = match["tag"], match.start()
        if not match["end"]:
            around = open_elements[-1][2] if open_elements else None
            if tag in ("Document", "Folder"):
                around = _Container(around)
            elif start in untimed and around is not None:
                inside.add(around)
            open_elements.append((tag, start, around))
            continue
        while open_elements:
            opened, begin, container = open_elements.pop()
            if opened == tag:
                break
        else:
            continue
        if container is None or not open_elements:
            continue
        if open_elements[-1][0] not in ("Document", "Folder"):
            continue
        times = understood[
            bisect_right(understood, begin) : bisect_left(understood, start)
        ]
        # The first of each counts
        if tag == "TimeStamp" and container.stamp is None:
            container.stamp = times
        elif tag == "TimeSpan" and container.span is None:
            container.span = times
    found = set()
    for container in inside:
        times = container.time()
        if len(times) == 2:
            found.add((times[0], times[1]))
    return found


def _give_to_paths(
    spans: set[tuple[int, int]], stamps: list[_Stamp], loose: dict[int, int]
) -> dict[tuple[int, int], list[datetime]]:
    """Make the loose stamps of ``_inherited_spans`` those of a path, in place.

    Like the TimeSpan of a LineString itself they keep their distance, or
    the flight would lose its duration. ``loose`` are the indexes of the
    loose stamps by position. Returns the two times of each span by its
    source: together they are one piece of a flight.
    """
    pieces = {}
    for first, last in spans:
        if first not in loose or last not in loose:
            # One without a time of day: the path has no duration
            continue
        indexes = loose[first], loose[last]
        times = [stamps[index].time for index in indexes]
        if abs(times[1] - times[0]) < LONGEST_FLIGHT_SPAN:
            source = (_CONTAINERS, indexes[0])
            pieces[source] = times
            for index, dt in zip(indexes, times, strict=True):
                stamps[index] = _Stamp(dt, _Role.PATH, source)
    return pieces


def _scan_timestamps(content: str) -> _Timestamps:
    first_text: dict[datetime, str] = {}
    has_utc_offset = False
    has_loose_text = False
    dates_to_move: list[str] = []
    not_understood: list[str] = []
    views = _Spans(VIEW_PATTERN.finditer(content))
    # The innermost of a gx:MultiTrack, a gx:Track and a Placemark that is no
    # point marker holds the timestamp's track (see _timestamp_groups)
    containers = [
        _Spans(MULTI_TRACK_PATTERN.finditer(content)),
        _Spans(TRACK_PATTERN.finditer(content)),
        _Spans(
            match
            for match in PLACEMARK_PATTERN.finditer(content)
            if not _is_point_marker(match.group(0))
        ),
    ]
    placemarks = len(containers) - 1
    gx_track = placemarks - 1
    tracks: dict[tuple[int, int], list[datetime]] = {}
    stamps: list[_Stamp] = []
    # The Placemarks around a gx:Track with a time
    around_tracks: set[tuple[int, int]] = set()
    # The positions of the timestamps that the parser reads, the index in
    # ``stamps`` of the loose ones, and the Placemarks with a time
    understood: list[int] = []
    loose: dict[int, int] = {}
    timed: set[int | None] = set()
    for match in TIMESTAMP_PATTERN.finditer(content):
        text = _timestamp_text(match.group(3))
        if text != match.group(3):
            has_loose_text = True
        dt = _parse_full_timestamp(text)
        in_view = views.holding(match.start()) is not None
        if not in_view and (dt is not None or _is_date_only(text)):
            understood.append(match.start())
            timed.add(containers[placemarks].holding(match.start()))
        if dt is not None:
            first_text.setdefault(dt, text)
            has_utc_offset = has_utc_offset or bool(UTC_OFFSET_PATTERN.search(text))
            stamp = _Stamp(dt, _Role.VIEW if in_view else _Role.LOOSE, None)
            for kind, spans in enumerate(() if in_view else containers):
                index = spans.holding(match.start())
                if index is None:
                    continue
                source = (kind, index)
                role = _Role.PATH if kind == placemarks else _Role.TRACK
                track = containers[gx_track].holding(match.start())
                stamp = _Stamp(dt, role, source, track)
                if source not in tracks:
                    tracks[source] = []
                    around = containers[placemarks].holding(match.start())
                    if role is _Role.TRACK and around is not None:
                        around_tracks.add((placemarks, around))
                tracks[source].append(dt)
                break
            if stamp.role is _Role.LOOSE:
                loose[match.start()] = len(stamps)
            stamps.append(stamp)
        elif (moved := _date_only_on_jan_first(text)) is not None:
            if moved != text:
                dates_to_move.append(text)
        elif text and not YEAR_ONLY_PATTERN.fullmatch(text):
            not_understood.append(text)
    gx_tracks = {
        source: times for source, times in tracks.items() if source[0] != placemarks
    }
    untimed = {
        start
        for index, (start, end) in enumerate(containers[placemarks].spans)
        if index not in timed and PATH_GEOMETRY_PATTERN.search(content, start, end)
    }
    if loose and untimed:
        inherited = _inherited_spans(content, understood, untimed)
        tracks.update(_give_to_paths(inherited, stamps, loose))
    to_midnight = [
        " to ".join(texts)
        for source, times in tracks.items()
        if source not in gx_tracks and source not in around_tracks
        if len(times) == 2 and not _is_canonical_start(min(times))
        for texts in [[first_text[dt] for dt in times]]
        if sum(map(_touches_midnight, texts)) == 1
    ]
    stamps, outside_tracks = _with_consistent_times(first_text, stamps, gx_tracks)
    after_long_gaps, at_long_ends = _times_at_long_gaps(gx_tracks.values())
    groups = _timestamp_groups(first_text, tracks.values())
    return _Timestamps(
        first_text,
        groups,
        [
            _Stamp(stamp.time, _Role.LOOSE, None)
            if stamp.source in around_tracks
            else stamp
            for stamp in stamps
        ],
        outside_tracks,
        after_long_gaps,
        at_long_ends,
        to_midnight,
        has_utc_offset,
        dates_to_move,
        has_loose_text,
        not_understood,
    )


def _real_creators(content: str) -> list[str]:
    """The creator attributes that still name the recording device.

    Every one: a Document may name the device behind a kml element that
    names this tool.
    """
    return list(
        dict.fromkeys(
            match.group(3)
            for match in CREATOR_PATTERN.finditer(content)
            if match.group(3) != GENERIC_CREATOR
        )
    )


def _element_text(raw: str) -> str:
    """What a reader sees of an element: no comments, CDATA unwrapped."""
    return "".join(
        match["cdata"] if match["cdata"] is not None else html.unescape(match["text"])
        for match in TEXT_PART_PATTERN.finditer(raw)
        if match["cdata"] is not None or match["text"] is not None
    )


def _without_charterware_dates(text: str) -> str:
    """A description with its Charterware date blanked, which the rewrite moves."""
    return CHARTERWARE_DATE_PATTERN.sub(lambda match: " " * len(match[0]), text)


def _name_date_on_jan_first(match: re.Match[str]) -> str:
    """A date of a name the parser reads, moved to January 1st of its year.

    The parser takes nothing but the year of it, so a day that does not
    exist moves as well. A word that is no month name stays, and so does
    its date: the check reports it, if it is one.
    """
    if match["iso_year"] is not None:
        return f"{match['iso_year']}-01-01"
    if any_month_number(match["month"]) is None:
        return match.group(0)
    return f"01 Jan {match['year']}"


def _until_unchanged(step: Callable[[str], str], text: str) -> str:
    """``text`` after ``step``, applied again until it changes nothing.

    What one pass leaves may read as a date of its own, or stand next to
    one now ("Sat Sat 16 Aug" once the first "Sat" is gone), so a single
    pass can leave something the check reports. A text still changing
    after ``MOST_PASSES`` (one built to read as a date again whenever one
    is taken out, "Aug2Aug2Aug2") is left as it is then: the check reports
    what is left, and ``obfuscate_kml_file`` keeps such a file as it was,
    for a person to rewrite.
    """
    for _ in range(MOST_PASSES):
        again = step(text)
        if again == text:
            break
        text = again
    return text


def _around_date(name: str, start: int, end: int) -> tuple[str, str]:
    """What stands before and after a date of a name, for another in its place.

    All that ``date_tokens.stray_date_spans`` finds over the date or right
    next to it goes with it: the date may end within the time after it
    ("2026_08_16_14" of "2026_08_16_14_30"), and what is left of that, or a
    week before it, would read as one date with the new one and take its
    year along.
    """
    for low, high in merged_spans(name, stray_date_spans(name)):
        if low < end and start < high:
            start, end = min(start, low), max(end, high)
    return name[:start], name[end:]


def _date_between(before: str, date: str, after: str) -> str:
    # A digit or a dot next to it would make it no date
    if before[-1:].isdigit() or before.endswith("."):
        before += " "
    if after[:1].isdigit() or (after.startswith(".") and after[1:2].isdigit()):
        after = " " + after
    return f"{before}{date}{after}"


def _dated_name_on_jan_first(name: str) -> str:
    """A name whose only year is in a date of ``date_tokens.dated_name``.

    The date moves to January 1st: taken out, it would take the year of a
    flight without any time along, for good. In digits, a form the parser
    reads as it read the original, only when nothing else gives a year.
    """
    found = dated_name(name)
    if found is None:
        return name
    start, end, year = found
    if not find_date_tokens(name[start:end], skip_near_jan_first=True):
        return name
    before, after = _around_date(name, start, end)
    return _date_between(before, f"01.01.{year}", after)


def _scrubbed_once(kind: str, text: str) -> str:
    if kind == "name":
        text = NAME_YEAR_DATE_PATTERN.sub(_name_date_on_jan_first, text)
        text = _dated_name_on_jan_first(text)
    scanned = _without_charterware_dates(text)
    return without_spans(text, stray_date_spans(scanned) + epoch_spans(scanned))


def _date_giving_the_year(name: str) -> tuple[int, int, str] | None:
    """The date of a name that the parser reads the year from, None without one.

    Its start and its end, and January 1st of its year in a form that counts
    for the parser as much as the one it read (see
    ``parser_common.extract_placemark_metadata``): those of
    ``date_tokens.flight_log_date`` go before the other times of a flight,
    the others after them, and the year after the number of a glider last
    (``date_tokens.glider_year``), whose span is the year alone.
    """
    if match := flight_log_date(name):
        date = match[1]
        year = date[:4] if date[:4].isdigit() else date[-4:]
        return *match.span(1), f"{year}-01-01"
    found = dated_name(name) or glider_year(name)
    return None if found is None else (*found[:2], f"01.01.{found[2]}")


def _scrubbed_text(kind: str, text: str) -> str:
    """A free-text element without what gives the day of a flight away.

    A date of a name that the parser reads the year from moves to January
    1st (the route names of SkyDemon, "EDDS to EDDP - 16 Aug 2026", and see
    ``_dated_name_on_jan_first``), and the rest goes:
    ``date_tokens.stray_date_spans`` and the Unix times, until nothing of
    them is left (see ``_until_unchanged``). The Charterware date of a
    description, which the rewrite has moved already, stays.

    A name gives the parser the same year afterwards, or a flight without
    any time would lose it for good. Where the moved date went with what
    stood next to it ("KW33 2026-08-16"), or another one is the first to
    give a year now, the text before and after it is scrubbed on its own.
    """

    def scrub(part: str) -> str:
        return _until_unchanged(lambda current: _scrubbed_once(kind, current), part)

    def gives(name: str, date: str) -> bool:
        found = _date_giving_the_year(name)
        return found is not None and found[2] == date

    scrubbed = scrub(text)
    found = _date_giving_the_year(text) if kind == "name" else None
    if found is None or gives(scrubbed, found[2]):
        return scrubbed
    start, end, date = found
    before, after = map(scrub, _around_date(text, start, end))
    for name in (
        _date_between(before, date, after).strip(),
        # Next to what is left it may read as another date again
        f"{scrubbed} {date}",
    ):
        if gives(name, date) and _scrubbed_once(kind, name) == name:
            return name
    # The year is worth more than the rest of such a name
    return date


def _is_number(kind: str, text: str) -> bool:
    """Whether the text of an element of ``kind`` is a number and no text.

    A number in a name or a description is text a person wrote, which
    loses what reads as a date ("16.8"). In any other element it is a
    number (the speed of a point, the heading of a view), which the rewrite
    leaves alone and the check's scan for parts of dates passes.
    """
    return kind not in ("name", "description") and bool(_PLAIN_NUMBER.fullmatch(text))


def _scrub_text_element(match: re.Match[str]) -> str:
    """A free-text element, scrubbed, in CDATA again where it was."""
    raw = match.group(4)
    text = _element_text(raw)
    if _is_number(match.group(3), text):
        return match.group(0)
    scrubbed = _scrubbed_text(match.group(3), text)
    if scrubbed == text:
        return match.group(0)
    if "<![CDATA[" in raw and "]]>" not in scrubbed:
        body = f"<![CDATA[{scrubbed}]]>"
    else:
        body = html.escape(scrubbed, quote=False)
    return f"{match.group(1)}{body}{match.group(5)}"


def _shifted_timestamps(content: str) -> str:
    """The content with its flights moved to midnight on January 1st.

    One pass: flights of several days are on one day after it, where a time
    of a view or a marker may be outside the track it is next to now. The
    next pass holds it to that track and finds nothing more to move, so
    ``obfuscate_kml_content`` takes as many as it needs.
    """
    timestamps = _scan_timestamps(content)
    flights = _flights(timestamps.stamps, timestamps.groups)
    # The scan has read the same timestamps in the same order
    stamps = iter(timestamps.stamps)

    def shift_timestamp(match: re.Match[str]) -> str:
        ts_str = _timestamp_text(match.group(3))
        dt = _parse_full_timestamp(ts_str)
        if dt is not None:
            stamp = next(stamps)
            flight = flights[stamp.time]
            # One held at the start or the end of the flight stands on the
            # whole second, and one held to a time of its track on that time:
            # before it, the parser would drop the real one
            if dt != stamp.time != flight.start:
                ts_str = timestamps.first_text[stamp.time]
            elif flight.held(stamp) != dt:
                ts_str = ""
            frac = _extract_frac(ts_str)
            shifted = _format_timestamp(flight.moved(stamp), frac)
        else:
            date_only = _date_only_on_jan_first(ts_str)
            if date_only is None:
                return match.group(0)
            shifted = date_only
        return f"{match.group(1)}{shifted}{match.group(4)}"

    # Rewriting every timestamp of an obfuscated file only reproduces it, and
    # the CLI checks all inputs on every run
    if (
        timestamps.has_utc_offset
        or timestamps.has_loose_text
        or timestamps.outside_tracks
        or timestamps.dates_to_move
        or any(
            flights[stamp.time].moved(stamp) != stamp.time
            for stamp in timestamps.stamps
        )
    ):
        return TIMESTAMP_PATTERN.sub(shift_timestamp, content)
    return content


def obfuscate_kml_content(content: str) -> str | None:
    """Obfuscate dates and timestamps in KML content.

    Returns the obfuscated content, or None if nothing had to change (the
    content is already obfuscated or holds no date).
    """

    def marker_on_jan_first(match: re.Match[str]) -> str:
        opening, _, label, year, closing = match.groups()
        return f"{opening}{label}: {year}-01-01{closing}"

    # Route and description dates are local dates, not UTC like the
    # timestamps, so they move to January 1st of their own year directly.
    # Shifting them with a timestamp offset could leave them on January 2nd.
    # The time of a description goes to midnight, like the start of a flight.
    def description_on_jan_first(match: re.Match[str]) -> str:
        dt = charterware_datetime(match)
        if dt is None:
            return match.group(0)
        long_month = len(match.group(2)) > 3
        return _format_description_date(
            match.group(1), dt.replace(month=1, day=1, hour=0, minute=0), long_month
        )

    def replace_creator(match: re.Match[str]) -> str:
        return f"{match.group(1)}{GENERIC_CREATOR}{match.group(4)}"

    new_content = _until_unchanged(_shifted_timestamps, content)
    new_content = NAME_DATE_PATTERN.sub(marker_on_jan_first, new_content)
    new_content = CHARTERWARE_DATE_PATTERN.sub(description_on_jan_first, new_content)
    new_content = TEXT_ELEMENT_PATTERN.sub(_scrub_text_element, new_content)
    new_content = CREATOR_PATTERN.sub(replace_creator, new_content)

    return new_content if new_content != content else None


def _write_atomic(filepath: Path, content: str) -> bool:
    """Write content via a temp file in the same directory and os.replace.

    The file being replaced is the user's only copy of the flight, so the data
    is flushed to disk before the rename and the directory entry after it: a
    crash in between leaves either the old file or the complete new one. Line
    endings are written as they were read, and the file keeps its mode.
    """
    try:
        atomic_write(
            filepath,
            lambda tmp: tmp.write(content),
            newline="",
            durable=True,
            keep_mode=True,
        )
    except OSError as e:
        logger.warning("Skipping %s: failed to write (%s)", filepath, e)
        return False
    return True


def _point_times_lost(content: str) -> bool:
    """Whether one pass of the rewrite would take the times of a flight away.

    The times outside every path are held to the ones of the paths of their
    flight (see ``_Flight.held``), as a marker or a view says little more
    than the day. In a file whose Points time the line, as the export of a
    flight tracker does, a line that has a time of its own next to them, its
    start alone say, made all of theirs that one time, and the flight had no
    duration any more. With a gx:Track the flight has its times from there.
    By the time they are held to: of two flights of a day, which are one
    here, the first may keep its times and the second lose them.
    """
    timestamps = _scan_timestamps(content)
    flights = _flights(timestamps.stamps, timestamps.groups)
    tracked = {
        id(flights[stamp.time])
        for stamp in timestamps.stamps
        if stamp.role is _Role.TRACK
    }
    held: dict[tuple[int, datetime], set[datetime]] = {}
    for stamp in timestamps.stamps:
        flight = flights[stamp.time]
        if stamp.role is _Role.LOOSE and id(flight) not in tracked:
            held.setdefault((id(flight), flight.held(stamp)), set()).add(stamp.time)
    return any(
        len(times) >= POINTS_THAT_TIME_A_FLIGHT
        and max(times) - min(times) >= SPAN_THAT_TIMES_A_FLIGHT
        for times in held.values()
    )


KMZ_REFUSAL = (
    "the obfuscator cannot check or rewrite the dates inside a zip archive; "
    "unzip it and keep the .kml file instead"
)


def _is_kmz(filepath: Path) -> bool:
    return filepath.suffix.lower() == ".kmz"


def obfuscate_kml_file(filepath: Path) -> bool:
    """Obfuscate a KML file in place.

    Returns True if the file was modified, False otherwise. A symlink is
    skipped like the generator skips it, and a file the user may not write is
    reported instead of being replaced behind its read-only mode. A file the
    rewrite would leave failing the check stays as it is.
    """
    if filepath.is_symlink():
        logger.warning("Skipping %s: symlinks are not allowed", filepath)
        return False
    if _is_kmz(filepath):
        # Rewriting a member of a zip archive in place is not worth the risk
        # of a broken archive; the check keeps failing until it is unzipped
        logger.error("Cannot obfuscate %s: %s", filepath, KMZ_REFUSAL)
        return False

    try:
        # newline="" keeps CRLF line endings as they are
        with open(filepath, encoding="utf-8", newline="") as f:
            content = f.read()
    except UnicodeDecodeError:
        logger.warning("Skipping %s: not valid UTF-8", filepath)
        return False
    except OSError as e:
        logger.warning("Skipping %s: cannot read file (%s)", filepath, e)
        return False

    new_content = obfuscate_kml_content(content)
    if new_content is None:
        return False

    # A date the rewrite cannot take out (in an element it does not rewrite,
    # a recording that runs over too many days) leaves the file as it was,
    # rather than half scrubbed: the check lists it to be fixed by hand
    left, _ = _check_content(new_content)
    if left:
        # The check of the untouched file, which the CLI prints after this,
        # lists what the rewrite takes out as well
        logger.error(
            "Not rewriting %s: the rewrite would leave %d thing(s) the check "
            "refuses; fix them by hand, then run it again:%s",
            filepath,
            len(left),
            "".join(f"\n    {violation}" for violation in left),
        )
        return False

    # Two passes: flights of several days are on one day after the first
    if _point_times_lost(content) or _point_times_lost(_shifted_timestamps(content)):
        logger.error(
            "Not rewriting %s: its points time the flight, but a line in it has "
            "a time of its own that does not cover them, and the rewrite would "
            "leave the flight without its times. Take the <TimeStamp> or "
            "<TimeSpan> of the line out, or put each flight into a file of its "
            "own, then run it again",
            filepath,
        )
        return False

    if not os.access(filepath, os.W_OK):
        logger.error("Cannot obfuscate %s: the file is not writable", filepath)
        return False

    # The rewritten file shows it no more
    for warning in _day_end_warnings(_scan_timestamps(content)):
        logger.warning("%s: %s", filepath, warning)
    return _write_atomic(filepath, new_content)


def obfuscate_kml_files(filepaths: Iterable[Path]) -> int:
    """Obfuscate several files; a failure on one file does not stop the run."""
    modified = 0
    for filepath in filepaths:
        try:
            if obfuscate_kml_file(filepath):
                modified += 1
        except OSError as e:
            # Expected (a read-only or vanished file): no traceback needed
            logger.error("Failed to obfuscate %s: %s", filepath, e)
        # One file's failure must not stop the others from being scrubbed;
        # the check afterwards fails on the file that is left
        except Exception:  # noqa: BLE001
            logger.exception("Failed to obfuscate %s", filepath)
    return modified


def _charterware_name(path: Path) -> re.Match[str] | None:
    return CHARTERWARE_NAME_PATTERN.fullmatch(path.stem)


def _has_jan_first_date(match: re.Match[str]) -> bool:
    return match["month"] == "01" and match["day"] == "01"


def _used_charterware_slots(directory: Path, year: str) -> set[int]:
    """The sequence numbers of the January 1st Charterware names of a year."""
    try:
        entries = list(directory.iterdir())
    except OSError:
        return set()
    slots = set()
    for entry in entries:
        match = _charterware_name(entry)
        if match and match["year"] == year and _has_jan_first_date(match):
            slots.add(int(match["hour"]) * 60 + int(match["minute"]))
    return slots


def _free_charterware_slots(used: set[int]) -> Iterable[int]:
    """Free sequence numbers, after the highest used one first."""
    start = max(used) + 1 if used else 0
    for slot in (*range(start, MINUTES_PER_DAY), *range(start)):
        if slot not in used:
            yield slot


def _rename_exclusive(path: Path, target: Path) -> None:
    """Rename ``path`` to ``target`` unless ``target`` exists.

    os.rename replaces an existing file, so a run renaming into the same
    directory at the same time could overwrite a flight between a check and
    the rename. A hard link fails atomically instead.
    """
    if target.is_symlink():
        raise FileExistsError(target)
    try:
        os.link(path, target, follow_symlinks=False)
    except FileExistsError:
        raise
    except OSError:
        # No hard links on this file system (FAT, some network shares)
        if target.exists():
            raise FileExistsError(target) from None
        os.rename(path, target)
        return
    os.unlink(path)


def rename_charterware_files(filepaths: Iterable[Path]) -> list[Path]:
    """Move Charterware file names to January 1st without their time.

    ``2026-01-12_1513h_OE-AKI_LOAV-LOAV.kml`` becomes
    ``2026-01-01_0000h_OE-AKI_LOAV-LOAV.kml``. The time slot turns into a
    sequence number per directory and year, written as a time (0059h is
    followed by 0100h), so the names keep the format ``aircraft.py``
    recognizes and keep sorting in flight order: files are numbered in the
    order of their original names, after the highest number already in the
    directory. No existing file is ever replaced.

    Returns the given paths in their order, with the new path of every renamed
    file. A file that could not be renamed keeps its path and fails the check.
    """
    paths = list(filepaths)
    result = {path: path for path in paths}

    # The part after the time of every file to rename, by directory and year
    groups: dict[tuple[Path, str], dict[Path, str]] = {}
    for path in paths:
        # An archive is refused with its dates inside it: a new name would
        # only hide which file the refusal is about
        if _is_kmz(path):
            continue
        match = _charterware_name(path)
        if match is None or _has_jan_first_date(match) or path.is_symlink():
            continue
        groups.setdefault((path.parent, match["year"]), {})[path] = match["rest"]

    for (directory, year), rests in groups.items():
        free_slots = iter(
            _free_charterware_slots(_used_charterware_slots(directory, year))
        )
        for path in sorted(rests):
            target = None
            error: OSError | None = None
            for slot in free_slots:
                candidate = directory / (
                    f"{year}-01-01_{slot // 60:02d}{slot % 60:02d}h_"
                    f"{rests[path]}{path.suffix}"
                )
                try:
                    _rename_exclusive(path, candidate)
                except FileExistsError:
                    continue
                except OSError as e:
                    error = e
                    break
                target = candidate
                break
            if target is None:
                logger.error(
                    "Cannot rename %s: %s",
                    path,
                    error or f"no free January 1st name left for {year}",
                )
                continue
            logger.info("Renamed %s to %s", path.name, target.name)
            result[path] = target

    return [result[path] for path in paths]


# What a file name is split into, which a removed date leaves doubled
_NAME_SEPARATORS = re.compile(r"([-_. ])[-_. ]+")


def _undated_once(stem: str) -> str:
    spans = sorted(stray_date_spans(stem) + epoch_spans(stem))
    if not spans:
        return stem
    kept = []
    position = 0
    for start, end in spans:
        kept.append(stem[position:start])
        position = max(position, end)
    kept.append(stem[position:])
    return _NAME_SEPARATORS.sub(r"\1", "".join(kept)).strip("-_. ")


def _undated_stem(stem: str) -> str | None:
    """A file name without what the check reports in it, None if unchanged.

    The dates, parts of dates, times of day, weekdays and holidays go with
    the separator they leave doubled ("1_DEHYL_DA40_16Aug" is
    "1_DEHYL_DA40"), until nothing of them is left (see
    ``_until_unchanged``): "EDDS Sat 14:30 16 Aug 2026" loses the "Sat" as
    well. A name with a date left after the last pass stays as well, for
    the check to report.
    """
    undated = _until_unchanged(_undated_once, stem)
    if undated == stem or _undated_once(undated) != undated:
        return None
    return undated


def _aircraft_of(name: str) -> tuple[str | None, str | None]:
    """The registration and type a file name gives, without its warnings."""
    disabled = logger.disabled
    logger.disabled = True
    try:
        info = parse_aircraft_from_filename(name)
    finally:
        logger.disabled = disabled
    return (info.registration, info.type) if info else (None, None)


def rename_dated_files(filepaths: Iterable[Path]) -> list[Path]:
    """Take the dates out of the names of KML files.

    Charterware names move to January 1st (``rename_charterware_files``);
    any other name, and the part of a Charterware name after its time slot,
    loses its dates, parts of dates, times of day and weekdays (see
    ``_undated_stem``). No existing file is ever replaced: a
    name that would be taken, one with nothing left and one whose aircraft
    would change stay and fail the check, to be renamed by hand.

    Returns the given paths in their order, with the new path of every
    renamed file.
    """
    result = []
    for path in rename_charterware_files(filepaths):
        stem = None
        if not _is_kmz(path) and not path.is_symlink():
            charterware = _charterware_name(path)
            if charterware is None:
                stem = _undated_stem(path.stem)
            elif (rest := _undated_stem(charterware["rest"])) is not None:
                # The date and time slot of a renamed Charterware name stay
                head = path.stem[: charterware.start("rest")]
                stem = head + rest if rest else None
        if stem is None:
            result.append(path)
            continue
        if not any(char.isalnum() for char in stem):
            logger.error("Cannot rename %s: nothing is left without its dates", path)
            result.append(path)
            continue
        target = path.with_name(stem + path.suffix)
        if _aircraft_of(target.name) != _aircraft_of(path.name):
            logger.error(
                "Cannot rename %s to %s: the aircraft it names would change",
                path,
                target.name,
            )
            result.append(path)
            continue
        try:
            _rename_exclusive(path, target)
        except OSError as e:
            logger.error("Cannot rename %s: %s", path, e)
            result.append(path)
            continue
        logger.info("Renamed %s to %s", path.name, target.name)
        result.append(target)
    return result


def _list_kml_files(directory: Path) -> KmlListing:
    """The KML files of a directory tree, the ones the generator reads.

    With the directories that could not be listed. The generator
    (``cli._collect_kml_files``) and this module share
    ``validation.list_kml_files``, so they agree on the extension (``.kml``
    and ``.KML`` alike) and on the subdirectories: a file in a subfolder of
    the data directory is checked like the generator publishes it. Symlinks
    are skipped with a warning, as the generator refuses them: rewriting one
    would replace the link with a regular file and leave the dates in its
    target.
    """
    listing = list_kml_files(directory)
    kml_files = []
    for path in listing.files:
        if path.is_symlink():
            logger.warning("Skipping %s: symlinks are not allowed", path)
        else:
            kml_files.append(path)
    return KmlListing(kml_files, listing.unlisted)


def _leftover_temp_files(directory: Path) -> list[Path]:
    """The temp files of rewrites that were killed before the rename.

    They hold the rewritten flight, or a part of it, under a name the KML
    listing ignores: a copy nobody means to keep or commit, so the check
    names them instead of certifying the directory.
    """
    leftovers: list[Path] = []
    for root, dirs, files in os.walk(directory):
        dirs[:] = sorted(d for d in dirs if not (Path(root) / d).is_symlink())
        leftovers.extend(
            Path(root) / name for name in sorted(files) if TEMP_FILE_PATTERN.match(name)
        )
    return leftovers


def _obfuscate_listed_files(kml_files: list[Path]) -> int:
    renamed = rename_dated_files(kml_files)
    modified = 0
    for original, path in zip(kml_files, renamed, strict=True):
        if obfuscate_kml_files([path]) or path != original:
            modified += 1
    return modified


# Date shapes that may appear anywhere in a document written by another tool
# are those of date_tokens, plus Unix time (``date_tokens.EPOCH_PATTERN``)
# anywhere in the text but the coordinates, which the check leaves out first.
# A start or end tag with its attributes. Attribute values are ids and
# references (a 13-digit style id), and the dates in them are checked by the
# date patterns, so the Unix time scan reads the text between the tags only.
# A quoted value may hold a ">".
_TAG_PATTERN = re.compile(
    r"""</?[A-Za-z_][^<>"']*(?:(?:"[^"]*"|'[^']*')[^<>"']*)*/?>"""
)
# The numbers of a view or an extent (a LookAt 1234567890 m away): distances,
# angles and positions, never a time
_VIEW_NUMBER_PATTERN = re.compile(
    r"<("
    + _PREFIX
    + r"(?:range|altitude|heading|tilt|roll|longitude|latitude|north|south|east"
    r"|west|rotation|minAltitude|maxAltitude))\b[^>]*>[^<]*</\1\s*>"
)
# The elements of KML 2.2 whose text is a reference (an anyURI): a style
# ("#1712345678901" or "styles.kml#1712345678901"), a link, an Update's
# target and a Model's texture. The fragment after "#" names an id, which
# the attribute strip already lets pass where it is declared and which the
# obfuscator cannot rewrite either, so the scan drops it here as well. The
# path before it is still read. targetId and schemaUrl are attributes in
# KML 2.2, so the tag strip covers them.
_REFERENCE_PATTERN = re.compile(
    r"<(" + _PREFIX + r"(?:styleUrl|href|targetHref|sourceHref))\b[^>]*>([^<]*)</\1\s*>"
)


# The ids of styles and schemas, where one is declared (Style, StyleMap, Schema
# and the parts of a style) and after the "#" of a reference to one (styleUrl,
# schemaUrl). Not those of a Placemark and the other features, which an app
# may name after the takeoff it marks, and none with a space, a ":" or a "/",
# which is no id.
_STYLE_ID_PATTERN = re.compile(
    r"(?P<head><"
    + _PREFIX
    + r"(?:[A-Za-z]*Style|StyleMap|Pair|Schema)(?=\s)[^<>]*?\sid\s*=\s*[\"']"
    r"|\sschemaUrl\s*=\s*[\"'][^\"'<>#]*#"
    r"|<" + _PREFIX + r"styleUrl\b[^<>]*>[^<>#]*#)"
    r"(?P<id>[\w.-]+)(?=\s*[\"'<])"
)
# A pair of coordinates in a link: after what a map calls its place, or in the
# path of one
_LINK_COORDINATE = r"[-+]?1?\d{1,2}\.\d+"
_LINK_COORDINATES_PATTERN = re.compile(
    r"(?:(?<![^\W_])(?i:q|query|s?ll|cbll|cent(?:er|re)|[sd]addr|origin|destination"
    r"|loc|location|pos|position|point|coords?|coordinates|lat(?:lng|lon)|lonlat"
    r"|markers?|viewpoint)=(?:loc:)?|(?<![^\W_])(?:geo|loc):|/@"
    r"|/(?:place|search|dir)/)"
    rf"(?P<first>{_LINK_COORDINATE})\s?,\s?(?P<second>{_LINK_COORDINATE})"
    r"(?![.\d]|[\s,;/+-]*(?:19|20)\d{2}(?!\d))"
)
# The last day of a month, and more than the last hour of a day
_LAST_DAY = 31
# The decimals of a day and month or of a time ("16.08", "14.30")
_DAY_DECIMALS = 2


# What no date runs across
_NO_JOINT = " \0 "


def _with_markup_dropped(content: str) -> str:
    """The content, and after it again without comments, PIs and CDATA marks.

    A reader, the parser among them, sees the text of an element without
    them: "16<!-- -->.08.2026" reads as 16.08.2026, and so does
    "16.<![CDATA[08]]>.2026", which the patterns only find once the comment
    or the CDATA marks are out. The content itself stays, since a comment
    holds dates as well. A document whose only processing instruction is
    the XML declaration, and whose CDATA sections only wrap whole element
    texts, is scanned once.
    """
    body = XML_DECLARATION_PATTERN.sub("", content, count=1)
    if "<!--" not in body and "<?" not in body and not _SPLIT_CDATA.search(body):
        return content
    return content + "\n" + CDATA_MARK_PATTERN.sub("", COMMENT_PATTERN.sub("", body))


def _unescaped(text: str) -> str:
    """``text`` without its character references, those of HTML in it too.

    A parser reads "2024&#45;03&#45;14" as a date as well, and the balloon
    of a viewer the "16&nbsp;Aug" of an HTML description, which stands in
    CDATA or is escaped itself ("16&amp;nbsp;Aug").
    """
    return html.unescape(html.unescape(text)) if "&" in text else text


def _with_decoded(text: str) -> str:
    """``text``, and after it again without the percent codes of a link.

    "2026%2D08%2D16" is a date to whoever follows the link.
    """
    decoded = unquote(text) if "%" in text else text
    return text if decoded == text else text + _NO_JOINT + decoded


def _is_no_day_or_time(number: str) -> bool:
    """Whether a decimal can be no day and month, month and year or time."""
    whole, _, decimals = number.lstrip("+-").partition(".")
    return int(whole) > _LAST_DAY or (
        len(decimals) > _DAY_DECIMALS and not find_day_tokens(number)
    )


def _partial_tokens_of_a_link(decoded: str) -> list[str]:
    """The parts of dates in a text whose percent codes are read.

    Without the halves of the coordinates of a link ("?q=48.12%2C11.10", see
    ``_LINK_COORDINATES_PATTERN``), which the rewrite cannot reach, when the
    other half can be no day and no time: "?q=16.08%2C14.30" may be both. What
    runs past the half ("11.10 2026") counts, and so does the same number
    anywhere else.
    """
    halves: set[str] = set()

    def without(match: re.Match[str]) -> str:
        pair = match["first"], match["second"]
        if not any(map(_is_no_day_or_time, pair)):
            return match.group(0)
        halves.update(number.lstrip("+-") for number in pair)
        return _NO_JOINT

    rest = _LINK_COORDINATES_PATTERN.sub(without, decoded)
    found = find_partial_date_tokens(decoded)
    if not halves:
        return found
    return find_partial_date_tokens(rest) + [
        token for token in found if token not in halves
    ]


def _with_unescaped(content: str) -> str:
    unescaped = _unescaped(content)
    if unescaped != content:
        content += "\n" + unescaped
    return _with_decoded(content)


def _epoch_text(content: str) -> str:
    """The text of ``content`` the Unix time scan reads.

    Without the tags and their attributes, both those of the document and
    those of an escaped HTML description, without the numbers of a view and
    without the id a reference points to.
    """
    text = _REFERENCE_PATTERN.sub(
        lambda match: " " + html.unescape(match.group(2)).partition("#")[0] + " ",
        _VIEW_NUMBER_PATTERN.sub(" ", content),
    )
    text = _TAG_PATTERN.sub(" ", text)
    if "&" in text:
        text = _TAG_PATTERN.sub(" ", html.unescape(text))
    return text


def _find_stray_epochs(content: str) -> list[str]:
    """The Unix times of past flights that are not midnight near January 1st.

    Anywhere in the text of ``content``: the caller strips the coordinates,
    whose digits are no times.
    """
    return [
        match.group(1)
        for match in EPOCH_PATTERN.finditer(_epoch_text(content))
        if not epoch_is_obfuscated(match.group(1))
    ]


def _stray_dates_of(unescaped: str, epochs: list[str]) -> list[str]:
    """The stray dates of content that ``_with_unescaped`` has prepared.

    ``epochs`` are its stray Unix times, which the caller has already
    scanned for: the scan strips the tags twice and is the slow part.
    """
    return find_date_tokens(unescaped, skip_near_jan_first=True) + epochs


def _find_stray_dates(content: str) -> list[str]:
    """Return date-like tokens that are not within the days after January 1st."""
    unescaped = _with_unescaped(content)
    return _stray_dates_of(unescaped, _find_stray_epochs(unescaped))


def _find_stray_times(content: str, stray_dates: list[str]) -> list[str]:
    """The times of day in the text of a document ("Flight 14:30").

    The rewrite takes them out of the free-text elements
    (``TEXT_ELEMENT_PATTERN``, ``stray_date_spans``); anywhere else they
    have to go by hand. But not the number after the word of a flight in the
    id of a style (``date_tokens.is_style_of_a_flight_word``), which no
    viewer shows. The timestamps, which ``_timestamp_violations`` checks,
    and the description dates of Charterware, which the rewrite puts at
    12:00AM, are left out, and so are the dates already reported: the year
    of the next one in a list of dates ("2025-09-21 2025-09-22") would read
    as a time after it.
    """
    content = _STYLE_ID_PATTERN.sub(
        lambda match: (
            match["head"] if is_style_of_a_flight_word(match["id"]) else match.group(0)
        ),
        content,
    )
    text = _with_unescaped(
        CHARTERWARE_DATE_PATTERN.sub("", TIMESTAMP_PATTERN.sub("", content))
    )
    for date in dict.fromkeys(stray_dates):
        text = text.replace(date, " ")
    return find_time_tokens(text)


def _timestamp_violations(timestamps: _Timestamps) -> list[str]:
    """Flights that do not start at midnight on January 1st, and dates.

    The rule of the rewrite: every flight (see ``_Flight``) starts at
    00:00:00 UTC on January 1st, give or take a fraction of a second. Any
    other start carries the date or the time of day of the flight, and so
    does the time of a view, a marker or a TimeSpan in none of its tracks,
    measured from that start.
    """
    flights = _flights(timestamps.stamps, timestamps.groups)
    violations = [
        f"Flight does not start at 00:00:00 on Jan 1: {timestamps.first_text[start]}"
        for flight in (flights[group[0]] for group in timestamps.groups)
        for start in (flight.start, flight.early_start)
        if start is not None and not _is_canonical_start(start)
    ]
    violations.extend(
        f"Time outside the tracks of its flight: {timestamps.first_text[stamp.time]}"
        for stamp in timestamps.stamps
        if flights[stamp.time].held(stamp) != stamp.time
        # The start above says it already
        and _is_canonical_start(flights[stamp.time].start)
    )

    violations.extend(
        f"Time out of order, before the start of its track or after its end: {text}"
        for text in timestamps.outside_tracks
    )

    # Legs less than FLIGHT_GAP apart are one flight, which keeps its
    # intervals: one that runs for more days than the check lets pass has to
    # be split by hand
    violations.extend(
        (
            f"Flight runs over {(group[-1] - group[0]).days + 1} days, more "
            f"than the {MAX_DAYS_AFTER_JAN_1 + 1} from Jan 1 the check lets "
            "pass: split the file into one per day of flying"
        )
        for group in timestamps.groups
        if group[-1] - group[0] >= timedelta(days=MAX_DAYS_AFTER_JAN_1 + 1)
    )
    violations.extend(
        f"Timestamp not on Jan 1: {text}" for text in timestamps.dates_to_move
    )
    # Neither the parser nor the rewrite reads it, so it is left as it is:
    # a Unix time, or a local format, still holds the date and the time
    violations.extend(
        f"Timestamp not understood, remove or fix it: {text}"
        for text in timestamps.not_understood
    )
    return violations


# The tags of HTML that stand inside a word or a number: a reader sees
# "<b>16</b>.<b>08</b>.2026" as 16.08.2026. Any other tag starts a new cell or
# line, and the numbers around it do not join.
_INLINE_TAG_PATTERN = re.compile(
    r"</?(?i:a|abbr|b|bdi|bdo|big|cite|code|del|em|font|i|ins|kbd|mark|nobr|q|s"
    r"|samp|small|span|strike|strong|sub|sup|time|tt|u|var|wbr)(?=[\s/>])"
    r"""[^<>"']*(?:(?:"[^"]*"|'[^']*')[^<>"']*)*>"""
)
_LETTERS = re.compile(r"[^\W\d_]+")
_DIGITS = re.compile(r"\d+")


def _split_date_tokens(texts: list[str]) -> list[str]:
    """The dates a reader sees across the HTML tags of unescaped texts.

    Without the inline tags all that ``find_day_tokens`` finds; with a space
    for every tag, as the cells of a table and the lines of an address
    stand apart ("<td>16</td><td>Aug</td><td>2026</td>"), only a full date
    or one with a month name: the numbers of a table may read as any other
    ("16 8 26"), or as a height and a pressure ("2000 1012"). None that
    holds one the texts have without that, which the other scans report.
    All texts at once: a trail of thousands of points may have a table each.
    """
    texts = [COMMENT_PATTERN.sub("", text) for text in texts]
    texts = [text for text in texts if _TAG_PATTERN.search(text)]
    if not texts:
        return []
    text = _NO_JOINT.join(texts)
    joined = _TAG_PATTERN.sub(_NO_JOINT, _INLINE_TAG_PATTERN.sub("", text))
    spaced = " ".join(_TAG_PATTERN.sub(" ", text).split())
    found = find_day_tokens(_without_charterware_dates(joined))
    across = [
        token
        for token in find_date_tokens(spaced, skip_near_jan_first=True)
        if _LETTERS.search(token) or len(_DIGITS.findall(token)) > 2
    ]
    across.extend(
        token
        for token in find_partial_date_tokens(spaced)
        if any(any_month_number(word) for word in _LETTERS.findall(token))
    )
    # Those found twice, with another space around a tag
    bare = {"".join(token.split()) for token in found}
    found.extend(token for token in across if "".join(token.split()) not in bare)
    if not found:
        return []
    known = find_day_tokens(text)
    return [token for token in found if not any(other in token for other in known)]


def _comment_texts(content: str) -> list[str]:
    """The text of the comments and processing instructions of a document.

    Without the elements in it, which are read as those of the document are,
    and not that of the XML declaration.
    """
    # Without the marks around it, whose hyphens would join with a number
    return [
        _TAG_PATTERN.sub(
            _NO_JOINT,
            _LEAF_ELEMENT_PATTERN.sub(_NO_JOINT, match.group(0).strip("<!?->")),
        )
        for match in COMMENT_PATTERN.finditer(content)
        if not match.group(0).startswith("<?xml ")
    ]


def _array_fields(content: str) -> Iterator[tuple[str, str]]:
    """The name and the first telling value of every gx:SimpleArrayData.

    One value for each: a track has one for every point.
    """
    for match in _ARRAY_PATTERN.finditer(content):
        name = html.unescape(match["name"])
        for value in _ARRAY_VALUE_PATTERN.finditer(match["values"]):
            text = html.unescape(value.group(1)).strip()
            if field_may_be_date(name, text):
                yield name, text
                break


def _partial_date_violations(scanned: str) -> list[str]:
    """The parts of dates in the text of a document, which its year completes.

    A day and month without the year and the like
    (``find_partial_date_tokens``), in the text of every element: the
    repository publishes all of the file, not only the names and the
    descriptions the site shows. Not in the coordinates and the canonical
    timestamps, which the caller has taken out (``scanned`` is the document
    without them), nor in the other timestamps, which the check reads on
    their own (``_timestamp_violations``), nor in a number alone outside a
    name or a description (``_is_number``), nor in the id after the "#" of
    a reference, which an attribute declares. What the rewrite scrubs (the
    free-text elements, ``TEXT_ELEMENT_PATTERN``) it fixes; anything else
    has to go by hand, and so does what only a reader of the HTML in a free
    text sees, with its character references and tags resolved.
    """
    violations: list[str] = []
    with_tags: list[str] = []
    for match in _LEAF_ELEMENT_PATTERN.finditer(scanned):
        tag = match["tag"]
        kind = tag.rpartition(":")[2]
        if kind in _TIMESTAMP_ELEMENTS:
            continue
        text = _without_charterware_dates(_element_text(match.group(2)))
        if _REFERENCE_PATTERN.fullmatch(match.group(0)):
            text = text.partition("#")[0]
        if _is_number(kind, text):
            continue
        if not _FREE_TEXT_TAG_PATTERN.fullmatch(tag):
            label = f"Element {tag} contains part of a date, remove it: "
        elif kind in ("name", "description"):
            label = "Name or description contains part of a date: "
        else:
            label = f"Element {tag} contains part of a date: "
        free_text = _FREE_TEXT_TAG_PATTERN.fullmatch(tag) is not None
        if free_text:
            text = _unescaped(text)
        tokens = find_partial_date_tokens(text)
        if "%" in text and (decoded := unquote(text)) != text:
            tokens += _partial_tokens_of_a_link(decoded)
            text = _with_decoded(text)
        violations.extend(label + token for token in tokens)
        if free_text:
            # What the rewrite takes out: an id of a style may look like one
            violations.extend(
                f"Time of day gives the flight away, remove it: {token}"
                for token in find_times_after_jan_first(text)
            )
            if "<" in text:
                with_tags.append(text)
    violations.extend(
        f"Date split by HTML tags, remove it: {token}"
        for token in _split_date_tokens(with_tags)
    )
    # What stands in no element, but in the file all the same
    for label, texts in (
        ("Comment", _comment_texts(scanned)),
        (
            "Name of a field",
            ["".join(name) for name in _FIELD_NAME_PATTERN.findall(scanned)],
        ),
    ):
        violations.extend(
            f"{label} contains part of a date, remove it: {token}"
            for text in texts
            for token in find_partial_date_tokens(
                _without_charterware_dates(html.unescape(text))
            )
        )
    # The text between the elements of one, which no reader shows as its own
    # but the file holds as well
    for match in _TEXT_BETWEEN_ELEMENTS.finditer(
        _LEAF_ELEMENT_PATTERN.sub(" ", scanned)
    ):
        violations.extend(
            f"Text contains part of a date, remove it: {token}"
            for token in find_partial_date_tokens(html.unescape(match.group(1)))
        )
    return violations


# The elements TIMESTAMP_PATTERN reads
_TIMESTAMP_ELEMENTS = frozenset(("when", "begin", "end"))
# The text after a tag, up to the next one
_TEXT_BETWEEN_ELEMENTS = re.compile(r">([^<]*[^<\s][^<]*)")


def _day_end_warnings(timestamps: _Timestamps) -> list[str]:
    """What to look at before the rewrite, which keeps the length of a TimeSpan.

    One from the start of the flight to the end of the day, or from the start
    of the day to the end of the flight, cannot be told from a flight that long.
    """
    return [
        "TimeSpan starts or ends at midnight. If that is the day and not the "
        "flight, its length gives the time of day of the flight away: correct it "
        f"before the rewrite: {text}"
        for text in timestamps.to_midnight
    ]


def _point_gap_warnings(timestamps: _Timestamps) -> list[str]:
    """What stands apart at the start or the end of a flight timed by Points.

    Flightradar24 and GPSBabel write the times of a flight on a Point for each
    of its positions. The rewrite holds the midnight of a clock not set yet,
    and the end of the day, to the flight in a gx:Track only: Points may be a
    few markers, and their gap a long stop. So this looks for the gap for which
    the parser leaves the line without times
    (``parser._time_lines_by_points``), in the times that are of no path, as
    the rewrite moves them. They are sorted, as the midnight may be of any of
    the Points.
    """
    flights = _flights(timestamps.stamps, timestamps.groups)
    tracked: set[datetime] = set()
    loose: dict[datetime, list[tuple[datetime, datetime]]] = {}
    for stamp in timestamps.stamps:
        flight = flights[stamp.time]
        if stamp.role is _Role.TRACK:
            tracked.add(flight.start)
        elif stamp.role is _Role.LOOSE:
            times = loose.setdefault(flight.start, [])
            times.append((flight.held(stamp), stamp.time))
    warnings = []
    for start, times in loose.items():
        if start in tracked:
            continue
        times.sort()
        seconds = [held.timestamp() for held, _ in times]
        # Read backwards as well, as the clock may tick at the end of the day
        first, last = (
            leading_stamps_before_gap(stamps, STALE_MIDNIGHT_GAP_SECONDS)
            for stamps in (seconds, [-ts for ts in reversed(seconds)])
        )
        # A flight of a few minutes looks like either side of the one gap: the
        # fewer times are the stale ones
        if first + last == len(times):
            first, last = (first, 0) if first <= last else (0, last)
        if first:
            warnings.append(
                "Times of Points start long before the next one. If the clock of "
                "the logger was not set yet, that gap is the time of day of the "
                "flight: remove the Placemarks with a time before it, then "
                f"rewrite the file: {timestamps.first_text[times[first][1]]}"
            )
        if last:
            warnings.append(
                "Times of Points end long after the one before. If that is the "
                "end of the day and not of the flight, it gives the time of day "
                "of the flight away: remove the Placemarks with a time from it "
                f"on: {timestamps.first_text[times[-last][1]]}"
            )
    return warnings


def check_kml(filepath: Path) -> tuple[list[str], list[str]]:
    """The violations of a KML file, and what may be a date for a person to
    look at, which fails nothing.

    The violations say what a file that is not properly obfuscated gives
    away; a clean file has none.

    A day, a word and a year in a language the patterns do not know
    (``find_possible_date_tokens``) is as often a count and a place ("Day 2
    Stuttgart 2026"), a month name of a further language next to one of the
    two may be a word, a month apart from its year ("August tour 2026") a first
    name, a day and a year after a nationality mark ("OE-1608-2026") a glider, a
    number that only its name makes a day (``field_may_be_date``,
    ``find_named_date_parts``) something else, and what looks like the name of
    a flight recorder's file (``find_recorder_names``) a name of someone's own:
    the rewrite leaves them, so refusing them would leave the file to be renamed
    by hand for nothing.
    """
    violations: list[str] = []
    warnings: list[str] = []
    if _is_kmz(filepath):
        # Its dates are inside a compressed member, which neither the
        # rewrite nor this check reads
        return [f"KMZ archive: {KMZ_REFUSAL}"], []
    try:
        content = filepath.read_text(encoding="utf-8")
    except (UnicodeDecodeError, OSError) as e:
        # A file that cannot be read cannot be certified as obfuscated
        return [f"Cannot read file: {e}"], []

    # rename_charterware_files puts the date exactly on January 1st
    charterware_name = _charterware_name(filepath)
    if charterware_name and not _has_jan_first_date(charterware_name):
        violations.append(f"File name contains the flight date: {filepath.name}")
    else:
        violations.extend(
            f"File name contains a date: {text}"
            for text in _find_stray_dates(filepath.name)
        )
        violations.extend(
            f"File name contains a weekday: {text}"
            for text in find_weekday_tokens(filepath.name)
        )
        violations.extend(
            f"File name contains a holiday: {text}"
            for text in find_holiday_tokens(filepath.name)
        )
        # A name keeps no time of day either ("1_DEHYL_1513h"): the export
        # takes it out, but the file is public. The time slot of a renamed
        # Charterware name is its sequence number.
        stem = charterware_name["rest"] if charterware_name else filepath.stem
        violations.extend(
            f"File name contains a time of day: {text}"
            for text in find_time_tokens(stem) + find_times_after_jan_first(stem)
        )
        violations.extend(
            f"File name contains part of a date: {text}"
            for text in find_partial_date_tokens(stem)
        )
        warnings.extend(
            f"File name may contain a date: {text}"
            for text in find_possible_date_tokens(stem)
        )
        warnings.extend(
            f"File name may be a flight recorder's, which starts with the date: {text}"
            for text in find_recorder_names(stem)
        )

    content_violations, content_warnings = _check_content(content)
    violations.extend(content_violations)
    warnings.extend(content_warnings)
    # A track repeats its date in every timestamp; one line per date is enough
    return list(dict.fromkeys(violations)), list(dict.fromkeys(warnings))


def _check_content(content: str) -> tuple[list[str], list[str]]:
    """The violations and the warnings of the content of a KML file.

    Those of ``check_kml`` but for its file name, which the rewrite checks
    its result with before it writes it (see ``obfuscate_kml_file``).
    """
    violations: list[str] = []
    warnings: list[str] = []
    violations.extend(
        f"Name element contains date: {match.group(0)}"
        for match in CHECK_NAME_DATE_PATTERN.finditer(content)
    )

    timestamps = _scan_timestamps(content)
    violations.extend(_timestamp_violations(timestamps))
    warnings.extend(
        "Track starts at midnight, long before its next time. If the clock of "
        "the logger was not set yet, that gap is the time of day of the "
        "flight: remove the first <when> and its <gx:coord>, then rewrite the "
        f"file: {timestamps.first_text[dt]}"
        for dt in timestamps.after_long_gaps
    )
    warnings.extend(
        "Track ends long after the time before. If that is the end of the day "
        "and not of the flight, it gives the time of day of the flight away: "
        "remove the last <when> and its <gx:coord>: "
        f"{timestamps.first_text[dt]}"
        for dt in timestamps.at_long_ends
    )
    warnings.extend(_day_end_warnings(timestamps))
    warnings.extend(_point_gap_warnings(timestamps))

    violations.extend(
        f"Description date not on Jan 1 at 12:00AM: {match.group(0)}"
        for match in CHARTERWARE_DATE_PATTERN.finditer(content)
        if not _is_canonical_start(charterware_datetime(match))
    )

    violations.extend(
        f"Route name date not on Jan 1: {match.group(0)}"
        for match in ROUTE_DATE_PATTERN.finditer(content)
        if not _is_jan_first(_parse_route_date(match))
    )

    violations.extend(
        f"Creator identifies the recording device: {creator}"
        for creator in _real_creators(content)
    )

    # Coordinates cannot hold a date the parser would accept, and skipping
    # them saves most of the time the patterns take on a track
    scanned = CANONICAL_TIMESTAMP_PATTERN.sub("", COORDINATES_PATTERN.sub("", content))
    violations.extend(_partial_date_violations(scanned))

    # Catch-all: any remaining date-shaped token that is not January 1st (or
    # the days a flight may run into after it). The checks above only know
    # the elements this tool writes, so scan the whole document for dates a
    # different exporter may have put anywhere.
    without_coordinates = _with_markup_dropped(scanned)
    unescaped = _with_unescaped(without_coordinates)
    epochs = _find_stray_epochs(unescaped)
    stray_dates = _stray_dates_of(unescaped, epochs)
    # A Unix time on January 1st fails for its time of day
    epoch_set = set(epochs)
    violations.extend(
        f"Unix time not at midnight on Jan 1, remove it: {text}"
        if text in epoch_set
        else f"Date not on Jan 1: {text}"
        for text in stray_dates
    )
    # The rewrite takes a weekday out of the free-text elements
    # (stray_date_spans); one anywhere else has to go by hand
    violations.extend(
        f"Weekday gives the day of the flight away, remove it: {text}"
        for text in find_weekday_tokens(unescaped)
    )
    violations.extend(
        f"Holiday gives the day of the flight away, remove it: {text}"
        for text in find_holiday_tokens(unescaped)
    )
    violations.extend(
        f"Time of day gives the flight away, remove it: {text}"
        for text in _find_stray_times(without_coordinates, stray_dates)
    )
    # A date in a language the patterns do not know, or a month apart from its
    # year, which the rewrite leaves: a person has to tell
    warnings.extend(
        f"May be a date, remove it if it is: {text}"
        for text in find_possible_date_tokens(unescaped)
    )
    # Also with the tags out, for the cells of a table
    warnings.extend(
        f"May be a date in parts, remove it if it is: {text}"
        for text in find_named_date_parts(
            unescaped + _NO_JOINT + " ".join(_TAG_PATTERN.sub(" ", unescaped).split())
        )
    )
    warnings.extend(
        f"Field may be part of a date, remove it if it is: {name} {text}"
        for match in _FIELD_PATTERN.finditer(scanned)
        for name, text in [
            (html.unescape(match["name"]), html.unescape(match["value"]).strip())
        ]
        if field_may_be_date(name, text)
    )
    warnings.extend(
        f"Field may be part of a date, remove it if it is: {name} {text}"
        for name, text in _array_fields(scanned)
    )
    warnings.extend(
        f"Name may be a flight recorder's, which starts with the date: {text}"
        for match in _LEAF_ELEMENT_PATTERN.finditer(scanned)
        if match["tag"].rpartition(":")[2] == "name"
        for text in find_recorder_names(_element_text(match.group(2)))
    )

    # A track repeats its date in every timestamp; one line per date is enough
    return list(dict.fromkeys(violations)), list(dict.fromkeys(warnings))


def _relative_name(path: Path, directory: Path) -> str:
    """The name a violation is reported under: the path below ``directory``."""
    return path.relative_to(directory).as_posix()


class ObfuscationCheck(NamedTuple):
    """The violations and the warnings of the files of a directory and of the
    directories in it, by the name below it; only those with any are
    included."""

    violations: dict[str, list[str]]
    warnings: dict[str, list[str]]


def _dates_across(path: PurePosixPath) -> list[str]:
    """The dates that the last two or three names of a path make together.

    Those of "flights/2026/08/16" and "flights/2026/08": the patterns find
    no date after a slash.
    """
    return [
        token
        for text in ("/".join(path.parts[-count:]) for count in (3, 2))
        for token in find_date_tokens(text, skip_near_jan_first=True)
        + find_partial_date_tokens(text)
        if "/" in token
    ]


def _dated_directories(
    names: Iterable[PurePosixPath],
) -> tuple[dict[str, list[str]], dict[str, list[str]]]:
    """The violations of the directories that files stand in, by their path, and
    the warnings of what may be a date in their names (see ``check_kml``).

    ``names`` are the paths of the files below the checked directory, as a
    repository publishes them. Each directory is read by its own name
    ("2026-08-16", "Sat 16 Aug") and with those above it ("2026/08/16"); a
    year alone passes. The rewrite leaves them: a directory may hold more
    than flights, so a person has to rename it.
    """
    violations: dict[str, list[str]] = {}
    warnings: dict[str, list[str]] = {}
    directories = {parent for name in names for parent in name.parents if parent.name}
    for path in sorted(directories):
        tokens = find_day_tokens(path.name)
        if not tokens:
            above = _dates_across(path.parent)
            tokens = [token for token in _dates_across(path) if token not in above]
        if tokens:
            violations[f"{path}/"] = [
                f"Directory name contains a date, rename it by hand: {tokens[0]}"
            ]
        if possible := find_possible_date_tokens(path.name):
            warnings[f"{path}/"] = [
                f"Directory name may contain a date: {token}" for token in possible
            ]
    return violations, warnings


def _check_listed_files(
    kml_files: list[Path], unlisted: Iterable[Path], directory: Path
) -> ObfuscationCheck:
    results: dict[str, list[str]] = {}
    for path in unlisted:
        # Its files are neither checked nor certified
        results[_relative_name(path, directory) + "/"] = [
            (
                "Cannot list the directory, so its files are not checked: fix "
                "its permissions"
            )
        ]
    names = (PurePosixPath(_relative_name(path, directory)) for path in kml_files)
    dated, warned = _dated_directories(names)
    for name, issues in dated.items():
        results.setdefault(name, []).extend(issues)
    for kml_file in kml_files:
        violations, warnings = check_kml(kml_file)
        if violations:
            results[_relative_name(kml_file, directory)] = violations
        if warnings:
            warned[_relative_name(kml_file, directory)] = warnings
    for leftover in _leftover_temp_files(directory):
        results[_relative_name(leftover, directory)] = [
            "Leftover temporary file of an interrupted rewrite: remove it"
        ]
    return ObfuscationCheck(results, warned)


def check_directory(directory: Path) -> ObfuscationCheck:
    """Check all KML files in a directory tree for obfuscation violations.

    The violations map file names (relative to ``directory``) to theirs;
    only files with violations are included. A temp file left by an
    interrupted rewrite is a violation as well, and so are a directory that
    cannot be listed and one whose name, below ``directory``, holds a date.
    The warnings are those of ``check_kml``, and what may be a date in the name
    of such a directory.
    """
    return _check_listed_files(*_list_kml_files(directory), directory)


def print_warnings(warnings: dict[str, list[str]], indent: str = "  ") -> None:
    """The warnings of a check, which refuse nothing, on stderr."""
    if not warnings:
        return
    print("Possible dates to look at (not refused):", file=sys.stderr)
    for filename, issues in warnings.items():
        for issue in issues:
            print(f"{indent}{filename}: {issue}", file=sys.stderr)


def main() -> None:
    """CLI entry point for obfuscation."""
    escape_unencodable()
    parser = argparse.ArgumentParser(
        description="Obfuscate (in place) or verify KML date obfuscation."
    )
    parser.add_argument(
        "directory",
        type=Path,
        help="Directory containing KML files",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify files are obfuscated (exit 1 if not)",
    )

    args = parser.parse_args()

    if not args.directory.is_dir():
        print(f"Error: {args.directory} is not a directory", file=sys.stderr)
        sys.exit(1)

    listing = _list_kml_files(args.directory)
    if not args.check:
        modified = _obfuscate_listed_files(listing.files)
        print(f"Obfuscated {modified} of {len(listing.files)} KML file(s).")
        # Renamed files carry new names; a file that could not be rewritten
        # (read-only, or a date in a place the tool does not touch) fails below
        listing = _list_kml_files(args.directory)

    violations, warnings = _check_listed_files(*listing, args.directory)
    print_warnings(warnings)
    if violations:
        print("Obfuscation violations found:")
        for filename, issues in violations.items():
            for issue in issues:
                print(f"  {filename}: {issue}")
        if args.check:
            # A file obfuscated by an earlier version, which kept the time of
            # day, only needs the rewrite
            print(
                "Run `python -m flown.obfuscate "
                f"{args.directory}` (`make obfuscate`) to rewrite the "
                "timestamps, dates and names it knows; remove the rest by hand."
            )
        sys.exit(1)
    if args.check:
        print(f"All {len(listing.files)} KML file(s) are properly obfuscated.")


if __name__ == "__main__":
    main()
