"""Landings, touch-and-goes, go-arounds and the runways they used.

The page only sees altitudes in steps of 20 ft and cannot tell a touchdown
from a pass a few dozen feet up, so the flights are read here, at build
time, from the parsed track with its full precision and its timestamps.
Each exported flight gets four counts in its path info (see
``export_pipeline.build_path_info``): full-stop ``landings``,
``touch_and_goes``, ``go_arounds`` (a low approach looks the same at GPS
precision, so both count as one) and the ``touchdowns`` as a list of
``[airport, runway]``. Nothing of it carries a time.

The rules, per timed fix of a flight:

- A field is the nearest airport of the database within
  ``FIELD_RADIUS_KM``, neither a heliport nor a closed one (see
  ``field_index``). Its ground is the elevation the
  database gives plus the logger's offset: how far the altitudes the
  logger recorded while taxiing at known fields are above their published
  elevations, the median over the whole flight. A GPS altitude is off by
  tens of feet, a barometric one by the pressure of the day, and the taxi
  altitudes at a single field can be off by far more (a receiver that has
  not settled yet), which the median over the flight evens out.
- The aircraft is airborne once its groundspeed passes ``TAKEOFF_KNOTS``
  and it is ``TAKEOFF_CLIMB_FT`` above the field ``TAKEOFF_CHECK_SECONDS``
  later. A paramotor or a balloon never gets that fast over the ground: it
  is airborne as well once it stays more than ``SLOW_TAKEOFF_FT`` above the
  field, or above where it stood where the database has none, for as long,
  and climbed that much within ``SLOW_TAKEOFF_CLIMB_SECONDS``. A car on a
  road of 4 % climbs as quickly, so this only counts in a flight that never
  got as fast on the ground (see ``detect_path_landings``): in any other, it
  is the drive to the field or home from it. A recording that starts in the
  air at ``TAKEOFF_KNOTS`` counts as one of those, so a paramotor recorded
  from there on, with the wind behind it, loses its later takeoffs.
- A touchdown only counts once the aircraft has climbed ``ARMED_CLIMB_FT``
  above its takeoff (or its last touch-and-go): otherwise every takeoff
  roll would read as a touch-and-go.
- Within ``CONTACT_FT`` of the field's ground at ``CONTACT_KNOTS`` or more
  is a touchdown. Below ``LANDING_STOP_KNOTS``, still within ``CONTACT_FT`` of the
  ground, it is a full-stop landing; a climb of ``CLIMB_AWAY_FT`` without
  stopping makes it a touch-and-go. The height matters for the stop as
  well: a gap in the timestamps reads as a stop wherever it is. Within
  means above or below: a logger that loses its altitude for a while
  reports the aircraft hundreds of feet under the ground.
- A touchdown is at the nearest field, unless its track lines up with no
  runway of that one and with one of another field it may as well have been
  at: the reference point of a strip beside the end of a runway is closer to
  the threshold than the runway's own. The track of an aircraft that turned
  final late lines up with none either. So a touchdown on a runway of the
  nearest field, where the list places it, only goes to another field when it
  is on a runway the list places there as well.
- A touch-and-go rolls: the track stays within ``ROLL_FT`` of its lowest
  point for ``ROLL_SECONDS``, and that point is no more than
  ``ROLL_SPREAD_FT`` above the lowest points of the flight's earlier rolls
  at the field (their median). Not above the field's ground: the logger's
  error at a single field is larger than that. A low pass over the runway,
  a few feet above it at the lowest fix and climbing again at the next, is
  a go-around instead when it lines up with a runway as the rule below
  asks, and nothing when it does not. A pass with ``ROLL_SECONDS`` or more
  between two fixes in or beside its stretch near the lowest point cannot
  show a roll (a sparse logger, a lost fix): it stays a touch-and-go, but
  is no earlier roll for the next pass. Nor is a roll the logger read more
  than ``CONTACT_FT`` off the field's ground.
- Below ``APPROACH_FT`` above a field without coming within ``CONTACT_FT``
  of it, then a climb of ``CLIMB_AWAY_FT``, is a go-around when the track
  to the lowest point lines up with a runway of the field (any track at a
  field without runways in the list). No new approach starts before the
  aircraft is above ``APPROACH_FT`` or away from the field again, so the
  climb away counts once.
- The runway is the track over the last ``APPROACH_SECONDS`` before the
  touchdown, snapped to the nearest runway end of the field in the
  OurAirports runway list (``airport_lookup.load_runway_database``). A
  constant magnetic variation would only hold in one part of the world;
  the true headings of the runway list hold everywhere. Of parallels it is
  the one whose centreline the touchdown is nearest to, of those it is
  between the thresholds of or shortly before or after; where the list does
  not place them, or they lie too close together to tell, it is their
  number alone.

The detection runs with the parse of every file, in the parse workers
(see ``path_landings``), and the parse cache keeps what it found with the
paths: its key covers the airport and the runway database.
"""

import math
import re
from bisect import bisect_left
from dataclasses import dataclass, field
from itertools import pairwise
from statistics import median
from typing import TYPE_CHECKING, NamedTuple

from .airport_lookup import (
    database_airport_name,
    known_icao_codes,
    load_airport_database,
    load_runway_database,
)
from .constants import (
    LANDING_STOP_KNOTS,
    MAX_GROUNDSPEED_KNOTS,
    MAX_VERTICAL_FT_PER_SECOND,
    METERS_TO_FEET,
)
from .date_tokens import strip_dates
from .geometry import (
    METRES_PER_DEGREE,
    TRIM_CLIMB_SECONDS,
    heading_difference,
    planar_km,
    true_bearing,
    window_knots,
)
from .helpers import ROUTE_SEPARATOR
from .logger import logger
from .spikes import altitude_spikes, smoothed_altitudes

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping, Sequence

    from .airport_lookup import AirportRecord, RunwayEnd, RunwayLine
    from .types import FlightPath, PathMetadata

__all__ = [
    "Field",
    "FieldIndex",
    "FlightLandings",
    "detect_path_landings",
    "field_index",
    "log_landings",
    "name_airports",
    "path_landings",
]

# What separates the two sides of a route's name
_ROUTE_SEPARATOR = re.compile(ROUTE_SEPARATOR)
# How far from an airport's reference point a fix still counts as at the
# field: a 3 km runway and the approach to it at 400 ft fit inside
FIELD_RADIUS_KM = 5.0
# Groundspeed of a takeoff roll, and how far the aircraft has to be above
# the field that long after it
TAKEOFF_KNOTS = 45.0
TAKEOFF_CHECK_SECONDS = 30.0
TAKEOFF_CLIMB_FT = 150.0
# Height above the ground it stood on, for TAKEOFF_CHECK_SECONDS, that is a
# takeoff at any speed when it was climbed this quickly (see
# geometry.TRIM_CLIMB_SECONDS). A drive up a road of 4 % climbs as quickly, so
# it only counts in a flight without a takeoff roll of TAKEOFF_KNOTS
SLOW_TAKEOFF_FT = 300.0
SLOW_TAKEOFF_CLIMB_SECONDS = TRIM_CLIMB_SECONDS
# Climb after a takeoff or a touch-and-go before the next touchdown counts
ARMED_CLIMB_FT = 400.0
# Height above the field's ground that is a touchdown, at no less than this
# groundspeed
CONTACT_FT = 60.0
CONTACT_KNOTS = 35.0
# Climb after a touchdown or the lowest point of an approach that is a
# touch-and-go or a go-around
CLIMB_AWAY_FT = 300.0
# A touch-and-go stays this close to its lowest point for this long; a low
# pass is there for a fix or two
ROLL_FT = 10.0
ROLL_SECONDS = 8.0
# How far the lowest point of a roll is above those of the flight's earlier
# rolls at the same field at most
ROLL_SPREAD_FT = 20.0
# Height above a field below which the aircraft is on an approach to it
APPROACH_FT = 400.0
# The part of the approach the runway is read from, and the least distance
# it has to cover for a heading
APPROACH_SECONDS = 30.0
APPROACH_MIN_METRES = 200.0
# A runway end further off the track than this is not the one it used
RUNWAY_MAX_OFF_DEGREES = 30.0
# Runway ends whose headings are no further apart are parallels, which the
# track does not tell apart: a drift on the approach is as much
PARALLEL_DEGREES = 10.0
# Centrelines closer together than this are too close to tell which one the
# aircraft was on, by GPS and by the thresholds of the list (30 and 30L at
# EDAU are 25 m apart)
PARALLEL_MIN_METRES = 40.0
# A touchdown is on a runway the list places when it is no further than this
# from its centreline (the landings of the sample flights at EDAQ are 70 m
# beside that of the list) and than this from the stretch between its
# thresholds: at CONTACT_FT on a flat approach the aircraft is as far before it
ON_RUNWAY_METRES = 200.0
ON_RUNWAY_BEFORE_METRES = 500.0
# ... and on one the list does not place, of a field that is not the nearest,
# when it is no further than this from the reference point of that field
OTHER_FIELD_MAX_KM = 2.0
# The length of the track of an aircraft that may be taxiing is measured in
# steps this long: a glider circles through some 60 degrees in one, and a
# jitter of the position of 10 m reads as less than 10 kt
TRACK_STEP_SECONDS = 3.0
# Fewer timed fixes than this say nothing about landings
MIN_TIMED_FIXES = 10

# The grid the fields are looked up in, in degrees of latitude
_CELL_DEGREES = 0.1
# The height of a cell, and its width at the equator
_CELL_KM = _CELL_DEGREES * METRES_PER_DEGREE / 1000
# The cells around a parallel
_COLUMNS = round(360 / _CELL_DEGREES)


class Field(NamedTuple):
    """An airport a flight may land at."""

    ident: str
    lat: float
    lon: float
    elevation_ft: float | None
    # The runway ends: designator and true heading, see RunwayEnd
    runways: tuple[RunwayEnd, ...] = ()


class FieldIndex:
    """The fields in a grid, for the nearest one to a fix."""

    def __init__(self, fields: Iterable[Field]) -> None:
        """Put every field into its cell."""
        self._cells: dict[tuple[int, int], list[Field]] = {}
        self._count = 0
        for entry in fields:
            self._cells.setdefault(self._cell(entry.lat, entry.lon), []).append(entry)
            self._count += 1
        # The fields around a cell, by cell and radius (see _around)
        self._nearby: dict[tuple[int, int, float], list[Field]] = {}

    def __len__(self) -> int:
        """The number of fields, counted once: every parsed file asks."""
        return self._count

    @staticmethod
    def _cell(lat: float, lon: float) -> tuple[int, int]:
        # -180 and 180 degrees are one meridian, and the columns either side
        # of it neighbours
        return (
            math.floor(lat / _CELL_DEGREES),
            math.floor(lon / _CELL_DEGREES) % _COLUMNS,
        )

    def _around(self, row: int, column: int, radius_km: float) -> list[Field]:
        """The fields of the cells the radius reaches from anywhere in a cell.

        One cell on either side where a cell is wider than the radius, as it
        is up to 60 degrees of latitude, more further north and south, where
        the cells narrow. Kept per cell: a track has thousands of fixes in
        each, and gathering the cells again for every fix was half of the
        time the landings took.
        """
        key = (row, column, radius_km)
        found = self._nearby.get(key)
        if found is None:
            rows = math.ceil(radius_km / _CELL_KM)
            # Where the rows reach furthest from the equator, from the edge
            # of the cell nearest the pole, their cells are the narrowest
            edge = max(abs(row), abs(row + 1)) * _CELL_DEGREES
            furthest_lat = min(89.9, edge + rows * _CELL_DEGREES)
            narrowest_km = _CELL_KM * math.cos(math.radians(furthest_lat))
            columns = math.ceil(radius_km / narrowest_km)
            found = [
                candidate
                for d_row in range(-rows, rows + 1)
                for d_column in range(-columns, columns + 1)
                for candidate in self._cells.get(
                    (row + d_row, (column + d_column) % _COLUMNS), ()
                )
            ]
            self._nearby[key] = found
        return found

    def nearest(
        self, lat: float, lon: float, radius_km: float = FIELD_RADIUS_KM
    ) -> tuple[Field, float] | None:
        """The nearest field within ``radius_km`` and its distance, or None."""
        best: tuple[Field, float] | None = None
        for candidate in self._around(*self._cell(lat, lon), radius_km):
            distance = planar_km(lat, lon, candidate.lat, candidate.lon)
            if distance <= radius_km and (best is None or distance < best[1]):
                best = (candidate, distance)
        return best

    def within(
        self, lat: float, lon: float, radius_km: float = FIELD_RADIUS_KM
    ) -> list[tuple[Field, float]]:
        """The fields within ``radius_km`` and their distances."""
        return [
            (candidate, distance)
            for candidate in self._around(*self._cell(lat, lon), radius_km)
            if (distance := planar_km(lat, lon, candidate.lat, candidate.lon))
            <= radius_km
        ]


def field_index(
    airports: Mapping[str, AirportRecord] | None = None,
    runways: Mapping[str, tuple[RunwayEnd, ...]] | None = None,
) -> FieldIndex:
    """The fields of the airport and runway databases.

    An airport counts as a field when the runway list has a runway for it
    and it is no heliport and not closed (see ``AirportRecord.field``):
    nearly a thousand heliports have numbered "runways", and a closed
    airport keeps its own, some of them a few hundred metres from an open
    one. Without a runway list every open airport of the database counts
    that is no heliport, and no touchdown gets a runway.
    """
    if airports is None:
        airports = load_airport_database()
    if runways is None:
        runways = load_runway_database()
    if not runways:
        return FieldIndex(
            Field(ident, record.lat, record.lon, _feet(record.elevation_m))
            for ident, record in airports.items()
            if record.field
        )
    return FieldIndex(
        Field(ident, record.lat, record.lon, _feet(record.elevation_m), ends)
        for ident, record in airports.items()
        if record.field and (ends := runways.get(record.ident or ident))
    )


def _feet(metres: float | None) -> float | None:
    return None if metres is None else metres * METERS_TO_FEET


@dataclass
class FlightLandings:
    """What a flight did at the fields it came to."""

    # The site carries none; they check the detector against what a log
    # shows, and cost nothing
    takeoffs: int = 0
    landings: int = 0
    touch_and_goes: int = 0
    go_arounds: int = 0
    # Every touchdown in the order flown: the field and the runway, None
    # where the runway could not be told
    touchdowns: list[tuple[str, str | None]] = field(default_factory=list)
    # The field of the first takeoff and of the last full-stop landing, the
    # airports of a flight whose name tells none (see name_airports): None
    # for a first takeoff from a field the database lacks, and for a flight
    # that took off again after its last full stop
    departure: str | None = None
    arrival: str | None = None


class _Fix(NamedTuple):
    lat: float
    lon: float
    alt_ft: float
    t: float


def _timed_fixes(path: FlightPath) -> list[_Fix]:
    """The fixes with an altitude and a time, in the order of their times.

    Without the fixes that repeat the position of the one before (a logger
    that writes its last fix again, with a new time, while it has no new
    one), with the altitude spikes smoothed over (see ``_smoothed``).
    """
    fixes: list[_Fix] = []
    for point in path:
        if point.alt is None or point.ts is None:
            continue
        if fixes and (point.lat, point.lon) == (fixes[-1].lat, fixes[-1].lon):
            continue
        fixes.append(_Fix(point.lat, point.lon, point.alt * METERS_TO_FEET, point.ts))
    # The parser keeps the recorded order; a clock that ran backwards would
    # make every speed after it meaningless
    if any(b.t < a.t for a, b in pairwise(fixes)):
        return []
    return _smoothed(fixes)


def _smoothed(fixes: list[_Fix]) -> list[_Fix]:
    """The fixes with the altitudes that leap away from their neighbours on
    the line between those that do not, as the export smooths them (see
    ``export_pipeline.without_altitude_spikes``).

    Read as they are, the glitches of a logger (see
    ``spikes.altitude_spikes``) touch down wherever they happen near a
    field. A real touchdown, at the rates a light aircraft climbs and
    sinks, is never one. Their positions stay: a logger that lost its
    height for the last two minutes of an approach still flew it to the
    runway.
    """
    altitudes = [fix.alt_ft for fix in fixes]
    spikes = altitude_spikes(altitudes, [fix.t for fix in fixes])
    return [
        fix._replace(alt_ft=altitude) if spike else fix
        for fix, altitude, spike in zip(
            fixes, smoothed_altitudes(altitudes, spikes), spikes, strict=True
        )
    ]


def _groundspeeds(fixes: Sequence[_Fix], times: Sequence[float]) -> list[float | None]:
    """Knots at every fix, None where they cannot be told (see
    ``geometry.window_knots``) or faster than any aircraft here flies."""
    return [
        knots if knots is not None and knots <= MAX_GROUNDSPEED_KNOTS else None
        for knots in window_knots(fixes, times, planar_km)
    ]


def _taxiing(
    fixes: Sequence[_Fix], times: Sequence[float], speeds: Sequence[float | None]
) -> list[bool]:
    """Whether the aircraft taxied, at every fix.

    Slower than ``LANDING_STOP_KNOTS`` between the ends of the window its
    groundspeed is measured over (``speeds``), and along the track between
    them as well: a glider circling in a thermal is back where it was after
    some twenty seconds, which reads as slow, and counted as taxiing its
    thermals put the ground thousands of feet up. The track goes in steps of
    ``TRACK_STEP_SECONDS``: summed fix by fix, the jitter of a logger that
    writes several a second was faster than any taxiing.
    """
    flown: list[float] = []
    # The last step's end, and the distance flown up to it
    at, to_step = fixes[0], 0.0
    for fix in fixes:
        km = to_step + planar_km(at.lat, at.lon, fix.lat, fix.lon)
        flown.append(km)
        if fix.t - at.t >= TRACK_STEP_SECONDS:
            at, to_step = fix, km
    # The distance flown stands in for the latitude, so that the window is
    # the one of the groundspeeds
    along = window_knots(
        [fix._replace(lat=km) for fix, km in zip(fixes, flown, strict=True)],
        times,
        lambda km0, _lon0, km1, _lon1: km1 - km0,
    )
    return [
        speed is not None
        and speed < LANDING_STOP_KNOTS
        and track is not None
        and track < LANDING_STOP_KNOTS
        for speed, track in zip(speeds, along, strict=True)
    ]


def _logger_offset_ft(
    fixes: Sequence[_Fix],
    taxiing: Sequence[bool],
    nearest: Sequence[tuple[Field, float] | None],
) -> float:
    """How far the logger's altitudes are above the published elevations.

    The median over every fix the aircraft taxied at a field with a known
    elevation, 0 for a flight that taxied at none.
    """
    offsets = [
        fix.alt_ft - near[0].elevation_ft
        for fix, taxied, near in zip(fixes, taxiing, nearest, strict=True)
        if taxied and near is not None and near[0].elevation_ft is not None
    ]
    return median(offsets) if offsets else 0.0


def _taxi_grounds_ft(
    fixes: Sequence[_Fix],
    taxiing: Sequence[bool],
    nearest: Sequence[tuple[Field, float] | None],
) -> dict[str, float]:
    """The ground of each field the database has no elevation for.

    The median altitude the logger recorded while taxiing there.
    """
    altitudes: dict[str, list[float]] = {}
    for fix, taxied, near in zip(fixes, taxiing, nearest, strict=True):
        if taxied and near is not None and near[0].elevation_ft is None:
            altitudes.setdefault(near[0].ident, []).append(fix.alt_ft)
    return {ident: median(values) for ident, values in altitudes.items()}


def _approach_track(
    fixes: Sequence[_Fix], times: Sequence[float], touchdown: int
) -> float | None:
    """The track from the fix ``APPROACH_SECONDS`` before a touchdown to it.

    None when that is too short a way for a heading.
    """
    end = fixes[touchdown]
    start = fixes[bisect_left(times, end.t - APPROACH_SECONDS, 0, touchdown)]
    if planar_km(start.lat, start.lon, end.lat, end.lon) * 1000 < APPROACH_MIN_METRES:
        return None
    return true_bearing(start.lat, start.lon, end.lat, end.lon)


def _fitting_ends(track: float, at: Field) -> list[RunwayEnd]:
    """The runway ends of a field a track lines up with, the closest first.

    That is the nearest one by its heading and its parallels.
    """
    ends = sorted(
        at.runways,
        key=lambda end: (heading_difference(track, end.heading), end.designator),
    )
    if not ends or heading_difference(track, ends[0].heading) > RUNWAY_MAX_OFF_DEGREES:
        return []
    return [
        end
        for end in ends
        if heading_difference(end.heading, ends[0].heading) <= PARALLEL_DEGREES
    ]


def _from_threshold(fix: _Fix, line: RunwayLine) -> tuple[float, float]:
    """How many metres a fix is past the threshold of a runway end, and to the
    right of its centreline; below 0 before it and to its left."""
    off = math.radians(
        true_bearing(line.lat, line.lon, fix.lat, fix.lon) - line.bearing
    )
    metres = planar_km(line.lat, line.lon, fix.lat, fix.lon) * 1000
    return metres * math.cos(off), metres * math.sin(off)


def _beside_metres(fix: _Fix, end: RunwayEnd) -> float | None:
    """How far a fix is to the right of the centreline of a runway end, or to
    its left below 0; None when the list does not place it."""
    return None if end.line is None else _from_threshold(fix, end.line)[1]


def _on_runway_metres(fix: _Fix, ends: Iterable[RunwayEnd]) -> float | None:
    """How far a fix is from the centreline of the nearest runway it is on.

    Of those of ``ends`` the list places; None when it is on none of them.
    The centreline goes on for ever: beside it is not on the runway.
    """
    beside = [
        abs(right)
        for end in ends
        if end.line is not None
        for past, right in (_from_threshold(fix, end.line),)
        if abs(right) <= ON_RUNWAY_METRES
        and -ON_RUNWAY_BEFORE_METRES
        <= past
        <= end.line.length_m + ON_RUNWAY_BEFORE_METRES
    ]
    return min(beside, default=None)


def _runway(
    fixes: Sequence[_Fix], times: Sequence[float], touchdown: int, at: Field
) -> str | None:
    """The runway end the aircraft touched down on, None when unknown.

    The track to the touchdown (``_approach_track``), snapped to the nearest
    runway end of the field. Of parallels, the one whose centreline the
    touchdown is nearest to; the number they share when that does not tell.
    """
    track = _approach_track(fixes, times, touchdown)
    ends = [] if track is None else _fitting_ends(track, at)
    if not ends:
        return None
    fix = fixes[touchdown]
    # A strip that begins far beyond the touchdown is none of them, though
    # its centreline may be the nearest: that goes on for ever
    on = [end for end in ends if _on_runway_metres(fix, (end,)) is not None]
    if on:
        ends = [end for end in ends if end.line is None or end in on]
    beside = [_beside_metres(fix, end) for end in ends]
    nearest = min(
        (metres for metres in beside if metres is not None), key=abs, default=0.0
    )
    # Those it may have been: one the list does not place always may
    ends = [
        end
        for end, metres in zip(ends, beside, strict=True)
        if metres is None or abs(metres - nearest) < PARALLEL_MIN_METRES
    ]
    # Of two numbers (09 beside 08) the heading tells
    number = _number(ends[0])
    designators = {end.designator for end in ends if _number(end) == number}
    return designators.pop() if len(designators) == 1 else number


def _number(end: RunwayEnd) -> str:
    """The designator of a runway end without its letter: 30 for 30L, and the
    compass point NE for NEL."""
    if end.designator[0].isdigit():
        return end.designator[:2]
    return end.designator.rstrip("LCR")


@dataclass
class _Approach:
    """The lowest point of an approach to a field so far."""

    at: Field
    lowest_ft: float
    lowest: int


class _Detector:
    """The state of one flight as ``detect_path_landings`` walks its fixes.

    ``step`` reads one fix, handing it to the phase the flight is in: the
    ground roll before a takeoff (``_rolling``), a touchdown that has not
    stopped or climbed away yet (``_after_contact``), the climb that arms
    the next touchdown, and low over a field (``_near_field``, which
    ``_approach`` continues). ``finish`` counts a touchdown the recording
    ended on.
    """

    def __init__(
        self, fixes: list[_Fix], fields: FieldIndex, *, slow_takeoffs: bool
    ) -> None:
        """Measure the fixes and tell whether the recording starts on the ground.

        ``slow_takeoffs`` for an aircraft that takes off slower than
        ``TAKEOFF_KNOTS`` (see ``_rolling``).
        """
        self.slow_takeoffs = slow_takeoffs
        self.fixes = fixes
        self.times = [fix.t for fix in fixes]
        self.speeds = _groundspeeds(fixes, self.times)
        self.fields = fields
        self.nearest = [fields.nearest(fix.lat, fix.lon) for fix in fixes]
        taxiing = _taxiing(fixes, self.times, self.speeds)
        self.offset = _logger_offset_ft(fixes, taxiing, self.nearest)
        self.taxi_grounds = _taxi_grounds_ft(fixes, taxiing, self.nearest)
        self.result = FlightLandings()
        # The recording starts on the ground when it starts slow or close to
        # the ground of a field. Either can be wrong at the first fixes of a
        # receiver: they often share a time, and their scatter reads as
        # speed, and the altitude may not have settled yet.
        first = self.nearest[0]
        first_ground = self.ground_ft(first[0]) if first is not None else None
        first_speed = next((speed for speed in self.speeds if speed is not None), 0.0)
        self.on_ground = first_speed < TAKEOFF_KNOTS or (
            first_ground is not None
            and abs(fixes[0].alt_ft - first_ground) <= CONTACT_FT
        )
        # Starting in the air, the logger missed the takeoff: a touchdown
        # counts
        self.armed = not self.on_ground
        # Whether the aircraft is one that takes off at TAKEOFF_KNOTS: it was
        # as fast in a roll, or in the air where the recording started
        self.fast = not self.on_ground
        # The altitude the aircraft stood at, which the climb that arms the
        # next touchdown is measured from
        self.base_ft = fixes[0].alt_ft
        # The field it last stood at, None where the database has none
        self.stood_at: Field | None = None
        # The first fix of a touchdown that has not stopped or climbed away
        self.contact: int | None = None
        # The altitudes of the lowest points of the rolls so far, by field
        self.roll_lows: dict[str, list[float]] = {}
        self.contact_at: Field | None = None
        self.approach: _Approach | None = None
        # After a go-around, until the aircraft is above APPROACH_FT or away
        # from the field again: the climb away passes through the approach
        # band, and read as a new approach there it would climb away twice
        self.climbing_away = False

    def ground_ft(self, at: Field) -> float | None:
        """The ground of a field: its elevation plus the logger's offset."""
        if at.elevation_ft is not None:
            return at.elevation_ft + self.offset
        return self.taxi_grounds.get(at.ident)

    def touch_down(self, index: int, at: Field, stopped: bool = False) -> None:
        """Record a touchdown at ``at`` from the fix at ``index``.

        ``stopped`` for a full-stop landing, which makes ``at`` the arrival.
        """
        self.result.touchdowns.append(
            (at.ident, _runway(self.fixes, self.times, index, at))
        )
        if stopped:
            self.result.arrival = at.ident

    def _landed_at(self, index: int, nearest: Field) -> Field:
        """The field of a touchdown at the fix at ``index``.

        The nearest one, unless the track fits another alone (see the
        module): the one whose runway is closest then. The track says less
        than the place: on a runway of the nearest field, only a runway of
        the other one at the same place outweighs it.
        """
        track = _approach_track(self.fixes, self.times, index)
        if track is None or not nearest.runways or _fitting_ends(track, nearest):
            return nearest
        fix = self.fixes[index]
        on_nearest = _on_runway_metres(fix, nearest.runways) is not None
        found: list[tuple[float, Field]] = []
        for other, km in self.fields.within(fix.lat, fix.lon):
            ground = self.ground_ft(other)
            ends = _fitting_ends(track, other)
            if ground is None or abs(fix.alt_ft - ground) > CONTACT_FT or not ends:
                continue
            beside = _on_runway_metres(fix, ends)
            if beside is not None:
                found.append((beside / 1000, other))
            elif (
                not on_nearest
                and all(end.line is None for end in ends)
                and km <= OTHER_FIELD_MAX_KM
            ):
                found.append((km, other))
        return min(found, key=lambda entry: entry[0])[1] if found else nearest

    def step(self, index: int, fix: _Fix) -> None:
        """Read one fix."""
        speed = self.speeds[index]
        near = self.nearest[index]
        at = near[0] if near is not None else None
        ground = self.ground_ft(at) if at is not None else None
        if speed is None:
            return
        # A logger that lost its fix: no approach or touchdown is read from it
        if index and abs(fix.alt_ft - self.fixes[index - 1].alt_ft) > (
            MAX_VERTICAL_FT_PER_SECOND * max(1.0, fix.t - self.fixes[index - 1].t)
        ):
            self.approach = None
            return
        if self.on_ground:
            self._rolling(index, fix, speed, at, ground)
        elif self.contact is not None and self.contact_at is not None:
            self._after_contact(index, fix, speed, self.contact, self.contact_at)
        elif not self.armed:
            self.armed = fix.alt_ft - self.base_ft >= ARMED_CLIMB_FT
        elif at is None or ground is None:
            self.approach = None
            self.climbing_away = False
        else:
            self._near_field(index, speed, at, fix.alt_ft - ground)

    def _rolling(
        self,
        index: int,
        fix: _Fix,
        speed: float,
        at: Field | None,
        ground: float | None,
    ) -> None:
        """On the ground: a takeoff once it is fast and climbs after or, with
        ``slow_takeoffs``, once it is well above the ground at any speed."""
        if ground is not None and abs(fix.alt_ft - ground) <= CONTACT_FT:
            self.stood_at = at
        later = bisect_left(self.times, fix.t + TAKEOFF_CHECK_SECONDS)
        if later >= len(self.fixes):
            return
        if speed >= TAKEOFF_KNOTS:
            reference = ground if ground is not None else fix.alt_ft
            if self.fixes[later].alt_ft - reference >= TAKEOFF_CLIMB_FT:
                # Only at the height of the ground is it a roll: above it, a
                # slow aircraft that had left before got this fast with the
                # wind, or its pilot drives home on a road above the field
                stood_ft = ground if ground is not None else self.base_ft
                self.fast = self.fast or fix.alt_ft - stood_ft <= CONTACT_FT
                self._take_off(reference, at)
            return
        if not self.slow_takeoffs:
            return
        # Not above this fix where the field is unknown, as for a roll: no
        # climb would show against it
        reference = ground if ground is not None else self.base_ft
        if (
            all(
                self.fixes[i].alt_ft - reference > SLOW_TAKEOFF_FT
                for i in range(index, later + 1)
            )
            and fix.alt_ft - self._lowest_before(index) > SLOW_TAKEOFF_FT
        ):
            # Up there the nearest field need not be the one it left
            self._take_off(reference, self.stood_at)

    def _lowest_before(self, index: int) -> float:
        """The lowest altitude of the ``SLOW_TAKEOFF_CLIMB_SECONDS`` up to a fix."""
        start = bisect_left(self.times, self.times[index] - SLOW_TAKEOFF_CLIMB_SECONDS)
        return min(fix.alt_ft for fix in self.fixes[start : index + 1])

    def _take_off(self, reference: float, at: Field | None) -> None:
        """Leave the ground at ``reference`` of the field ``at``."""
        self.on_ground = False
        self.armed = False
        self.base_ft = reference
        self.approach = None
        self.result.takeoffs += 1
        # The field of the first takeoff alone, which stays None where the
        # database has none: a later one is no departure. And a takeoff
        # after a full stop leaves for a field the landings may never see.
        if self.result.takeoffs == 1 and at is not None:
            self.result.departure = at.ident
        self.result.arrival = None

    def _after_contact(
        self, index: int, fix: _Fix, speed: float, contact: int, contact_at: Field
    ) -> None:
        """After a touchdown: a full stop, or a climb that is a touch-and-go.

        Or a go-around, when the climb began without a roll on the runway.
        """
        contact_ground = self.ground_ft(contact_at)
        if (
            speed < LANDING_STOP_KNOTS
            and contact_ground is not None
            and abs(fix.alt_ft - contact_ground) <= CONTACT_FT
        ):
            self.result.landings += 1
            self.touch_down(contact, contact_at, stopped=True)
            self._rolled_at(contact_at, self._lowest(contact, index + 1))
            self.on_ground = True
            self.base_ft, self.stood_at = contact_ground, contact_at
            self.contact = self.contact_at = None
        elif fix.alt_ft - self.fixes[contact].alt_ft >= CLIMB_AWAY_FT:
            self.contact = self.contact_at = None
            lowest = self._lowest(contact, index)
            rolled = self._rolled(contact, index, lowest, contact_at)
            if rolled is False:
                self._go_around(contact_at, lowest)
            else:
                self.result.touch_and_goes += 1
                self.touch_down(contact, contact_at)
                if rolled:
                    self._rolled_at(contact_at, lowest)
                self.base_ft = self.fixes[contact].alt_ft
                self.armed = False

    def _lowest(self, start: int, end: int) -> int:
        """The fix with the lowest altitude from ``start`` to before ``end``."""
        return min(range(start, end), key=lambda i: self.fixes[i].alt_ft)

    def _rolled_at(self, at: Field, lowest: int) -> None:
        """Keep the lowest point of a roll at ``at``.

        Unless the logger read it far off the field's ground: a lost
        altitude would put every later pass hundreds of feet above it.
        """
        low_ft = self.fixes[lowest].alt_ft
        ground = self.ground_ft(at)
        if ground is not None and abs(low_ft - ground) <= CONTACT_FT:
            self.roll_lows.setdefault(at.ident, []).append(low_ft)

    def _rolled(self, contact: int, end: int, lowest: int, at: Field) -> bool | None:
        """Whether the fixes from ``contact`` to ``end`` rolled on the runway.

        None where two fixes in or beside the stretch near the lowest point
        are as far apart as a roll lasts: it could lie between them.
        """
        fixes = self.fixes
        floor = fixes[lowest].alt_ft + ROLL_FT
        low = [i for i in range(contact, end) if fixes[i].alt_ft <= floor]
        around = range(max(low[0], 1), min(low[-1] + 2, len(fixes)))
        if any(fixes[i].t - fixes[i - 1].t >= ROLL_SECONDS for i in around):
            return None
        earlier = self.roll_lows.get(at.ident)
        if earlier and fixes[lowest].alt_ft - median(earlier) > ROLL_SPREAD_FT:
            return False
        return fixes[low[-1]].t - fixes[low[0]].t >= ROLL_SECONDS

    def _go_around(self, at: Field, lowest: int) -> None:
        """Count a climb away from ``lowest`` at ``at`` as a go-around.

        Low over a field is no approach unless it lines up with one of its
        runways, where the list has them.
        """
        if not at.runways or _runway(self.fixes, self.times, lowest, at):
            self.result.go_arounds += 1
        self.approach = None
        self.climbing_away = True

    def _near_field(self, index: int, speed: float, at: Field, height: float) -> None:
        """At a field, ``height`` above its ground: a touchdown or an approach."""
        if height < -CONTACT_FT:
            # Under the ground: the logger lost its altitude
            self.approach = None
            return
        if height <= CONTACT_FT:
            if speed < LANDING_STOP_KNOTS:
                # Down and stopped between two fixes
                at = self._landed_at(index, at)
                self.result.landings += 1
                self.touch_down(index, at, stopped=True)
                self._rolled_at(at, index)
                self.on_ground = True
                self.base_ft = self.fixes[index].alt_ft - height
                self.stood_at = at
            elif speed >= CONTACT_KNOTS:
                self.contact, self.contact_at = index, self._landed_at(index, at)
            self.approach = None
            return
        self._approach(index, at, height)

    def _approach(self, index: int, at: Field, height: float) -> None:
        """Above a field: the lowest point of an approach, or its go-around."""
        if height >= APPROACH_FT:
            self.climbing_away = False
        elif not self.climbing_away:
            if self.approach is None or self.approach.at is not at:
                self.approach = _Approach(at, height, index)
            elif height < self.approach.lowest_ft:
                self.approach.lowest_ft, self.approach.lowest = height, index
        approach = self.approach
        if approach is not None and height - approach.lowest_ft >= CLIMB_AWAY_FT:
            self._go_around(approach.at, approach.lowest)

    def finish(self) -> FlightLandings:
        """What the flight did, with a touchdown the recording ended on."""
        if self.contact is not None and self.contact_at is not None:
            # The recording ended on the runway, before the aircraft slowed
            self.result.landings += 1
            self.touch_down(self.contact, self.contact_at, stopped=True)
        return self.result


def detect_path_landings(path: FlightPath, fields: FieldIndex) -> FlightLandings | None:
    """What one flight did at the fields it came to (see the module).

    None for a flight without enough timed fixes to tell.

    Read once more for the slow takeoffs when no takeoff roll shows an
    aircraft that gets fast on the ground. A second time and not on the way:
    the drive up to the field, which looks like one, comes before the roll.
    """
    fixes = _timed_fixes(path)
    if len(fixes) < MIN_TIMED_FIXES:
        return None
    detector = _walk(fixes, fields, slow_takeoffs=False)
    if not detector.fast:
        detector = _walk(fixes, fields, slow_takeoffs=True)
    return detector.finish()


def _walk(fixes: list[_Fix], fields: FieldIndex, *, slow_takeoffs: bool) -> _Detector:
    detector = _Detector(fixes, fields, slow_takeoffs=slow_takeoffs)
    for index, fix in enumerate(fixes):
        detector.step(index, fix)
    return detector


# The fields of the databases this process loaded, with those databases: at
# most one entry
_fields: list[tuple[object, object, FieldIndex]] = []


def _fields_of_this_process() -> FieldIndex:
    """The fields of the databases this process loaded, built once for them.

    Built again when the databases changed, as after
    ``AirportDatabases.reset`` and a refresh.
    """
    airports = load_airport_database()
    runways = load_runway_database()
    if not _fields or _fields[0][0] is not airports or _fields[0][1] is not runways:
        _fields[:] = [(airports, runways, field_index(airports, runways))]
    return _fields[0][2]


def path_landings(paths: Sequence[FlightPath]) -> list[FlightLandings | None]:
    """The landings of every path, in their order, None for a path without.

    What a parse keeps with its paths in the parse cache, whose key covers
    the airport and runway databases the fields come from. Without an
    airport database every path gets None.
    """
    fields = _fields_of_this_process()
    if not len(fields):
        return [None] * len(paths)
    return [detect_path_landings(path, fields) for path in paths]


def name_airports(metadata: PathMetadata, landings: FlightLandings | None) -> None:
    """Give a path whose name tells no airport those its landings found.

    A name such as "Flight" or "Flight with Anna" is no route and holds no
    code, so neither the map nor the statistics had an airport for the
    flight, though it took off and landed at fields the database knows. Its
    departure becomes the field of its first takeoff and its arrival that
    of its last full-stop landing (see ``FlightLandings``), as the parser
    names a route's airports (``start_airport`` and ``end_airport``). So does
    a name with the codes of both and more around them ("Lesson 5 - EDAQ to
    EDAC"), which is no route the parser reads: as a whole it was published
    as one airport. And so does a route whose codes are all fields it was
    at, as "KTRM - L08" is, where the arrival has no code of ICAO. The name
    itself stays, and one with any other code keeps its own airports.
    """
    if landings is None or (landings.departure is None and landings.arrival is None):
        return
    if metadata.get("start_airport") is not None or metadata.get("end_airport"):
        return
    name = strip_dates(metadata.get("airport_name"))
    codes = known_icao_codes(name)
    ends = {code for code in (landings.departure, landings.arrival) if code}
    if codes and not (
        landings.departure
        and (
            (len(codes) > 1 and ends <= set(codes))
            or (set(codes) <= ends and _ROUTE_SEPARATOR.search(name or ""))
        )
    ):
        return
    if landings.departure is not None:
        metadata["start_airport"] = (
            database_airport_name(landings.departure) or landings.departure
        )
    if landings.arrival is not None:
        metadata["end_airport"] = (
            database_airport_name(landings.arrival) or landings.arrival
        )


def log_landings(found: Mapping[int, FlightLandings]) -> None:
    """Say how many landings the flights hold."""
    logger.info(
        "  Found %d landing(s) and %d touch-and-go(es) in %d flight(s)",
        sum(landings.landings for landings in found.values()),
        sum(landings.touch_and_goes for landings in found.values()),
        len(found),
    )
