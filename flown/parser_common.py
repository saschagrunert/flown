"""Shared KML parsing utilities and helpers."""

import math
import re
from datetime import UTC
from pathlib import Path
from typing import TYPE_CHECKING

from .airport_lookup import standardize_airport_names, standardize_route
from .constants import ALT_MAX_M, ALT_MIN_M, LAT_MAX, LAT_MIN, LON_MAX, LON_MIN
from .date_tokens import (
    CHARTERWARE_DATE_PATTERN,
    charterware_datetime,
    dated_name,
    flight_log_date,
    glider_year,
)
from .helpers import parse_iso_timestamp, parse_timestamp_epoch
from .logger import logger

if TYPE_CHECKING:
    from lxml import etree

    from .aircraft import AircraftInfo
    from .types import PathMetadata, PlacemarkMetadata, TrackPoint

# The begin and end of a KML time, and the <TimeSpan> they come from, if any
type TimeRange = tuple[str | None, str | None, etree._Element | None]
# The time of each Folder and Document seen in a parse, and whether it holds a
# timed track, by the element itself: an id could be reused, as lxml makes its
# elements anew once they are freed
type ContainerTimes = dict[etree._Element, tuple[TimeRange, bool]]

# The share of a flight's points that may be left out without a warning
LOST_POINTS_SHARE = 0.1

# Pre-compiled regex patterns for performance
YEAR_PATTERN = re.compile(r"\b((?:19|20)\d{2})\b")
# A KML time without a time of day: xsd:date, xsd:gYearMonth or xsd:gYear
_DATE_ONLY_PATTERN = re.compile(r"\d{4}(?:-\d{2}(?:-\d{2})?)?(?:Z|[+-]\d{2}:\d{2})?")
# The years a KML time may name, with or without a time of day: anything
# else is no year of a flight log but a clock that was never set (a logger
# writes 0001-01-01T00:00:00Z until its GPS fix). Such a year would also
# name a directory of the site (data/1/) that no year directory pattern
# matches, so nothing would ever remove it.
_FLIGHT_YEARS = range(1900, 2100)


# altitudeMode values under which a coordinate's altitude is not its height
# above mean sea level. clampToGround (and clampToSeaFloor) tell a viewer to
# ignore the altitude; relativeToGround (and relativeToSeaFloor) make it a
# height above the terrain, which only a terrain model could turn into an
# altitude. Neither can be mixed into altitudes above sea level: the colors,
# the altitude statistics and the airport heuristics all compare them. So
# the altitudes of such a geometry are treated as unknown. A missing
# altitudeMode is read as absolute, although KML defaults to clampToGround:
# flight logs that leave it out still write altitudes above sea level.
NON_MSL_ALTITUDE_MODES = frozenset(
    {"clampToGround", "clampToSeaFloor", "relativeToGround", "relativeToSeaFloor"}
)


def local_name(tag: object) -> str:
    """Return the tag name of an element without its namespace."""
    if not isinstance(tag, str):
        return ""
    return tag.rsplit("}", 1)[-1]


def altitude_mode(geometry: etree._Element) -> str | None:
    """The altitudeMode (kml: or gx:) of a LineString or gx:Track, if any.

    A gx:Track without one of its own has that of the gx:MultiTrack it is
    in, if that has one.
    """
    mode = geometry.find("{*}altitudeMode")
    if mode is not None:
        return (mode.text or "").strip() or None
    parent = geometry.getparent()
    if parent is not None and local_name(parent.tag) == "MultiTrack":
        return altitude_mode(parent)
    return None


def empty_placemark_metadata() -> PlacemarkMetadata:
    """Return placemark metadata with no information."""
    return {
        "airport_name": None,
        "start_airport": None,
        "end_airport": None,
        "timestamp": None,
        "end_timestamp": None,
        "year": None,
    }


def _date_only_year(text: str) -> int | None:
    """The year of a KML time without a time of day, None for other text.

    xsd:date, gYearMonth and gYear all start with the year: "1998-05-01",
    "1998-05" and "1998".
    """
    if not _DATE_ONLY_PATTERN.fullmatch(text):
        return None
    year = int(text[:4])
    return year if year in _FLIGHT_YEARS else None


def _timestamp_year(text: str) -> int | None:
    """The UTC year of an ISO timestamp, None for other text or another year.

    The obfuscator anchors on the UTC date, so this is the UTC year:
    2025-01-01T00:30:00+02:00 belongs to 2024 before and after it. A year
    outside ``_FLIGHT_YEARS`` is unknown, as for a date without a time.
    """
    parsed = parse_iso_timestamp(text)
    if parsed is None:
        return None
    if parsed.tzinfo is not None:
        try:
            parsed = parsed.astimezone(UTC)
        # Year 1 east of UTC, or 9999 west of it, has no UTC year
        except OverflowError:
            return None
    return parsed.year if parsed.year in _FLIGHT_YEARS else None


def extract_year_from_timestamp(timestamp: str | None) -> int | None:
    """Extract year from a timestamp string."""
    if not timestamp:
        return None

    date_only_year = _date_only_year(timestamp)
    if date_only_year is not None:
        return date_only_year

    # An ISO timestamp (e.g., "2025-02-04T10:35:01Z"), see _timestamp_year
    if parse_iso_timestamp(timestamp) is not None:
        return _timestamp_year(timestamp)

    # A date string ("04 Feb 2025", "2025-02-04"), also one that holds a "T"
    # without being an ISO timestamp ("Takeoff: 04 Feb 2025 10:35 Z")
    year_match = YEAR_PATTERN.search(timestamp)
    if year_match:
        return int(year_match.group(1))
    return None


def validate_and_normalize_coordinate(
    lat: float, lon: float, alt: float | None, filename: str
) -> tuple[float, float, float | None] | None:
    """Validate a coordinate point.

    Returns None if the latitude/longitude are invalid, including 0,0: a GPS
    receiver without a fix reports it, and a flight to "Null Island" in the
    Gulf of Guinea would stretch the map across half the globe. A longitude
    up to a full turn past the date line is moved back by that turn: KML ends
    at 180, but some tools write 0 to 360 or count on past 180, and the rest
    of such a flight was missing without a word. An altitude that is
    non-finite or outside the plausible range is treated as missing (None);
    valid negative altitudes (down to ALT_MIN_M) are kept.
    """
    if LON_MAX < abs(lon) <= 360.0:
        lon -= math.copysign(360.0, lon)
    if not (
        math.isfinite(lat)
        and math.isfinite(lon)
        and LAT_MIN <= lat <= LAT_MAX
        and LON_MIN <= lon <= LON_MAX
        and (lat != 0 or lon != 0)
    ):
        logger.debug("Invalid coordinates [%s, %s] in %s", lat, lon, filename)
        return None

    normalized_alt = alt
    if alt is not None and not (math.isfinite(alt) and ALT_MIN_M <= alt <= ALT_MAX_M):
        logger.debug("Invalid altitude %sm in %s, treating as missing", alt, filename)
        normalized_alt = None

    return (lat, lon, normalized_alt)


def parse_coordinate_point(
    point: str, filename: str
) -> tuple[float, float, float | None] | None:
    """Parse a single coordinate point from KML format (lon,lat[,alt]).

    ``filename`` only names the file in log messages. It is a plain string
    because this runs once per coordinate: building a ``Path`` here took
    most of the time of parsing a large LineString.
    """
    point = point.strip()
    if not point:
        return None

    parts = point.split(",")
    if len(parts) < 2:
        return None

    try:
        lon = float(parts[0])
        lat = float(parts[1])
        alt = float(parts[2]) if len(parts) >= 3 else None
    except ValueError as e:
        logger.debug("Failed to parse coordinate '%s': %s", point, e)
        return None

    return validate_and_normalize_coordinate(lat, lon, alt, filename)


def warn_of_lost_points(filename: str, lost: int, total: int) -> None:
    """Say that a flight misses many of the points its file has for it.

    Left out without a word they made a shorter flight of a damaged file. A
    few are none to speak of: a receiver writes some before it has a fix.
    """
    if lost > total * LOST_POINTS_SHARE:
        logger.warning(
            "%s: %d of %d points left out, as they are damaged or have no usable "
            "position or altitude",
            filename,
            lost,
            total,
        )


def find_xml_element(
    parent: etree._Element,
    namespaced_path: str,
    fallback_path: str,
    namespaces: dict[str, str],
) -> etree._Element | None:
    """Find XML element trying namespaced path first, then fallback."""
    elem = parent.find(namespaced_path, namespaces)
    if elem is None:
        elem = parent.find(fallback_path)
    return elem


def find_xml_elements(
    parent: etree._Element,
    namespaced_path: str,
    fallback_path: str,
    namespaces: dict[str, str],
) -> list[etree._Element]:
    """Find XML elements trying namespaced path first, then fallback."""
    elems: list[etree._Element] = parent.findall(namespaced_path, namespaces)
    if not elems:
        elems = parent.findall(fallback_path)
    return elems


def _element_text(elem: etree._Element | None) -> str | None:
    if elem is None or not elem.text:
        return None
    return elem.text.strip() or None


def extract_charterware_timestamp(description: str | None) -> str | None:
    """Extract an ISO timestamp from a Charterware description field."""
    if not description:
        return None

    match = CHARTERWARE_DATE_PATTERN.search(description)
    if not match:
        return None

    parsed = charterware_datetime(match)
    if parsed is not None:
        return parsed.isoformat()

    logger.debug("Failed to parse Charterware timestamp: %s", description)
    return None


def _usable_time(text: str | None) -> str | None:
    """A KML time as it was written, or None when it cannot be read.

    A timestamp has to parse; a date without a time of day (xsd:date,
    gYearMonth and gYear are valid KML times) still tells the year. Either
    has to name a plausible year (see ``_FLIGHT_YEARS``). An unreadable
    <when> must not take the place of a date that the name or the
    description still holds.
    """
    if text is None:
        return None
    if _timestamp_year(text) is not None or _date_only_year(text) is not None:
        return text
    return None


def _view_time(element: etree._Element) -> bool:
    """Whether a timestamp belongs to the saved view, rather than the flight."""
    return any(
        local_name(parent.tag) in {"LookAt", "Camera"}
        for parent in element.iterancestors()
    )


def _time_span(element: etree._Element, prefix: str) -> TimeRange:
    """The ``<TimeSpan>`` begin and end below ``element`` (see ``prefix``).

    A span with only an ``<end>`` (or one whose ``<begin>`` cannot be read)
    still tells when the flight was: its end comes back as the begin, with
    no end, so that its year is not lost and the time of a container (see
    ``_inherited_time_range``) does not take its place. An end before the
    begin, as a writer that swapped them leaves, comes first.
    """
    span = next(
        (
            candidate
            for candidate in element.iterfind(f"{prefix}{{*}}TimeSpan")
            if not _view_time(candidate)
        ),
        None,
    )
    if span is None:
        return None, None, None
    begin = span.find("{*}begin")
    end = span.find("{*}end")
    begin_time = _usable_time(_element_text(begin))
    end_time = _usable_time(_element_text(end))
    if begin_time is None:
        return end_time, None, None
    if end_time is not None:
        begin_epoch = parse_timestamp_epoch(begin_time)
        end_epoch = parse_timestamp_epoch(end_time)
        if (
            begin_epoch is not None
            and end_epoch is not None
            and end_epoch < begin_epoch
        ):
            return end_time, begin_time, span
    return begin_time, end_time, span


def _extract_time_range(
    placemark: etree._Element, namespaces: dict[str, str]
) -> TimeRange:
    """The first and last timestamp of a placemark.

    ``<when>`` elements (gx:Track and TimeStamp) win; a placemark without
    them may still carry a ``<TimeSpan>`` with ``<begin>`` and ``<end>``.
    Times that cannot be read are skipped (see ``_usable_time``).
    """
    elems = find_xml_elements(placemark, ".//kml:when", ".//when", namespaces)
    # Only the first and the last usable one are needed: a gx:Track holds
    # thousands, and reading every one of them took a third of the parse
    first = next(
        (
            index
            for index, elem in enumerate(elems)
            if _usable_time(_element_text(elem)) is not None and not _view_time(elem)
        ),
        None,
    )
    if first is None:
        return _time_span(placemark, ".//")
    last = next(
        index
        for index in range(len(elems) - 1, first - 1, -1)
        if _usable_time(_element_text(elems[index])) is not None
        and not _view_time(elems[index])
    )
    end = _element_text(elems[last]) if last != first else None
    return _element_text(elems[first]), end, None


def _container_time(container: etree._Element) -> tuple[TimeRange, bool]:
    """The own time of a Folder or Document, and whether it holds a timed track."""
    # A container can use a different KML namespace than its placemarks.
    when = _usable_time(_element_text(container.find("{*}TimeStamp/{*}when")))
    time_range = (when, None, None) if when is not None else _time_span(container, "")
    has_track = (
        time_range[0] is not None and container.find(".//{*}Track/{*}when") is not None
    )
    return time_range, has_track


def _inherited_time_range(
    placemark: etree._Element, container_times: ContainerTimes
) -> tuple[TimeRange, bool]:
    """The time of the nearest Folder or Document around a placemark.

    With it, whether that container holds a track with times as well.

    In KML a feature without a time of its own takes the one of its
    container. Only a container's own ``<TimeStamp>`` or ``<TimeSpan>``
    counts, never one of another placemark inside it. Each container is
    searched once, for ``container_times``: the search for a time that is
    not there goes past every placemark in it, and one search per placemark
    took 8 s for a file of 20,000 waypoints.
    """
    for ancestor in placemark.iterancestors():
        found = container_times.get(ancestor)
        if found is None:
            found = container_times[ancestor] = _container_time(ancestor)
        if found[0][0] is not None:
            return found
    return (None, None, None), False


def extract_placemark_metadata(
    placemark: etree._Element,
    namespaces: dict[str, str],
    container_times: ContainerTimes | None = None,
) -> PlacemarkMetadata:
    """Extract metadata from a KML Placemark element.

    ``container_times`` is a dictionary the caller keeps for all placemarks
    of one parse (see ``_inherited_time_range``).
    """
    # A nested Document can change the namespace of its placemarks.
    if placemark.tag.startswith("{"):
        namespace = placemark.tag[1:].partition("}")[0]
        if namespace != namespaces["kml"]:
            namespaces = {**namespaces, "kml": namespace}
    name_elem = find_xml_element(placemark, ".//kml:name", ".//name", namespaces)
    kml_name = _element_text(name_elem)

    # Standardize airport name using ICAO codes from the name itself
    airport_names = standardize_airport_names(kml_name)

    timestamp, end_timestamp, span = _extract_time_range(placemark, namespaces)

    if timestamp is None and kml_name:
        # Try to extract date from original KML name (before standardization)
        # (e.g., "Log Start: 04 Feb 2025 10:35 Z" or "EDDS to EDDP - 16 Aug 2026")
        match = flight_log_date(kml_name)
        if match:
            timestamp = match.group(1)

    # If still no timestamp, check description for Charterware format
    if timestamp is None:
        desc_elem = find_xml_element(
            placemark, ".//kml:description", ".//description", namespaces
        )
        timestamp = extract_charterware_timestamp(_element_text(desc_elem))

    # Last, the time of the Folder or Document the placemark is in
    beside_track = False
    if timestamp is None:
        (timestamp, end_timestamp, span), beside_track = _inherited_time_range(
            placemark, {} if container_times is None else container_times
        )

    metadata: PlacemarkMetadata = {
        "airport_name": airport_names.name,
        "start_airport": airport_names.start_airport,
        "end_airport": airport_names.end_airport,
        "timestamp": timestamp,
        "end_timestamp": end_timestamp,
        "year": extract_year_from_timestamp(timestamp),
    }
    # A date in another form ("16.08.2026") may be some other number, so it
    # must not take the place of a time (see parser._date_paths_by_name)
    if (
        metadata["year"] is None
        and kml_name
        and (dated := dated_name(kml_name) or glider_year(kml_name))
    ):
        metadata["name_year"] = dated[2]
    if beside_track:
        metadata["time_beside_track"] = True
    if span is not None and end_timestamp is not None:
        metadata["time_span"] = span
    return metadata


def start_point(point: TrackPoint) -> list[float]:
    """The ``start_point`` of the metadata of a path that starts at ``point``."""
    if point.alt is None:
        return [point.lat, point.lon]
    return [point.lat, point.lon, point.alt]


def build_path_metadata_dict(
    kml_file: str,
    path_start: TrackPoint,
    placemark_meta: PlacemarkMetadata,
    aircraft_info: AircraftInfo | None,
) -> PathMetadata:
    """Build path metadata dictionary.

    ``aircraft_info`` is ``parse_aircraft_from_filename`` of the file, parsed
    once per file by the caller (None for a name that says nothing).
    """
    airport_name = placemark_meta["airport_name"]
    start_airport = placemark_meta["start_airport"]
    end_airport = placemark_meta["end_airport"]

    # For Charterware files, use the route of the file name (DEPARTURE-ARRIVAL,
    # such as LOAV-LOAV or EDDF-EDDM) unless the placemark name is a route
    # itself. Charterware names its placemarks after the aircraft, and even
    # a name that is a single airport says nothing about the arrival.
    route = aircraft_info.route if aircraft_info is not None else None
    if (
        aircraft_info is not None
        and aircraft_info.format == "charterware"
        and route
        and "-" in route
        and start_airport is None
    ):
        departure_airport, arrival_airport = route.split("-", 1)
        airport_name, start_airport, end_airport = standardize_route(
            departure_airport, arrival_airport
        )

    meta: PathMetadata = {
        "start_point": start_point(path_start),
        "airport_name": airport_name or "",
        "start_airport": start_airport,
        "end_airport": end_airport,
        "timestamp": placemark_meta["timestamp"],
        "end_timestamp": placemark_meta["end_timestamp"],
        "filename": Path(kml_file).name,
        "year": placemark_meta["year"],
    }
    if "name_year" in placemark_meta:
        meta["name_year"] = placemark_meta["name_year"]
    if "time_beside_track" in placemark_meta:
        meta["time_beside_track"] = placemark_meta["time_beside_track"]

    if aircraft_info is not None:
        meta["aircraft_registration"] = aircraft_info.registration
        if aircraft_info.type is not None:
            meta["aircraft_type"] = aircraft_info.type

    return meta
