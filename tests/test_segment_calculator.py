"""Tests for segment_calculator module."""

from bisect import bisect_left, bisect_right
from pathlib import Path

import pytest

from flown.constants import (
    KM_TO_NAUTICAL_MILES,
    MAX_GROUNDSPEED_KNOTS,
    MIN_SEGMENT_TIME_SECONDS,
    SECONDS_PER_HOUR,
    SPEED_WINDOW_SECONDS,
)
from flown.helpers import parse_timestamp_epoch
from flown.segment_calculator import (
    SegmentSpeed,
    SpeedWindow,
    calculate_fallback_groundspeed,
    extract_segment_speeds,
    outlasts_the_window,
)
from flown.types import TrackPoint
from tests.conftest import parse_kml_coordinates

DATA_DIR = Path(__file__).parent.parent / "data"


def _pt(lat, lon, alt=100.0, ts=None):
    return TrackPoint(lat, lon, alt, parse_timestamp_epoch(ts) if ts else None)


class TestExtractSegmentSpeeds:
    def test_empty_and_single_point(self):
        assert extract_segment_speeds([], None) == []
        assert extract_segment_speeds([_pt(50.0, 8.5)], None) == []

    def test_path_without_timestamps(self):
        result = extract_segment_speeds([_pt(50.0, 8.5), _pt(51.0, 9.5)], None)
        assert len(result) == 1
        seg = result[0]
        assert seg.speed is None
        assert seg.timestamp is None
        assert seg.relative_time is None
        assert seg.time_delta == 0.0
        assert seg.distance > 0

    def test_path_with_timestamps(self):
        path = [
            _pt(50.0, 8.5, ts="2025-03-15T10:00:00Z"),
            _pt(51.0, 8.5, ts="2025-03-15T10:30:00Z"),
        ]
        seg = extract_segment_speeds(path, None)[0]
        assert seg.timestamp == path[0].ts
        assert seg.time_delta == 1800.0
        assert seg.speed == pytest.approx(seg.distance / 1.852 / 1800 * 3600, rel=1e-6)

    def test_distances_add_up_to_the_path_length(self):
        path = [_pt(50.0, 8.5), _pt(50.5, 9.0), _pt(51.0, 9.5)]
        segments = extract_segment_speeds(path, None)
        assert sum(s.distance for s in segments) == pytest.approx(
            segments[0].distance + segments[1].distance
        )
        assert segments[0].distance == pytest.approx(65.8, abs=0.5)

    def test_relative_time_from_path_start(self):
        path = [
            _pt(50.0, 8.5, ts="2025-03-15T10:00:00Z"),
            _pt(51.0, 8.5, ts="2025-03-15T10:30:00Z"),
        ]
        start = parse_timestamp_epoch("2025-03-15T09:59:00Z")
        assert extract_segment_speeds(path, start)[0].relative_time == 60.0

    def test_one_segment_per_pair_of_points(self):
        path = [
            _pt(50.0, 8.5, ts="2025-03-15T10:00:00Z"),
            _pt(50.5, 9.0, ts="2025-03-15T10:15:00Z"),
            _pt(51.0, 9.5, ts="2025-03-15T10:30:00Z"),
        ]
        assert [s.time_delta for s in extract_segment_speeds(path, None)] == [
            900.0,
            900.0,
        ]

    def test_unrealistic_speed_is_unknown(self):
        path = [
            _pt(50.0, 8.5, ts="2025-03-15T10:00:00Z"),
            _pt(60.0, 18.5, ts="2025-03-15T10:00:01Z"),
        ]
        seg = extract_segment_speeds(path, None)[0]
        assert seg.speed is None
        assert seg.valid is False

    def test_fast_aircraft_is_measured(self):
        """300 kt is a turboprop at cruise, not a glitch."""
        path = [
            _pt(50.0, 8.5, ts="2025-03-15T10:00:00Z"),
            _pt(50.0 + 5 * 1.852 / 111.195, 8.5, ts="2025-03-15T10:01:00Z"),
        ]
        seg = extract_segment_speeds(path, None)[0]
        assert seg.valid is True
        assert seg.speed == pytest.approx(300.0, rel=1e-3)

    def test_very_short_time_delta_ignored(self):
        path = [
            _pt(50.0, 8.5, ts="2025-03-15T10:00:00.000Z"),
            _pt(50.0, 8.5, ts="2025-03-15T10:00:00.001Z"),
        ]
        seg = extract_segment_speeds(path, None)[0]
        assert seg.speed is None
        assert seg.valid is False

    def test_standing_still_is_a_valid_measurement(self):
        path = [
            _pt(50.0, 8.5, ts="2025-03-15T10:00:00Z"),
            _pt(50.0, 8.5, ts="2025-03-15T10:01:00Z"),
        ]
        seg = extract_segment_speeds(path, None)[0]
        assert seg.speed == 0.0
        assert seg.valid is True

    def test_untimed_segment_is_not_valid(self):
        assert (
            extract_segment_speeds([_pt(50.0, 8.5), _pt(51.0, 9.5)], None)[0].valid
            is False
        )

    def test_partial_timestamp_data(self):
        path = [
            _pt(50.0, 8.5, ts="2025-03-15T10:00:00Z"),
            _pt(50.5, 9.0),
            _pt(51.0, 9.5, ts="2025-03-15T10:30:00Z"),
        ]
        result = extract_segment_speeds(path, None)
        assert [s.timestamp for s in result] == [None, None]


class TestShortSegments:
    """Fixes written twice under one whole second (or a hundredth apart)."""

    @staticmethod
    def _doubled_track(knots, seconds=60):
        """A fix every half second eastward, stamped with whole seconds."""
        metres = knots * 1852 / 3600 / 2
        points = []
        for half in range(seconds * 2):
            lon = 8.0 + half * metres / (111_320 * 0.6428)
            points.append(TrackPoint(50.0, lon, 500.0, 1_000_000.0 + half // 2))
        return points

    def test_their_distance_counts_with_the_next_measured_segment(self):
        segments = extract_segment_speeds(self._doubled_track(70.0), None)
        short = [s for s in segments if s.time_delta < MIN_SEGMENT_TIME_SECONDS]
        assert short
        assert all(not s.valid for s in short)
        measured = [s for s in segments if s.valid]
        assert all(s.carried_distance > 0 for s in measured[1:])
        assert measured[5].speed == pytest.approx(70.0, rel=0.02)

    def test_the_window_flies_at_the_real_speed(self):
        """It flew 69 kn; the window said 34 without the short segments."""
        segments = extract_segment_speeds(self._doubled_track(70.0), None)
        window = SpeedWindow(segments)
        middle = segments[len(segments) // 2].timestamp
        assert middle is not None
        assert window.groundspeed(middle) == pytest.approx(70.0, rel=0.02)

    def test_a_position_jump_after_them_carries_nothing(self):
        points = [
            TrackPoint(50.0, 8.0, 500.0, 0.0),
            TrackPoint(50.0, 8.001, 500.0, 0.0),
            # Five degrees in a second: no measurement, and nothing carried
            TrackPoint(55.0, 8.001, 500.0, 1.0),
        ]
        jump = extract_segment_speeds(points, None)[1]
        assert not jump.valid
        assert (jump.carried_distance, jump.carried_time) == (0.0, 0.0)

    def test_a_position_jump_among_them_leaves_the_next_segment_its_own(self):
        """A logger that froze writes a kilometre in no time when it catches
        up: carried, it made the good segment after it no measurement."""
        points = [
            TrackPoint(50.0, 8.0, 500.0, 0.0),
            TrackPoint(50.0, 8.014, 500.0, 0.0),
            # 200 m in 3 s, 130 kn
            TrackPoint(50.0, 8.0168, 500.0, 3.0),
        ]
        after = extract_segment_speeds(points, None)[1]
        assert after.valid
        assert after.speed == pytest.approx(130.0, rel=0.01)
        assert (after.carried_distance, after.carried_time) == (0.0, 0.0)


class TestCatchUps:
    """A logger that stalls in flight and catches up on the way in no time."""

    @staticmethod
    def _track(fixes):
        """A track from (seconds, metres flown east) of every fix."""
        return [
            TrackPoint(50.0, 8.0 + metres / (111_195 * 0.642788), 500.0, 1e6 + seconds)
            for seconds, metres in fixes
        ]

    @staticmethod
    def _speeds(path):
        """The groundspeed of every segment, as it is exported."""
        segments = extract_segment_speeds(path, None)
        window = SpeedWindow(segments)
        return [window.groundspeed(s.timestamp or 0.0) for s in segments]

    @classmethod
    def _stalled(cls, stalls, burst):
        """Ten minutes at 100 kt with a fix every five seconds, but for the
        times (seconds) of ``stalls`` without a position of their own, and
        the parts of the way the logger catches up in after them."""
        at = 100 * 1852 / SECONDS_PER_HOUR
        start, end = stalls[0], stalls[-1]
        fixes = [(float(t), at * t) for t in range(0, start + 1, 5)]
        fixes += [(t, at * start) for t in stalls[1:]]
        fixes += [
            (end + 0.05 * i, at * (start + (end - start) * part))
            for i, part in enumerate(burst, start=1)
        ]
        fixes += [(t, at * t) for t in range(end + 5, 601, 5)]
        return cls._track(fixes)

    @pytest.mark.parametrize(
        ("stalls", "burst"),
        [
            pytest.param([300, 340], [1.0], id="one jump"),
            pytest.param([300, 340], [0.3, 0.5, 0.9, 1.0], id="a burst"),
            pytest.param([300, 310, 316, 330, 332, 340], [1.0], id="five rows"),
            pytest.param([300, 310, 339, 340], [0.4, 1.0], id="a short last row"),
        ],
    )
    def test_a_stall_gets_the_way_caught_up_on(self, stalls, burst):
        """The steady 100 kt went down to 67 for two minutes (regression)."""
        speeds = self._speeds(self._stalled(stalls, burst))
        assert speeds == [pytest.approx(100.0, abs=1.0)] * len(speeds)

    def test_a_catch_up_in_two_parts_reaches_the_whole_stall(self):
        """The logger moved half the way, stood another second and moved
        the rest: that second alone cannot have flown it."""
        at = 100 * 1852 / SECONDS_PER_HOUR
        fixes = [(float(t), at * t) for t in range(0, 301, 5)]
        fixes += [(340, at * 300), (340.05, at * 320), (341, at * 320)]
        fixes += [(341.05, at * 341), *((t, at * t) for t in range(345, 601, 5))]
        speeds = self._speeds(self._track(fixes))
        assert speeds == [pytest.approx(100.0, abs=1.0)] * len(speeds)

    def test_a_catch_up_slow_enough_to_be_measured_is_one(self):
        """The logger all but stood for 35 s and flew the rest in 25 s, at 226
        kt: the window after it read as 126 (regression)."""
        at = 100 * 1852 / SECONDS_PER_HOUR
        fixes = [(float(t), at * t) for t in range(0, 301, 5)]
        fixes += [(335, at * 305), *((t, at * t) for t in range(360, 661, 5))]
        speeds = self._speeds(self._track(fixes))
        assert speeds == [pytest.approx(100.0, abs=1.0)] * len(speeds)

    def test_a_fast_segment_without_a_stall_before_it_stays_measured(self):
        """2 km further on within 25 s: nothing before it missed them."""
        at = 100 * 1852 / SECONDS_PER_HOUR
        fixes = [(float(t), at * t) for t in range(0, 301, 5)]
        fixes += [(float(t), at * t + 2000) for t in range(325, 626, 5)]
        segments = extract_segment_speeds(self._track(fixes), None)
        assert all(s.valid and s.carried_distance == 0.0 for s in segments)
        assert max(s.speed or 0.0 for s in segments) == pytest.approx(255.5, abs=1.0)

    def test_a_fast_gap_after_a_stall_stays_measured(self):
        """150 s without a fix, at 130 kt, after 40 s without a move: a gap is
        in no window, so its way would only count where the logger stood."""
        at = 100 * 1852 / SECONDS_PER_HOUR
        fixes = [(float(t), at * t) for t in range(0, 301, 5)]
        fixes += [(float(340 + t), at * (300 + 1.3 * t)) for t in (0, 150)]
        fixes += [(float(490 + t), at * (495 + t)) for t in range(5, 306, 5)]
        segments = extract_segment_speeds(self._track(fixes), None)
        assert all(s.valid and s.carried_distance == 0.0 for s in segments)

    def test_two_stalls_with_a_receiver_behind_between_them(self):
        """It caught up on four seconds too few after the first, and on them
        after the second: alone, that came to 120 kt (regression)."""
        at = 100 * 1852 / SECONDS_PER_HOUR
        # Measured at up to 104 kt before
        fixes = [(float(t), at * (1.04 * t - 12)) for t in range(0, 301, 5)]
        fixes += [(340, at * 300), (340.2, at * 336), (345, at * 341)]
        fixes += [(365, at * 341), (365.2, at * 365)]
        fixes += [(float(t), at * t) for t in range(370, 671, 5)]
        speeds = self._speeds(self._track(fixes))
        # From where the window holds nothing of the faster start
        assert speeds[-60:] == [pytest.approx(100.0, abs=0.5)] * 60
        assert max(speeds) == pytest.approx(104.0, abs=0.1)

    @pytest.mark.parametrize("kilometres", [2.0, 5.0, 50.0])
    @pytest.mark.parametrize("stalled", [0, 40])
    def test_a_position_error_stays_out(self, kilometres, stalled):
        """Faster than any aircraft, or than this one ever flew."""
        at = 100 * 1852 / SECONDS_PER_HOUR
        fixes = [(float(t), at * t) for t in range(0, 301, 5)]
        if stalled:
            fixes.append((300 + stalled, at * 300))
        off = at * 300 + (at * stalled) + kilometres * 1000
        end = 300 + stalled
        fixes += [(end + 0.05 + t, off + at * t) for t in range(0, 301, 5)]
        segments = extract_segment_speeds(self._track(fixes), None)
        assert all(s.carried_distance == 0.0 for s in segments)
        known = [speed for speed in self._speeds(self._track(fixes)) if speed]
        assert max(known) == pytest.approx(100.0, abs=1.0)

    def test_a_catch_up_goes_no_further_back_than_a_gap(self):
        """Three minutes without a fix are in no window, and say nothing of
        the segments before them."""
        at = 100 * 1852 / SECONDS_PER_HOUR
        fixes = [(float(t), at * t) for t in range(0, 301, 5)]
        fixes += [(480, at * 300), (480.05, at * 480)]
        fixes += [(t, at * t) for t in range(485, 781, 5)]
        segments = extract_segment_speeds(self._track(fixes), None)
        assert all(s.carried_distance == 0.0 for s in segments)

    # Seconds and knots: parked, taxiing, climbing, cruising, taxiing
    _PHASES = ((300, 0), (200, 10), (600, 65), (900, 120), (300, 10))

    @classmethod
    def _flight(cls, *errors, step=1):
        """A flight with a fix every ``step`` seconds, ``errors`` of which are
        (first second, second after the last, metres off to the side)."""
        path = []
        seconds, metres = 0, 0.0
        for length, knots in cls._PHASES:
            for _ in range(0, length, step):
                aside = sum(off for start, end, off in errors if start <= seconds < end)
                path.append(
                    TrackPoint(
                        50.0 + aside / 111_195,
                        8.0 + metres / (111_195 * 0.642788),
                        500.0,
                        1e6 + seconds,
                    )
                )
                metres += knots * 1852 / SECONDS_PER_HOUR * step
                seconds += step
        return path

    @pytest.mark.parametrize(
        "error",
        [
            pytest.param((900, 901, 1200), id="a single fix in the climb"),
            pytest.param((900, 905, 4000), id="a few fixes in the climb"),
            pytest.param((900, 905, 8000), id="a few fixes far off"),
            pytest.param((700, 900, 4000), id="for minutes of the climb"),
            pytest.param((400, 403, 4000), id="taxiing"),
            pytest.param((100, 160, 2000), id="parked"),
            pytest.param((0, 120, 4000), id="until the receiver settled"),
            pytest.param((2100, 2105, 4000), id="after the landing"),
        ],
    )
    def test_a_position_error_that_comes_back_is_not_flown(self, error):
        """The way out and back went to whatever was slower before it: a climb
        at 65 kt read as 155, a parked aircraft as 65 (regression)."""
        path = self._flight(error)
        segments = extract_segment_speeds(path, None)
        assert sum(not s.valid for s in segments) in (1, 2)
        assert all(s.carried_distance == 0.0 for s in segments)
        speeds = self._speeds(path)
        true_speeds = self._speeds(self._flight())
        assert speeds == [pytest.approx(speed, abs=1.0) for speed in true_speeds]

    @pytest.mark.parametrize("slow_way", ["out", "back"])
    def test_an_error_with_one_way_measured_is_not_flown(self, slow_way):
        """The receiver drifted 450 m off in 4 s, slower than 600 kt, and
        jumped back in no time, or the other way round."""
        fixes = [(float(t), 0.0) for t in range(0, 101, 5)]
        # The fix a second after the jump leaves no time to have flown it
        if slow_way == "out":
            fixes += [(104.0, 230.0), (108.0, 450.0), (116.0, 450.0)]
            fixes += [(116.05, 0.0), (117.0, 0.0)]
        else:
            fixes += [(100.05, 450.0), (101.0, 450.0), (108.0, 450.0)]
            fixes += [(112.0, 230.0), (116.0, 0.0)]
        fixes += [(float(t), 0.0) for t in range(120, 301, 5)]
        # Landed: it was measured to fly before
        at = 100 * 1852 / SECONDS_PER_HOUR
        flown = [(t - 300.0, at * (t - 300.0)) for t in range(0, 300, 5)]
        segments = extract_segment_speeds(self._track(flown + fixes), None)
        assert any(not s.valid for s in segments)
        assert all(s.carried_distance == 0.0 for s in segments)

    def test_short_catch_ups_on_opposite_legs_are_both_flown(self):
        """What a logger caught up on downwind and on final cancel each other
        out, but neither is an error."""
        at = 100 * 1852 / SECONDS_PER_HOUR
        fixes = []
        for t in range(0, 121, 5):
            fixes.append((float(t), at * t))
            if t in (30, 90):
                # Three seconds without a move, and the way of them at once
                fixes[-1] = (float(t), at * (t - 3))
                fixes += [(t + 0.05, at * t), (t + 0.2, at * (t + 0.2))]
        fixes = [(t, m if t < 60 else at * 120 - m) for t, m in fixes]
        speeds = self._speeds(self._track(fixes))
        assert speeds == [pytest.approx(100.0, abs=2.0)] * len(speeds)

    def test_a_stall_that_was_not_complete_comes_to_one_speed(self):
        """By their time alone, the row that had moved ended twice as fast as
        the others, and than the aircraft was ever measured."""
        at = 100 * 1852 / SECONDS_PER_HOUR
        fixes = [(float(t), at * t) for t in range(0, 301, 5)]
        # 40 s without a move, but for 200 m in 5 of them
        fixes += [(320, at * 300), (325, at * 300 + 200), (340, at * 300 + 200)]
        fixes += [(340.05, at * 340), *((t, at * t) for t in range(345, 601, 5))]
        segments = extract_segment_speeds(self._track(fixes), None)
        speeds = [s.speed for s in segments if s.valid]
        assert speeds == [pytest.approx(100.0, abs=2.0)] * len(speeds)

    def test_a_segment_as_fast_as_the_rest_gets_nothing(self):
        """The catch-up reached a row that moved, on the way back to a long
        stand: it keeps the speed it was measured at."""
        at = 100 * 1852 / SECONDS_PER_HOUR
        fixes = [(float(t), at * t) for t in range(0, 301, 5)]
        start = at * 300
        # 40 s without a move, 5 s at 80 kt, 5 s without one, then 2 km
        fixes += [(340, start), (345, start + 206), (350, start + 206)]
        fixes += [(350.05, start + 1206)]
        segments = extract_segment_speeds(self._track(fixes), None)
        stand, moved, stall = segments[-4:-1]
        assert moved.carried_distance == 0.0
        assert moved.speed == pytest.approx(80.0, abs=1.0)
        assert stand.speed == pytest.approx(stall.speed)
        assert stand.speed == pytest.approx(1000 / 45 * 3600 / 1852, abs=1.0)

    def test_the_way_and_the_time_add_up(self):
        path = self._stalled([300, 310, 316, 330, 332, 340], [0.3, 1.0])
        segments = extract_segment_speeds(path, None)
        measured = [s for s in segments if s.valid]
        assert sum(s.distance + s.carried_distance for s in measured) == pytest.approx(
            sum(s.distance for s in segments)
        )
        assert sum(s.time_delta + s.carried_time for s in measured) == pytest.approx(
            600.0
        )


class TestSpeedWindow:
    def test_empty(self):
        window = SpeedWindow([])
        assert len(window) == 0
        assert window.groundspeed(1000.0) is None

    def test_sorted_and_filtered(self):
        segments = [
            SegmentSpeed(200.0, None, 100.0, 1.0, 10.0, valid=True),
            SegmentSpeed(100.0, None, 0.0, 0.0, 10.0, valid=True),  # standing
            SegmentSpeed(None, None, None, 1.0, 10.0),  # no timestamp
            SegmentSpeed(150.0, None, None, 100.0, 1.0),  # implausible
            SegmentSpeed(50.0, None, 120.0, 1.0, 10.0, valid=True),
        ]
        window = SpeedWindow(segments)
        assert window.timestamps == [50.0, 100.0, 200.0]
        assert window.totals(100.0) == (1.0, 20.0)

    def test_standing_time_counts_in_the_window(self):
        """A minute standing still and a minute at 100 kt average to 50 kt."""
        one_minute_at_100_kt = 100 * 1.852 / 60  # km
        path = [
            _pt(50.0, 8.5, ts="2025-03-15T10:00:00Z"),
            _pt(50.0, 8.5, ts="2025-03-15T10:01:00Z"),
            _pt(50.0 + one_minute_at_100_kt / 111.195, 8.5, ts="2025-03-15T10:02:00Z"),
        ]
        segments = extract_segment_speeds(path, None)
        window = SpeedWindow(segments)
        timestamp = segments[1].timestamp
        assert timestamp is not None
        assert window.totals(timestamp)[1] == 120.0
        assert window.groundspeed(timestamp) == pytest.approx(50.0, rel=1e-3)

    def test_window_average(self):
        segments = [
            SegmentSpeed(1000.0, None, 0.0, 1.0, 30.0, valid=True),
            SegmentSpeed(1030.0, None, 0.0, 2.0, 30.0, valid=True),
            SegmentSpeed(5000.0, None, 0.0, 100.0, 1.0, valid=True),  # outside
        ]
        window = SpeedWindow(segments)
        assert window.totals(1010.0) == (3.0, 60.0)
        assert window.groundspeed(1010.0) == pytest.approx(3.0 / 1.852 / 60.0 * 3600)

    def test_unrealistic_window_speed_is_unknown(self):
        window = SpeedWindow([SegmentSpeed(1000.0, None, 0.0, 100.0, 1.0, True)])
        assert window.groundspeed(1000.0) is None

    def test_nothing_in_the_window_is_unknown(self):
        window = SpeedWindow([SegmentSpeed(1000.0, None, 1.0, 1.0, 60.0, True)])
        assert window.groundspeed(5000.0) is None

    def test_standing_still_is_zero_not_unknown(self):
        window = SpeedWindow([SegmentSpeed(1000.0, None, 0.0, 0.0, 60.0, True)])
        assert window.groundspeed(1000.0) == 0.0

    def test_a_long_gap_leaves_the_minute_before_it_alone(self):
        """A fix every second at 100 kt, then 30 minutes without one: the
        gap entered every window it started in with all of its time."""
        km_per_second = 100 * 1.852 / SECONDS_PER_HOUR
        segments = [
            SegmentSpeed(1000.0 + i, None, 100.0, km_per_second, 1.0, True)
            for i in range(120)
        ]
        gap = SegmentSpeed(1120.0, None, 0.0, 0.0, 1800.0, True)
        after = SegmentSpeed(2920.0, None, 100.0, km_per_second, 1.0, True)
        window = SpeedWindow([*segments, gap, after])

        assert outlasts_the_window(gap)
        assert not outlasts_the_window(segments[0])
        assert len(window) == 121
        for timestamp in (1060.0, 1090.0, 1119.0, 1120.0):
            assert window.groundspeed(timestamp) == pytest.approx(100.0)
        assert window.groundspeed(2920.0) == pytest.approx(100.0)

    def test_a_segment_as_long_as_the_window_stays_in_it(self):
        segment = SegmentSpeed(
            1000.0, None, 1.0, 1.0, float(SPEED_WINDOW_SECONDS), True
        )
        assert not outlasts_the_window(segment)
        assert len(SpeedWindow([segment])) == 1


def _windowed_groundspeed_before_prefix_sums(current, timed):
    """The window as it was computed before: a fresh sum over every window.

    ``timed`` are the valid segments, sorted by time.
    """
    timestamps = [s.timestamp for s in timed]
    if not timestamps:
        return None
    half = SPEED_WINDOW_SECONDS / 2
    distance = 0.0
    seconds = 0.0
    for seg in timed[
        bisect_left(timestamps, current - half) : bisect_right(
            timestamps, current + half
        )
    ]:
        distance += seg.distance + seg.carried_distance
        seconds += seg.time_delta + seg.carried_time
    if seconds < MIN_SEGMENT_TIME_SECONDS:
        return None
    speed = distance * KM_TO_NAUTICAL_MILES / seconds * SECONDS_PER_HOUR
    return None if speed > MAX_GROUNDSPEED_KNOTS else speed


@pytest.mark.repo_data
@pytest.mark.skipif(not DATA_DIR.is_dir(), reason="needs the data/ flights")
@pytest.mark.parametrize(
    "name", ["1_DEAGJ_DA20.kml", "41_DELGD_C182.kml", "100_DEAGJ_DA20.kml"]
)
def test_running_totals_match_summing_every_window(name):
    """The O(n) window gives the exported speeds of the O(n * w) one."""
    _, paths, _ = parse_kml_coordinates(str(DATA_DIR / name))
    compared = 0
    for path in paths:
        segments = extract_segment_speeds(path, None)
        window = SpeedWindow(segments)
        timed = sorted(
            (
                s
                for s in segments
                if s.valid and s.timestamp is not None and not outlasts_the_window(s)
            ),
            key=lambda s: s.timestamp or 0.0,
        )
        for seg in segments:
            if seg.timestamp is None:
                continue
            new = window.groundspeed(seg.timestamp)
            old = _windowed_groundspeed_before_prefix_sums(seg.timestamp, timed)
            assert (new is None) == (old is None)
            if new is not None and old is not None:
                assert new == pytest.approx(old, rel=1e-9, abs=1e-9)
                assert round(new, 1) == round(old, 1)
                compared += 1
    assert compared > 500


@pytest.mark.repo_data
@pytest.mark.skipif(not DATA_DIR.is_dir(), reason="needs the data/ flights")
@pytest.mark.parametrize(
    ("name", "knots"),
    [
        ("42_DELGD_C182.kml", 147),
        # 152, 158 and 165 with what the logger caught up on in the wrong place
        ("65_DEHYL_DA40.kml", 142),
        ("85_DELGD_C182.kml", 148),
        ("91_DELGD_C182.kml", 153),
    ],
)
def test_the_top_speed_of_a_disturbed_receiver(name, knots):
    """It cruised at 110 (flight 65) to 140 kt. Pinned, as a wrong spike or
    catch-up shows here first: after an intended change, check the new value
    against how far the flight got within the two minutes around it."""
    _, paths, _ = parse_kml_coordinates(str(DATA_DIR / name))
    segments = extract_segment_speeds(paths[0], None)
    window = SpeedWindow(segments)
    speeds = [window.groundspeed(s.timestamp) for s in segments if s.timestamp]
    assert round(max(speed for speed in speeds if speed is not None)) == knots


class TestCalculateFallbackGroundspeed:
    def test_the_average_of_the_path(self):
        speed = calculate_fallback_groundspeed(100.0, 3600.0)
        assert speed == pytest.approx(100.0 / 1.852)

    @pytest.mark.parametrize("args", [(100.0, 0.0), (0.0, 3600.0), (100.0, -100.0)])
    def test_invalid_inputs_are_unknown(self, args):
        assert calculate_fallback_groundspeed(*args) is None

    def test_unrealistic_speed_is_unknown(self):
        assert calculate_fallback_groundspeed(1000.0, 1.0) is None
