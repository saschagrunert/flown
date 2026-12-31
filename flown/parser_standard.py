"""Standard KML <coordinates> processing."""

import re
from datetime import UTC, datetime
from itertools import pairwise
from math import inf
from pathlib import Path
from typing import TYPE_CHECKING

from .constants import KM_TO_NAUTICAL_MILES, MAX_KM_PER_SECOND, SECONDS_PER_HOUR
from .geometry import (
    SPEED_HALF_WINDOW_SECONDS,
    SPEED_MAX_SECONDS,
    SPEED_MIN_SECONDS,
    haversine_distance,
)
from .helpers import parse_timestamp_epoch
from .landings import TAKEOFF_KNOTS
from .logger import logger
from .parser_common import (
    build_path_metadata_dict,
    empty_placemark_metadata,
    parse_coordinate_point,
    warn_of_lost_points,
)
from .spikes import distance_spikes
from .types import TrackPoint

if TYPE_CHECKING:
    from collections.abc import Collection, Iterable

    from lxml import etree

    from .aircraft import AircraftInfo
    from .types import FlightPath, FlightPathGroup, PathMetadata, PlacemarkMetadata

_SPACE_AFTER_COMMA = re.compile(r",\s+")
# A line of the same name that starts this close to where the one before it
# ended continues it: a logger that splits its track writes the point of the
# split twice
JOIN_DISTANCE_KM = 0.05
# ... unless its time begins this long after the end of the one before
JOIN_MAX_GAP_SECONDS = 30 * 60
# A line whose last point is this close above its lowest one (metres), after
# it was this much higher (metres), came down to land; so did one whose last
# GROUND_FIXES points stand within GROUND_SPREAD_KM of each other: at a
# standstill, or rolling slower than any aircraft flies. The standstill only
# ends a line that has flown: every one before the takeoff stands or taxis.
GROUND_MARGIN_M = 30.0
GROUND_CLIMB_M = 150.0
GROUND_FIXES = 3
GROUND_SPREAD_KM = 0.015
# A line has flown once its heights are this far apart (metres), or once it is
# longer than an aircraft taxis, for one whose altitudes are all the same.
# Not once it is that far from its start: circuits never are
FLOWN_HEIGHT_M = 50.0
TAXI_MAX_KM = 5.0
# The points of a line its length is measured over, about: over all of them,
# the jitter of a receiver parked for an hour adds up to kilometres, and at
# every join of a line written fix by fix it would take the square of its
# number of points
_LENGTH_SAMPLES = 50


def process_standard_coordinates(
    coord_elements: list[etree._Element],
    coord_to_metadata: dict[int, PlacemarkMetadata],
    kml_file: str,
    coordinates: FlightPath,
    path_groups: FlightPathGroup,
    path_metadata: list[PathMetadata],
    aircraft_info: AircraftInfo | None,
    unknown_altitude: Collection[int] = frozenset(),
) -> None:
    """Process standard KML <coordinates> elements.

    A flight path needs at least two points: a lone ``<Point>`` (a waypoint,
    a home field) is kept in ``coordinates`` but is no path, so it neither
    gets exported nor registers an airport. Consecutive lines that are one
    flight in pieces become one path (see ``join_split_lines``).

    ``unknown_altitude`` holds the ids of the elements whose altitudes are to
    be ignored (the caller has said why); they form no path either.
    """
    lines_without_altitude = 0
    lost_points = total_points = 0
    # Once per file: parse_coordinate_point runs once per coordinate
    filename = Path(kml_file).name
    first_path = len(path_groups)
    # The first piece's metadata survives joining. Keep XML references out
    # of the path metadata that goes to the cache and the workers.
    spans: dict[int, etree._Element] = {}

    for idx, coord_elem in enumerate(coord_elements):
        if coord_elem.text is None:
            logger.debug("Coordinate element %d has None text, skipping", idx)
            continue

        coord_text = coord_elem.text.strip()
        if not coord_text:
            logger.debug("Coordinate element %d has empty text, skipping", idx)
            continue

        metadata = coord_to_metadata.get(id(coord_elem), empty_placemark_metadata())

        # Tuples are separated by whitespace and their values by commas.
        # Google Earth also accepts a space after the comma ("8.5, 50.0, 300"),
        # which the split below would tear apart.
        if _SPACE_AFTER_COMMA.search(coord_text):
            coord_text = _SPACE_AFTER_COMMA.sub(",", coord_text)

        current_path: FlightPath = []
        element_coords = 0
        altitude_known = id(coord_elem) not in unknown_altitude

        point_texts = coord_text.split()
        parsed_points = [
            parsed
            for point_text in point_texts
            if (parsed := parse_coordinate_point(point_text, filename)) is not None
        ]
        # The points far off the line go entirely, from the path and from
        # the heat, as those of a gx:Track do (see spikes.distance_spikes)
        spikes = distance_spikes([(lat, lon) for lat, lon, _ in parsed_points])
        if spikes:
            logger.debug(
                "Dropped %d position spike(s) in %s (element %d)",
                len(spikes),
                filename,
                idx,
            )

        for index, (lat, lon, alt) in enumerate(parsed_points):
            if index in spikes:
                continue
            point = TrackPoint(lat, lon, alt if altitude_known else None, None)
            coordinates.append(point)

            # Only points with a known altitude form the flight path
            if point.alt is not None:
                current_path.append(point)

            element_coords += 1

        # Of a line for each pair of positions, a damaged one leaves no path
        damaged = (
            altitude_known
            and element_coords < 2 <= len(point_texts)
            and len(parsed_points) < len(point_texts)
        )
        if len(current_path) > 1 or damaged:
            total_points += len(point_texts)
            lost_points += len(point_texts) - len(spikes) - len(current_path)
        if len(current_path) > 1:
            path_groups.append(current_path)
            path_metadata.append(
                build_path_metadata_dict(
                    kml_file, current_path[0], metadata, aircraft_info
                )
            )
            if (span := metadata.get("time_span")) is not None:
                spans[id(path_metadata[-1])] = span
        elif element_coords > 1 and altitude_known:
            lines_without_altitude += 1

        if element_coords > 0:
            coord_type = (
                "Point" if element_coords == 1 else f"Path ({element_coords} points)"
            )
            logger.debug("Element %d: %s", idx, coord_type)

    joined_paths, joined_metadata = join_split_lines(
        path_groups[first_path:], path_metadata[first_path:]
    )
    path_groups[first_path:] = joined_paths
    path_metadata[first_path:] = joined_metadata
    _share_time_spans(joined_paths, joined_metadata, spans)

    warn_of_lost_points(filename, lost_points, total_points)
    if lines_without_altitude:
        # Only the file's point count would show it otherwise, and that is
        # not zero, so the missing flight would go unnoticed
        logger.warning(
            "%s: %d line(s) without usable altitudes were ignored",
            filename,
            lines_without_altitude,
        )


def _height_range(path: FlightPath) -> tuple[float, float]:
    altitudes = [point.alt for point in path if point.alt is not None]
    return min(altitudes, default=inf), max(altitudes, default=-inf)


def _comes_down(path: FlightPath, heights: tuple[float, float]) -> bool:
    lowest, highest = heights
    last = path[-1].alt
    return (
        last is not None
        and last - lowest <= GROUND_MARGIN_M
        and highest - last >= GROUND_CLIMB_M
    )


def _stands_still(path: FlightPath) -> bool:
    if len(path) < GROUND_FIXES:
        return False
    end = path[-1]
    return all(
        haversine_distance(end.lat, end.lon, point.lat, point.lon) <= GROUND_SPREAD_KM
        for point in path[-GROUND_FIXES:-1]
    )


def _longer_than_a_taxi(path: FlightPath) -> bool:
    sampled = path[:: max(1, len(path) // _LENGTH_SAMPLES)]
    return _path_distance_km(sampled) > TAXI_MAX_KM


def _ends_on_ground(path: FlightPath, heights: tuple[float, float]) -> bool:
    """Whether a line ends on the ground: the flight it holds has landed.

    A line has no speeds, so the ground is told by the altitudes and the
    spacing of its points: it came back down to the lowest point of a line
    that had climbed well above it, or it has flown and its last points
    stand still. A track split in flight ends at the height it was flying
    at, and moving; one split while parked or taxiing before the takeoff
    stands still as well, but holds no flight yet that could have landed.
    """
    return _comes_down(path, heights) or (
        _stands_still(path)
        and (heights[1] - heights[0] >= FLOWN_HEIGHT_M or _longer_than_a_taxi(path))
    )


def _starts_on_ground(path: FlightPath) -> bool:
    """Whether a line starts on the ground, as the next flight does.

    ``_ends_on_ground`` the other way round: it climbs well above where it
    starts, or its first points stand still, whether or not it flies later.
    """
    backwards = path[::-1]
    return _comes_down(backwards, _height_range(path)) or _stands_still(backwards)


def _flies_on(before: FlightPath, after: FlightPath) -> bool:
    """Whether the aircraft flew through the split between two timed tracks.

    It was faster than in a takeoff roll over the last seconds of the one,
    over the first of the other, and over all of it from the one to the
    other. That last one tells a recording that stopped on a fast final
    from the next flight, where that begins once the aircraft is fast again:
    in between it hardly got away from the field.
    """
    start, stop = _seconds_on(reversed(before)), _seconds_on(after)
    return _fast(start, before[-1]) and _fast(after[0], stop) and _fast(start, stop)


def _seconds_on(points: Iterable[TrackPoint]) -> TrackPoint:
    """The point a speed is measured to from the first: the first one as far
    from it in time as ``geometry.window_knots`` measures over, or the last."""
    remaining = iter(points)
    first = point = next(remaining)
    for point in remaining:
        if (
            first.ts is None
            or point.ts is None
            or abs(point.ts - first.ts) >= 2 * SPEED_HALF_WINDOW_SECONDS
        ):
            break
    return point


def _fast(start: TrackPoint, end: TrackPoint) -> bool:
    """Whether an aircraft was too fast for the ground from one point to another.

    False where that cannot be told, as in ``geometry.window_knots``.
    """
    if start.ts is None or end.ts is None:
        return False
    seconds = end.ts - start.ts
    if not SPEED_MIN_SECONDS <= seconds <= SPEED_MAX_SECONDS:
        return False
    km = haversine_distance(start.lat, start.lon, end.lat, end.lon)
    return km * KM_TO_NAUTICAL_MILES / seconds * SECONDS_PER_HOUR >= TAKEOFF_KNOTS


def _only_ends_a_flight(path: FlightPath) -> bool:
    """Whether a line never climbs: the rest of a landing, or a taxi.

    One that is longer than an aircraft taxis at one height is a flight
    whose altitudes say nothing, circuits around the field as well.
    """
    lowest, highest = inf, -inf
    for point in path:
        if point.alt is None:
            continue
        lowest = min(lowest, point.alt)
        highest = max(highest, point.alt)
        if point.alt - lowest >= FLOWN_HEIGHT_M:
            return False
    return highest - lowest >= FLOWN_HEIGHT_M or not _longer_than_a_taxi(path)


def _repeats_the_end(before: FlightPath, after: FlightPath) -> bool:
    end, start = before[-1], after[0]
    return (end.lat, end.lon, end.alt) == (start.lat, start.lon, start.alt)


def _continues(
    before: FlightPath,
    before_meta: PathMetadata,
    after: FlightPath,
    after_meta: PathMetadata,
    heights: tuple[float, float],
    timed: bool = False,
) -> bool:
    """Whether a line continues the one before it, as one flight.

    Both have the same name, the one before has not landed (see
    ``_ends_on_ground``), and the line starts where the one before ended:
    with the same time span, or a time that follows on from it, within
    ``JOIN_DISTANCE_KM``. Two flights of one name from the same parking spot
    are told apart by their times: the second begins well after the first
    ended. Without times to go by, or without a name that says both lines
    are one, only the point of the split written twice joins them: two
    untimed flights of an aircraft named after its registration may well
    start near where the one before ended.

    ``timed`` is for tracks whose points have their own times (see
    ``join_split_lines``): the one after must begin when the one before has
    ended, or later, so that the times of the flight go on in order. It may
    begin further away by what the aircraft can fly in the gap between them
    (at ``MAX_KM_PER_SECOND``): a logger that lost its fix for a minute
    and starts a new track. Not on the ground (see ``_starts_on_ground``):
    that is the next flight, after one whose recording stopped on final.
    The altitudes alone do not tell the ground here: a flight climbs from
    8,000 ft as well, and comes back down there. Where the speeds say that
    the aircraft flew on (see ``_flies_on``), neither of the two was on it.
    """
    name = before_meta.get("airport_name")
    if name != after_meta.get("airport_name"):
        return False
    flies_on = timed and _flies_on(before, after)
    if not flies_on and _ends_on_ground(before, heights):
        return False
    end, start = before[-1], after[0]
    distance_km = haversine_distance(end.lat, end.lon, start.lat, start.lon)
    if distance_km > JOIN_DISTANCE_KM and (
        not timed or (not flies_on and _starts_on_ground(after))
    ):
        return False
    repeated = _repeats_the_end(before, after)
    return _follows(before_meta, after_meta, distance_km, repeated, timed)


def _follows(
    before_meta: PathMetadata,
    after_meta: PathMetadata,
    distance_km: float,
    repeated: bool,
    timed: bool,
) -> bool:
    """Whether a line follows in time on one that ends ``distance_km`` away.

    See ``_continues``, whose rule this is; ``repeated`` says that the line
    starts at the very point where the other ended. Both have the same name.
    """
    name = before_meta.get("airport_name")
    span = (before_meta.get("timestamp"), before_meta.get("end_timestamp"))
    after_span = (after_meta.get("timestamp"), after_meta.get("end_timestamp"))
    if span[0] and span == after_span and not timed:
        return bool(name) or repeated
    before_end = parse_timestamp_epoch(span[1] or span[0])
    after_begin = parse_timestamp_epoch(after_span[0])
    begin = parse_timestamp_epoch(span[0])
    if before_end is None or after_begin is None or begin is None:
        return repeated and not timed
    gap = after_begin - before_end
    reach_km = JOIN_DISTANCE_KM + (gap * MAX_KM_PER_SECOND if timed else 0.0)
    return (
        (bool(name) or repeated)
        and (after_begin >= before_end if timed else begin <= after_begin)
        and gap <= JOIN_MAX_GAP_SECONDS
        and distance_km <= reach_km
    )


def _append_line(
    before: FlightPath,
    before_meta: PathMetadata,
    after: FlightPath,
    after_meta: PathMetadata,
) -> FlightPath:
    """Append a line to the one it continues, and return the points added."""
    shared = (before[-1].lat, before[-1].lon) == (after[0].lat, after[0].lon)
    added = after[1:] if shared else after
    before.extend(added)
    if (after_meta.get("timestamp"), after_meta.get("end_timestamp")) != (
        before_meta.get("timestamp"),
        before_meta.get("end_timestamp"),
    ):
        before_meta["end_timestamp"] = (
            after_meta.get("end_timestamp")
            or after_meta.get("timestamp")
            or before_meta.get("end_timestamp")
        )
    return added


def _join_landings(
    paths: FlightPathGroup, metadata: list[PathMetadata], timed: bool
) -> tuple[FlightPathGroup, list[PathMetadata]]:
    """Give the flights the end of their landing back.

    A flight ends for ``_ends_on_ground`` as soon as it is down to
    ``GROUND_MARGIN_M`` above its lowest point. Where a track is written fix
    by fix, that is on final, and the pieces after it, down to the parking
    position, were a flight of their own. A line that only ends a flight
    (see ``_only_ends_a_flight``) goes to the one before it, at whose very
    last point it starts, by the rule of the names and times in
    ``_continues``. The next flight climbs, and stays one.
    """
    kept_paths: FlightPathGroup = []
    kept_metadata: list[PathMetadata] = []
    for path, meta in zip(paths, metadata, strict=True):
        if (
            kept_paths
            and kept_metadata[-1].get("airport_name") == meta.get("airport_name")
            and _repeats_the_end(kept_paths[-1], path)
            and _follows(kept_metadata[-1], meta, 0.0, True, timed)
            and _only_ends_a_flight(path)
        ):
            _append_line(kept_paths[-1], kept_metadata[-1], path, meta)
            continue
        kept_paths.append(path)
        kept_metadata.append(meta)
    return kept_paths, kept_metadata


def join_split_lines(
    paths: FlightPathGroup, metadata: list[PathMetadata], *, timed: bool = False
) -> tuple[FlightPathGroup, list[PathMetadata]]:
    """Join the lines that are one flight split in pieces, in document order.

    Some loggers and exporters write a long track as several LineStrings,
    one after the other, each starting where the one before ended. Taken
    for flights of their own, every piece had a departure (and for a route
    name an arrival) at a point of the flight where nobody landed. A line
    that continues the one before (see ``_continues``) is appended to it,
    without the point they share; the flight ends when the last piece does
    (see ``_join_landings`` for the pieces after it came down).
    The tracks of gx:Track placemarks are split the same way, and joined
    with ``timed`` (see ``_continues``).
    """
    if len(paths) < 2:
        return paths, metadata
    joined_paths: FlightPathGroup = []
    joined_metadata: list[PathMetadata] = []
    # Only scan each new piece. A split after every fix used to rescan
    # the whole flight at every join to tell whether it had landed.
    heights = (inf, -inf)
    for path, meta in zip(paths, metadata, strict=True):
        if joined_paths and _continues(
            joined_paths[-1], joined_metadata[-1], path, meta, heights, timed
        ):
            added = _append_line(joined_paths[-1], joined_metadata[-1], path, meta)
            low, high = _height_range(added)
            heights = min(heights[0], low), max(heights[1], high)
            continue
        heights = _height_range(path)
        joined_paths.append(list(path))
        joined_metadata.append(meta)
    joined_paths, joined_metadata = _join_landings(joined_paths, joined_metadata, timed)
    if len(joined_paths) < len(paths):
        logger.debug(
            "Joined %d line(s) that continue the one before",
            len(paths) - len(joined_paths),
        )
    return joined_paths, joined_metadata


def _path_distance_km(path: FlightPath) -> float:
    return sum(
        haversine_distance(p1.lat, p1.lon, p2.lat, p2.lon) for p1, p2 in pairwise(path)
    )


def _share_time_spans(
    paths: FlightPathGroup,
    metadata: list[PathMetadata],
    spans: dict[int, etree._Element],
) -> None:
    """Split a time span that several lines have between them.

    A TimeSpan of a MultiGeometry, or one the lines inherit from their Folder
    or Document, is the time of all of them together, not of each one: taken
    for each line, it made every one of them as slow as all of them. The
    lines share it by distance (``span_share``, see
    ``export_pipeline.path_duration``). Some writers repeat the same span on
    each piece. Only group repeated spans by time when they start outside
    January 1st UTC, where the obfuscator can give separate flights
    identical timestamps.
    """
    sharing: dict[etree._Element | tuple[float, float], list[int]] = {}
    for index, meta in enumerate(metadata):
        span = spans.get(id(meta))
        if span is None:
            continue
        begin = parse_timestamp_epoch(meta.get("timestamp"))
        end = parse_timestamp_epoch(meta.get("end_timestamp"))
        key: etree._Element | tuple[float, float] = span
        if begin is not None and end is not None:
            date = datetime.fromtimestamp(begin, UTC)
            if (date.month, date.day) != (1, 1):
                key = (begin, end)
        sharing.setdefault(key, []).append(index)
    for indices in sharing.values():
        if len(indices) < 2:
            continue
        distances = [_path_distance_km(paths[index]) for index in indices]
        total = sum(distances)
        for index, distance in zip(indices, distances, strict=True):
            metadata[index]["span_share"] = (
                distance / total if total > 0 else 1 / len(indices)
            )
