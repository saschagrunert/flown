"""Segment calculation for path data with groundspeed and altitude analysis.

Groundspeed uses a two-pass approach: instantaneous speeds for all segments,
then rolling window averages for smoothing. The window keeps running totals
of distance and time over the segments sorted by time, so each lookup is a
binary search and two subtractions, whatever the width of the window.
Timestamps are Unix epoch seconds that were parsed once by the KML parser.

A groundspeed that cannot be measured, or that is implausible, is None
(unknown), never 0: a 0 would read as standing still.
"""

from bisect import bisect_left, bisect_right
from dataclasses import dataclass
from itertools import accumulate, pairwise
from math import cos, hypot, radians
from typing import TYPE_CHECKING

from .constants import (
    KM_TO_NAUTICAL_MILES,
    MAX_GROUNDSPEED_KNOTS,
    MIN_SEGMENT_TIME_SECONDS,
    SECONDS_PER_HOUR,
    SPEED_WINDOW_SECONDS,
)
from .geometry import KM_PER_DEGREE, haversine_distance

if TYPE_CHECKING:
    from .types import FlightPath, TrackPoint

__all__ = [
    "SegmentSpeed",
    "SpeedWindow",
    "calculate_fallback_groundspeed",
    "extract_segment_speeds",
    "outlasts_the_window",
]


# How much faster than the fastest groundspeed measured in a flight what a
# logger caught up on may be (see _hand_back_catch_ups). The stalls of 12
# seconds and more in data/ came out at 0.5 to 1.0 times it, but for those of
# three flights with a disturbed receiver, which went up to 3.7 times
CATCH_UP_SPEED_MARGIN = 1.2
# A segment that was measured is a catch-up only when it goes this far (km):
# the steps of a coarse position are often as fast, but hardly change the
# average over the window
_MEASURED_CATCH_UP_KM = 0.5
# How long a position error with one way slow enough to be measured lasts at
# most (see _undoes_a_move). In data/ no catch-up reads as one within this
# time; one does within two minutes, on a circuit
_MEASURED_ERROR_SECONDS = 30.0
# Two jumps of this length and more (km) that cancel each other out are one
# error, however far the aircraft flew between them. In data/ no two do
# within ten minutes, but shorter ones on the opposite legs of a circuit do,
# which are catch-ups
_OUT_AND_BACK_SECONDS = 300.0
_OUT_AND_BACK_KM = 0.3
# A receiver whose first position is off by kilometres jumps to its own
# before the flight: nothing was measured to move this fast (knots) for this
# long (seconds) until then
_MOVING_KNOTS = 20.0
_MOVING_SECONDS = 10.0
# Less than a millimetre is what adding the distances up differs by
_NO_DISTANCE_KM = 1e-6


@dataclass(slots=True)
class SegmentSpeed:
    """Instantaneous speed information for one path segment.

    ``valid`` marks a segment whose speed is a measurement: both points are
    timed, the time delta is usable and the speed plausible. Only valid
    segments enter the rolling window, including the ones where the aircraft
    stood still (speed 0), because their time counts toward the average.
    ``speed`` is None for every other segment.

    A segment of less than ``MIN_SEGMENT_TIME_SECONDS`` says nothing on its
    own, but its distance was flown: it is ``carried_distance`` (and
    ``carried_time``) of the next segment that is measured, which the speed
    and the window count with its own, unless the two together are faster
    than any aircraft (a position jump among the short segments). So is its
    part of the way a logger that had stalled caught up on afterwards (see
    ``_hand_back_catch_ups``), below 0 where that takes some of its own.
    """

    timestamp: float | None
    relative_time: float | None
    speed: float | None
    distance: float
    time_delta: float
    valid: bool = False
    carried_distance: float = 0.0
    carried_time: float = 0.0


def _knots(distance_km: float, seconds: float) -> float:
    """The groundspeed of ``distance_km`` flown in ``seconds``."""
    return distance_km * KM_TO_NAUTICAL_MILES / seconds * SECONDS_PER_HOUR


def extract_segment_speeds(
    path: FlightPath, path_start_time: float | None
) -> list[SegmentSpeed]:
    """Calculate instantaneous speeds for all segments in a path.

    The distances of the segments add up to the length of the path, so a
    caller that needs it sums them instead of computing each one twice.
    Loggers that write a fix twice under one time, or fixes a hundredth of
    a second apart, leave segments too short to measure: their distance
    goes to the next one that is measured (see ``SegmentSpeed``), as left
    out it took the groundspeed of such a track down to half. A jump that
    is faster than any aircraft goes back to the segments the logger stalled
    in before it, if any (see ``_hand_back_catch_ups``).
    """
    segment_speeds: list[SegmentSpeed] = []
    # The distance and time of the short segments since the last measured one
    pending_km = pending_seconds = 0.0

    for p1, p2 in pairwise(path):
        segment_distance_km = haversine_distance(p1.lat, p1.lon, p2.lat, p2.lon)

        instant_speed: float | None = None
        timestamp = None
        time_delta = 0.0
        relative_time = None
        valid = False
        carried_km = carried_seconds = 0.0

        if p1.ts is not None and p2.ts is not None:
            time_delta = p2.ts - p1.ts
            timestamp = p1.ts

            if path_start_time is not None:
                relative_time = p1.ts - path_start_time

            if time_delta >= MIN_SEGMENT_TIME_SECONDS:
                carried_km, carried_seconds = pending_km, pending_seconds
                speed = _knots(
                    segment_distance_km + carried_km, time_delta + carried_seconds
                )
                if speed > MAX_GROUNDSPEED_KNOTS and carried_km:
                    # The short segments were a position jump (a logger that
                    # froze and caught up at once): the segment on its own
                    carried_km = carried_seconds = 0.0
                    speed = _knots(segment_distance_km, time_delta)
                # An implausible speed (a position jump) is no measurement
                valid = speed <= MAX_GROUNDSPEED_KNOTS
                if valid:
                    instant_speed = speed
                pending_km = pending_seconds = 0.0
            elif time_delta >= 0:
                pending_km += segment_distance_km
                pending_seconds += time_delta
            else:
                pending_km = pending_seconds = 0.0
        else:
            pending_km = pending_seconds = 0.0

        segment_speeds.append(
            SegmentSpeed(
                timestamp=timestamp,
                relative_time=relative_time,
                speed=instant_speed,
                distance=segment_distance_km,
                time_delta=time_delta,
                valid=valid,
                carried_distance=carried_km,
                carried_time=carried_seconds,
            )
        )

    _hand_back_catch_ups(path, segment_speeds)
    return segment_speeds


@dataclass(slots=True)
class _Stretch:
    """Measured segments next to each other that a catch-up went to, or one."""

    segments: list[SegmentSpeed]
    distance: float
    time: float


@dataclass(slots=True)
class _Run:
    """Timed segments next to each other that are no measurement."""

    # The first of them, and the first segment after them: as indices of the
    # path the fixes they lead from and to
    start: int
    end: int
    # Their distance and time, less what the next measured segment carries
    distance: float
    time: float
    # The length of all of them, and how far (km) to the north and to the
    # east they took the track
    length: float
    jump: tuple[float, float]


def _offset_km(a: TrackPoint, b: TrackPoint) -> tuple[float, float]:
    """How far ``b`` is to the north and to the east of ``a``, near it."""
    east = (b.lon - a.lon + 180.0) % 360.0 - 180.0
    return (
        (b.lat - a.lat) * KM_PER_DEGREE,
        east * KM_PER_DEGREE * cos(radians(a.lat)),
    )


def _is_timed(segment: SegmentSpeed) -> bool:
    return segment.timestamp is not None and segment.time_delta >= 0


def _unmeasured_runs(
    path: FlightPath, segment_speeds: list[SegmentSpeed]
) -> list[_Run]:
    """The runs of timed segments that are no measurement, in their order.

    Without those whose way the next measured segment carries.
    """
    runs: list[_Run] = []
    run: list[SegmentSpeed] = []
    # A stand-in for the end of the path, which ends the last run
    end = SegmentSpeed(None, None, None, 0.0, 0.0)
    for index, segment in enumerate((*segment_speeds, end)):
        if _is_timed(segment) and not segment.valid:
            run.append(segment)
            continue
        if not run:
            continue
        length = sum(s.distance for s in run)
        distance = length - segment.carried_distance
        if distance > _NO_DISTANCE_KM:
            start = index - len(run)
            time = max(0.0, sum(s.time_delta for s in run) - segment.carried_time)
            jump = _offset_km(path[start], path[index])
            runs.append(_Run(start, index, distance, time, length, jump))
        run = []
    return runs


def _undoes_a_move(path: FlightPath, run: _Run) -> bool:
    """Whether a run is one way of an error whose other way was measured.

    The error went out, or comes back, slower than any aircraft is, so that
    way is no run. The track is then, within ``_MEASURED_ERROR_SECONDS``
    after the run, less than half its jump from where the run started, or it
    was as near to where the run ends within that time before it.
    """
    reach = hypot(*run.jump) / 2

    def meets(point: TrackPoint, indices: range) -> bool:
        start = path[indices.start].ts
        for index in indices:
            fix = path[index]
            if fix.ts is None or start is None:
                return False
            if abs(fix.ts - start) > _MEASURED_ERROR_SECONDS:
                return False
            if hypot(*_offset_km(point, fix)) < reach:
                return True
        return False

    return meets(path[run.start], range(run.end, len(path))) or meets(
        path[run.end], range(run.start, -1, -1)
    )


def _position_errors(path: FlightPath, runs: list[_Run]) -> set[int]:
    """The ``end`` of every run that is an error of the position.

    After a catch-up the track goes on from where it leads. An error is taken
    back: by the same run (a single fix that is off), by segments slow
    enough to be measured (``_undoes_a_move``), or by another run, which
    cancels it out. Of two runs the jumps are compared, not the places they
    lead to: the aircraft may have flown for minutes between them, and with
    an allowance for that way two catch-ups in a row read as an error.
    """
    errors = {
        run.end
        for run in runs
        if 2 * hypot(*run.jump) < run.length or _undoes_a_move(path, run)
    }
    far = [run for run in runs if hypot(*run.jump) >= _OUT_AND_BACK_KM]
    for index, out in enumerate(far):
        for later in range(index + 1, len(far)):
            back = far[later]
            left, returned = path[out.end].ts, path[back.start].ts
            if (
                left is None
                or returned is None
                or not 0 <= returned - left <= _OUT_AND_BACK_SECONDS
            ):
                break
            rest = hypot(out.jump[0] + back.jump[0], out.jump[1] + back.jump[1])
            if 2 * rest < min(hypot(*out.jump), hypot(*back.jump)):
                errors |= {out.end, back.end}
    return errors


def _moving_from(
    path: FlightPath, segment_speeds: list[SegmentSpeed], runs: list[_Run]
) -> int:
    """The first segment by whose end the aircraft was measured to move.

    By how far it got in ``_MOVING_SECONDS`` or more without a run: the
    jitter of fixes a fraction of a second apart reads as any speed. The
    number of segments when it never did.
    """
    after_runs = {run.end for run in runs}
    start = 0
    for index, segment in enumerate(segment_speeds):
        if not _is_timed(segment):
            start = index + 1
            continue
        if index in after_runs:
            start = index
        first, last = path[start].ts, path[index + 1].ts
        if not segment.valid or first is None or last is None:
            continue
        if last - first < _MOVING_SECONDS:
            continue
        moved = hypot(*_offset_km(path[start], path[index + 1]))
        if _knots(moved, last - first) > _MOVING_KNOTS:
            return index
        start = index + 1
    return len(segment_speeds)


def _hand_back_catch_ups(path: FlightPath, segment_speeds: list[SegmentSpeed]) -> None:
    """Give the way a stalled logger caught up on to where it stalled.

    A logger that loses its fix in flight repeats its last position for a
    minute, and then writes the kilometres it missed in no time, in one
    segment or a burst of them. The stall is a measurement (no distance in
    a long time) and the catch-up is none, so the window held the time
    without the distance: a steady flight at 100 kt read as 70.

    Others write them in one segment of up to half a minute, slow enough to
    be a measurement, and the window that holds it without the stall read as
    150. A segment of ``_MEASURED_CATCH_UP_KM`` or more that is faster than
    the limit below is no measurement either, if it can be handed back and
    is no gap in the recording.

    A run of timed segments that are no measurement is one catch-up. Its
    distance and time, less what the next measured segment carries, go with
    the segments before it, as far back as those were flown at less than
    half the speed of what they are put together with, a catch-up before
    this one with all it was put together with (see ``_hand_back``).

    A run that is a position error rather than a catch-up stays out, and
    nothing after it reaches back across it: one that is taken back (see
    ``_position_errors``), one from before the aircraft was measured to move
    (a receiver whose first position was off), and one that would make the
    speed there more than ``CATCH_UP_SPEED_MARGIN`` times the fastest the
    flight was measured at (a jammed receiver makes such by the dozen).
    Neither does a run reach across a gap in the recording (see
    ``outlasts_the_window``) or segments without times.
    """
    # As measured, before the first of them is handed back
    fastest = _fastest_knots(segment_speeds)
    for segment in segment_speeds:
        if (
            (segment.speed or 0.0) > _limit_knots(fastest)
            and segment.distance + segment.carried_distance >= _MEASURED_CATCH_UP_KM
            and not outlasts_the_window(segment)
        ):
            # It keeps its speed until it is handed back
            segment.valid = False
    runs = _unmeasured_runs(path, segment_speeds)
    if not runs:
        return
    moving_from = _moving_from(path, segment_speeds, runs)
    errors = _position_errors(path, runs)
    # The measured segments so far, the last one on top
    stretches: list[_Stretch] = []
    done = 0
    for run in runs:
        for segment in segment_speeds[done : run.start]:
            if not _is_timed(segment) or outlasts_the_window(segment):
                stretches.clear()
            elif segment.valid:
                stretches.append(_stretch_of(segment))
        done = run.end
        handed_back = False
        if run.end in errors or run.start <= moving_from:
            stretches.clear()
        else:
            handed_back = _hand_back(stretches, run.distance, run.time, fastest)
        for segment in segment_speeds[run.start : run.end]:
            if handed_back:
                segment.speed = None
            elif segment.speed is not None:
                segment.valid = True
                stretches.append(_stretch_of(segment))


def _stretch_of(segment: SegmentSpeed) -> _Stretch:
    return _Stretch(
        [segment],
        segment.distance + segment.carried_distance,
        segment.time_delta + segment.carried_time,
    )


def _limit_knots(fastest: float) -> float:
    """The most a catch-up may come to in a flight measured at ``fastest``."""
    return min(CATCH_UP_SPEED_MARGIN * fastest, MAX_GROUNDSPEED_KNOTS)


def _disturbed_before(
    stretches: list[_Stretch], distance: float, time: float, fastest: float
) -> int:
    """How many more of the last ``stretches`` a catch-up goes with.

    One that comes out faster than the ``fastest`` the flight was measured
    at caught up on more than the stall: the receiver was behind already
    where it wrote a few fixes between two of them. With those the two come
    to no more than that within ``SPEED_WINDOW_SECONDS``, or this says none.
    """
    count = 0
    for stretch in reversed(stretches):
        if _knots(distance, time) <= fastest:
            break
        distance += stretch.distance
        time += stretch.time
        count += 1
        if time > SPEED_WINDOW_SECONDS:
            return 0
    return count if _knots(distance, time) <= fastest else 0


def _hand_back(
    stretches: list[_Stretch], distance: float, time: float, fastest: float
) -> bool:
    """Put one catch-up together with the last of the ``stretches``.

    Their segments share its time by their own, and its distance so that they
    come to one groundspeed, which is at most ``_limit_knots``. One that is
    faster on its own already gets none: with a share by time, a segment
    that had moved while the others stood ended far above the limit. Only
    where the receiver was disturbed for longer (see ``_disturbed_before``)
    do all of them get the one groundspeed.

    False when there is nothing to put it together with, or it is too fast.
    """
    segments: list[SegmentSpeed] = []
    total_distance, total_time = distance, time
    while stretches and (
        2 * stretches[-1].distance * total_time < total_distance * stretches[-1].time
    ):
        stretch = stretches.pop()
        segments += stretch.segments
        total_distance += stretch.distance
        total_time += stretch.time
    if not segments:
        return False
    disturbed = (
        _disturbed_before(stretches, total_distance, total_time, fastest)
        if distance >= _MEASURED_CATCH_UP_KM
        else 0
    )
    for _ in range(disturbed):
        stretch = stretches.pop()
        segments += stretch.segments
        total_distance += stretch.distance
        total_time += stretch.time
    if _knots(total_distance, total_time) > _limit_knots(fastest):
        stretches.clear()
        return False
    for segment in segments:
        share = (segment.time_delta + segment.carried_time) / (total_time - time)
        segment.carried_time += time * share
        if disturbed:
            segment.carried_distance = total_distance * share - segment.distance
        segment.speed = _knots(
            segment.distance + segment.carried_distance,
            segment.time_delta + segment.carried_time,
        )
    stretches.append(_Stretch(segments, total_distance, total_time))
    if disturbed:
        return True
    # The slowest first, until the next one is faster than those before it
    # with all of the distance
    segments.sort(key=lambda segment: segment.speed or 0.0)
    slowest: list[SegmentSpeed] = []
    shared_distance, shared_time = distance, 0.0
    for segment in segments:
        if slowest and (segment.speed or 0.0) >= _knots(shared_distance, shared_time):
            break
        slowest.append(segment)
        shared_distance += segment.distance + segment.carried_distance
        shared_time += segment.time_delta + segment.carried_time
    for segment in slowest:
        share = (segment.time_delta + segment.carried_time) / shared_time
        segment.carried_distance = shared_distance * share - segment.distance
        segment.speed = _knots(shared_distance, shared_time)
    return True


def _fastest_knots(segment_speeds: list[SegmentSpeed]) -> float:
    """The highest groundspeed of a path over the window, 0 without one."""
    window = SpeedWindow(segment_speeds)
    return max(
        (window.groundspeed(timestamp) or 0.0 for timestamp in window.timestamps),
        default=0.0,
    )


def outlasts_the_window(segment: SegmentSpeed) -> bool:
    """Whether a segment lasts longer than ``SPEED_WINDOW_SECONDS``.

    Such a segment is a gap in the recording (a logger paused, a lost fix)
    or a logger that writes a fix every few minutes. It stays out of the
    window (see ``SpeedWindow``), where it would outweigh the minute around
    it.
    """
    return segment.time_delta > SPEED_WINDOW_SECONDS


class SpeedWindow:
    """Rolling window averages of groundspeed over the valid segments.

    Only valid segments take part (see ``SegmentSpeed``). A segment where
    the aircraft stood still is valid: leaving it out made the window
    average the speed of the moving time only, so a minute of holding
    followed by a minute at 100 kt averaged to 100 kt instead of 50.

    A segment longer than the window stays out (``outlasts_the_window``): a
    window holds the segments that start in it with all of their time, so
    a 30-minute pause after flying at 100 kt took the groundspeed of the
    minute before it down to a few knots.

    The segments are sorted by time and their distances and durations kept
    as running totals, so the sums over any window are two subtractions.
    Summing each window anew took time proportional to its width for every
    segment.
    """

    __slots__ = ("_distance_totals", "_time_totals", "timestamps")

    def __init__(self, segment_speeds: list[SegmentSpeed]) -> None:
        """Index the valid, timed segments of a path."""
        timed = sorted(
            (
                seg
                for seg in segment_speeds
                if seg.valid
                and seg.timestamp is not None
                and not outlasts_the_window(seg)
            ),
            key=lambda seg: seg.timestamp or 0.0,
        )
        self.timestamps = [seg.timestamp for seg in timed if seg.timestamp is not None]
        self._distance_totals = list(
            accumulate(
                (seg.distance + seg.carried_distance for seg in timed), initial=0.0
            )
        )
        self._time_totals = list(
            accumulate(
                (seg.time_delta + seg.carried_time for seg in timed), initial=0.0
            )
        )

    def __len__(self) -> int:
        """The number of segments in the window index."""
        return len(self.timestamps)

    def totals(self, current_timestamp: float) -> tuple[float, float]:
        """Distance (km) and time (s) of the segments around a timestamp.

        The window is ``SPEED_WINDOW_SECONDS`` wide and centered on
        ``current_timestamp``; it holds the segments that start within it.
        """
        half_window = SPEED_WINDOW_SECONDS / 2
        start = bisect_left(self.timestamps, current_timestamp - half_window)
        end = bisect_right(self.timestamps, current_timestamp + half_window)
        return (
            self._distance_totals[end] - self._distance_totals[start],
            self._time_totals[end] - self._time_totals[start],
        )

    def groundspeed(self, current_timestamp: float) -> float | None:
        """The average groundspeed in knots around a timestamp.

        None (unknown) when the window holds too little time or its average
        is implausible.
        """
        if not self.timestamps:
            return None
        window_distance, window_time = self.totals(current_timestamp)
        if window_time < MIN_SEGMENT_TIME_SECONDS:
            return None
        window_distance_nm = window_distance * KM_TO_NAUTICAL_MILES
        groundspeed_knots = (window_distance_nm / window_time) * SECONDS_PER_HOUR
        if groundspeed_knots > MAX_GROUNDSPEED_KNOTS:
            return None
        return groundspeed_knots


def calculate_fallback_groundspeed(
    path_distance_km: float, path_duration_seconds: float
) -> float | None:
    """The average groundspeed of a path, for segments without their own.

    One speed for all of them: a segment without times says nothing of how
    long it took. None (unknown) when the path has no duration or distance,
    or the average would be implausible.
    """
    if path_duration_seconds <= 0 or path_distance_km <= 0:
        return None
    speed = _knots(path_distance_km, path_duration_seconds)
    return speed if speed <= MAX_GROUNDSPEED_KNOTS else None
