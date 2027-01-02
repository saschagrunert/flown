"""Per-path export helpers: path info entries and segment rows."""

from itertools import pairwise
from typing import TYPE_CHECKING, NamedTuple

from .constants import (
    ALTITUDE_GAIN_HYSTERESIS_FT,
    MAX_FINAL_SEGMENT_SECONDS,
    METERS_TO_FEET,
)
from .date_tokens import strip_dates
from .geometry import haversine_distance
from .helpers import calculate_duration_seconds
from .logger import logger
from .segment_calculator import (
    SegmentSpeed,
    SpeedWindow,
    calculate_fallback_groundspeed,
    extract_segment_speeds,
    outlasts_the_window,
)
from .segment_codec import ALTITUDE_STEP
from .spikes import altitude_spikes, smoothed_altitudes
from .types import COORDINATE_DECIMALS

if TYPE_CHECKING:
    from collections.abc import Sequence

    from .landings import FlightLandings
    from .types import FlightPath, PathInfo, PathMetadata, SegmentRow


class PathSegments(NamedTuple):
    """The exported segments of a path (see ``process_path_segments``)."""

    #: The start point, empty without rows
    start: list[float]
    rows: list[SegmentRow]
    #: The relative time at the end of the last moving segment, when known
    end_time: float | None
    #: What the flight list of the page adds up from the rows
    #: (calculations/flightTotals.ts): the length of all of them, and the
    #: seconds from the first of their times to the last, 0 without times
    distance_km: float
    duration_seconds: float


class ExportedFlight(NamedTuple):
    """A flight as the year file has it, for its link preview."""

    info: PathInfo
    #: As in ``PathSegments``
    distance_km: float
    duration_seconds: float


def path_duration(metadata: PathMetadata) -> float:
    """The duration of a path in seconds, from the metadata timestamps.

    0 when the metadata carries no usable start and end timestamp. A path
    that shares its time span with others, or that ``--trim-ends`` cut, gets
    its ``span_share`` of it.
    """
    path_duration_seconds = 0.0
    start_ts = metadata.get("timestamp")
    end_ts = metadata.get("end_timestamp")

    if start_ts and end_ts:
        path_duration_seconds = calculate_duration_seconds(start_ts, end_ts)
        if path_duration_seconds == 0:
            logger.debug("  Could not parse timestamps '%s' -> '%s'", start_ts, end_ts)

    return path_duration_seconds * metadata.get("span_share", 1.0)


def without_altitude_spikes(path: FlightPath) -> FlightPath:
    """The path with the glitches of its logger's altitudes smoothed over.

    A glitch (see ``spikes.altitude_spikes``, by the times of a path that
    has them) gets the altitude on the line between the fixes either side
    of it that are none, by their order, or that of the nearest such fix at
    an end of the path; its position and time stay. Kept, a single fix at
    0 ft added a climb from the ground and back to the statistics and
    dipped the path to the ground in 3D. The landings read the path as it
    was recorded and smooth such fixes over on their own (see
    ``landings._smoothed``).
    """
    # Flight paths only carry points with a known altitude (see
    # types.FlightPath)
    altitudes_m = [point.alt or 0.0 for point in path]
    # A fix that repeats the position of the one before is a logger writing
    # its last fix again while it has no new one (see landings._timed_fixes):
    # under the time of the fix it repeats, the step after it holds the
    # seconds it had no fix, which no jump of a glitch is
    times = [point.ts for point in path]
    for index, (before, point) in enumerate(pairwise(path), start=1):
        if (point.lat, point.lon) == (before.lat, before.lon):
            times[index] = times[index - 1]
    spikes = altitude_spikes(
        [altitude * METERS_TO_FEET for altitude in altitudes_m],
        None if None in times else [t or 0.0 for t in times],
    )
    if not any(spikes) or all(spikes):
        return path
    smoothed = smoothed_altitudes(altitudes_m, spikes)
    return [
        point._replace(alt=altitude) if spike else point
        for point, altitude, spike in zip(path, smoothed, spikes, strict=True)
    ]


def altitude_gain_m(altitudes_m: Sequence[float]) -> float:
    """The total climb of a path in meters, without the jitter.

    Follows the lowest point (the trough) until the altitude rises
    ``ALTITUDE_GAIN_HYSTERESIS_FT`` above it, then the highest point (the
    peak) until the altitude falls as far below it. Each climb from a trough
    to its peak counts once; rises and dips smaller than the hysteresis
    count for nothing.
    """
    if not altitudes_m:
        return 0.0
    hysteresis_m = ALTITUDE_GAIN_HYSTERESIS_FT / METERS_TO_FEET
    gain = 0.0
    trough = peak = altitudes_m[0]
    climbing = False
    for altitude in altitudes_m[1:]:
        if climbing:
            if altitude > peak:
                peak = altitude
            elif peak - altitude >= hysteresis_m:
                gain += peak - trough
                climbing = False
                trough = altitude
        elif altitude < trough:
            trough = altitude
        elif altitude - trough >= hysteresis_m:
            climbing = True
            peak = altitude
    if climbing:
        gain += peak - trough
    return gain


def build_path_info(
    path: FlightPath,
    metadata: PathMetadata,
    path_id: int,
    year: int,
    landings: FlightLandings | None = None,
) -> PathInfo:
    """Build the path info entry of an exported path.

    Keys without a value are omitted from the entry. ``landings`` are what
    ``landings.path_landings`` found for the path, None for a path it
    could not read (no timestamps, no airport database).

    The build plan records each end's accepted marker in
    ``metadata["airport_markers"]`` (see ``export_plan.published_airports``);
    a path without them has no airports. An airport the flight never reached
    must not enter the statistics just because another flight used it.
    Markers merged by code or location share the name in airports.json.
    """
    # Not the names of the route: the build and the previews use the same
    # markers, resolved per end
    start_airport, end_airport = metadata.get("airport_markers", (None, None))

    info: PathInfo = {"id": path_id, "year": year}

    # Segment altitudes are rounded to ALTITUDE_STEP for rendering, so the
    # exact range and climb are carried per path to keep the frontend
    # statistics accurate
    altitudes_m = [point.alt for point in path if point.alt is not None]
    if altitudes_m:
        info["min_altitude_ft"] = round(min(altitudes_m) * METERS_TO_FEET, 1)
        info["max_altitude_ft"] = round(max(altitudes_m) * METERS_TO_FEET, 1)
        info["altitude_gain_ft"] = round(
            altitude_gain_m(altitudes_m) * METERS_TO_FEET, 1
        )
    if start_airport:
        info["start_airport"] = start_airport
    if end_airport:
        info["end_airport"] = end_airport

    registration = metadata.get("aircraft_registration")
    if registration:
        info["aircraft_registration"] = registration
    # The type is a part of the file name, which may be a date, as in
    # 1_DEHYL_2026-08-16.kml
    aircraft_type = strip_dates(metadata.get("aircraft_type"))
    if aircraft_type:
        info["aircraft_type"] = aircraft_type

    if landings is not None:
        info["landings"] = landings.landings
        info["touch_and_goes"] = landings.touch_and_goes
        info["go_arounds"] = landings.go_arounds
        info["touchdowns"] = list(landings.touchdowns)

    return info


def _segment_groundspeed(
    segment: SegmentSpeed,
    window: SpeedWindow,
    average_knots: float | None,
) -> float | None:
    """The groundspeed of a single segment in knots, None when unknown.

    The rolling window average where the segment is timed. A segment longer
    than the window is not in it (see ``outlasts_the_window``): where the
    window around its start is empty, as with a logger that writes a fix
    every few minutes, it has its own speed. The path's average speed
    (``average_knots``) otherwise.
    """
    if segment.timestamp is not None:
        groundspeed_knots = window.groundspeed(segment.timestamp)
        if groundspeed_knots is not None:
            return groundspeed_knots
    if segment.speed is not None and outlasts_the_window(segment):
        return segment.speed
    return average_knots


def exported_knots(groundspeed_knots: float | None) -> float:
    """A groundspeed as the year file carries it: in whole knots.

    A tenth of a knot shows nowhere on the page, and whole knots repeat far
    more from row to row, which gzip turns into a year file an eighth
    smaller. 0 is "no speed" (see ``process_path_segments``), so a speed
    that is known and positive stays at least 1 kt: rounded to 0, a taxi at
    walking pace would become unknown and end the taxiing that
    ``terrain.ground_profile_ft`` and the page anchor the ground on.
    """
    if groundspeed_knots is None or groundspeed_knots <= 0:
        return 0.0
    return float(max(1, round(groundspeed_knots)))


def process_path_segments(
    path: FlightPath,
    path_duration_seconds: float,
) -> PathSegments:
    """Build the exported segment rows of a path.

    Coordinates are rounded to ``COORDINATE_DECIMALS`` (~1 m), and only the
    segments that are zero-length at that precision are skipped: standing
    still, including GPS jitter below the precision. Because their two
    exported endpoints are the same coordinate, dropping them keeps the
    remaining rows geometrically contiguous: every row continues where the
    previous one ended. Each row therefore stores only its END point, and the
    start of the first row is returned separately.

    The groundspeeds use the unrounded geometry, which is about the aircraft
    rather than about the export, and are exported in whole knots (see
    ``exported_knots``). A groundspeed that is unknown (no timing, or only
    implausible values) is exported as 0, which the frontend reads as "no
    speed" rather than as standing still. Times stay at a tenth of a second:
    loggers write fixes a fraction of a second apart as often as whole ones,
    and the replay moves the airplane by them. A row's time is when its
    segment starts, while its point is where it ends: the frontend's flight
    clock reads them so (see ``types.SegmentRow``).
    """
    path_start_time = next((point.ts for point in path if point.ts is not None), None)

    segment_speeds = extract_segment_speeds(path, path_start_time)
    window = SpeedWindow(segment_speeds)
    # The duration is that of the points with a time, and so is the distance:
    # of a logger whose clock was set on the way, the whole flight in the
    # time of a part of it was too fast
    timed = [index for index, point in enumerate(path) if point.ts is not None]
    measured = segment_speeds[timed[0] : timed[-1]] if timed else segment_speeds
    average_knots = calculate_fallback_groundspeed(
        sum(segment.distance for segment in measured), path_duration_seconds
    )

    start: list[float] = []
    rows: list[SegmentRow] = []
    last_end = None
    distance_km = 0.0
    # Of the rows, and where the last of them ends
    times: list[float] = []
    altitude_ft: float = 0.0
    # The rounded start of the current segment, which is also the end of the
    # last exported row: a skipped segment starts and ends on it
    previous: tuple[float, float] | None = None

    for segment, (p1, p2) in zip(segment_speeds, pairwise(path), strict=True):
        if previous is None:
            previous = (
                round(p1.lat, COORDINATE_DECIMALS),
                round(p1.lon, COORDINATE_DECIMALS),
            )
        end = (
            round(p2.lat, COORDINATE_DECIMALS),
            round(p2.lon, COORDINATE_DECIMALS),
        )
        if end == previous:
            continue

        # Flight paths only carry points with a known altitude (see
        # types.FlightPath). Were both missing, the row would keep the
        # altitude of the one before rather than be skipped: a skipped row
        # would break the end-to-start chain the row format relies on.
        # The altitude is the one at the row's point, the end of its segment,
        # where the page draws it.
        altitude_m = p2.alt if p2.alt is not None else p1.alt
        if altitude_m is not None:
            altitude_ft = (
                round(altitude_m * METERS_TO_FEET / ALTITUDE_STEP) * ALTITUDE_STEP
            )

        groundspeed_knots = _segment_groundspeed(segment, window, average_knots)

        if not rows:
            start = [previous[0], previous[1]]

        row: SegmentRow = [
            end[0],
            end[1],
            altitude_ft,
            exported_knots(groundspeed_knots),
        ]
        if segment.relative_time is not None:
            row.append(round(segment.relative_time, 1))

        rows.append(row)
        distance_km += haversine_distance(*previous, *end)
        if segment.timestamp is not None:
            times.append(segment.timestamp)
        previous = end
        last_end = (
            p2.ts
            if segment.relative_time is not None
            and 0 <= segment.time_delta <= MAX_FINAL_SEGMENT_SECONDS
            else None
        )

    end_time = (
        round(last_end - path_start_time, 1)
        if last_end is not None and path_start_time is not None
        else None
    )
    if last_end is not None:
        times.append(last_end)
    return PathSegments(
        start,
        rows,
        end_time,
        distance_km,
        # In tenths of a second, as the year file has the times
        round(max(times) - min(times), 1) if times else 0.0,
    )
