"""Google Earth Track (gx:Track) processing.

Every gx:Track element becomes one flight path, and so do all tracks of one
gx:MultiTrack together. The <when> and <gx:coord> children of a track are
paired by position in document order; metadata is taken from the enclosing
Placemark.
"""

from bisect import bisect_right
from itertools import pairwise
from pathlib import Path
from typing import TYPE_CHECKING, NamedTuple

from .constants import MAX_KM_PER_SECOND, MAX_TIMESTAMP_DISTANCE_SECONDS
from .geometry import haversine_distance
from .helpers import (
    parse_timestamp_epoch,
    stale_midnight_end,
    stale_midnight_stamps,
    utc_offset_seconds,
)
from .logger import logger
from .parser_common import (
    NON_MSL_ALTITUDE_MODES,
    altitude_mode,
    build_path_metadata_dict,
    empty_placemark_metadata,
    extract_placemark_metadata,
    extract_year_from_timestamp,
    local_name,
    validate_and_normalize_coordinate,
    warn_of_lost_points,
)
from .parser_standard import JOIN_DISTANCE_KM, join_split_lines
from .spikes import distance_spikes, run_spikes
from .types import TrackPoint

if TYPE_CHECKING:
    from collections.abc import Sequence

    from lxml import etree

    from .aircraft import AircraftInfo
    from .parser_common import ContainerTimes
    from .types import FlightPath, FlightPathGroup, PathMetadata, PlacemarkMetadata


# How far two fixes may be apart on top of what MAX_KM_PER_SECOND covers
# between them before the jump counts as too fast: GPS jitter between two
# fixes with the same time, a second of clock rounding, never comes near
# it, and a jump that small neither stretches the map nor costs the
# duplicate check anything
_SPIKE_SLACK_KM = 1.0
# More than one fix in a row is a spike only this far from the flight (see
# spikes.run_spikes): a lagging clock puts a few kilometres of the real
# flight into a second or two, a zeroed coordinate or a stale fix is
# hundreds of kilometres off
_SPIKE_FAR_KM = 10.0

# A track on the ground (see _ground_tracks) is part of the flight before or
# after it when no more than this lies between them: later, the last altitude
# of the flight says nothing about the ground
_GROUND_GAP_SECONDS = 60.0
# An aircraft that stood for this long between two flights ended the first:
# after a touch-and-go, or while it waits to take off again, it goes on sooner
_GROUND_STOP_SECONDS = 5 * 60.0
# A track that gets further than this from its first point left the airfield,
# whatever its altitudes say
_AIRFIELD_KM = 10.0
# The tracks of a gx:MultiTrack are one flight whose recording paused. Further
# apart than this they are the days of a logger rather than a pause: the
# obfuscator tells flights apart by as much (obfuscate.FLIGHT_GAP)
_PAUSE_SECONDS = 12 * 60 * 60.0

type _TimedFix = tuple[float, float, float]


def _too_fast(first: _TimedFix, second: _TimedFix) -> bool:
    """Whether no aircraft gets from one (lat, lon, time) fix to the other."""
    distance = haversine_distance(first[0], first[1], second[0], second[1])
    return distance > MAX_KM_PER_SECOND * abs(second[2] - first[2]) + _SPIKE_SLACK_KM


def _position_spikes(fixes: Sequence[_TimedFix]) -> set[int]:
    """The indices of the (lat, lon, time) fixes that are position spikes.

    A fix follows another when the flight need not go faster than
    ``MAX_GROUNDSPEED_KNOTS`` to get from the one to the other; see
    ``spikes.run_spikes`` for which of those that cannot are spikes: a fix
    or a short run of them far off between two that agree (one coordinate
    zeroed, a sign flipped), and a few stale fixes at either end, more than
    one of them only ``_SPIKE_FAR_KM`` off. A real fast stretch, a stretch
    with a lagging clock, or a gap in the recording after which the track
    goes on elsewhere, stays.
    """
    return run_spikes(
        len(fixes),
        lambda a, b: not _too_fast(fixes[a], fixes[b]),
        lambda a, b: haversine_distance(*fixes[a][:2], *fixes[b][:2]) > _SPIKE_FAR_KM,
    )


def _spiking_points(
    points: Sequence[tuple[float, float, float | None, str]],
    timestamps: Sequence[float | None],
    keep: Sequence[bool],
    source: str,
) -> set[int]:
    """The indices of the ``points`` that are position spikes.

    See ``_position_spikes``, of the points whose timestamp is kept. A
    point without one (an unparsable <when>, a record zeroed whole, whose
    time of 1980 is dropped as well) is told by its distance from the rest
    alone (``spikes.distance_spikes``). ``source`` names the track in the
    log.
    """
    timed = [
        (index, ts)
        for index, (ts, kept) in enumerate(zip(timestamps, keep, strict=True))
        if kept and ts is not None
    ]
    fixes = [(points[index][0], points[index][1], ts) for index, ts in timed]
    spikes = {timed[index][0] for index in _position_spikes(fixes)}
    if len(timed) < len(points):
        timed_indices = {index for index, _ in timed}
        rest = [index for index in range(len(points)) if index not in spikes]
        far = distance_spikes([(points[index][0], points[index][1]) for index in rest])
        spikes.update(
            rest[position] for position in far if rest[position] not in timed_indices
        )
    if spikes:
        logger.debug("Dropped %d position spike(s) in %s", len(spikes), source)
    return spikes


def _find_placemark(track: etree._Element) -> etree._Element | None:
    """Find the Placemark element enclosing a gx:Track."""
    for ancestor in track.iterancestors():
        if local_name(ancestor.tag) == "Placemark":
            return ancestor
    return None


def _collect_track_children(
    track: etree._Element,
) -> tuple[list[str], list[str | None]]:
    """Collect <when> texts and <gx:coord> texts of a track in document order.

    One walk over the children: only the two tags come through it, and the
    local name of each ends in "when" or in "coord".
    """
    whens: list[str] = []
    coords: list[str | None] = []
    for child in track.iterchildren("{*}when", "{*}coord"):
        if child.tag.endswith("when"):
            whens.append((child.text or "").strip())
        else:
            coords.append(child.text)
    return whens, coords


def consistent_timestamps(
    timestamps: Sequence[float | None], utc_offset: float = 0
) -> list[bool]:
    """Which of a track's timestamps to keep (True) and which to drop.

    ``utc_offset`` is that of the timestamps as written, in seconds. The
    obfuscator reads a track through this as well, so that both agree on
    where a flight starts and ends.

    Loggers write the odd wrong <when>: a clock at its default date until
    the GPS fix, a single stamp years ahead, a GPS week rollover. Three rules
    keep one such stamp from spoiling the rest of the track:

    - A stamp more than ``MAX_TIMESTAMP_DISTANCE_SECONDS`` from the median of
      the track is wrong. The median belongs to the majority of the stamps,
      however wrong the first ones are.
    - Of the rest, the longest run of stamps that never goes backwards is
      kept (the longest non-decreasing subsequence). A stamp out of order
      with its neighbours is dropped, whichever direction it is off in,
      and the stamps around it are kept: rejecting everything before a
      later stamp, as a plain "not before the previous one" rule would,
      lost the whole track after a single stamp from the future.
    - Midnight at the start of that run with a long gap after it is that of
      a clock not set yet (``helpers.stale_midnight_stamps``). Kept as the
      start, it made every time of the flight its time of day. The same goes
      for one at the end (``helpers.stale_midnight_end``).

    Time therefore never runs backwards along the kept stamps.
    """
    keep = timestamps_in_order(timestamps)
    run = [
        (index, ts)
        for index, (ts, kept) in enumerate(zip(timestamps, keep, strict=True))
        if kept and ts is not None
    ]
    stamps = [ts for _, ts in run]
    start = stale_midnight_stamps(stamps, utc_offset)
    end = len(run) - stale_midnight_end(stamps[start:], utc_offset)
    for index, _ in run[:start] + run[end:]:
        keep[index] = False
    return keep


def timestamps_in_order(timestamps: Sequence[float | None]) -> list[bool]:
    """The first two rules of ``consistent_timestamps``."""
    keep = [ts is not None for ts in timestamps]
    present = [ts for ts in timestamps if ts is not None]
    if not present:
        return keep
    # The usual track is in order and within the limit: nothing to drop
    in_order = all(a <= b for a, b in pairwise(present))
    if in_order:
        median = present[len(present) // 2]
        if max(median - present[0], present[-1] - median) <= (
            MAX_TIMESTAMP_DISTANCE_SECONDS
        ):
            return keep
    else:
        median = sorted(present)[len(present) // 2]
    for index, ts in enumerate(timestamps):
        if ts is not None and abs(ts - median) > MAX_TIMESTAMP_DISTANCE_SECONDS:
            keep[index] = False

    # Longest non-decreasing subsequence in O(n log n): tails[k] is the
    # smallest last stamp of a run of length k + 1, and predecessor links
    # the stamps of the best run back to its start
    candidates = [
        (index, ts)
        for index, (ts, kept) in enumerate(zip(timestamps, keep, strict=True))
        if kept and ts is not None
    ]
    tails: list[float] = []
    tail_index: list[int] = []
    predecessor: dict[int, int | None] = {}
    for index, ts in candidates:
        length = bisect_right(tails, ts)
        predecessor[index] = tail_index[length - 1] if length else None
        if length == len(tails):
            tails.append(ts)
            tail_index.append(index)
        else:
            tails[length] = ts
            tail_index[length] = index

    in_run: set[int] = set()
    current = tail_index[-1] if tail_index else None
    while current is not None:
        in_run.add(current)
        current = predecessor[current]
    for index, _ in candidates:
        if index not in in_run:
            keep[index] = False
    return keep


def _warn_of_days(filename: str, spans: Sequence[tuple[str, str]]) -> None:
    """Say that the tracks of one path are too far apart for one flight.

    ``spans`` are the first and the last <when> of each.
    """
    for (_, paused), (goes_on, _) in pairwise(spans):
        start, end = parse_timestamp_epoch(paused), parse_timestamp_epoch(goes_on)
        if start is not None and end is not None and end - start > _PAUSE_SECONDS:
            logger.warning(
                "%s: a gx:MultiTrack holds tracks more than 12 hours apart, "
                "which count as one flight; give each flight a gx:Track in a "
                "Placemark of its own",
                filename,
            )
            return


def parse_gx_tracks(
    tracks: Sequence[etree._Element], kml_file: str, coordinates: FlightPath
) -> tuple[FlightPath, list[str]]:
    """Parse gx:Track elements into one flight path, one track after another.

    Several tracks are the children of one gx:MultiTrack: one flight whose
    recording paused. Their points are joined into a single path, whose gap
    in time the exporter and the frontend handle like any other.

    Returns the path (points with altitude) and the <when> texts of the
    path's points that carry a timestamp, in path order: the first and last
    of them are the time span of the path. A <when> that is unparsable,
    inconsistent with the rest of the path (see ``consistent_timestamps``),
    or that belongs to a coordinate that was rejected or has no altitude, is
    not among them. Points are appended to ``coordinates`` as well.
    """
    filename = Path(kml_file).name
    source = f"{filename} (gx:Track)"

    # The valid coordinates with their <when> text and parsed timestamp
    points: list[tuple[float, float, float | None, str]] = []
    timestamps: list[float | None] = []
    ignored_mode: str | None = None
    lost = total = 0
    spans: list[tuple[str, str]] = []
    for track in tracks:
        whens, coord_texts = _collect_track_children(track)
        if whens:
            spans.append((whens[0], whens[-1]))
        # See NON_MSL_ALTITUDE_MODES: such a track has no usable altitudes
        mode = altitude_mode(track)
        msl_altitudes = mode not in NON_MSL_ALTITUDE_MODES
        if not msl_altitudes:
            ignored_mode = mode

        if whens and len(whens) != len(coord_texts):
            logger.warning(
                "%s: gx:Track has %d <when> but %d <gx:coord> elements; "
                "pairing them by position",
                filename,
                len(whens),
                len(coord_texts),
            )

        for idx, coord_text in enumerate(coord_texts):
            # An empty one is a gap in the recording, as KML has it
            if not coord_text or not coord_text.strip():
                continue
            total += 1
            parsed = _parse_gx_coord(coord_text)
            if parsed is None:
                lost += 1
                continue
            lat, lon, alt = parsed
            validated = validate_and_normalize_coordinate(
                lat, lon, alt if msl_altitudes else None, source
            )
            if validated is None:
                lost += 1
                continue
            if msl_altitudes and validated[2] is None:
                lost += 1

            when = whens[idx] if idx < len(whens) else ""
            ts = None
            if when:
                ts = parse_timestamp_epoch(when)
                if ts is None:
                    logger.debug("Unparsable <when> in %s: %s", source, when)
            points.append((*validated, when))
            timestamps.append(ts)

    _warn_of_days(filename, spans)
    if ignored_mode is not None:
        # Once for all tracks of a gx:MultiTrack, which share the mode
        logger.warning(
            "%s: gx:Track with altitudeMode %s ignored: its altitudes are not "
            "above sea level",
            filename,
            ignored_mode,
        )

    path, path_whens = timed_path(points, timestamps, source, coordinates)
    if len(path) > 1:
        warn_of_lost_points(filename, lost, total)
    return path, path_whens


def timed_path(
    points: Sequence[tuple[float, float, float | None, str]],
    timestamps: Sequence[float | None],
    source: str,
    coordinates: FlightPath,
) -> tuple[FlightPath, list[str]]:
    """The path of points with the time each was written with.

    ``points`` hold the <when> text of each, and ``timestamps`` what it
    reads as. Leaves out the times that do not fit the others and the
    position spikes; see ``parse_gx_tracks`` for what comes back and what
    goes to ``coordinates``. ``source`` names the track in the log.
    """
    first_when = next(
        (
            point[3]
            for point, ts in zip(points, timestamps, strict=True)
            if ts is not None
        ),
        None,
    )
    keep = consistent_timestamps(timestamps, utc_offset_seconds(first_when))
    dropped = sum(
        1
        for ts, kept in zip(timestamps, keep, strict=True)
        if ts is not None and not kept
    )
    if dropped:
        logger.debug("Dropped %d inconsistent <when> in %s", dropped, source)

    # The fixes far off the flight go entirely: from the path, and from the
    # points of the heat
    spikes = _spiking_points(points, timestamps, keep, source)

    path: FlightPath = []
    path_whens: list[str] = []
    for index, ((lat, lon, alt, when), ts, kept) in enumerate(
        zip(points, timestamps, keep, strict=True)
    ):
        if index in spikes:
            continue
        point = TrackPoint(lat, lon, alt, ts if kept else None)
        coordinates.append(point)
        if alt is not None:
            path.append(point)
            if point.ts is not None:
                path_whens.append(when)

    return path, path_whens


def _parse_gx_coord(coord_text: str | None) -> tuple[float, float, float | None] | None:
    """The latitude, longitude and altitude of a <gx:coord>, unvalidated."""
    if not coord_text:
        return None
    parts = coord_text.split()
    if len(parts) < 2:
        return None
    try:
        lon = float(parts[0])
        lat = float(parts[1])
        alt = float(parts[2]) if len(parts) >= 3 else None
    except ValueError:
        logger.debug("Failed to parse gx:coord: %s", coord_text)
        return None
    return lat, lon, alt


def _flights(tracks: list[etree._Element]) -> list[list[etree._Element]]:
    """The tracks grouped into flights, in document order.

    A gx:Track on its own is a flight, and so are all tracks of one
    gx:MultiTrack together.
    """
    flights: dict[int, tuple[etree._Element, list[etree._Element]]] = {}
    for track in tracks:
        parent = track.getparent()
        # The owner is kept in the dictionary, so its id stays its own
        owner = (
            parent
            if parent is not None and local_name(parent.tag) == "MultiTrack"
            else track
        )
        flights.setdefault(id(owner), (owner, []))[1].append(track)
    return [members for _, members in flights.values()]


class _Section(NamedTuple):
    """The path of a gx:Track or a gx:MultiTrack, before its metadata is built."""

    path: FlightPath
    # The <when> texts of its timed points
    whens: list[str]
    placemark: PlacemarkMetadata
    # Its gx:Track elements
    tracks: list[etree._Element]
    # Whether it is a track on the ground (see _ground_tracks)
    ground: bool

    def part(self, part: slice) -> _Section:
        return self._replace(path=self.path[part], whens=self.whens[part])

    def at_altitude(self, alt: float | None) -> _Section:
        return self._replace(path=[point._replace(alt=alt) for point in self.path])

    def joined(self, after: _Section) -> _Section:
        return self._replace(
            path=self.path + after.path,
            whens=self.whens + after.whens,
            tracks=self.tracks + after.tracks,
        )


def _folder(track: etree._Element) -> etree._Element | None:
    placemark = _find_placemark(track)
    return placemark.getparent() if placemark is not None else None


def _ground_tracks(tracks: Sequence[etree._Element]) -> set[int]:
    """The ids of the tracks that may be stretches of a flight on the ground.

    tar1090, the map of ADS-B Exchange and of many private receivers, writes
    a new gx:Track whenever the aircraft takes off or lands. Those on the
    ground hold 0 for every altitude and leave the altitudeMode out, so that
    a viewer clamps them to the ground; those in the air next to them say
    absolute. A track without a mode is read as absolute otherwise (see
    ``parser_common.NON_MSL_ALTITUDE_MODES``), also one along the sea. So is
    the flight of another app (see ``_with_flights_without_altitudes``).
    """
    airborne = {
        folder
        for track in tracks
        if altitude_mode(track) == "absolute" and (folder := _folder(track)) is not None
    }
    if not airborne:
        return set()
    return {
        id(track)
        for track in tracks
        if altitude_mode(track) is None and _folder(track) in airborne
    }


def _adjoins(before: _Section, after: _Section) -> bool:
    """Whether a track goes on where and when the one before it ended."""
    end, start = before.path[-1], after.path[0]
    return (
        before.placemark["airport_name"] == after.placemark["airport_name"]
        and end.ts is not None
        and start.ts is not None
        and 0 <= start.ts - end.ts <= _GROUND_GAP_SECONDS
        and not _too_fast((end.lat, end.lon, end.ts), (start.lat, start.lon, start.ts))
    )


def _longest_stop(path: FlightPath) -> tuple[int, int] | None:
    """The first and last index of the longest stop, None for one too short.

    A gap in the recording counts as one wherever the aircraft was when it
    went on: a receiver no longer hears an aircraft that is switched off.
    """
    best = (0, 0)
    longest = 0.0
    start = 0
    for index in range(1, len(path)):
        point = path[index]
        first = path[start]
        if (
            haversine_distance(first.lat, first.lon, point.lat, point.lon)
            > JOIN_DISTANCE_KM
        ):
            start = index
        for begin in (start, index - 1):
            duration = (point.ts or 0.0) - (path[begin].ts or 0.0)
            if duration > longest:
                best, longest = (begin, index), duration
    return best if longest >= _GROUND_STOP_SECONDS else None


def _on_ground_next_to_a_flight(
    sections: Sequence[_Section], index: int
) -> tuple[bool, bool]:
    """Whether a track on the ground goes on from the flight before it, and
    whether the flight after it goes on from there."""
    section = sections[index]
    return (
        index > 0
        and not sections[index - 1].ground
        and _adjoins(sections[index - 1], section),
        index + 1 < len(sections)
        and not sections[index + 1].ground
        and _adjoins(section, sections[index + 1]),
    )


def _leaves_the_airfield(path: FlightPath) -> bool:
    first = path[0]
    return any(
        haversine_distance(first.lat, first.lon, point.lat, point.lon) > _AIRFIELD_KM
        for point in path
    )


def _with_flights_without_altitudes(sections: Sequence[_Section]) -> list[_Section]:
    """The sections, those of ``_ground_tracks`` that flew no longer on the ground.

    A logger without an altitude writes 0 as well, and no mode: such a flight,
    in one folder with that of another app, looks like the ones of tar1090. By
    how far it went and not by its speed, as a landing roll is fast for most
    of a short track. One next to a flight is part of it either way.
    """
    return [
        section._replace(ground=False)
        if section.ground
        and not any(_on_ground_next_to_a_flight(sections, index))
        and _leaves_the_airfield(section.path)
        else section
        for index, section in enumerate(sections)
    ]


def _with_ground(sections: Sequence[_Section], filename: str) -> list[_Section]:
    """The flights, with the tracks on the ground that belong to them.

    Such a track goes to the flight before it, at whose last altitude it is
    then, or to the one after it. Between two flights it is the taxiing of
    both, parted where the aircraft stood the longest, unless it never stood
    for long: then it is a touch-and-go, and all three are one flight. One
    next to no flight is left out: nothing tells how high it is.
    """
    flights: list[_Section] = []
    # What the next track in the air goes on from: the taxiing before it, or
    # the flight before a touch-and-go
    begun: _Section | None = None
    left_out = 0
    for index, section in enumerate(sections):
        if not section.ground:
            flights.append(section if begun is None else begun.joined(section))
            begun = None
            continue
        before, after = _on_ground_next_to_a_flight(sections, index)
        arrival, departure = section, section
        stop = _longest_stop(section.path) if before and after else None
        if stop is not None:
            arrival = section.part(slice(stop[0] + 1))
            departure = section.part(slice(stop[1], None))
        if not before and not after:
            left_out += 1
        if before:
            flights[-1] = flights[-1].joined(
                arrival.at_altitude(flights[-1].path[-1].alt)
            )
        if after:
            begun = (
                flights.pop()
                if before and stop is None
                else departure.at_altitude(sections[index + 1].path[0].alt)
            )
    if left_out:
        logger.warning(
            "%s: %d gx:Track element(s) on the ground ignored: no flight next to "
            "them tells their altitude",
            filename,
            left_out,
        )
    return flights


def process_gx_track(
    tracks: list[etree._Element],
    namespaces: dict[str, str],
    kml_file: str,
    coordinates: FlightPath,
    path_groups: FlightPathGroup,
    path_metadata: list[PathMetadata],
    aircraft_info: AircraftInfo | None,
) -> set[int]:
    """Process all gx:Track elements of a KML document.

    Every gx:Track is one path, except that the tracks of a gx:MultiTrack
    make one path together (see ``parse_gx_tracks``), and so do the tracks
    of placemarks that are one flight split in pieces, as a logger writes a
    long one (see ``parser_standard.join_split_lines``). Tracks on the ground
    are part of the flight next to them (see ``_with_ground``). Returns the
    ids of the tracks that are part of a path: one that yields none (empty,
    with 2D coordinates, clamped to the ground) leaves its placemark's flight
    to a LineString next to it (see ``parser._build_coord_metadata_map``).
    """
    with_path: set[int] = set()
    if not tracks:
        return with_path

    filename = Path(kml_file).name
    # By the element and not its id, as in ContainerTimes
    metadata_cache: dict[etree._Element, PlacemarkMetadata] = {}
    container_times: ContainerTimes = {}
    first_path = len(path_groups)
    ground_tracks = _ground_tracks(tracks)
    sections: list[_Section] = []

    for flight in _flights(tracks):
        placemark = _find_placemark(flight[0])
        if placemark is None:
            placemark_meta = empty_placemark_metadata()
        else:
            if placemark not in metadata_cache:
                metadata_cache[placemark] = extract_placemark_metadata(
                    placemark, namespaces, container_times
                )
            placemark_meta = metadata_cache[placemark]

        path, whens = parse_gx_tracks(flight, kml_file, coordinates)
        # One point is no path, as for a LineString (see parser_standard);
        # it still counts for the heat
        if len(path) < 2:
            logger.debug("gx:Track without a usable path in %s", filename)
            continue
        ground = (
            id(flight[0]) in ground_tracks
            and len(whens) == len(path)
            and all(point.alt == 0 for point in path)
        )
        sections.append(_Section(path, whens, placemark_meta, flight, ground))

    sections = _with_flights_without_altitudes(sections)
    on_ground = any(section.ground for section in sections)
    for path, whens, placemark_meta, members, _ in (
        _with_ground(sections, filename) if on_ground else sections
    ):
        track_meta = placemark_meta.copy()
        if whens:
            # The track's own timestamps are authoritative for its time span:
            # those of the path's points, not of the raw <when> list, whose
            # first entry may be unparsable or belong to a rejected coordinate.
            # The year is the one of the start, like that of a LineString with
            # a TimeSpan: the obfuscator moves a flight to January 1st of the
            # year it started in, so a flight across New Year stays in its
            # year after the obfuscation.
            track_meta["timestamp"] = whens[0]
            track_meta["end_timestamp"] = whens[-1] if len(whens) > 1 else None
            track_meta["year"] = extract_year_from_timestamp(whens[0])

        if track_meta["timestamp"] is None and track_meta["airport_name"]:
            logger.debug(
                "No timestamp found for gx:Track with name: %s",
                track_meta["airport_name"],
            )

        path_groups.append(path)
        path_metadata.append(
            build_path_metadata_dict(kml_file, path[0], track_meta, aircraft_info)
        )
        with_path.update(id(track) for track in members)

    # A file with tracks on the ground is split where the aircraft took off
    # and landed, not in the middle of a flight
    if not on_ground:
        joined_paths, joined_metadata = join_split_lines(
            path_groups[first_path:], path_metadata[first_path:], timed=True
        )
        path_groups[first_path:] = joined_paths
        path_metadata[first_path:] = joined_metadata
    logger.debug("Parsed %d gx:Track element(s) in %s", len(tracks), filename)
    return with_path
