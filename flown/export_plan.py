"""What a build publishes of the parsed flights, settled before it is written.

Which paths are exported, what ``--trim-ends`` leaves of them, the extent of
the map and the airports: ``plan_export`` is shared by the build of the site,
that of the data in the page and, in parts, ``--list``.
"""

from dataclasses import dataclass, replace
from itertools import pairwise
from typing import TYPE_CHECKING

from .airports import deduplicate_airports
from .date_tokens import find_possible_date_tokens
from .duplicates import drop_overlapping_paths
from .exceptions import InvalidInputError
from .export_writers import (
    exported_airport_names,
    exported_country_codes,
    free_text_airport_names,
)
from .geometry import CoordinateExtent, haversine_distance, trim_span
from .logger import logger
from .parse_inputs import Flight, some_names
from .parser_common import start_point
from .path_content import (
    drop_duplicate_paths,
    exported_contents,
    is_exportable_path,
)
from .path_segments import without_altitude_spikes
from .site_assets import available_country_flags

if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence

    from .airports import AirportData
    from .types import FlightPath, PathMetadata

__all__ = [
    "ExportPlan",
    "ExportSelection",
    "plan_export",
    "published_airports",
    "select_exported_paths",
    "trim_paths",
    "trimmed_away_files",
]

# Why a file with a flight holds none once --trim-ends took out its ends
TRIMMED_AWAY_REASON = (
    "no track is left once --trim-ends takes out its ends (taxiing alone?)"
)


@dataclass
class ExportSelection:
    """The paths the export publishes (see ``select_exported_paths``)."""

    #: The paths of every year (see ``_group_paths_by_year``), without the
    #: ones dropped as the same flight as another
    paths_by_year: dict[int, list[int]]
    #: The content of every exportable path (see ``exported_contents``),
    #: the dropped ones included
    contents: dict[int, bytes]

    def exported(self) -> list[int]:
        """The indices of the paths that are exported, in input order."""
        return sorted(
            index
            for indices in self.paths_by_year.values()
            for index in indices
            if index in self.contents
        )


def select_exported_paths(
    flights: Sequence[Flight], exportable: Sequence[bool]
) -> ExportSelection:
    """The paths the export publishes, by year.

    Every exportable path with a year (``exportable`` is
    ``is_exportable_path`` of every path), except a copy of another one
    (``drop_duplicate_paths``) and a second recording of the same flight
    (``drop_overlapping_paths``), each left out with a warning. The map
    extent and the airports are taken from the same paths: a dropped
    recording must neither widen the map nor add an airport.
    """
    paths = [flight.path for flight in flights]
    metadata = [flight.metadata for flight in flights]
    paths_by_year = _group_paths_by_year(metadata, exportable)
    contents = exported_contents(paths_by_year, paths, exportable)
    paths_by_year = drop_duplicate_paths(paths_by_year, contents, metadata, paths)
    # The same flight in two recordings of their own, see duplicates
    paths_by_year = drop_overlapping_paths(paths_by_year, paths, metadata, contents)
    return ExportSelection(paths_by_year, contents)


def _group_paths_by_year(
    all_path_metadata: list[PathMetadata], exportable: Sequence[bool]
) -> dict[int, list[int]]:
    """Group path indices by year; paths without a year are skipped.

    ``exportable`` tells for each path whether it is exported (see
    ``is_exportable_path``).

    A year without a single exportable path is left out, so that a file with
    nothing but point markers does not add an empty year. In the other years
    the markers stay in the groups, where they count for ``original_points``
    and for the chunk sizes as before.
    """
    paths_by_year: dict[int, list[int]] = {}
    for path_idx, metadata in enumerate(all_path_metadata):
        year = metadata.get("year")
        if year is None:
            # A build drops these first, in _drop_paths_without_year, which
            # also keeps them out of the airports; --list shows them
            logger.debug(
                "Skipping path without year: %s", metadata.get("filename", path_idx)
            )
            continue
        paths_by_year.setdefault(year, []).append(path_idx)
    return {
        year: indices
        for year, indices in paths_by_year.items()
        if any(exportable[i] for i in indices)
    }


def _drop_paths_without_year(flights: Sequence[Flight]) -> list[Flight]:
    """Exclude paths whose year cannot be determined, with a warning each."""
    dated: list[Flight] = []
    for flight in flights:
        if flight.metadata.get("year") is None:
            logger.warning(
                "Excluding path without a determinable year: %s (%s)",
                flight.metadata.get("filename") or "unknown file",
                flight.metadata.get("airport_name") or "unnamed",
            )
            continue
        dated.append(flight)
    return dated


def _map_extent(exported: Iterable[FlightPath]) -> CoordinateExtent:
    """The extent of the ``exported`` paths, which the map is fitted to.

    Of them alone: an excluded path would widen the map and give away where
    it was. Raises when there is nothing to export.
    """
    extent = CoordinateExtent.of(point for path in exported for point in path)
    if extent is None:
        raise InvalidInputError("No flight paths with a determinable year to export")
    return extent


def _warn_free_text_airports(unique_airports: list[AirportData]) -> None:
    """Name the airports the site publishes not from the airport database, if any.

    They come from route names as written (see
    ``export_writers.free_text_airport_names``), which may be no airports.
    """
    names = free_text_airport_names(unique_airports)
    if names:
        logger.warning(
            "Publishing %d airport name(s) not from the airport database, as the route "
            "names give them: %s. Rename a placemark whose route names no "
            "airport (see doc/privacy.md)",
            len(names),
            ", ".join(repr(name) for name in names),
        )


def _warn_possible_dates(unique_airports: list[AirportData]) -> None:
    """Name the published airport names that may hold a date, if any.

    A day, a word and a year in a language the date patterns do not know
    ("16 setyembre 2026"), or a month name of some more languages with one of
    the two ("16. kolovoza"), or a month with words between it and its year
    ("August tour 2026"), or a day and a year that may be the number of a
    glider ("OE-1608-2026", see ``date_tokens.find_possible_date_tokens``),
    stays in a name, as the obfuscator's check only warns of it: the build
    warns as well, so it can be renamed.
    """
    names = sorted(
        name
        for name in exported_airport_names(unique_airports)
        if find_possible_date_tokens(name)
    )
    if names:
        logger.warning(
            "Publishing %d airport name(s) that may hold a date, which the "
            "date checks cannot tell: %s. Rename a placemark whose name "
            "holds one (see doc/privacy.md)",
            len(names),
            ", ".join(repr(name) for name in names),
        )


@dataclass(frozen=True)
class ExportPlan:
    """What both exports settle before the data is written (see ``plan_export``)."""

    #: Every dated path, trimmed; ``selection`` names the ones exported by
    #: their index here
    flights: list[Flight]
    selection: ExportSelection
    extent: CoordinateExtent
    unique_airports: list[AirportData]
    #: The countries of the exported airports, and the flags the site can
    #: publish of them, which metadata.json lists
    countries: list[str]
    available_flags: list[str]


def published_airports(
    flights: list[Flight], exported_indices: list[int], trim_metres: float
) -> list[AirportData]:
    """Resolve the markers of exported paths and record them in ``flights``.

    The marker alone does not say which flights visited it. A flight
    starting in the air may name the same field another took off from,
    and two names near each other may have merged into one marker.
    ``trim_metres`` as for ``trim_paths``, where the paths went through it.
    The metadata of a flight is the parse's, which the parse cache keeps: the
    flight is replaced by one with the markers in a copy of it.
    """
    endpoints: dict[tuple[int, bool], str] = {}
    exported = [flights[index] for index in exported_indices]
    airports = deduplicate_airports(
        [flight.metadata for flight in exported],
        [flight.path for flight in exported],
        endpoints=endpoints,
        trim_metres=trim_metres,
        landings=[flight.landings for flight in exported],
    )
    for position, index in enumerate(exported_indices):
        metadata = flights[index].metadata.copy()
        metadata["airport_markers"] = (
            endpoints.get((position, False)),
            endpoints.get((position, True)),
        )
        flights[index] = replace(flights[index], metadata=metadata)
    return airports


def plan_export(
    flights: Sequence[Flight],
    flags: Iterable[str] | None = None,
    trim_metres: float = 0,
) -> ExportPlan:
    """Settle which paths are exported, the extent and the airports.

    The site build and the build in the browser (``export_flight_data``)
    share this, so neither drifts from the other. Undated paths go first;
    the copies and second recordings of a flight are dropped next (see
    ``select_exported_paths``), so the extent and the airports are those of
    the paths the site publishes: a path that gets no id and no segments (a
    single point, a recording that never moved, a dropped copy) would
    otherwise still publish its location and name through the airport list.

    The countries get a flag where ``flags`` has one: the page's, for the
    build in it, which has none of its own to look at; those of this
    checkout by default (see ``available_country_flags``). With
    ``trim_metres``, every dated path loses its ground at both ends and its
    points within that distance of where the rest starts and ends (see
    ``trim_paths``) before anything else looks at it: the extent and the
    airports are of what is published.
    """
    dated = _drop_paths_without_year(flights)
    published = trim_paths(dated, trim_metres)
    trimmed_away = trimmed_away_files(dated, published)
    if trimmed_away:
        # As for a file that holds no flight (see
        # parse_inputs._usable_results), which
        # the trim made it
        for kml_file in trimmed_away:
            logger.error("%s: %s", kml_file, TRIMMED_AWAY_REASON)
        raise InvalidInputError(
            f"{len(trimmed_away)} file(s) hold no flight once --trim-ends takes "
            f"out their ends ({some_names(trimmed_away)}, see above); lower "
            "--trim-ends or remove them"
        )
    # Once per path, for every stage that only looks at the exported ones
    exportable = [is_exportable_path(flight.path) for flight in published]
    selection = select_exported_paths(published, exportable)
    exported_indices = selection.exported()
    extent = _map_extent(published[index].path for index in exported_indices)
    logger.info("Processing %d start points...", len(exported_indices))
    unique_airports = published_airports(published, exported_indices, trim_metres)
    logger.info("  Found %d unique airports", len(unique_airports))
    _warn_free_text_airports(unique_airports)
    _warn_possible_dates(unique_airports)
    countries = exported_country_codes(unique_airports)
    return ExportPlan(
        flights=published,
        selection=selection,
        extent=extent,
        unique_airports=unique_airports,
        countries=countries,
        available_flags=(
            available_country_flags(countries)
            if flags is None
            else sorted({code.lower() for code in countries} & set(flags))
        ),
    )


def trim_paths(flights: list[Flight], trim_metres: float) -> list[Flight]:
    """Every path without its ground at its ends and what is near it.

    See ``trim_span``, which reads where each flight began and ended
    with the glitches of its altitudes smoothed over, as the statistics
    are; the paths as they are for 0. For the build (``plan_export``) and
    ``--list`` (``listing.list_flights``) alike, so that the list shows
    what the site publishes.

    A trimmed flight brings its path with the glitches of its altitudes
    smoothed over as in the whole flight (``without_altitude_spikes`` of
    it, cut as the trim cuts it), which the export draws and counts; for 0
    the export smooths the paths itself. Smoothed alone, a
    trimmed path that ends within a glitch, or a fix after it, read the
    glitch as flown (``spikes.altitude_spikes`` keeps the first and the
    last stretch of a path, and takes a last fix far from the agreeing ones
    before it for a spike): flight 91 trimmed by a kilometre ended 600 ft
    below the sea. The trimmed paths keep their altitudes as recorded, as
    the untrimmed ones do, for the ids of the paths, which hash them (see
    ``path_content``).
    """
    if trim_metres <= 0:
        return flights
    trimmed: list[Flight] = []
    for flight in flights:
        path = flight.path
        smoothed = without_altitude_spikes(path)
        span = trim_span(path, trim_metres, smoothed)
        # The start point goes with them: a departure the airport database
        # does not place is marked at it (airports._add_departures), which
        # published the parking spot the trim took out. On copies: the
        # metadata is the parse's, which the parse cache keeps.
        metadata = _trimmed_metadata(
            flight.metadata, path[span], _distance_share(path, span)
        )
        trimmed.append(
            replace(flight, path=path[span], metadata=metadata, smoothed=smoothed[span])
        )
    return trimmed


def trimmed_away_files(flights: list[Flight], trimmed: list[Flight]) -> list[str]:
    """The files whose flight the trim (``trim_paths``) took out entirely.

    A file that had a dated path to export before the trim and has none
    after it: a recording of taxiing alone, say. The parse found a flight
    in it (see ``parse_inputs.no_flight_reason``), so the site would be published
    without one. Named by their paths' ``source`` (see ``parse_inputs._mark_source``).
    """
    if trimmed is flights:
        # Nothing trimmed (see trim_paths)
        return []
    lost: dict[str, bool] = {}
    for before, after in zip(flights, trimmed, strict=True):
        metadata = before.metadata
        if metadata.get("year") is None:
            continue
        source = metadata.get("source") or metadata.get("filename") or ""
        if is_exportable_path(after.path):
            lost[source] = False
        elif source not in lost and is_exportable_path(before.path):
            lost[source] = True
    return [source for source, gone in lost.items() if gone]


def _distance_share(path: FlightPath, span: slice) -> float:
    """The part of the length of ``path`` that ``path[span]`` flies."""
    distances = [
        haversine_distance(p1.lat, p1.lon, p2.lat, p2.lon) for p1, p2 in pairwise(path)
    ]
    total = sum(distances)
    # One distance fewer than points
    return sum(distances[span.start : span.stop - 1]) / total if total > 0 else 1.0


def _trimmed_metadata(
    metadata: PathMetadata, path: FlightPath, kept_share: float
) -> PathMetadata:
    """``metadata`` for ``path``, what the trim left of its flight.

    Its first point is the ``start_point``. A line without times has only
    its time span to tell its speed by, which is the whole flight's: the
    trimmed path gets its ``span_share`` of it by distance, or it would be
    slower the more is trimmed.
    """
    if not path:
        return metadata
    started = metadata.copy()
    started["start_point"] = start_point(path[0])
    started["span_share"] = metadata.get("span_share", 1.0) * kept_share
    return started
