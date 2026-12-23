"""The same flight recorded twice, found by where it was when.

``path_content.drop_duplicate_paths`` drops a path that repeats another one
exactly: the same file under two names. The same flight recorded by two
devices (a phone and a panel-mounted GPS), or exported twice by different
tools, has points of its own in each recording, and was counted twice in
every statistic. Two recordings are of one flight when, with the clock of
one moved against the other's, they overlap in time by more than half of
the shorter one, and at the times they share they are in the same place
(``same_flight``). One of them is left out, with a warning that names both
files. A recording that holds a part of the flight never replaces the one
that holds more of it (``_MAX_LOST``). Of two that hold about the same, the
one that does not name the aircraft is left out, when only one does (a phone
log without a registration, next to the file of the panel GPS), and
otherwise the one with fewer points (the coarser recording). A recording
that stays without naming the aircraft takes its name from the one left out.

Only recordings with timed points are compared; a line without times has
nothing to tell two flights over the same route apart. Two recordings on
real clocks are compared as they are, and where that tells them apart,
with the clock of one moved by what two real clocks are off by: a few
seconds (GPS time runs 18 s ahead of UTC), or whole half hours (a
device that writes the local time as UTC) when the two are of two files
and took off and landed about together, lined up like the obfuscated
ones below. Obfuscated files, though, start every flight at midnight on
January 1st, each file on its own, so two recordings of one flight that
did not start at the same second no longer line up, and every flight of a
year overlaps every other in time. Where one of two
recordings starts in those days, the clocks are lined up from where the
recordings were instead (``_clock_shifts``), and where they are at each
moment then tells two flights apart, since no two flights take the same way
at the same pace. Only the time the aircraft moved counts then (the ground
of one field is the same for every flight from it), and the two have to be
closer to each other (``_LINED_UP_DISTANCE_KM``).
"""

import hashlib
import json
from array import array
from bisect import bisect_right
from dataclasses import dataclass, field
from datetime import UTC, datetime
from math import ceil, cos, floor, nan, radians, sqrt
from operator import itemgetter
from pathlib import Path
from typing import TYPE_CHECKING, NamedTuple

from .cache import CACHE_DIR, load_entry, source_fingerprint, store_entry
from .constants import MAX_KM_PER_SECOND, METERS_TO_FEET
from .date_tokens import near_jan_first
from .geometry import KM_PER_DEGREE, gains_quickly, haversine_distance
from .logger import logger
from .path_content import aircraft_known, without_paths
from .spikes import altitude_spikes, smoothed_altitudes

if TYPE_CHECKING:
    from collections.abc import Iterator, Mapping, Sequence

    from .types import FlightPath, FlightPathGroup, PathMetadata

__all__ = [
    "DUPLICATE_DISTANCE_KM",
    "MIN_TIME_OVERLAP",
    "drop_overlapping_paths",
    "same_flight",
]

# Two recordings share more than this part of the shorter one's time
MIN_TIME_OVERLAP = 0.5
# ... and are this close at the moments compared: two GPS receivers agree
# within a few tens of metres, and a second of clock difference is 80 m at
# 150 kt. The moments are spread evenly over the time they share, and a
# tenth of them may be further apart (a fix that jumped).
DUPLICATE_DISTANCE_KM = 0.3
_MOMENTS = 20
_MAX_APART = _MOMENTS // 10
# A recording gives way to the others of its flight when they miss no more
# than this part of the time it was in motion: a logger started after the
# takeoff, or stopped before the landing. Where they miss more, leaving it
# out would take miles, airports or a whole flight off the site. A drive to
# the field or home from it is no time in motion (see _Timed.in_motion): the
# log of a phone left on would replace the clean recording for it.
_MAX_LOST = 0.1

# DUPLICATE_DISTANCE_KM in degrees of latitude, the size of the cells the
# lines between the fixes of a recording are indexed in, at points along
# them half a cell apart (see _index_lines)
_CELL_DEGREES = DUPLICATE_DISTANCE_KM / KM_PER_DEGREE
_SAMPLE_DEGREES = _CELL_DEGREES / 2
# A line that comes this close to a place (225 m) has one of those points
# in the cell of the place or in one of its eight neighbours, however far
# apart its fixes are (a logger that writes a fix a minute): the lines
# ``time_near`` finds
_NEAR_DEGREES = _CELL_DEGREES - _SAMPLE_DEGREES / 2
# MAX_KM_PER_SECOND in degrees of latitude: a line between two fixes that
# is faster is a position glitch the parser left (see
# parser_gx_track._position_spikes) and is not indexed
_MAX_DEGREES_PER_SECOND = MAX_KM_PER_SECOND / KM_PER_DEGREE
# A shift of the clock is taken for one that at least this many of the
# moments of ``_clock_shifts`` agree on, to within this many seconds: a
# fix every few seconds, and a few tens of metres between two receivers
# at the speed of a taxiing aircraft
_MIN_AGREEING = 3
_SHIFT_TOLERANCE_S = 5.0
# Faster than this over this long (20 m/s, 39 kt), an aircraft is on its
# takeoff run or in the air, and no longer taxiing (see _Timed.moving)
_MOVING_KM_PER_S = 0.02
_MOVING_WINDOW_S = 10.0
# Two recordings whose clocks were lined up are this close at the moments
# compared, rather than DUPLICATE_DISTANCE_KM: with the time free, two
# circuits flown at one field on different days come within 300 m of each
# other often enough. Two receivers in one aircraft stay within a few tens
# of metres, and a fix every 15 s cuts a turn by 70 m.
_LINED_UP_DISTANCE_KM = 0.15
# What two real clocks are off by (see _real_clock_shift): a minute at
# most (a phone on its own clock, the 18 s GPS time runs ahead), or a whole
# number of half hours (the local time of a time zone written as UTC) and
# no more than GPS time and a clock's drift add to it, up to the furthest
# two zones are apart. Half hours rather than quarters: only two small
# zones are off by a quarter, and every step more lets two flights of one
# day that took the same way at the same pace line up at one of them.
# Two recordings on real clocks further apart in time are of two flights.
_ZONE_STEP_S = 1800.0
_CLOCK_SLACK_S = 60.0
_ZONE_SLACK_S = 25.0
_MAX_CLOCK_OFFSET_S = 15 * 3600.0
# Two recordings on real clocks lined up across a half hour or more are
# of one flight only if they took off and landed about together too: two
# circuit flights an hour apart line up at the hour as well, but not at
# both ends once one flew a lap more than the other. About together is
# within a share of the shorter one's time in the air, or a few samples
# where that is less: a logger started after the takeoff, or stopped
# before the landing, misses a part of the flight but rarely that much.
_ENDS_SLACK_S = 30.0
_ENDS_SHARE = 0.15

# The recordings drop_overlapping_paths found to be of one flight, kept by a
# digest of everything it reads of its inputs (see _year_key and
# _new_year_key): comparing the 105 flights of data/ took 470 ms, a fifth of
# a build that found every file in the parse cache, and a build of the same
# flights finds the same (in 30 ms, mostly for the digest). One entry for
# each year and one for each New Year (see drop_overlapping_paths), so that
# a flight added to a year compares that year alone again. In a directory of
# this user's alone, as the parse cache (see cache.store_entry); an entry
# holds the places of the paths in their year and nothing of them.
OVERLAPS_CACHE_DIR = CACHE_DIR / "overlaps"
# Bump whenever what an entry holds changes
_OVERLAPS_FORMAT = 3
# The modules whose code decides which recordings are of one flight
_OVERLAPS_MODULES = (
    "constants",
    "date_tokens",
    "date_words",
    "duplicates",
    "geometry",
    "helpers",
    "path_content",
    "spikes",
    "types",
)
# The metadata of a path the comparison reads (see _one_file, _two_aircraft
# and path_content.aircraft_known)
_COMPARED_METADATA = ("aircraft_registration", "aircraft_type", "filename", "source")


class _Line(NamedTuple):
    """The line from one fix of a recording to the next, on a plane.

    North in degrees of latitude, east in degrees of longitude times the
    ``lon_scale`` of the recording, so that both are lengths alike.
    """

    # The index of the fix it starts at, which decides between lines as
    # close to a place
    start: int
    north: float
    east: float
    # How far it runs to the north and the east, and one over the square
    # of its length (0 for a line that stays where it is)
    to_north: float
    to_east: float
    inverse_length: float
    time: float
    duration: float


@dataclass(slots=True)
class _Timed:
    """The timed points of a recording, as parallel lists sorted by time."""

    times: list[float]
    lats: list[float]
    lons: list[float]
    alts: list[float | None]
    # Whether the clock is the real one: an obfuscated file starts its
    # flight at midnight on January 1st, and so a recording that starts in
    # the days after it may have any clock (see _clock_known)
    clock_known: bool
    # The length of a degree of longitude in degrees of latitude, at the
    # middle latitude of the recording, for distances on a plane
    lon_scale: float = field(init=False)
    # South, north, west and east, DUPLICATE_DISTANCE_KM beyond the fixes
    box: tuple[float, float, float, float] = field(init=False)
    # Made when first needed: two recordings on real clocks that agree as
    # they are, or that cannot be lined up (see _clocks_may_line_up), are
    # compared without them. The lines between the fixes that pass through each cell
    # (see _index_lines), the cells of ``reach``, the part of the
    # recording ``moving`` returns, and the moments of ``samples``.
    _cells: dict[tuple[int, int], list[_Line]] | None = None
    _reach: set[tuple[int, int]] | None = None
    _moving: _Timed | None = None
    _moving_found: bool = False
    _samples: list[tuple[float, float, float]] | None = None

    def __post_init__(self) -> None:
        south, north = min(self.lats), max(self.lats)
        self.lon_scale = max(cos(radians((south + north) / 2)), 0.01)
        self.box = (
            south - _CELL_DEGREES,
            north + _CELL_DEGREES,
            min(self.lons) - _CELL_DEGREES / self.lon_scale,
            max(self.lons) + _CELL_DEGREES / self.lon_scale,
        )

    @classmethod
    def of(cls, path: FlightPath) -> _Timed | None:
        # Not by the altitude, which may be None
        points = sorted(
            (
                (point.ts, point.lat, point.lon, point.alt)
                for point in path
                if point.ts is not None
            ),
            key=itemgetter(0, 1, 2),
        )
        if len(points) < 2 or points[-1][0] <= points[0][0]:
            return None
        times, lats, lons, alts = (list(column) for column in zip(*points, strict=True))
        return cls(times, lats, _unwrapped(lons), alts, _clock_known(times[0]))

    @property
    def middle_lon(self) -> float:
        return (self.box[2] + self.box[3]) / 2

    def own_lon(self, lon: float) -> float:
        """``lon`` on the copy of the world the recording is on.

        Its longitudes run on past 180 where it crosses the antimeridian
        (see ``_unwrapped``); a place of another recording is moved by
        whole turns to the side of the line it is on.
        """
        return _beside(lon, self.middle_lon)

    @property
    def duration(self) -> float:
        return self.times[-1] - self.times[0]

    def at(self, moment: float) -> tuple[float, float]:
        """Where the recording was at ``moment``, between its fixes."""
        after = min(max(bisect_right(self.times, moment), 1), len(self.times) - 1)
        before = after - 1
        span = self.times[after] - self.times[before]
        share = (moment - self.times[before]) / span if span > 0 else 0.0
        share = min(max(share, 0.0), 1.0)
        return (
            self.lats[before] + (self.lats[after] - self.lats[before]) * share,
            self.lons[before] + (self.lons[after] - self.lons[before]) * share,
        )

    def samples(self) -> list[tuple[float, float, float]]:
        """The moments ``_clock_shifts`` compares at, and where it was then.

        ``_MOMENTS`` of them, spread evenly over the recording. It is
        compared with every other recording of its year at the same ones.
        """
        if self._samples is None:
            self._samples = []
            for step in range(_MOMENTS):
                moment = self.times[0] + self.duration * (step + 0.5) / _MOMENTS
                self._samples.append((moment, *self.at(moment)))
        return self._samples

    def moving(self) -> _Timed | None:
        """The recording from its takeoff run to its last landing.

        From the first moment the aircraft went faster than
        ``_MOVING_KM_PER_S`` over ``_MOVING_WINDOW_S`` to the last one,
        None when it never did. Two flights from one field stood and taxied
        in the same places, for as long as they did: lined up by where
        they were, that time would make any two of them one flight.
        """
        if not self._moving_found:
            self._moving_found = True
            self._moving = self._find_moving()
        return self._moving

    def _fast(self) -> Iterator[tuple[int, int]]:
        """The fixes from which it went faster than ``_MOVING_KM_PER_S``.

        By their indices, each with that of the fix it is measured to,
        ``_MOVING_WINDOW_S`` later.
        """
        times, lats, lons = self.times, self.lats, self.lons
        speed = _MOVING_KM_PER_S / KM_PER_DEGREE
        later = 0
        for index, time in enumerate(times):
            while later < len(times) and times[later] < time + _MOVING_WINDOW_S:
                later += 1
            if later == len(times):
                break
            north = lats[later] - lats[index]
            east = (lons[later] - lons[index]) * self.lon_scale
            if north * north + east * east > (speed * (times[later] - time)) ** 2:
                yield index, later

    def _find_moving(self) -> _Timed | None:
        first = last = None
        for index, later in self._fast():
            if first is None:
                first = index
            last = later
        if first is None or last is None:
            return None
        part = slice(first, last + 1)
        return _Timed(
            self.times[part],
            self.lats[part],
            self.lons[part],
            self.alts[part],
            self.clock_known,
        )

    def in_motion(self) -> list[tuple[float, float]]:
        """The times it was in motion, from fix to fix.

        Without the stops ``moving`` keeps: a phone log that ran over two
        flights stood on the ground between them. And without the fast
        stretches before the first one that climbs or sinks like an aircraft
        and after the last: a phone log left on follows the car home. Where
        none does (a log of the cruise alone, or without altitudes), all count.
        """
        stretches: list[list[tuple[int, int]]] = []
        for index, later in self._fast():
            if not stretches or stretches[-1][-1][0] != index - 1:
                stretches.append([])
            stretches[-1].append((index, later))
        # With the glitches where nothing climbs without them: of a low flight
        # with few fixes the smoothing can take the climb itself for one
        for heights in (self._smoothed_heights(), self._heights()):
            flown = [
                place
                for place, stretch in enumerate(stretches)
                if self._climbs_or_sinks(heights, stretch[0][0], stretch[-1][1])
            ]
            if flown:
                stretches = stretches[flown[0] : flown[-1] + 1]
                break
        times = self.times
        return [
            (times[index], times[index + 1])
            for stretch in stretches
            for index, _ in stretch
        ]

    def _heights(self) -> dict[int, float]:
        """The altitudes by the index of their fix."""
        return {index: alt for index, alt in enumerate(self.alts) if alt is not None}

    def _smoothed_heights(self) -> dict[int, float]:
        """``_heights`` without the glitches of the logger (see
        ``spikes.altitude_spikes``): one of them on a level road would pass
        for a climb."""
        known = self._heights()
        alts = list(known.values())
        spikes = altitude_spikes(
            [alt * METERS_TO_FEET for alt in alts],
            [self.times[index] for index in known],
        )
        return dict(zip(known, smoothed_altitudes(alts, spikes), strict=True))

    def _climbs_or_sinks(
        self, heights: Mapping[int, float], first: int, last: int
    ) -> bool:
        """Whether it did between two fixes, faster than most cars do: a road
        that climbs 2 percent at 100 km/h for three minutes passes as well."""
        part = [
            (self.times[index], heights[index])
            for index in range(first, last + 1)
            if index in heights
        ]
        return gains_quickly(part) or gains_quickly(
            [(time, -alt) for time, alt in part]
        )

    def time_near(self, lat: float, lon: float) -> float | None:
        """When the recording passed closest to a place.

        None when it never came within ``_NEAR_DEGREES`` of it.
        Between two fixes, the time is that of the closest point of the
        line between them. Of lines as close, the earliest counts.
        """
        cells = self._index()
        east_of = self.own_lon(lon) * self.lon_scale
        row, column = floor(lat / _CELL_DEGREES), floor(east_of / _CELL_DEGREES)
        nearest_time = None
        nearest_distance = _NEAR_DEGREES**2
        nearest_start = len(self.times)
        for cell_row in (row - 1, row, row + 1):
            for cell_column in (column - 1, column, column + 1):
                for line in cells.get((cell_row, cell_column), ()):
                    start, north, east, to_north, to_east, inverse, time, span = line
                    off_north = lat - north
                    off_east = east_of - east
                    share = (off_north * to_north + off_east * to_east) * inverse
                    share = 0.0 if share < 0.0 else min(share, 1.0)
                    off_north -= share * to_north
                    off_east -= share * to_east
                    distance = off_north * off_north + off_east * off_east
                    if distance < nearest_distance or (
                        distance == nearest_distance
                        and nearest_time is not None
                        and start < nearest_start
                    ):
                        nearest_distance, nearest_start = distance, start
                        nearest_time = time + share * span
        return nearest_time

    def reach(self) -> set[tuple[int, int]]:
        """The cells of the places ``time_near`` may find the recording near.

        Those a line of the recording passes through, and their eight
        neighbours: of a place in any other cell, ``time_near`` surely
        returns None. A set lookup, where it looks at every line nearby.
        """
        if self._reach is None:
            self._reach = {
                (row + rows, column + columns)
                for row, column in self._index()
                for rows in (-1, 0, 1)
                for columns in (-1, 0, 1)
            }
        return self._reach

    def _index(self) -> dict[tuple[int, int], list[_Line]]:
        if self._cells is None:
            self._cells = _index_lines(self.times, self.lats, self.lons, self.lon_scale)
        return self._cells

    def forget_index(self) -> None:
        """Let go of the cells, which are made again when needed."""
        self._cells = self._reach = None
        if self._moving is not None:
            self._moving.forget_index()


def _index_lines(
    times: list[float], lats: list[float], lons: list[float], lon_scale: float
) -> dict[tuple[int, int], list[_Line]]:
    """The lines between the fixes of a recording, by the cells they touch.

    A line that stays where it is after the first one is left out: the end
    of the line before it is as close to any place, and earlier. So is one
    longer than half a cell that no aircraft flies as fast: a fix that
    jumped thousands of kilometres made a line through tens of thousands of
    cells, and a place of any other recording on its way was taken for one
    the flight passed. The fixes at its ends stay on the lines before and
    after it.
    """
    cells: dict[tuple[int, int], list[_Line]] = {}
    for start in range(len(times) - 1):
        end = start + 1
        north, east = lats[start], lons[start] * lon_scale
        to_north = lats[end] - north
        to_east = lons[end] * lon_scale - east
        length = to_north * to_north + to_east * to_east
        if length == 0 and start > 0:
            continue
        if (
            length > _SAMPLE_DEGREES**2
            and length > (_MAX_DEGREES_PER_SECOND * (times[end] - times[start])) ** 2
        ):
            continue
        line = _Line(
            start,
            north,
            east,
            to_north,
            to_east,
            1 / length if length > 0 else 0.0,
            times[start],
            times[end] - times[start],
        )
        touched = {
            (floor(north / _CELL_DEGREES), floor(east / _CELL_DEGREES)): None,
            (
                floor(lats[end] / _CELL_DEGREES),
                floor((east + to_east) / _CELL_DEGREES),
            ): None,
        }
        if length > _SAMPLE_DEGREES**2:
            samples = ceil(sqrt(length) / _SAMPLE_DEGREES)
            for step in range(1, samples):
                share = step / samples
                cell = (
                    floor((north + to_north * share) / _CELL_DEGREES),
                    floor((east + to_east * share) / _CELL_DEGREES),
                )
                touched[cell] = None
        for cell in touched:
            cells.setdefault(cell, []).append(line)
    return cells


def _unwrapped(lons: list[float]) -> list[float]:
    """The longitudes of a recording, running on past 180 across the line.

    A flight across the antimeridian would otherwise jump from 180 to -180
    between two fixes: its line would cross the whole world, and the cells
    it passes through (see ``_index_lines``) would be counted in hundreds
    of thousands. A recording that does not cross keeps its longitudes as
    they are, to the last bit.
    """
    unwrapped: list[float] = []
    offset = 0.0
    previous = lons[0]
    for lon in lons:
        if abs(lon - previous) > 180:
            offset -= 360 * round((lon - previous) / 360)
        previous = lon
        unwrapped.append(lon + offset)
    return unwrapped


def _beside(lon: float, reference: float) -> float:
    """``lon`` moved by whole turns to within 180 degrees of ``reference``."""
    if abs(lon - reference) <= 180:
        return lon
    return lon - 360 * round((lon - reference) / 360)


def _clock_known(start: float) -> bool:
    """Whether a recording that starts at ``start`` runs on the real clock.

    An obfuscated one starts at midnight on January 1st, and one piece of
    a file that holds several starts in the days after it, since a flight
    keeps its intervals. A real flight in those days is taken for an
    obfuscated one, which costs nothing but the time to compare it.
    """
    try:
        started = datetime.fromtimestamp(start, UTC)
    except OverflowError, OSError, ValueError:
        return False
    return not near_jan_first(started.month, started.day)


def same_flight(
    first: _Timed,
    second: _Timed,
    shift: float = 0.0,
    within_km: float = DUPLICATE_DISTANCE_KM,
) -> bool:
    """Whether two timed recordings are of one flight (see the module).

    ``shift`` is how far the clock of ``second`` runs ahead of the clock of
    ``first``: the moment ``t`` of the first is ``t + shift`` in the second.
    """
    begin = max(first.times[0], second.times[0] - shift)
    end = min(first.times[-1], second.times[-1] - shift)
    shorter = min(first.duration, second.duration)
    if end - begin <= MIN_TIME_OVERLAP * shorter:
        return False
    apart = 0
    for step in range(_MOMENTS):
        moment = begin + (end - begin) * (step + 0.5) / _MOMENTS
        lat1, lon1 = first.at(moment)
        lat2, lon2 = second.at(moment + shift)
        if haversine_distance(lat1, lon1, lat2, lon2) > within_km:
            apart += 1
            if apart > _MAX_APART:
                return False
    return True


def _clock_shifts(first: _Timed, second: _Timed) -> list[float]:
    """The shifts of the clock of ``second`` that may line it up with ``first``.

    At moments spread over the first recording, the time the second passed
    closest to where the first was, less the moment (see ``same_flight``).
    A shift that at least ``_MIN_AGREEING`` of them agree on is returned as
    the middle one of them, the one agreed on most first. Two recordings of
    one flight agree on their shift wherever the aircraft moved.

    Most two flights of a year are not near each other at enough of those
    moments for a shift to be agreed on, which the cells the second one
    may be found near (``reach``) tell before any of its lines is looked
    at. The cell of a place is the one ``time_near`` looks in.
    """
    reach, lon_scale, middle = second.reach(), second.lon_scale, second.middle_lon
    near_places: list[tuple[float, float, float]] = []
    for moment, lat, place_lon in first.samples():
        # On the second's copy of the world (see _Timed.own_lon)
        lon = (
            place_lon if abs(place_lon - middle) <= 180 else _beside(place_lon, middle)
        )
        cell = (floor(lat / _CELL_DEGREES), floor(lon * lon_scale / _CELL_DEGREES))
        if cell in reach:
            near_places.append((moment, lat, lon))
    if len(near_places) < _MIN_AGREEING:
        return []
    shifts: list[float] = []
    for moment, lat, lon in near_places:
        near = second.time_near(lat, lon)
        if near is not None:
            shifts.append(near - moment)
    shifts.sort()
    agreeing: list[list[float]] = []
    for shift in shifts:
        if agreeing and shift - agreeing[-1][-1] <= _SHIFT_TOLERANCE_S:
            agreeing[-1].append(shift)
        else:
            agreeing.append([shift])
    return [
        group[len(group) // 2]
        for group in sorted(agreeing, key=len, reverse=True)
        if len(group) >= _MIN_AGREEING
    ]


def _real_clock_shift(
    shift: float, shorter: _Timed, longer: _Timed, one_clock: bool
) -> bool:
    """Whether two real clocks may be off by ``shift`` seconds.

    By a few seconds, or a whole number of half hours (see
    ``_ZONE_STEP_S``), up to ``_MAX_CLOCK_OFFSET_S``. Off by half
    hours only for recordings of two files (``one_clock`` is that they are
    of one, whose logger wrote them by one clock), and only when the two
    took off and landed about together once lined up (see
    ``_ENDS_SLACK_S``). ``shorter`` and ``longer`` are the times they
    moved (see ``_Timed.moving``).
    """
    steps = round(shift / _ZONE_STEP_S)
    off_step = abs(shift - _ZONE_STEP_S * steps)
    if steps == 0:
        return off_step <= _CLOCK_SLACK_S
    if abs(shift) > _MAX_CLOCK_OFFSET_S or off_step > _ZONE_SLACK_S:
        return False
    slack = max(_ENDS_SLACK_S, _ENDS_SHARE * shorter.duration)
    return (
        not one_clock
        and abs(longer.times[0] - shorter.times[0] - shift) <= slack
        and abs(longer.times[-1] - shorter.times[-1] - shift) <= slack
    )


def _clocks_may_line_up(shorter: _Timed, longer: _Timed, one_clock: bool) -> bool:
    """Whether any shift ``_real_clock_shift`` allows may line two real
    clocks up, judged by the times the two moved alone.

    Off by a minute at most, the two moved at about one time. Off by a
    whole number of half hours, they took off about that far apart (see
    ``_ENDS_SLACK_S``). Two recordings that do neither are not lined up at
    all, which saves finding the shifts of two flights of one day.
    """
    if (
        longer.times[0] - _CLOCK_SLACK_S <= shorter.times[-1]
        and shorter.times[0] - _CLOCK_SLACK_S <= longer.times[-1]
    ):
        return True
    if one_clock:
        return False
    takeoff = longer.times[0] - shorter.times[0]
    slack = max(_ENDS_SLACK_S, _ENDS_SHARE * shorter.duration) + _ZONE_SLACK_S
    low = floor(takeoff / _ZONE_STEP_S)
    return any(
        steps != 0 and abs(takeoff - _ZONE_STEP_S * steps) <= slack
        for steps in (low, low + 1)
    )


def _apart_in_time(first: _Timed, second: _Timed) -> bool:
    """Whether two recordings on real clocks are too far apart in time.

    Further than any two real clocks are off by (``_MAX_CLOCK_OFFSET_S``):
    two flights of other days.
    """
    return (
        second.times[0] - first.times[-1] > _MAX_CLOCK_OFFSET_S
        or first.times[0] - second.times[-1] > _MAX_CLOCK_OFFSET_S
    )


def _one_flight(
    first: _Timed,
    second: _Timed,
    one_clock: bool = False,
    two_aircraft: bool = False,
) -> float | None:
    """How far the clock of ``second`` runs ahead of the clock of ``first``
    where the two recordings are of one flight, None where they are not.

    Two real clocks agree, or are off by what real clocks are off by (see
    ``_real_clock_shift``): the recordings are compared as they are, then
    lined up like the others where the times they moved allow it (see
    ``_clocks_may_line_up``), and two flights of other days are never
    compared. Where one of them may be obfuscated, the clocks are lined up
    first (see ``_clock_shifts``), and only the time the aircraft moved
    counts (see ``_Timed.moving``). ``one_clock`` is whether the two are of
    one file, ``two_aircraft`` whether they name two aircraft (see
    ``_two_aircraft``), which are never one flight: two aircraft flying in
    formation are as close as one flight on two loggers, and two flying one
    circuit an hour apart line up as well as one flight on two clocks.
    """
    if two_aircraft:
        return None
    real_clocks = first.clock_known and second.clock_known
    if real_clocks:
        if _apart_in_time(first, second):
            return None
        if same_flight(first, second):
            return 0.0
    first_moving, second_moving = first.moving(), second.moving()
    if first_moving is None or second_moving is None:
        return None
    south, north, west, east = first_moving.box
    box = second_moving.box
    # The two boxes on one copy of the world, should either cross the line
    turn = (
        _beside(second_moving.middle_lon, first_moving.middle_lon)
        - second_moving.middle_lon
    )
    if box[0] > north or box[1] < south or box[2] + turn > east or box[3] + turn < west:
        return None
    # The moments are spread over the shorter one, most of which the other
    # one shares if they are of one flight
    shorter, longer = sorted(
        (first_moving, second_moving), key=lambda recording: recording.duration
    )
    if real_clocks and not _clocks_may_line_up(shorter, longer, one_clock):
        return None
    for shift in _clock_shifts(shorter, longer):
        if real_clocks and not _real_clock_shift(shift, shorter, longer, one_clock):
            continue
        if same_flight(shorter, longer, shift, _LINED_UP_DISTANCE_KM):
            return shift if shorter is first_moving else -shift
    return None


def _one_file(first: PathMetadata, second: PathMetadata) -> bool:
    """Whether two recordings are of one input file.

    By its path where the run set it (``source``): two folders may hold
    files of one name, recorded by two loggers. By the file name otherwise.
    """
    if "source" in first and "source" in second:
        return first["source"] == second["source"]
    name = first.get("filename")
    return bool(name) and name == second.get("filename")


def _two_aircraft(first: PathMetadata, second: PathMetadata) -> bool:
    """Whether two recordings name two aircraft: both a registration, not
    the same one."""
    one = (first.get("aircraft_registration") or "").upper()
    other = (second.get("aircraft_registration") or "").upper()
    return bool(one) and bool(other) and one != other


def _name(metadata: Sequence[PathMetadata], index: int) -> str:
    return metadata[index].get("filename") or f"path {index}"


def _names(metadata: Sequence[PathMetadata], *indices: int) -> list[str]:
    """The file names of paths, by their paths where two names are the same.

    Two folders may hold files of one name ("the same flight as in
    1_DEAGJ_DA20.kml" in 1_DEAGJ_DA20.kml said nothing).
    """
    names = [_name(metadata, index) for index in indices]
    if len(set(names)) < len(names):
        return [
            str(metadata[index].get("source") or name)
            for index, name in zip(indices, names, strict=True)
        ]
    return names


def drop_overlapping_paths(
    paths_by_year: Mapping[int, list[int]],
    all_path_groups: FlightPathGroup,
    all_path_metadata: list[PathMetadata],
    exported: Mapping[int, object],
) -> dict[int, list[int]]:
    """Leave out every exported path that records a flight another one does.

    ``exported`` holds the indices of the exported paths (see
    ``path_content.exported_contents``). Of two recordings of one flight
    the one that holds more of it stays, and where they hold about the same
    (``_MAX_LOST``) the one that names the aircraft: its registration first,
    then its type (see ``aircraft_known``). Of two that name as much, the
    one with more points stays, and of two with as many the one whose points
    sort first, so the choice depends neither on the order of the input nor
    on the order they are compared in (see ``_pair_recordings``). One that
    stays without naming the aircraft takes the name of the one it replaces:
    its entry in ``all_path_metadata`` is replaced (``_name_aircraft``). Every
    recording of a year is compared with every other one: those on real
    clocks by time, and the others with every one whose area they touch
    (see the module). Two on real clocks that are further apart in time
    than two real clocks are off by are not compared at all: the earlier ones
    are gone through in the order they started, and one that ended long
    before a recording on a real clock started did so before every later
    one. Then the recordings around each New Year are compared: two
    loggers whose clocks are a few seconds apart put a flight that took off
    at midnight into two years (see ``_around_new_year``). A year left
    without an exported path is left out.

    What is found is kept for the next build (see ``OVERLAPS_CACHE_DIR``),
    of each year and of each New Year on its own: a build with a flight
    added compares its year and the New Years next to it again, and only
    logs what it finds of the others.
    """
    fingerprint = source_fingerprint(Path(__file__).parent, _OVERLAPS_MODULES)
    compared = {
        year: [index for index in indices if index in exported]
        for year, indices in paths_by_year.items()
    }
    digests = {
        year: _year_key(fingerprint, year, indices, all_path_groups, all_path_metadata)
        for year, indices in compared.items()
    }
    # Made when a year, or a New Year next to it, is compared again
    timed_by_year: dict[int, dict[int, _Timed]] = {}

    def timed(year: int) -> dict[int, _Timed]:
        if year not in timed_by_year:
            timed_by_year[year] = {
                index: recording
                for index in compared[year]
                if (recording := _Timed.of(all_path_groups[index])) is not None
            }
        return timed_by_year[year]

    pairs: list[tuple[int, int]] = []
    dropped: set[int] = set()
    for year, indices in compared.items():
        found = _kept_pairs(digests[year], indices)
        if found is None:
            found = _pair_recordings(timed(year), all_path_metadata)
            _keep_pairs(digests[year], indices, found)
        dropped.update(drop for drop, _ in found)
        pairs.extend(found)
    for year in sorted(compared):
        if year + 1 not in compared:
            continue
        indices = compared[year] + compared[year + 1]
        key = _new_year_key(
            year + 1, digests[year], digests[year + 1], indices, dropped
        )
        found = _kept_pairs(key, indices)
        if found is None:
            around = _around_new_year(timed(year), timed(year + 1), year + 1, dropped)
            found = _pair_recordings(around, all_path_metadata) if around else []
            _keep_pairs(key, indices, found)
        dropped.update(drop for drop, _ in found)
        pairs.extend(found)
    kept_for: dict[int, list[int]] = {}
    for drop, keep in pairs:
        kept_for.setdefault(drop, []).append(keep)
    for drop, keeps in kept_for.items():
        skipped, *stay = _names(all_path_metadata, drop, *keeps)
        logger.warning(
            "Skipping a flight in %s: the same flight as in %s, recorded twice",
            skipped,
            " and ".join(dict.fromkeys(stay)),
        )
    _name_aircraft(pairs, all_path_metadata)
    return without_paths(paths_by_year, dropped, exported)


def _input_order(indices: Sequence[int]) -> list[int]:
    """The places in ``indices``, from the first path in input order on.

    The comparison reads the order of the paths in the input (of two with
    the same points the first stays) and nothing else of their indices, so
    an entry kept by the places of its paths holds for the same paths under
    other indices.
    """
    return sorted(range(len(indices)), key=indices.__getitem__)


def _year_key(
    fingerprint: str,
    year: int,
    indices: Sequence[int],
    all_path_groups: FlightPathGroup,
    all_path_metadata: Sequence[PathMetadata],
) -> str:
    """A digest of everything the comparison of a year reads of its inputs.

    The code that compares, the exported paths of the year in their order
    with the metadata it looks at, and their points with their altitudes and
    times to the last bit: two builds that compare the same have the same digest.
    """
    digest = hashlib.blake2b(
        f"{_OVERLAPS_FORMAT}:{fingerprint}:{year}".encode(), digest_size=16
    )
    described = [
        {
            name: all_path_metadata[index].get(name)
            for name in _COMPARED_METADATA
            if name in all_path_metadata[index]
        }
        for index in indices
    ]
    digest.update(
        json.dumps([_input_order(indices), described], default=str).encode() + b"\0"
    )
    for index in indices:
        values = array("d")
        for point in all_path_groups[index]:
            values.extend(
                (
                    point.lat,
                    point.lon,
                    nan if point.alt is None else point.alt,
                    nan if point.ts is None else point.ts,
                )
            )
        digest.update(len(values).to_bytes(8, "little"))
        digest.update(values.tobytes())
    return digest.hexdigest()


def _new_year_key(
    year: int,
    before: str,
    after: str,
    indices: Sequence[int],
    dropped: set[int],
) -> str:
    """A digest of everything the comparison around a New Year reads.

    The digests of the two years (``_year_key``, ``before`` and ``after``),
    the order of their paths, which of them an earlier comparison left out,
    and the year that starts.
    """
    left_out = [place for place, index in enumerate(indices) if index in dropped]
    described = [_OVERLAPS_FORMAT, year, before, after, _input_order(indices), left_out]
    return hashlib.blake2b(json.dumps(described).encode(), digest_size=16).hexdigest()


def _kept_pairs(key: str, indices: Sequence[int]) -> list[tuple[int, int]] | None:
    """The pairs kept under ``key`` (see ``_keep_pairs``), if any."""
    entry = load_entry(OVERLAPS_CACHE_DIR / f"{key}.json.zst")
    if not isinstance(entry, dict) or not isinstance(entry.get("pairs"), list):
        return None
    pairs = entry["pairs"]
    if not all(
        isinstance(pair, list)
        and len(pair) == 2
        and all(
            isinstance(place, int)
            and not isinstance(place, bool)
            and 0 <= place < len(indices)
            for place in pair
        )
        for pair in pairs
    ):
        return None
    return [(indices[drop], indices[keep]) for drop, keep in pairs]


def _keep_pairs(
    key: str, indices: Sequence[int], pairs: Sequence[tuple[int, int]]
) -> None:
    """Keep ``pairs`` under ``key``, by the places of the paths in ``indices``."""
    place = {index: position for position, index in enumerate(indices)}
    store_entry(
        OVERLAPS_CACHE_DIR / f"{key}.json.zst",
        {"pairs": [[place[drop], place[keep]] for drop, keep in pairs]},
    )


def _around_new_year(
    before: Mapping[int, _Timed],
    after: Mapping[int, _Timed],
    year: int,
    dropped: set[int],
) -> dict[int, _Timed]:
    """The recordings of two years that may be of one flight across them.

    Those of the year before that end, and those of ``year`` that start,
    within what two real clocks are off by of its first second; empty
    unless both years have one. An obfuscated recording of ``year`` starts
    then too, and is compared as it is with those of its own year.
    """
    boundary = datetime(year, 1, 1, tzinfo=UTC).timestamp()
    ending = {
        index: recording
        for index, recording in before.items()
        if index not in dropped
        and recording.times[-1] >= boundary - _MAX_CLOCK_OFFSET_S
    }
    starting = {
        index: recording
        for index, recording in after.items()
        if index not in dropped and recording.times[0] <= boundary + _MAX_CLOCK_OFFSET_S
    }
    if not ending or not starting:
        return {}
    return ending | starting


def _name_aircraft(
    pairs: Sequence[tuple[int, int]], all_path_metadata: list[PathMetadata]
) -> None:
    """Give a recording that stays the aircraft one it replaces names.

    A complete phone log stays rather than a part of the flight from the
    panel GPS, whose file says which aircraft flew. Not where those it
    replaces name two aircraft: it ran over a flight of each.
    """
    replaced: dict[int, list[PathMetadata]] = {}
    for drop, keep in pairs:
        replaced.setdefault(keep, []).append(all_path_metadata[drop])
    for keep, others in replaced.items():
        kept = all_path_metadata[keep]
        named = min(others, key=aircraft_known)
        if aircraft_known(named) >= aircraft_known(kept) or any(
            _two_aircraft(named, other) for other in others
        ):
            continue
        # A copy, as the caller may hold the entry elsewhere
        kept = kept.copy()
        kept["aircraft_registration"] = named.get("aircraft_registration")
        kept["aircraft_type"] = named.get("aircraft_type") or kept.get("aircraft_type")
        all_path_metadata[keep] = kept


def _pair_recordings(
    timed: Mapping[int, _Timed], all_path_metadata: Sequence[PathMetadata]
) -> list[tuple[int, int]]:
    """The recordings among ``timed`` to leave out, each with one that stays.

    One left out for two that stay (a phone log over two flights, each with
    a file of its own) is paired with both. First goes, from the one that
    says least on, every recording the others hold nearly all of (see
    ``_covered``). Of those that are of one flight still, neither holding
    the other (the first and the last two thirds of a flight), the one that
    was in motion longer stays. So a part of a flight never replaces the
    whole, and one left out for a recording that then went itself is back
    unless another that stays is of the same flight.
    """
    # The one that says most of the aircraft and the way first
    ranked = sorted(
        timed,
        key=lambda index: (
            aircraft_known(all_path_metadata[index]),
            -len(timed[index].times),
            timed[index].times,
            timed[index].lats,
            timed[index].lons,
            index,
        ),
    )
    shifts = _same_flights(timed, all_path_metadata, ranked)
    motion = {index: timed[index].in_motion() for index in ranked if index in shifts}
    longest = sorted(
        motion, key=lambda index: -sum(end - begin for begin, end in motion[index])
    )
    covered: set[int] = set()
    for index in reversed(motion):
        # The longest first, and no two of one flight: the first and the
        # last two thirds of a flight do not both stay for the whole
        others: list[int] = []
        for other in longest:
            if (
                other in shifts[index]
                and other not in covered
                and shifts[other].keys().isdisjoint(others)
            ):
                others.append(other)
        spans = [
            (
                timed[other].times[0] - shifts[index][other],
                timed[other].times[-1] - shifts[index][other],
            )
            for other in others
        ]
        if spans and _covered(motion[index], spans):
            covered.add(index)
    kept: set[int] = set()
    for index in sorted(longest, key=covered.__contains__):
        if shifts[index].keys().isdisjoint(kept):
            kept.add(index)
    return [
        (index, other)
        for index in sorted(shifts)
        if index not in kept
        for other in sorted(kept.intersection(shifts[index]))
    ]


def _covered(
    motion: Sequence[tuple[float, float]], spans: Sequence[tuple[float, float]]
) -> bool:
    """Whether other recordings hold nearly all of the time one was in motion.

    ``motion`` are those times (see ``_Timed.in_motion``) and ``spans`` the
    first and the last moment of the others, all on one clock. All but
    ``_MAX_LOST`` of the time is nearly all of it.
    """
    in_order = sorted(spans)
    flown = held = 0.0
    for begin, end in motion:
        flown += end - begin
        position = begin
        for first, last in in_order:
            start, stop = max(first, position), min(last, end)
            if stop > start:
                held += stop - start
                position = stop
    return held >= (1 - _MAX_LOST) * flown


def _same_flights(
    timed: Mapping[int, _Timed],
    all_path_metadata: Sequence[PathMetadata],
    ranked: Sequence[int],
) -> dict[int, dict[int, float]]:
    """The recordings of the same flight as each, where there is one.

    With how far the clock of the other runs ahead (see ``_one_flight``).
    The recordings lose their cells again: held for every year until the
    last one was compared, those of a thousand flights took 1 GB, most of
    the peak of a build.
    """
    shifts: dict[int, dict[int, float]] = {}
    # The order the recordings started in, and a recording's place in it
    started = {
        index: (timed[index].times[0], place) for place, index in enumerate(ranked)
    }
    # The recordings so far, each in the order they started: those on
    # real clocks, of which the first ``open_from`` ended too long ago
    # for any later one on a real clock, and the others
    real: list[int] = []
    open_from = 0
    other_clocks: list[int] = []
    for index in sorted(timed, key=started.__getitem__):
        recording = timed[index]
        if recording.clock_known:
            while (
                open_from < len(real)
                and recording.times[0] - timed[real[open_from]].times[-1]
                > _MAX_CLOCK_OFFSET_S
            ):
                open_from += 1
            candidates = [*other_clocks, *real[open_from:]]
        else:
            candidates = other_clocks + real
        for other in candidates:
            shift = _one_flight(
                timed[other],
                recording,
                _one_file(all_path_metadata[other], all_path_metadata[index]),
                _two_aircraft(all_path_metadata[other], all_path_metadata[index]),
            )
            if shift is not None:
                shifts.setdefault(other, {})[index] = shift
                shifts.setdefault(index, {})[other] = -shift
        (real if recording.clock_known else other_clocks).append(index)
    for recording in timed.values():
        recording.forget_index()
    return shifts
