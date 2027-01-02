"""Tests for helpers module."""

from datetime import UTC, datetime

import pytest

from flown.helpers import (
    calculate_duration_seconds,
    nan_to_none,
    normalize_timestamp_text,
    numeric_filename_key,
    packed_points,
    parse_iso_timestamp,
    parse_timestamp_epoch,
    stale_midnight_end,
    stale_midnight_stamps,
)
from flown.types import TrackPoint


class TestParseIsoTimestamp:
    def test_valid_zulu_time(self):
        result = parse_iso_timestamp("2025-03-15T14:30:00Z")
        assert result == datetime(2025, 3, 15, 14, 30, tzinfo=UTC)

    def test_valid_timezone_offset(self):
        result = parse_iso_timestamp("2025-03-15T14:30:00+01:00")
        assert result is not None
        offset = result.utcoffset()
        assert offset is not None
        assert offset.total_seconds() == 3600

    def test_seven_digit_fraction(self):
        result = parse_iso_timestamp("2025-02-04T10:02:15.5848380Z")
        assert result is not None
        assert result.microsecond == 584838

    @pytest.mark.parametrize(
        "value",
        [
            "not a timestamp",
            "2025-03-15",
            "",
            "15/03/2025",
            None,
            "2025-13-45T25:99:99Z",
        ],
    )
    def test_invalid_returns_none(self, value):
        assert parse_iso_timestamp(value) is None

    @pytest.mark.parametrize(
        "value",
        [
            "2025-02-04 10:35:01Z",
            "2025-02-04T10:35:01z",
            "2025-02-04 10:35:01z",
            " 2025-02-04T10:35:01Z ",
            "2025-02-04t10:35:01z",
        ],
    )
    def test_loose_forms_the_obfuscator_accepts(self, value):
        assert parse_iso_timestamp(value) == datetime(2025, 2, 4, 10, 35, 1, tzinfo=UTC)


class TestNormalizeTimestampText:
    @pytest.mark.parametrize(
        ("value", "expected"),
        [
            ("2025-02-04 10:35:01Z", "2025-02-04T10:35:01Z"),
            ("2025-02-04T10:35:01z", "2025-02-04T10:35:01Z"),
            ("2025-02-04t10:35:01z", "2025-02-04T10:35:01Z"),
            ("2025-02-04T10:35:01Z", "2025-02-04T10:35:01Z"),
            ("2025-02-04", "2025-02-04"),
            ("Log Start: 04 Feb 2025", "Log Start: 04 Feb 2025"),
        ],
    )
    def test_canonical_form(self, value, expected):
        assert normalize_timestamp_text(value) == expected


class TestParseTimestampEpoch:
    def test_zulu(self):
        assert parse_timestamp_epoch("1970-01-01T00:01:00Z") == 60.0

    def test_offset_is_applied(self):
        assert parse_timestamp_epoch("1970-01-01T01:00:00+01:00") == 0.0

    def test_naive_is_treated_as_utc(self):
        assert parse_timestamp_epoch("1970-01-01T00:00:10") == 10.0

    @pytest.mark.parametrize("value", ["invalid", "", None])
    def test_invalid_returns_none(self, value):
        assert parse_timestamp_epoch(value) is None


class TestCalculateDurationSeconds:
    def test_valid_duration(self):
        assert (
            calculate_duration_seconds("2025-03-15T14:00:00Z", "2025-03-15T16:30:00Z")
            == 9000
        )

    def test_same_timestamp(self):
        assert (
            calculate_duration_seconds("2025-03-15T14:00:00Z", "2025-03-15T14:00:00Z")
            == 0
        )

    def test_negative_duration(self):
        assert (
            calculate_duration_seconds("2025-03-15T16:00:00Z", "2025-03-15T14:00:00Z")
            == -7200
        )

    def test_naive_and_aware_mixed(self):
        assert (
            calculate_duration_seconds("2025-03-15T14:00:00", "2025-03-15T15:00:00Z")
            == 3600
        )

    @pytest.mark.parametrize(
        "start,end",
        [
            ("invalid", "2025-03-15T14:00:00Z"),
            ("2025-03-15T14:00:00Z", "invalid"),
            ("invalid", "also invalid"),
            (None, None),
            ("2025-03-15T14:00:00Z", None),
            (None, "2025-03-15T14:00:00Z"),
        ],
    )
    def test_invalid_inputs_give_zero(self, start, end):
        assert calculate_duration_seconds(start, end) == 0

    def test_one_day_duration(self):
        assert (
            calculate_duration_seconds("2025-03-15T00:00:00Z", "2025-03-16T00:00:00Z")
            == 86400
        )


class TestStaleMidnightStamps:
    MIDNIGHT = 1786838400.0  # 2026-08-16

    def _track(self, count, gap, interval=5):
        """``count`` stamps at midnight, and ten from ``gap`` seconds later."""
        midnight = self.MIDNIGHT
        rest = [midnight + gap + i * interval for i in range(10)]
        return [midnight] * count + rest

    @pytest.mark.parametrize("count", [1, 3])
    def test_a_long_gap_after_midnight(self, count):
        assert stale_midnight_stamps(self._track(count, 3600)) == count

    @pytest.mark.parametrize(
        "stamps",
        [
            [],
            [MIDNIGHT],
            [MIDNIGHT] * 3,
            # No usual interval to tell the gap by
            [MIDNIGHT, MIDNIGHT + 3600],
        ],
    )
    def test_too_few_stamps_to_tell(self, stamps):
        assert stale_midnight_stamps(stamps) == 0

    def test_no_gap(self):
        assert stale_midnight_stamps(self._track(1, 600)) == 0
        # A gap no longer than the others of a sparse trail
        assert stale_midnight_stamps(self._track(1, 900, interval=900)) == 0

    def test_no_midnight(self):
        stamps = self._track(1, 3600)
        assert stale_midnight_stamps([stamps[0] + 1, *stamps[1:]]) == 0

    def test_a_clock_that_ticks_from_midnight(self):
        ticks = [self.MIDNIGHT + second for second in range(3, 23)]
        rest = self._track(0, 3600)
        assert stale_midnight_stamps(ticks + rest) == 20
        # One of a later minute, and a run too long for a clock without a fix
        assert stale_midnight_stamps([ts + 60 for ts in ticks] + rest) == 0
        long = [self.MIDNIGHT + 60 * minute for minute in range(20)]
        assert stale_midnight_stamps(long + self._track(0, 7200)) == 0

    def test_the_midnight_of_the_zone_of_the_stamps(self):
        stamps = [ts - 7200 for ts in self._track(1, 3600)]
        assert stale_midnight_stamps(stamps) == 0
        assert stale_midnight_stamps(stamps, 7200) == 1

    def test_one_stamp_from_the_future_is_no_gap(self):
        stamps = [self.MIDNIGHT + 5 * i for i in range(20)]
        stamps[1] += 3600
        assert stale_midnight_stamps(stamps) == 0

    @pytest.mark.parametrize("end", [86399, 86400])
    def test_the_end_of_the_day(self, end):
        flight = self._track(0, 50_000)
        assert stale_midnight_end([*flight, *[self.MIDNIGHT + end] * 2]) == 2
        assert stale_midnight_end([*flight, self.MIDNIGHT + end - 60]) == 0
        # A landing then, with no gap before it
        landing = [self.MIDNIGHT + end - 5 * i for i in range(10, -1, -1)]
        assert stale_midnight_end(landing) == 0

    def test_the_end_of_a_day_after_an_obfuscated_start(self):
        shift = 138 * 86400.0
        flight = [self.MIDNIGHT + shift + 5 * i for i in range(10)]
        assert stale_midnight_end([*flight, self.MIDNIGHT + shift + 86400]) == 0

    def test_the_end_of_the_day_after_a_real_flight_on_january_first(self):
        """Its length would say when it began: only a start at midnight counts
        as an obfuscated one."""
        first = self.MIDNIGHT + 138 * 86400.0
        flight = [first + 10 * 3600 + 300 + 5 * i for i in range(10)]
        assert stale_midnight_end([*flight, first + 86399]) == 1

    @pytest.mark.parametrize(
        "text", ["0001-01-01T00:00:00+01:00", "9999-12-31T23:59:59-01:00"]
    )
    def test_a_day_outside_of_the_calendar_in_utc(self, text):
        """An empty date with an offset stopped the build (regression)."""
        ts = parse_timestamp_epoch(text)
        assert ts is not None
        assert stale_midnight_stamps([ts] * 5) == 0
        assert stale_midnight_end([ts] * 5) == 0

    def test_january_first_is_where_the_obfuscator_starts_a_flight(self):
        shift = 138 * 86400.0
        stamps = [ts + shift for ts in self._track(1, 3600)]
        first = datetime.fromtimestamp(stamps[0], UTC)
        assert (first.month, first.day) == (1, 1)
        assert stale_midnight_stamps(stamps) == 0


class TestNumericFilenameKey:
    def test_numeric_prefix_sorts_numerically(self):
        names = ["10_a.kml", "2_a.kml", "1_a.kml"]
        assert sorted(names, key=numeric_filename_key) == [
            "1_a.kml",
            "2_a.kml",
            "10_a.kml",
        ]

    def test_non_numeric_names_sort_after_numeric(self):
        names = ["b.kml", "3_a.kml", "a.kml"]
        assert sorted(names, key=numeric_filename_key) == ["3_a.kml", "a.kml", "b.kml"]

    def test_uses_basename(self):
        assert numeric_filename_key("/some/dir/7_x.kml") == (0, 7, "7_x.kml")


class TestPackedPoints:
    def test_the_fields_of_every_point_in_turn(self):
        points = [TrackPoint(50.0, 8.5, 120.0, 1.5), TrackPoint(51.0, 9.5)]
        packed = packed_points(points)
        assert packed.typecode == "d"
        assert packed[:6].tolist() == [50.0, 8.5, 120.0, 1.5, 51.0, 9.5]
        assert nan_to_none(packed[6:].tolist()) == [None, None]

    def test_no_points(self):
        assert packed_points([]).tolist() == []
