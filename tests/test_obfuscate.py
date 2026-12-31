"""Tests for KML date and timestamp obfuscation."""

import html
import logging
import os
import random
import re
import zipfile
from datetime import UTC, date, datetime, timedelta
from itertools import pairwise
from pathlib import Path
from unittest.mock import patch

import pytest
from hypothesis import example, given, settings
from hypothesis import strategies as st

import flown.obfuscate as obfuscate_module
from flown.aircraft import parse_aircraft_from_filename
from flown.date_tokens import (
    MOST_PASSES,
    dated_name,
    find_date_tokens,
    find_holiday_tokens,
    find_partial_date_tokens,
    find_time_tokens,
    find_weekday_tokens,
    flight_log_date,
    glider_year,
)
from flown.helpers import DATE_PATTERN
from flown.obfuscate import (
    GENERIC_CREATOR,
    NAME_YEAR_DATE_PATTERN,
    _extract_frac,
    _find_stray_dates,
    _list_kml_files,
    _scrubbed_text,
    check_directory,
    check_kml,
    main,
    obfuscate_kml_content,
    obfuscate_kml_file,
    obfuscate_kml_files,
    rename_charterware_files,
    rename_dated_files,
)
from tests.conftest import LINEAR_GROWTH, growth, parse_kml_file

SAMPLE_KML = """\
<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"
     xmlns:gx="http://www.google.com/kml/ext/2.2"
     creator="SkyDemon for iPhone v4.2.2.429">
  <Document>
    <name>SkyDemon Track Log</name>
    <Placemark>
      <name>Log Start: 04 Feb 2025 10:02 Z</name>
      <Point><coordinates>12.058459,51.550617,100</coordinates></Point>
    </Placemark>
    <Placemark>
      <name>EDAQ Halle-Oppin - EDAQ Halle-Oppin</name>
      <gx:Track>
        <when>2025-02-04T10:02:15.5848380Z</when>
        <gx:coord>12.058459 51.550617 100</gx:coord>
        <when>2025-02-04T10:02:20.5858380Z</when>
        <gx:coord>12.060145 51.550606 105</gx:coord>
        <when>2025-02-04T10:02:25.5868380Z</when>
        <gx:coord>12.055846 51.551740 110</gx:coord>
      </gx:Track>
    </Placemark>
    <Placemark>
      <name>Takeoff: 04 Feb 2025 10:08 Z</name>
      <Point><coordinates>12.058459,51.550617,100</coordinates></Point>
    </Placemark>
    <Placemark>
      <name>Landing: 04 Feb 2025 10:27 Z</name>
      <Point><coordinates>12.058459,51.550617,100</coordinates></Point>
    </Placemark>
    <Placemark>
      <name>Log Stop: 04 Feb 2025 10:31 Z</name>
      <Point><coordinates>12.058459,51.550617,100</coordinates></Point>
    </Placemark>
  </Document>
</kml>
"""

CHARTERWARE_KML = """\
<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <Placemark>
      <name>OE-AKI</name>
      <description>Flight Jan 12 2026 03:01PM path of OE-AKI</description>
      <TimeSpan><begin>2026-01-12T15:01:00Z</begin><end>2026-01-12T16:11:30Z</end></TimeSpan>
      <LineString><coordinates>16.25,47.96,232.8 16.26,47.97,240.0</coordinates>
      </LineString>
    </Placemark>
  </Document>
</kml>
"""

ROUTE_NAME_KML = """\
<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <Placemark>
      <name>EDDS to EDDP - 16 Aug 2026</name>
      <LineString><coordinates>9.22,48.68,300 12.23,51.42,300</coordinates></LineString>
    </Placemark>
  </Document>
</kml>
"""


def obfuscate_kml_directory(directory):
    """Obfuscate every KML file of a directory, as the command line does."""
    return obfuscate_module._obfuscate_listed_files(_list_kml_files(directory).files)


def _whens(content):
    return re.findall(r"<when>([^<]+)</when>", content)


def _track_kml(*whens):
    """A document with a gx:Track of these times, without its positions."""
    track = "".join(f"<when>{when}</when>" for when in whens)
    return f"<kml><Placemark><gx:Track>{track}</gx:Track></Placemark></kml>"


def _parse_utc(ts):
    dt = datetime.fromisoformat(ts)
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)


class TestObfuscateContent:
    def test_shifts_timestamps_to_midnight_on_jan_1(self):
        result = obfuscate_kml_content(SAMPLE_KML)
        assert result is not None
        # One shift of whole seconds: each timestamp keeps its fraction
        assert _whens(result) == [
            "2025-01-01T00:00:00.5848380Z",
            "2025-01-01T00:00:05.5858380Z",
            "2025-01-01T00:00:10.5868380Z",
        ]
        assert "2025-02-04" not in result
        assert "08:" not in result

    def test_preserves_time_deltas(self):
        result = obfuscate_kml_content(SAMPLE_KML)
        original = [_parse_utc(ts) for ts in _whens(SAMPLE_KML)]
        shifted = [_parse_utc(ts) for ts in _whens(result)]
        for (o1, o2), (s1, s2) in zip(
            pairwise(original), pairwise(shifted), strict=True
        ):
            assert (o2 - o1) == (s2 - s1)

    def test_strips_name_dates(self):
        result = obfuscate_kml_content(SAMPLE_KML)
        assert result is not None
        for label in ("Log Start", "Takeoff", "Landing", "Log Stop"):
            assert f"<name>{label}: 2025-01-01</name>" in result

    def test_preserves_route_name_document_name_and_coordinates(self):
        result = obfuscate_kml_content(SAMPLE_KML)
        assert result is not None
        assert "<name>EDAQ Halle-Oppin - EDAQ Halle-Oppin</name>" in result
        assert "<name>SkyDemon Track Log</name>" in result
        assert "12.058459 51.550617 100" in result
        assert "12.060145 51.550606 105" in result

    def test_replaces_creator_attribute(self):
        result = obfuscate_kml_content(SAMPLE_KML)
        assert result is not None
        assert f'creator="{GENERIC_CREATOR}"' in result
        assert "SkyDemon for iPhone" not in result

    def test_returns_none_for_no_timestamps(self):
        assert (
            obfuscate_kml_content("<kml><Document><name>t</name></Document></kml>")
            is None
        )

    def test_returns_none_for_already_obfuscated(self):
        result = obfuscate_kml_content(SAMPLE_KML)
        assert result is not None
        assert obfuscate_kml_content(result) is None

    def test_returns_none_for_unparsable_first_timestamp(self):
        assert obfuscate_kml_content("<kml><when>not-valid</when></kml>") is None

    def test_preserves_unparsable_inner_timestamps(self):
        kml = (
            "<kml><when>2025-02-04T10:02:15.0000000Z</when>"
            "<when>bad-timestamp</when>"
            "<when>2025-02-04T10:07:00.0000000Z</when></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert "<when>bad-timestamp</when>" in result
        assert "<when>2025-01-01T00:04:45.0000000Z</when>" in result


class TestTimezoneHandling:
    def test_naive_when_is_treated_as_utc(self):
        kml = (
            "<kml><when>2025-02-04T10:02:15</when>"
            "<when>2025-02-04T10:03:15</when></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert _whens(result) == ["2025-01-01T00:00:00Z", "2025-01-01T00:01:00Z"]

    def test_offset_when_is_converted_to_utc_z(self):
        kml = (
            "<kml><when>2025-02-04T12:02:15+02:00</when>"
            "<when>2025-02-04T12:07:15+02:00</when></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert _whens(result) == ["2025-01-01T00:00:00Z", "2025-01-01T00:05:00Z"]

    def test_fraction_kept_with_offset(self):
        kml = "<kml><when>2025-02-04T12:02:15.25+02:00</when></kml>"
        result = obfuscate_kml_content(kml)
        assert _whens(result) == ["2025-01-01T00:00:00.25Z"]

    def test_comma_fractions_are_kept(self):
        """ISO 8601 allows a comma: dropping its fraction changed the
        intervals of the flight."""
        kml = (
            "<kml><Placemark><when>2025-02-04T12:02:15,5Z</when>"
            "<when>2025-02-04T12:02:16,5Z</when>"
            "<when>2025-02-04T12:02:17Z</when></Placemark></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert _whens(result) == [
            "2025-01-01T00:00:00.5Z",
            "2025-01-01T00:00:01.5Z",
            "2025-01-01T00:00:02Z",
        ]
        assert obfuscate_kml_content(result) is None

    def test_timestamps_with_a_comment_inside_are_rewritten(self, tmp_path):
        """The parser reads past the comment, so the rewrite does too."""
        kml = (
            "<kml><Placemark><when>2025-02-04T12:<!-- local -->02:15Z</when>"
            "<when>2025-02-04T12:07:15Z</when></Placemark></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert _whens(result) == ["2025-01-01T00:00:00Z", "2025-01-01T00:05:00Z"]
        kml_file = tmp_path / "comment.kml"
        kml_file.write_text(kml.replace("2025-02-04", "2025-01-01"), encoding="utf-8")
        assert check_kml(kml_file)[0] == [
            "Flight does not start at 00:00:00 on Jan 1: 2025-01-01T12:02:15Z"
        ]

    def test_timestamps_with_a_processing_instruction_inside_are_rewritten(self):
        """The parser drops processing instructions like comments."""
        kml = (
            '<?xml version="1.0"?><kml><Placemark>'
            "<when>2025-02-04T12:<?x?>02:15Z</when>"
            "<when>2025-02-04T12:07:15Z</when></Placemark></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert _whens(result) == ["2025-01-01T00:00:00Z", "2025-01-01T00:05:00Z"]
        assert result.startswith('<?xml version="1.0"?>')

    def test_unshifted_offset_timestamp_is_written_in_utc(self, tmp_path):
        """Its local date would otherwise stay a day past the accepted window."""
        kml = (
            "<kml><Placemark><when>2025-01-01T00:00:00Z</when>"
            "<when>2025-01-04T01:00:00+02:00</when></Placemark></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert _whens(result) == ["2025-01-01T00:00:00Z", "2025-01-03T23:00:00Z"]
        kml_file = tmp_path / "offset.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    def test_obfuscated_timestamps_are_left_as_written(self):
        kml = (
            "<kml><when>2025-01-01T00:00:00.50Z</when>"
            "<when>2025-01-01T00:01:00</when></kml>"
        )
        assert obfuscate_kml_content(kml) is None

    def test_mixed_naive_and_aware_keep_deltas(self):
        kml = (
            "<kml><when>2025-02-04T10:02:15Z</when>"
            "<when>2025-02-04T10:07:15</when></kml>"
        )
        result = obfuscate_kml_content(kml)
        first, second = (_parse_utc(ts) for ts in _whens(result))
        assert second - first == timedelta(minutes=5)


class TestExtendedPatterns:
    def test_timespan_begin_end_shifted(self):
        result = obfuscate_kml_content(CHARTERWARE_KML)
        assert result is not None
        assert "<begin>2026-01-01T00:00:00Z</begin>" in result
        assert "<end>2026-01-01T01:10:30Z</end>" in result

    def test_description_date_lands_on_jan_1_at_midnight(self):
        result = obfuscate_kml_content(CHARTERWARE_KML)
        assert result is not None
        assert "Flight Jan 01 2026 12:00AM path of OE-AKI" in result
        assert "Jan 12" not in result
        assert "03:01PM" not in result

    def test_description_without_full_timestamps(self):
        kml = (
            "<kml><description>Flight Aug 16 2026 11:45PM path of D-EXYZ"
            "</description></kml>"
        )
        result = obfuscate_kml_content(kml)
        expected = (
            "<kml><description>Flight Jan 01 2026 12:00AM path of D-EXYZ"
            "</description></kml>"
        )
        assert result == expected

    def test_description_long_month_name_preserved(self):
        kml = "<kml><description>Flight August 16 2026 12:05PM x</description></kml>"
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert "Flight January 01 2026 12:00AM x" in result

    def test_route_name_date_shifted(self):
        result = obfuscate_kml_content(ROUTE_NAME_KML)
        assert result is not None
        assert "<name>EDDS to EDDP - 01 Jan 2026</name>" in result
        assert "16 Aug 2026" not in result

    def test_local_route_date_lands_on_jan_1_of_its_year(self, tmp_path):
        """A local date a day after the UTC <when> used to stay on Jan 2."""
        kml = (
            "<kml><name>EDDS to EDDP - 17 Aug 2026</name>"
            "<when>2026-08-16T23:30:00Z</when></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert "<name>EDDS to EDDP - 01 Jan 2026</name>" in result
        assert "<when>2026-01-01T00:00:00Z</when>" in result
        assert obfuscate_kml_content(result) is None
        kml_file = tmp_path / "route.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    def test_local_description_date_lands_on_jan_1_of_its_year(self):
        kml = (
            "<kml><description>Flight Jan 13 2026 12:30AM path of OE-AKI"
            "</description><TimeSpan><begin>2026-01-12T23:30:00Z</begin>"
            "</TimeSpan></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert "Flight Jan 01 2026 12:00AM" in result
        assert "<begin>2026-01-01T00:00:00Z</begin>" in result

    def test_namespace_prefixed_elements(self):
        kml = (
            '<kml:kml xmlns:kml="http://www.opengis.net/kml/2.2"><kml:Placemark>'
            "<kml:name>Log Start: 14 Jun 2025 09:12 Z</kml:name>"
            "<kml:name>EDDS to EDDP - 14 Jun 2025</kml:name>"
            '<kml:TimeSpan><kml:begin id="b">2025-06-14T09:12:00Z</kml:begin>'
            "<kml:end>2025-06-14T10:12:00Z</kml:end></kml:TimeSpan>"
            "</kml:Placemark></kml:kml>"
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert '<kml:begin id="b">2025-01-01T00:00:00Z</kml:begin>' in result
        assert "<kml:end>2025-01-01T01:00:00Z</kml:end>" in result
        assert "<kml:name>Log Start: 2025-01-01</kml:name>" in result
        assert "<kml:name>EDDS to EDDP - 01 Jan 2025</kml:name>" in result
        assert "06-14" not in result

    def test_flights_on_different_dates_each_land_on_jan_1(self, tmp_path):
        """One offset for the file turned the second flight into 2024-03-15."""
        kml = (
            "<kml><Placemark><TimeSpan><begin>2024-12-30T10:00:00Z</begin>"
            "<end>2024-12-30T11:00:00Z</end></TimeSpan></Placemark>"
            "<Placemark><TimeSpan><begin>2025-03-14T10:00:00Z</begin>"
            "<end>2025-03-14T11:30:00Z</end></TimeSpan></Placemark></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert re.findall(r"<(?:begin|end)>([^<]+)<", result) == [
            "2024-01-01T00:00:00Z",
            "2024-01-01T01:00:00Z",
            "2025-01-01T00:00:00Z",
            "2025-01-01T01:30:00Z",
        ]
        assert obfuscate_kml_content(result) is None
        kml_file = tmp_path / "two.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    def test_the_tracks_of_one_flight_keep_their_gaps(self, tmp_path):
        """One offset for the whole flight: its tracks keep order and gaps."""
        kml = (
            "<kml><Placemark><gx:Track><when>2025-06-14T09:40:10.5Z</when>"
            "<when>2025-06-14T10:05:00Z</when></gx:Track></Placemark>"
            "<Placemark><gx:Track><when>2025-06-14T10:50:00Z</when>"
            "<when>2025-06-14T11:30:30Z</when></gx:Track></Placemark></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert _whens(result) == [
            "2025-01-01T00:00:00.5Z",
            "2025-01-01T00:24:50Z",
            "2025-01-01T01:09:50Z",
            "2025-01-01T01:50:20Z",
        ]
        assert obfuscate_kml_content(result) is None
        kml_file = tmp_path / "tracks.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    def test_a_flight_keeps_its_intervals_across_days(self):
        kml = (
            "<kml><Placemark><when>2025-06-14T22:00:00Z</when>"
            "<when>2025-06-15T09:00:00Z</when>"
            "<when>2025-06-16T21:00:00Z</when></Placemark></kml>"
        )
        assert _whens(obfuscate_kml_content(kml)) == [
            "2025-01-01T00:00:00Z",
            "2025-01-01T11:00:00Z",
            "2025-01-02T23:00:00Z",
        ]

    def test_a_track_with_a_long_pause_never_runs_backwards(self, tmp_path):
        """Splitting it into two flights put the end before the start."""
        kml = (
            "<kml><Placemark><gx:Track>"
            "<when>2025-06-14T10:00:00Z</when><when>2025-06-14T11:00:00Z</when>"
            "<when>2025-06-18T08:00:00Z</when><when>2025-06-18T09:00:00Z</when>"
            "</gx:Track></Placemark></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert _whens(result) == [
            "2025-01-01T00:00:00Z",
            "2025-01-01T01:00:00Z",
            "2025-01-04T22:00:00Z",
            "2025-01-04T23:00:00Z",
        ]
        # Too long for the days after January 1st: the check fails closed
        kml_file = tmp_path / "paused.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0]

    def test_a_clock_wrong_at_the_start_does_not_hold_the_flight(self, tmp_path):
        """A logger's clock sits at its default date until the GPS fix.

        Those stamps are clock errors, as the parser has them, and the
        flight moves to January 1st without them.
        """
        kml = (
            "<kml><Placemark><gx:Track>"
            "<when>2000-01-01T00:00:00Z</when><when>2000-01-01T00:00:01Z</when>"
            "<when>2026-08-16T10:00:00Z</when><when>2026-08-16T10:01:00Z</when>"
            "<when>2026-08-16T10:02:00Z</when>"
            "</gx:Track></Placemark></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert _whens(result) == [
            "2000-01-01T00:00:00Z",
            "2000-01-01T00:00:01Z",
            "2026-01-01T00:00:00Z",
            "2026-01-01T00:01:00Z",
            "2026-01-01T00:02:00Z",
        ]
        kml_file = tmp_path / "clock.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    @pytest.mark.parametrize("hour", [9, 14, 23])
    def test_a_midnight_before_the_clock_is_set_moves_to_the_start(
        self, tmp_path, hour
    ):
        """Kept as the start, it left the time of day as the gap after it
        (regression), within FLIGHT_GAP of the flight or not."""
        kml = _track_kml(
            "2026-08-16T00:00:00Z",
            "2026-08-16T00:00:00Z",
            f"2026-08-16T{hour:02d}:30:00.5Z",
            f"2026-08-16T{hour:02d}:30:05.5Z",
            f"2026-08-16T{hour:02d}:30:10.5Z",
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert _whens(result) == [
            "2026-01-01T00:00:00Z",
            "2026-01-01T00:00:00Z",
            "2026-01-01T00:00:00.5Z",
            "2026-01-01T00:00:05.5Z",
            "2026-01-01T00:00:10.5Z",
        ]
        kml_file = tmp_path / "clock.kml"
        kml_file.write_text(kml, encoding="utf-8")
        assert check_kml(kml_file)[0]
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file) == ([], [])
        # A second run changes nothing
        assert obfuscate_kml_content(result) is None

    @pytest.mark.parametrize(
        "clock",
        [
            [f"00:00:{second:02d}Z" for second in range(20)],
            # A logger that writes its first point a few seconds in
            [f"00:00:{second:02d}Z" for second in range(5, 60, 5)],
            ["00:00:00.799Z", "00:00:01.799Z"],
            ["00:00:00.500Z"] * 3,
            ["00:00:00+02:00"] * 3,
        ],
        ids=["ticking", "late", "ticking-fraction", "fraction", "local"],
    )
    def test_a_clock_that_counts_from_midnight_until_it_is_set(self, tmp_path, clock):
        """The gap after it was the time of day, and the check passed."""
        zone = clock[0][-6:] if "+" in clock[0] else "Z"
        flight = [f"14:30:{second:02d}{zone}" for second in range(0, 60, 5)]
        kml = _track_kml(*(f"2026-08-16T{when}" for when in clock + flight))
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert _whens(result) == ["2026-01-01T00:00:00Z"] * len(clock) + [
            f"2026-01-01T00:00:{second:02d}Z" for second in range(0, 60, 5)
        ]
        assert obfuscate_kml_content(result) is None
        kml_file = tmp_path / "clock.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file) == ([], [])

    def test_a_real_start_near_midnight_is_kept(self, tmp_path):
        """A minute of taxiing three minutes after midnight and a long wait:
        the gap stays, and the check asks whether it is one."""
        kml = _track_kml(
            *(f"2026-08-16T00:03:{second:02d}Z" for second in range(0, 60, 5)),
            *(f"2026-08-16T03:00:{second:02d}Z" for second in range(0, 60, 5)),
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert _whens(result)[11:13] == ["2026-01-01T00:00:55Z", "2026-01-01T02:57:00Z"]
        kml_file = tmp_path / "wait.kml"
        kml_file.write_text(result, encoding="utf-8")
        violations, warnings = check_kml(kml_file)
        assert violations == []
        assert [warning[:24] for warning in warnings] == ["Track starts at midnight"]

    @pytest.mark.parametrize("position", [2, 6, 12])
    @pytest.mark.parametrize("day", ["16", "17"])
    def test_one_midnight_within_a_track_is_not_its_start(
        self, tmp_path, position, day
    ):
        """The track kept its time of day, counted from that midnight, or
        told it by the distance to the next one, and the check passed."""
        whens = [f"2026-08-16T14:30:{second:02d}Z" for second in range(0, 60, 5)]
        whens.insert(position, f"2026-08-{day}T00:00:00Z")
        moved = [f"2026-01-01T00:00:{second:02d}Z" for second in range(0, 60, 5)]
        moved.insert(position, moved[position - 1])
        result = obfuscate_kml_content(_track_kml(*whens))
        assert result is not None
        assert _whens(result) == moved
        assert obfuscate_kml_content(result) is None
        kml_file = tmp_path / "clock.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file) == ([], [])

    @pytest.mark.parametrize(
        ("before", "midnight", "violation"),
        [
            # As an earlier version left it
            ("14:30", "01T00:00", "Flight does not start at 00:00:00 on Jan 1: "),
            ("00:00", "02T00:00", "Time out of order, before the start of its track"),
        ],
    )
    def test_a_time_out_of_order_in_an_obfuscated_track_fails(
        self, tmp_path, before, midnight, violation
    ):
        whens = [f"2026-01-01T{before}:{second:02d}Z" for second in range(0, 60, 5)]
        whens.insert(6, f"2026-01-{midnight}:00Z")
        kml_file = tmp_path / "clock.kml"
        kml_file.write_text(_track_kml(*whens), encoding="utf-8")
        assert any(found.startswith(violation) for found in check_kml(kml_file)[0])
        assert obfuscate_kml_file(kml_file)
        assert check_kml(kml_file) == ([], [])

    def test_a_time_out_of_order_within_the_flight_stays(self):
        """It tells nothing the times around it do not."""
        kml = _track_kml(
            *(f"2026-01-01T00:00:{second:02d}Z" for second in (0, 5, 10, 7, 15, 20))
        )
        assert obfuscate_kml_content(kml) is None

    @pytest.mark.parametrize("end", ["16T23:59:59Z", "17T00:00:00Z"])
    def test_the_end_of_the_day_is_not_that_of_the_track(self, tmp_path, end):
        """It is as far from the start as that was from midnight."""
        kml = _track_kml(
            *(f"2026-08-16T14:30:{second:02d}Z" for second in range(0, 60, 5)),
            *[f"2026-08-{end}"] * 3,
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert _whens(result)[-4:] == ["2026-01-01T00:00:55Z"] * 4
        kml_file = tmp_path / "end.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file) == ([], [])

    def test_a_landing_at_midnight_is_kept(self):
        kml = _track_kml(
            *(f"2026-08-16T23:59:{second:02d}Z" for second in range(29, 60, 10))
        )
        assert _whens(obfuscate_kml_content(kml) or "")[-1] == "2026-01-01T00:00:30Z"

    def test_a_long_gap_before_the_end_of_an_obfuscated_track_is_warned_of(
        self, tmp_path
    ):
        kml_file = tmp_path / "end.kml"
        kml_file.write_text(
            _track_kml(
                *(f"2026-01-01T00:00:{second:02d}Z" for second in range(0, 60, 5)),
                "2026-01-01T09:29:59Z",
            ),
            encoding="utf-8",
        )
        violations, (warning,) = check_kml(kml_file)
        assert violations == []
        assert warning.startswith("Track ends long after the time before")
        assert warning.endswith("2026-01-01T09:29:59Z")

    @pytest.mark.parametrize(
        ("begin", "end", "warned"),
        [
            ("T14:30:00Z", "T23:59:59Z", True),
            ("T00:00:00Z", "T14:30:00Z", True),
            ("T00:00:00+02:00", "T14:30:00+02:00", True),
            # The whole day, and neither end
            ("T00:00:00Z", "T23:59:59Z", False),
            ("T14:30:00Z", "T15:30:00Z", False),
        ],
    )
    def test_a_span_to_one_end_of_the_day_is_warned_of(
        self, tmp_path, begin, end, warned, capsys
    ):
        """The rewrite keeps its length, and shows no more that it is one."""
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        kml_file.write_text(
            f"<kml><Placemark><TimeSpan><begin>2026-08-16{begin}</begin>"
            f"<end>2026-08-16{end}</end></TimeSpan><LineString/></Placemark></kml>",
            encoding="utf-8",
        )
        message = "TimeSpan starts or ends at midnight"
        warnings = check_kml(kml_file)[1]
        assert [warning.startswith(message) for warning in warnings] == [True] * warned
        assert obfuscate_kml_file(kml_file)
        assert (message in capsys.readouterr().err) is warned
        assert check_kml(kml_file) == ([], [])

    def test_a_midnight_another_track_flew_through_stays_its_own(self):
        """The stamp of the second track is a stale one, that of the first is
        a fix: each goes with its own flight."""
        night = [f"2026-08-15T23:59:{s}Z" for s in (50, 55)] + ["2026-08-16T00:00:00Z"]
        day = ["2026-08-16T00:00:00Z"] + [
            f"2026-08-16T14:30:{s}Z" for s in ("00", "05", "10")
        ]
        kml = _track_kml(*night).replace("</kml>", "") + _track_kml(*day).replace(
            "<kml>", ""
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert _whens(result) == [
            "2026-01-01T00:00:00Z",
            "2026-01-01T00:00:05Z",
            "2026-01-01T00:00:10Z",
            "2026-01-01T00:00:00Z",
            "2026-01-01T00:00:00Z",
            "2026-01-01T00:00:05Z",
            "2026-01-01T00:00:10Z",
        ]
        assert obfuscate_kml_content(result) is None

    def test_a_long_gap_after_the_start_of_an_obfuscated_track_is_warned_of(
        self, tmp_path
    ):
        """A gap of the recording there or, from an earlier version, the time
        of day of the flight: only a person can tell."""
        kml = _track_kml(
            "2026-01-01T00:00:00Z",
            "2026-01-01T14:30:00Z",
            "2026-01-01T14:30:05Z",
            "2026-01-01T14:30:10Z",
        )
        assert obfuscate_kml_content(kml) is None
        kml_file = tmp_path / "gap.kml"
        kml_file.write_text(kml, encoding="utf-8")
        violations, warnings = check_kml(kml_file)
        assert violations == []
        (warning,) = warnings
        assert warning.startswith("Track starts at midnight, long before")
        assert "2026-01-01T14:30:00Z" in warning
        # A gap of an hour, and a trail with a fix every three hours
        for whens in (
            ("00:00:00", "01:00:00", "01:00:05", "01:00:10"),
            ("00:00:00", "03:00:00", "06:00:00", "09:00:00"),
        ):
            kml = _track_kml(*(f"2026-01-01T{when}Z" for when in whens))
            kml_file.write_text(kml, encoding="utf-8")
            assert check_kml(kml_file) == ([], [])

    def test_a_flight_on_new_years_day_stays_in_its_year(self, tmp_path):
        """Eight hours after a flight across midnight it still is 2026's."""

        def placemark(*whens):
            return (
                "<Placemark><gx:Track>"
                + "".join(f"<when>{when}</when>" for when in whens)
                + "</gx:Track></Placemark>"
            )

        kml = (
            "<kml>"
            + placemark("2025-12-30T14:00:00Z", "2025-12-30T15:00:00Z")
            + placemark("2025-12-31T23:40:00Z", "2026-01-01T00:40:00Z")
            + placemark("2026-01-01T09:00:00Z", "2026-01-01T10:00:00Z")
            + placemark("2026-01-03T12:00:00Z")
            + "</kml>"
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        # Four flights, each at midnight on January 1st of its year; the
        # two of each year overlap now and count as one on the next run
        assert _whens(result) == [
            "2025-01-01T00:00:00Z",
            "2025-01-01T01:00:00Z",
            "2025-01-01T00:00:00Z",
            "2025-01-01T01:00:00Z",
            "2026-01-01T00:00:00Z",
            "2026-01-01T01:00:00Z",
            "2026-01-01T00:00:00Z",
        ]
        assert obfuscate_kml_content(result) is None
        kml_file = tmp_path / "new_year.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    def test_one_recording_across_new_year_is_not_split(self):
        kml = (
            "<kml><when>2025-12-31T23:59:50Z</when>"
            "<when>2026-01-01T00:00:05Z</when></kml>"
        )
        assert _whens(obfuscate_kml_content(kml)) == [
            "2025-01-01T00:00:00Z",
            "2025-01-01T00:00:15Z",
        ]

    @pytest.mark.parametrize(
        "body",
        [
            # Two Placemarks, 20 minutes apart
            (
                "<Placemark><gx:Track>{first}</gx:Track></Placemark>"
                "<Placemark><gx:Track>{second}</gx:Track></Placemark>"
            ),
            # Two tracks of one Placemark, each a path of its own
            (
                "<Placemark><gx:Track>{first}</gx:Track>"
                "<gx:Track>{second}</gx:Track></Placemark>"
            ),
            # Tracks outside a Placemark are paths too
            "<gx:Track>{first}</gx:Track><gx:Track>{second}</gx:Track>",
        ],
    )
    def test_every_track_keeps_the_year_the_parser_gives_it(self, tmp_path, body):
        """A track that starts after New Year must not move into the year before."""

        def track(*whens):
            return "".join(
                f"<when>{when}</when><gx:coord>{12 + i * 0.01} 51 300</gx:coord>"
                for i, when in enumerate(whens)
            )

        kml = (
            '<kml xmlns="http://www.opengis.net/kml/2.2" '
            'xmlns:gx="http://www.google.com/kml/ext/2.2"><Document>'
            + body.format(
                first=track("2024-12-31T23:30:00Z", "2024-12-31T23:50:00Z"),
                second=track("2025-01-01T00:10:00Z", "2025-01-01T00:30:00Z"),
            )
            + "</Document></kml>"
        )
        kml_file = tmp_path / "new_year.kml"
        kml_file.write_text(kml, encoding="utf-8")
        before = [meta["year"] for meta in parse_kml_file(str(kml_file))[2]]

        result = obfuscate_kml_content(kml)
        assert result is not None
        kml_file.write_text(result, encoding="utf-8")

        assert before == [2024, 2025]
        assert [meta["year"] for meta in parse_kml_file(str(kml_file))[2]] == before
        assert _whens(result) == [
            "2024-01-01T00:00:00Z",
            "2024-01-01T00:20:00Z",
            "2025-01-01T00:00:00Z",
            "2025-01-01T00:20:00Z",
        ]
        assert check_kml(kml_file)[0] == []

    def test_line_strings_across_new_year_keep_their_years(self, tmp_path):
        """A LineString takes the year of its Placemark's TimeSpan."""

        def line(begin, end, lon):
            return (
                f"<Placemark><name>EDAQ - EDDC</name><TimeSpan><begin>{begin}"
                f"</begin><end>{end}</end></TimeSpan><LineString><coordinates>"
                f"{lon},51,300 {lon + 0.1},51.1,400</coordinates></LineString>"
                "</Placemark>"
            )

        kml = (
            '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>'
            + line("2024-12-31T23:30:00Z", "2024-12-31T23:50:00Z", 12)
            + line("2025-01-01T00:10:00Z", "2025-01-01T00:30:00Z", 13)
            + "</Document></kml>"
        )
        kml_file = tmp_path / "lines.kml"
        kml_file.write_text(kml, encoding="utf-8")
        before = [meta["year"] for meta in parse_kml_file(str(kml_file))[2]]

        result = obfuscate_kml_content(kml)
        assert result is not None
        kml_file.write_text(result, encoding="utf-8")

        assert before == [2024, 2025]
        assert [meta["year"] for meta in parse_kml_file(str(kml_file))[2]] == before
        assert check_kml(kml_file)[0] == []

    def test_a_multi_track_then_a_track_across_new_year(self, tmp_path):
        """The tracks of a gx:MultiTrack are one track, the one after another."""
        kml = (
            '<kml xmlns="http://www.opengis.net/kml/2.2" '
            'xmlns:gx="http://www.google.com/kml/ext/2.2"><Document>'
            "<Placemark><gx:MultiTrack>"
            "<gx:Track><when>2024-12-31T23:00:00Z</when>"
            "<gx:coord>12 51 300</gx:coord><when>2024-12-31T23:10:00Z</when>"
            "<gx:coord>12.1 51 400</gx:coord></gx:Track>"
            "<gx:Track><when>2024-12-31T23:30:00Z</when>"
            "<gx:coord>12.2 51 400</gx:coord><when>2024-12-31T23:40:00Z</when>"
            "<gx:coord>12.3 51 300</gx:coord></gx:Track>"
            "</gx:MultiTrack></Placemark>"
            "<Placemark><gx:Track><when>2025-01-01T00:10:00Z</when>"
            "<gx:coord>13 51 300</gx:coord><when>2025-01-01T00:30:00Z</when>"
            "<gx:coord>13.1 51 400</gx:coord></gx:Track></Placemark>"
            "</Document></kml>"
        )
        kml_file = tmp_path / "multi.kml"
        kml_file.write_text(kml, encoding="utf-8")
        before = [meta["year"] for meta in parse_kml_file(str(kml_file))[2]]

        result = obfuscate_kml_content(kml)
        assert result is not None
        kml_file.write_text(result, encoding="utf-8")

        assert before == [2024, 2025]
        assert [meta["year"] for meta in parse_kml_file(str(kml_file))[2]] == before
        assert _whens(result) == [
            "2024-01-01T00:00:00Z",
            "2024-01-01T00:10:00Z",
            "2024-01-01T00:30:00Z",
            "2024-01-01T00:40:00Z",
            "2025-01-01T00:00:00Z",
            "2025-01-01T00:20:00Z",
        ]
        assert check_kml(kml_file)[0] == []

    def test_a_marker_after_new_year_joins_the_flight_before(self, tmp_path):
        """A point marker's TimeStamp is no track: it moves with its flight.

        To the end of the track, as its distance from it could say when the
        flight was (a marker at the midnight after it).
        """
        kml = (
            '<kml xmlns="http://www.opengis.net/kml/2.2" '
            'xmlns:gx="http://www.google.com/kml/ext/2.2"><Document>'
            "<Placemark><gx:Track><when>2024-12-31T22:00:00Z</when>"
            "<gx:coord>12 51 300</gx:coord><when>2024-12-31T23:55:00Z</when>"
            "<gx:coord>13 51 300</gx:coord></gx:Track></Placemark>"
            "<Placemark><name>Landing</name>"
            "<TimeStamp><when>2025-01-01T00:05:00Z</when></TimeStamp>"
            "<Point><coordinates>13,51,300</coordinates></Point></Placemark>"
            "</Document></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert _whens(result) == [
            "2024-01-01T00:00:00Z",
            "2024-01-01T01:55:00Z",
            "2024-01-01T01:55:00Z",
        ]
        kml_file = tmp_path / "marker.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    def test_a_multi_track_across_new_year_stays_in_one_piece(self):
        """The parser makes one path of it, in the year it started in."""
        kml = (
            "<kml><Placemark><gx:MultiTrack>"
            "<gx:Track><when>2024-12-31T23:30:00Z</when></gx:Track>"
            "<gx:Track><when>2025-01-01T00:10:00Z</when></gx:Track>"
            "</gx:MultiTrack></Placemark></kml>"
        )
        assert _whens(obfuscate_kml_content(kml)) == [
            "2024-01-01T00:00:00Z",
            "2024-01-01T00:40:00Z",
        ]

    def test_a_flight_past_utc_midnight_stays_in_one_piece(self, tmp_path):
        kml = (
            "<kml><Placemark><gx:Track><when>2025-06-14T18:00:00Z</when>"
            "<when>2025-06-14T19:00:00Z</when></gx:Track></Placemark>"
            "<Placemark><gx:Track><when>2025-06-16T23:30:00Z</when>"
            "<when>2025-06-16T23:59:00Z</when><when>2025-06-17T00:10:00Z</when>"
            "<when>2025-06-17T00:30:00Z</when></gx:Track></Placemark></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert _whens(result) == [
            "2025-01-01T00:00:00Z",
            "2025-01-01T01:00:00Z",
            "2025-01-01T00:00:00Z",
            "2025-01-01T00:29:00Z",
            "2025-01-01T00:40:00Z",
            "2025-01-01T01:00:00Z",
        ]
        assert obfuscate_kml_content(result) is None
        kml_file = tmp_path / "evening.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    def test_timestamps_beyond_the_window_start_a_new_flight(self):
        kml = (
            "<kml><when>2025-06-14T22:00:00Z</when>"
            "<when>2025-06-17T00:00:00Z</when></kml>"
        )
        assert _whens(obfuscate_kml_content(kml)) == [
            "2025-01-01T00:00:00Z",
            "2025-01-01T00:00:00Z",
        ]

    def test_date_only_first_when_does_not_block_the_track(self, tmp_path):
        kml = (
            "<kml><Placemark><TimeStamp><when>2025-06-14</when></TimeStamp>"
            "</Placemark><Placemark><gx:Track><when>2025-06-14T09:12:00Z</when>"
            "<gx:coord>9 48 300</gx:coord></gx:Track></Placemark></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert _whens(result) == ["2025-01-01", "2025-01-01T00:00:00Z"]
        kml_file = tmp_path / "date_only.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    @pytest.mark.parametrize(
        "when,expected",
        [
            ("2025-06-14+02:00", "2025-01-01+02:00"),
            ("2025-06", "2025-01"),
            ("2025-06Z", "2025-01Z"),
            ("2025", "2025"),
        ],
    )
    def test_dates_without_time(self, when, expected):
        result = obfuscate_kml_content(f"<kml><when>{when}</when></kml>")
        assert _whens(result or f"<when>{when}</when>") == [expected]

    def test_creator_is_replaced_without_any_date(self):
        result = obfuscate_kml_content('<kml creator="SkyDemon"><name>x</name></kml>')
        assert result == f'<kml creator="{GENERIC_CREATOR}"><name>x</name></kml>'

    def test_single_quoted_creator_is_replaced(self):
        result = obfuscate_kml_content("<kml creator='SkyDemon'><name>x</name></kml>")
        assert result == f"<kml creator='{GENERIC_CREATOR}'><name>x</name></kml>"

    def test_a_creator_with_spaces_around_its_sign_is_replaced(self):
        kml = '<kml creator = "SkyDemon SN42"><name>x</name></kml>'
        assert "SkyDemon SN42" not in (obfuscate_kml_content(kml) or kml)

    def test_all_patterns_are_idempotent(self):
        for kml in (SAMPLE_KML, CHARTERWARE_KML, ROUTE_NAME_KML):
            once = obfuscate_kml_content(kml)
            assert once is not None
            assert obfuscate_kml_content(once) is None


class TestRewriteGaps:
    """Shapes the check flagged but the rewrite used to leave to the user."""

    @pytest.mark.parametrize(
        "name",
        [
            "Takeoff: 14 Mar 2024 09:12:05 Z",
            "Takeoff: 4 Mar 2024 09:12 Z",
            "Log Stop: 4 Mar 2024 09:12:05 Z",
        ],
    )
    def test_marker_names_with_seconds_or_a_single_digit_day(self, name):
        result = obfuscate_kml_content(f"<kml><name>{name}</name></kml>")
        label = name.split(":")[0]
        assert result == f"<kml><name>{label}: 2024-01-01</name></kml>"

    @pytest.mark.parametrize(
        "when,expected",
        [
            ("2024-03-14 09:12:00", "2024-01-01T00:00:00Z"),
            ("2024-03-14T09:12:00z", "2024-01-01T00:00:00Z"),
            ("<![CDATA[2024-03-14T09:12:00Z]]>", "2024-01-01T00:00:00Z"),
            ("<![CDATA[ 2024-03-14 09:12:00.5z ]]>", "2024-01-01T00:00:00.5Z"),
        ],
    )
    def test_loose_timestamps_are_rewritten_in_the_canonical_form(
        self, tmp_path, when, expected
    ):
        result = obfuscate_kml_content(f"<kml><when>{when}</when></kml>")
        assert result == f"<kml><when>{expected}</when></kml>"
        kml_file = tmp_path / "t.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    def test_loose_timestamp_at_midnight_on_jan_1_is_normalized(self):
        """The parsers read the canonical form; the time does not move."""
        result = obfuscate_kml_content(
            "<kml><when>2025-01-01 00:00:00</when>"
            "<when>2025-01-01 00:10:00</when></kml>"
        )
        assert result == (
            "<kml><when>2025-01-01T00:00:00Z</when>"
            "<when>2025-01-01T00:10:00Z</when></kml>"
        )

    def test_route_name_with_a_single_digit_day(self):
        result = obfuscate_kml_content(
            "<kml><name>EDDS to EDDP - 6 Aug 2026</name></kml>"
        )
        assert result == "<kml><name>EDDS to EDDP - 01 Jan 2026</name></kml>"

    def test_description_with_a_single_digit_hour(self):
        result = obfuscate_kml_content(
            "<kml><description>Flight Jan 12 2026 3:01PM path</description></kml>"
        )
        assert result == (
            "<kml><description>Flight Jan 01 2026 12:00AM path</description></kml>"
        )


class TestObfuscateFile:
    def test_a_cut_off_track_moves_like_a_whole_one(self, tmp_path):
        """A logger whose battery ran out: the parser reads what comes
        before the cut (see parser._parse_kml_tree), which starts at
        midnight on January 1st like the flight of a whole file."""
        whens = "".join(
            f"<when>2025-06-01T10:{i // 60:02d}:{i % 60:02d}Z</when>\n"
            for i in range(100)
        )
        coords = "".join(
            f"<gx:coord>8.{i:04d} 50.0 {500 + i}</gx:coord>\n" for i in range(60)
        )
        kml_file = tmp_path / "cut.kml"
        kml_file.write_text(
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<kml xmlns="http://www.opengis.net/kml/2.2" '
            'xmlns:gx="http://www.google.com/kml/ext/2.2">\n'
            f"<Placemark><gx:Track>\n{whens}{coords}<gx:coord>8.00",
            encoding="utf-8",
        )

        assert obfuscate_kml_file(kml_file) is True

        assert check_kml(kml_file)[0] == []
        _, paths, _ = parse_kml_file(str(kml_file))
        assert len(paths[0]) == 60
        assert paths[0][0].ts == datetime(2025, 1, 1, tzinfo=UTC).timestamp()

    def test_crlf_line_endings_are_kept(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_bytes(SAMPLE_KML.replace("\n", "\r\n").encode())
        assert obfuscate_kml_file(kml_file) is True
        content = kml_file.read_bytes()
        assert b"2025-01-01T00:00:00.5848380Z</when>\r\n" in content
        assert content.count(b"\r\n") == SAMPLE_KML.count("\n")

    @pytest.mark.skipif(
        hasattr(os, "geteuid") and os.geteuid() == 0,
        reason="root may write read-only files",
    )
    def test_read_only_file_is_reported_not_replaced(self, tmp_path, capsys):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(SAMPLE_KML, encoding="utf-8")
        kml_file.chmod(0o444)
        try:
            assert obfuscate_kml_file(kml_file) is False
            assert kml_file.read_text(encoding="utf-8") == SAMPLE_KML
            assert kml_file.stat().st_mode & 0o777 == 0o444
        finally:
            kml_file.chmod(0o644)
        assert "not writable" in capsys.readouterr().err

    def test_symlink_is_not_replaced(self, tmp_path, capsys):
        target = tmp_path / "flight.kml.orig"
        target.write_text(SAMPLE_KML, encoding="utf-8")
        link = tmp_path / "flight.kml"
        link.symlink_to(target)

        assert obfuscate_kml_file(link) is False

        assert link.is_symlink()
        assert target.read_text(encoding="utf-8") == SAMPLE_KML
        assert "symlinks are not allowed" in capsys.readouterr().err

    def test_modifies_file_in_place_atomically(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(SAMPLE_KML, encoding="utf-8")
        kml_file.chmod(0o640)

        with patch("flown.cache.os.replace", wraps=os.replace) as mock_replace:
            assert obfuscate_kml_file(kml_file) is True

        mock_replace.assert_called_once()
        tmp_name, target = mock_replace.call_args[0]
        assert Path(tmp_name).parent == tmp_path
        assert Path(target) == kml_file
        assert "2025-01-01T00:00:00" in kml_file.read_text(encoding="utf-8")
        assert sorted(p.name for p in tmp_path.iterdir()) == ["test.kml"]
        assert kml_file.stat().st_mode & 0o777 == 0o640

    def test_idempotent(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(SAMPLE_KML, encoding="utf-8")
        assert obfuscate_kml_file(kml_file) is True
        first_content = kml_file.read_text(encoding="utf-8")
        assert obfuscate_kml_file(kml_file) is False
        assert kml_file.read_text(encoding="utf-8") == first_content

    def test_invalid_utf8_is_skipped_with_warning(self, tmp_path, caplog):
        kml_file = tmp_path / "test.kml"
        kml_file.write_bytes(b"\xff\xfe<when>2025-02-04T10:02:15Z</when>")
        with caplog.at_level(logging.WARNING, logger="flown"):
            assert obfuscate_kml_file(kml_file) is False
        assert "not valid UTF-8" in caplog.text

    def test_write_failure_leaves_original(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(SAMPLE_KML, encoding="utf-8")
        with patch("flown.cache.os.replace", side_effect=OSError("disk")):
            assert obfuscate_kml_file(kml_file) is False
        assert kml_file.read_text(encoding="utf-8") == SAMPLE_KML
        assert sorted(p.name for p in tmp_path.iterdir()) == ["test.kml"]

    def test_missing_file(self, tmp_path):
        assert obfuscate_kml_file(tmp_path / "missing.kml") is False

    def test_a_file_the_rewrite_would_leave_failing_stays_as_it_was(
        self, tmp_path, caplog
    ):
        """The rewrite stops rather than leaving a file half scrubbed.

        A date in an element it does not rewrite stayed, while the
        timestamps moved to January 1st (regression).
        """
        kml_file = tmp_path / "1_DEAGJ_DA20.kml"
        original = SAMPLE_KML.replace(
            "</kml>", "<atom:updated>2026-08-16T14:31:00Z</atom:updated></kml>"
        )
        kml_file.write_text(original, encoding="utf-8")

        with caplog.at_level(logging.ERROR, logger="flown"):
            assert obfuscate_kml_file(kml_file) is False

        assert kml_file.read_text(encoding="utf-8") == original
        # What to fix by hand, not all the rewrite would have taken out
        (message,) = [record.getMessage() for record in caplog.records]
        assert "Not rewriting" in message
        assert [line.strip() for line in message.splitlines()[1:]] == [
            "Date not on Jan 1: 2026-08-16",
            "Time of day gives the flight away, remove it: T14:31:00Z",
        ]
        assert len(check_kml(kml_file)[0]) > 2

    @staticmethod
    def _tracker_export(line_time: str) -> str:
        """Points a minute apart, and the line of them with a time of its own."""
        points = "".join(
            f"<Placemark><TimeStamp><when>2024-08-16T09:{i:02d}:10Z</when></TimeStamp>"
            f"<Point><coordinates>8.{i:02d},50,500</coordinates></Point></Placemark>"
            for i in range(20)
        )
        line = " ".join(f"8.{i:02d},50,500" for i in range(20))
        return (
            f"<kml><Document>{points}<Placemark>{line_time}<LineString>"
            f"<coordinates>{line}</coordinates></LineString></Placemark>"
            "</Document></kml>"
        )

    def test_points_that_time_a_flight_do_not_lose_their_times(self, tmp_path, caplog):
        """The start of the line was the only time all of them were held to,
        and the check passed the file (regression)."""
        start = "<TimeStamp><when>2024-08-16T09:00:10Z</when></TimeStamp>"
        kml_file = tmp_path / "1_DEAGJ_DA20.kml"
        original = self._tracker_export(start)
        kml_file.write_text(original, encoding="utf-8")

        with caplog.at_level(logging.ERROR, logger="flown"):
            assert obfuscate_kml_file(kml_file) is False

        assert kml_file.read_text(encoding="utf-8") == original
        assert "Take the <TimeStamp> or <TimeSpan> of the line out" in caplog.text
        assert check_kml(kml_file)[0]

    def test_nor_do_those_of_a_second_flight_of_the_day(self, tmp_path):
        """Next to a first one that keeps all of its own."""
        span = (
            "<TimeSpan><begin>2024-08-16T09:00:10Z</begin>"
            "<end>2024-08-16T09:19:10Z</end></TimeSpan>"
        )
        start = "<TimeStamp><when>2024-08-16T12:00:10Z</when></TimeStamp>"
        second = self._tracker_export(start).replace("T09:", "T12:")
        kml_file = tmp_path / "1_DEAGJ_DA20.kml"
        original = self._tracker_export(span).replace(
            "</Document></kml>", second.removeprefix("<kml><Document>")
        )
        kml_file.write_text(original, encoding="utf-8")

        assert obfuscate_kml_file(kml_file) is False
        assert kml_file.read_text(encoding="utf-8") == original

    @pytest.mark.parametrize(
        "line_time",
        [
            "",
            (
                "<TimeSpan><begin>2024-08-16T09:00:10Z</begin>"
                "<end>2024-08-16T09:19:10Z</end></TimeSpan>"
            ),
        ],
    )
    def test_points_keep_their_times_next_to_a_line_that_covers_them(
        self, tmp_path, line_time
    ):
        kml_file = tmp_path / "1_DEAGJ_DA20.kml"
        kml_file.write_text(self._tracker_export(line_time), encoding="utf-8")

        assert obfuscate_kml_file(kml_file) is True

        rewritten = kml_file.read_text(encoding="utf-8")
        assert len(set(_whens(rewritten))) >= 20
        assert check_kml(kml_file) == ([], [])


class TestObfuscateFiles:
    def test_one_bad_file_does_not_abort_the_run(self, tmp_path):
        good1 = tmp_path / "a.kml"
        good2 = tmp_path / "c.kml"
        bad = tmp_path / "b.kml"
        good1.write_text(SAMPLE_KML, encoding="utf-8")
        good2.write_text(SAMPLE_KML, encoding="utf-8")
        bad.write_text(SAMPLE_KML, encoding="utf-8")

        with patch(
            "flown.obfuscate.obfuscate_kml_content",
            side_effect=[
                obfuscate_kml_content(SAMPLE_KML),
                RuntimeError("boom"),
                obfuscate_kml_content(SAMPLE_KML),
            ],
        ):
            assert obfuscate_kml_files([good1, bad, good2]) == 2

        assert "2025-01-01" in good2.read_text(encoding="utf-8")
        assert "2025-02-04" in bad.read_text(encoding="utf-8")

    def test_directory_skips_symlinks(self, tmp_path, capsys):
        """The generator rejects symlinks; the standalone tool must agree."""
        target = tmp_path / "real.txt"
        target.write_text(SAMPLE_KML, encoding="utf-8")
        (tmp_path / "link.kml").symlink_to(target)
        (tmp_path / "flight.KML").write_text(SAMPLE_KML, encoding="utf-8")

        assert [p.name for p in _list_kml_files(tmp_path).files] == ["flight.KML"]
        assert obfuscate_kml_directory(tmp_path) == 1
        assert (tmp_path / "link.kml").is_symlink()
        assert target.read_text(encoding="utf-8") == SAMPLE_KML
        assert "link.kml: symlinks are not allowed" in capsys.readouterr().err

    def test_directory_processes_only_kml(self, tmp_path):
        (tmp_path / "data.json").write_text("{}", encoding="utf-8")
        for i in range(3):
            (tmp_path / f"flight_{i}.kml").write_text(SAMPLE_KML, encoding="utf-8")
        assert obfuscate_kml_directory(tmp_path) == 3
        assert obfuscate_kml_directory(tmp_path) == 0


_DAY_SPAN = "<begin>2026-08-16T00:00:00Z</begin><end>2026-08-16T23:59:59Z</end>"


class TestTimesBesideTheTrack:
    """A time that is not of the track itself anchors no flight.

    The midnight of a view, a marker or a TimeSpan was taken for the start
    of the flight, so the track kept its time of day and the check passed.
    """

    TRACK = (
        "<gx:Track><when>2026-08-16T09:30:00.5Z</when>"
        "<when>2026-08-16T10:45:00Z</when></gx:Track>"
    )
    MOVED = ("2026-01-01T00:00:00.5Z", "2026-01-01T01:15:00Z")

    def _rewritten(self, tmp_path, kml):
        """The full timestamps of the rewrite, which the check passes."""
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert obfuscate_kml_content(result) is None
        kml_file = tmp_path / "flight.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0] == []
        return re.findall(r"<(?:when|begin|end)>([^<]+)<", result)

    @pytest.mark.parametrize(
        ("body", "beside"),
        [
            ("<LookAt><gx:TimeSpan>{day}</gx:TimeSpan></LookAt>{placemark}", 2),
            ("<LookAt><gx:TimeStamp>{midnight}</gx:TimeStamp></LookAt>{placemark}", 1),
            ("<TimeSpan>{day}</TimeSpan>{placemark}", 2),
            ("<Folder><TimeSpan>{local_day}</TimeSpan>{placemark}</Folder>", 2),
            ("<Placemark>{midnight}<Point/></Placemark>{placemark}", 1),
            # In the Placemark of the track itself, as a TimeSpan and a view
            ("<Placemark><TimeSpan>{day}</TimeSpan>{track}</Placemark>", 2),
            ("<Placemark><Camera>{day}</Camera>{track}</Placemark>", 2),
        ],
    )
    def test_the_track_starts_at_midnight(self, tmp_path, body, beside):
        body = body.format(
            day=_DAY_SPAN,
            local_day=_DAY_SPAN.replace("Z", "+02:00"),
            midnight="<when>2026-08-16T00:00:00Z</when>",
            track=self.TRACK,
            placemark=f"<Placemark>{self.TRACK}</Placemark>",
        )
        kml = f"<kml><Document>{body}</Document></kml>"
        times = self._rewritten(tmp_path, kml)
        assert tuple(times[beside:]) == self.MOVED
        # Their distance from the start would say when that was
        assert set(times[:beside]) <= {"2026-01-01T00:00:00Z", self.MOVED[1]}

    def test_a_marker_during_the_flight_keeps_its_place(self, tmp_path):
        kml = (
            "<kml><Placemark><TimeStamp><when>2026-08-16T09:40:00Z</when>"
            "</TimeStamp><Point/></Placemark>"
            f"<Placemark>{self.TRACK}</Placemark></kml>"
        )
        assert self._rewritten(tmp_path, kml) == ["2026-01-01T00:10:00Z", *self.MOVED]

    def test_a_view_does_not_anchor_a_line(self, tmp_path):
        kml = (
            "<kml><Placemark><LookAt><gx:TimeStamp><when>2026-08-16T00:00:00Z</when>"
            "</gx:TimeStamp></LookAt><TimeSpan><begin>2026-08-16T09:30:00Z</begin>"
            "<end>2026-08-16T10:45:00Z</end></TimeSpan><LineString/></Placemark></kml>"
        )
        assert self._rewritten(tmp_path, kml) == [
            "2026-01-01T00:00:00Z",
            "2026-01-01T00:00:00Z",
            "2026-01-01T01:15:00Z",
        ]

    def test_a_view_does_not_anchor_a_trail_of_points(self, tmp_path):
        kml = (
            "<kml><LookAt><when>2026-08-16T00:00:00Z</when></LookAt>"
            "<Placemark><Point/><when>2026-08-16T09:30:00Z</when></Placemark>"
            "<Placemark><Point/><when>2026-08-16T10:45:00Z</when></Placemark></kml>"
        )
        assert self._rewritten(tmp_path, kml) == [
            "2026-01-01T00:00:00Z",
            "2026-01-01T00:00:00Z",
            "2026-01-01T01:15:00Z",
        ]

    @pytest.mark.parametrize("with_line", [False, True])
    @pytest.mark.parametrize(
        ("stale", "warning"),
        [
            ({}, None),
            # A clock not set yet, once, ticking, and written after a first fix
            ({0: "00:00:00"}, "start long before the next one"),
            ({0: "00:00:00", 1: "00:00:01"}, "start long before the next one"),
            ({1: "00:00:00"}, "start long before the next one"),
            # The end of the day
            ({-1: "18:59:59"}, "end long after the one before"),
            ({-2: "18:59:58", -1: "18:59:59"}, "end long after the one before"),
        ],
    )
    def test_a_time_apart_among_points_is_warned_of(
        self, tmp_path, stale, warning, with_line
    ):
        """The rewrite keeps the gap next to it, which was not even said: the
        file kept the time of day of the flight (regression)."""
        times = [f"08:{12 + i // 6}:{i % 6}0" for i in range(30)]
        for index, clock in stale.items():
            times[index] = clock
        kml = (
            "<kml>"
            + "<Placemark><LineString/></Placemark>" * with_line
            + "".join(
                "<Placemark><Point/><TimeStamp>"
                f"<when>2026-08-16T{clock}Z</when></TimeStamp></Placemark>"
                for clock in times
            )
            + "</kml>"
        )
        kml_file = tmp_path / "flight.kml"
        for _ in range(2):
            kml_file.write_text(kml, encoding="utf-8")
            violations, warnings = check_kml(kml_file)
            if warning is None:
                assert warnings == []
            else:
                (found,) = warnings
                assert warning in found
            kml = obfuscate_kml_content(kml) or kml
        assert violations == []

    def test_a_time_apart_from_a_line_with_its_own_times_is_no_gap(self, tmp_path):
        """The rewrite holds that of a marker to the line."""
        kml = (
            "<kml><Placemark><Point/><when>2026-08-16T00:00:00Z</when></Placemark>"
            "<Placemark><TimeSpan><begin>2026-08-16T08:12:00Z</begin>"
            "<end>2026-08-16T08:20:00Z</end></TimeSpan><LineString/></Placemark>"
            + "".join(
                f"<Placemark><Point/><when>2026-08-16T08:{minute}:00Z</when></Placemark>"
                for minute in range(12, 21)
            )
            + "</kml>"
        )
        self._rewritten(tmp_path, kml)
        assert check_kml(tmp_path / "flight.kml") == ([], [])

    def test_a_line_before_the_track_moves_on_its_own(self, tmp_path):
        """It keeps its duration, and one of the whole day gives nothing away."""
        line = "<Placemark><TimeSpan>{}</TimeSpan><LineString/></Placemark>"
        kml = (
            f"<kml>{line.format(_DAY_SPAN)}<Placemark>{self.TRACK}</Placemark>"
            + line.format(
                "<begin>2026-08-16T10:50:00Z</begin><end>2026-08-16T11:00:00Z</end>"
            )
            + "</kml>"
        )
        assert self._rewritten(tmp_path, kml) == [
            "2026-01-01T00:00:00Z",
            "2026-01-01T23:59:59Z",
            *self.MOVED,
            "2026-01-01T01:20:00Z",
            "2026-01-01T01:30:00Z",
        ]

    EVENING_AND_MORNING = (
        (
            "<gx:Track><when>2026-08-16T18:00:00Z</when>"
            "<when>2026-08-16T19:00:00.7Z</when></gx:Track>"
        ),
        (
            "<gx:Track><when>2026-08-17T05:30:00Z</when>"
            "<when>2026-08-17T06:30:00Z</when></gx:Track>"
        ),
    )

    @pytest.mark.parametrize(
        "body",
        [
            "<Placemark>{evening}</Placemark><Placemark>{morning}</Placemark>",
            "<Placemark><gx:MultiTrack>{evening}{morning}</gx:MultiTrack></Placemark>",
        ],
        ids=["tracks", "multi-track"],
    )
    @pytest.mark.parametrize(
        ("beside", "moved"),
        [
            (
                (
                    "<LookAt><gx:TimeStamp><when>2026-08-17T00:00:00Z</when>"
                    "</gx:TimeStamp></LookAt>"
                ),
                ["01:00:00"],
            ),
            (
                (
                    "<Placemark><TimeStamp><when>2026-08-17T00:00:00Z</when></TimeStamp>"
                    "<Point/></Placemark>"
                ),
                ["01:00:00"],
            ),
            (f"<TimeSpan>{_DAY_SPAN}</TimeSpan>", ["00:00:00", "01:00:00"]),
            (
                (
                    "<TimeSpan><begin>2026-08-17T00:00:00Z</begin>"
                    "<end>2026-08-17T06:00:00Z</end></TimeSpan>"
                ),
                ["01:00:00", "12:00:00"],
            ),
        ],
        ids=["view", "marker", "first day", "morning"],
    )
    def test_the_midnight_between_two_tracks_moves(self, tmp_path, body, beside, moved):
        """Its distance from the start told when an evening flight took off,
        as those before and after the flight did, and the check passed."""
        evening, morning = self.EVENING_AND_MORNING
        kml = (
            f"<kml><Document>{beside}{body.format(evening=evening, morning=morning)}"
            "</Document></kml>"
        )
        assert self._rewritten(tmp_path, kml) == [
            *(f"2026-01-01T{time}Z" for time in moved),
            "2026-01-01T00:00:00Z",
            "2026-01-01T01:00:00.7Z",
            "2026-01-01T11:30:00Z",
            "2026-01-01T12:30:00Z",
        ]

    def test_the_spans_of_the_days_around_two_tracks_move(self, tmp_path):
        """Each in the Placemark of its track."""
        evening, morning = self.EVENING_AND_MORNING
        kml = (
            f"<kml><Placemark><TimeSpan>{_DAY_SPAN}</TimeSpan>{evening}</Placemark>"
            f"<Placemark><TimeSpan>{_DAY_SPAN.replace('08-16', '08-17')}</TimeSpan>"
            f"{morning}</Placemark></kml>"
        )
        assert [time[11:] for time in self._rewritten(tmp_path, kml)] == [
            *("00:00:00Z", "01:00:00Z", "00:00:00Z", "01:00:00.7Z"),
            *("01:00:00Z", "12:30:00Z", "11:30:00Z", "12:30:00Z"),
        ]

    def test_a_view_after_a_track_of_less_than_a_second_stays_there(self, tmp_path):
        """On the whole second its first time is in, which is not before it
        for the next pass."""
        kml = _track_kml("2026-08-16T09:00:00Z", "2026-08-16T09:10:00Z").replace(
            "</kml>",
            "<Placemark><gx:Track><when>2026-08-16T09:20:00.2Z</when>"
            "<when>2026-08-16T09:20:00.8Z</when></gx:Track></Placemark>"
            "<LookAt><when>2026-08-16T09:30:00Z</when></LookAt>"
            "<Placemark><gx:Track><when>2026-08-16T09:40:00Z</when></gx:Track>"
            "</Placemark></kml>",
        )
        assert self._rewritten(tmp_path, kml)[4] == "2026-01-01T00:20:00Z"

    # A flight of 40 minutes, and what the evening before holds: more than
    # FLIGHT_GAP earlier, so that it is a flight of its own
    SHORT = (
        "<Placemark><gx:Track><when>2026-08-16T09:00:00Z</when>"
        "<when>2026-08-16T09:40:00Z</when></gx:Track></Placemark>"
    )
    EVENING = (
        "<Placemark><Point/><when>2026-08-15T17:00:00Z</when></Placemark>"
        "<Placemark><Point/><when>2026-08-15T19:00:00Z</when></Placemark>"
    )

    @pytest.mark.parametrize(
        "beside",
        [
            EVENING,
            (
                "<LookAt><gx:TimeSpan><begin>2026-08-13T17:00:00Z</begin>"
                "<end>2026-08-13T18:30:00Z</end></gx:TimeSpan></LookAt>"
            ),
        ],
        ids=["markers", "view"],
    )
    def test_times_of_another_day_end_with_the_track(self, tmp_path, beside):
        """On January 1st they are next to a track they may be longer than:
        the check refused what the rewrite made of them (regression)."""
        kml = f"<kml>{beside}{self.SHORT}</kml>"
        start, end = "2026-01-01T00:00:00Z", "2026-01-01T00:40:00Z"
        assert self._rewritten(tmp_path, kml) == [start, end, start, end]
        kml_file = tmp_path / "1_DEAGJ_DA20.kml"
        kml_file.write_text(kml, encoding="utf-8")
        assert obfuscate_kml_file(kml_file) is True

    LINE = "<Placemark><LineString/></Placemark>"

    @staticmethod
    def _span(begin, end):
        return f"<TimeSpan><begin>{begin}</begin><end>{end}</end></TimeSpan>"

    @pytest.mark.parametrize("day", ["2026-08-14", "2026-08-16"])
    @pytest.mark.parametrize(
        "folder",
        [
            "{span}{line}",
            # After the Placemark, in a view, a marker and a Folder without one
            "{line}{span}",
            "<LookAt>{other}</LookAt>{span}{line}",
            "<Placemark>{other}<Point/></Placemark>{span}{line}",
            "{span}<Folder><name>Lines</name>{line}</Folder>",
        ],
    )
    def test_a_line_keeps_the_length_of_the_span_around_it(self, tmp_path, day, folder):
        """The only thing that tells how long its flight took."""
        span = self._span(f"{day}T09:10:00Z", f"{day}T12:25:00Z")
        body = folder.format(
            span=span,
            line=self.LINE,
            other=self._span(f"{day}T09:15:00Z", f"{day}T09:20:00Z"),
        )
        kml = f"<kml><Document>{self.SHORT}<Folder>{body}</Folder></Document></kml>"
        self._rewritten(tmp_path, kml)
        result = obfuscate_kml_content(kml)
        assert result is not None
        begin, end = re.findall(
            r"(?<!<LookAt>)(?<!<Placemark>)<TimeSpan><begin>(.*?)</begin><end>(.*?)<",
            result,
        )[0]
        assert datetime.fromisoformat(end) - datetime.fromisoformat(begin) == timedelta(
            hours=3, minutes=15
        )

    @pytest.mark.parametrize(
        "folder",
        [
            # Not the time of a path: of a track, of a line with its own
            # time, or behind a nearer one
            "{span}",
            (
                "{span}<Placemark><TimeStamp><when>2026-08-16T09:20:00Z</when>"
                "</TimeStamp><LineString/></Placemark>"
            ),
            (
                "{span}<Folder><TimeStamp><when>2026-08-16</when></TimeStamp>{line}"
                "</Folder>"
            ),
            # Nor that of a flight
            "{day}{line}",
        ],
    )
    def test_any_other_span_ends_with_the_track(self, tmp_path, folder):
        body = folder.format(
            span=self._span("2026-08-16T08:00:00Z", "2026-08-16T12:00:00Z"),
            day=f"<TimeSpan>{_DAY_SPAN}</TimeSpan>",
            line=self.LINE,
        )
        kml = f"<kml><Document>{self.SHORT}<Folder>{body}</Folder></Document></kml>"
        # The end of a whole day is a flight of its own: more than FLIGHT_GAP
        # after the track, it moves to the start
        begin, end = self._rewritten(tmp_path, kml)[2:4]
        assert begin == "2026-01-01T00:00:00Z"
        assert end == f"2026-01-01T00:{'00' if '{day}' in folder else '40'}:00Z"

    @staticmethod
    def _outside_the_tracks(kml):
        """The times that are in no track and in no span of a line.

        None where nothing has a time but those.
        """
        kept: list[str] = []
        tracks: list[list[str]] = []
        for piece in re.findall(r"<!--kept-->(.*?)<!--end-->", kml):
            times = re.findall(r">(2026[^<]*Z)<", piece)
            kept.extend(times)
            tracks.extend(
                re.findall(r">(2026[^<]*Z)<", track)
                for track in re.findall(r"<gx:Track>.*?</gx:Track>", piece) or [piece]
            )
        beside = re.findall(r">(2026[^<]*Z)<", kml)
        for time in kept:
            beside.remove(time)
        spans = [(min(times), max(times)) for times in tracks if times]
        return [
            time
            for time in beside
            if spans and not any(first <= time <= last for first, last in spans)
        ]

    def test_random_documents_keep_every_flight(self):
        """What the check takes, a second rewrite leaves alone, and the tracks
        and the spans of the lines keep their intervals."""
        rng = random.Random(1)  # noqa: S311 - documents, not secrets
        day = datetime(2026, 8, 16, 9, tzinfo=UTC)

        def text(minutes):
            return f"{day + timedelta(minutes=minutes):%Y-%m-%dT%H:%M:%SZ}"

        def intervals(kml):
            """Of each track and of each span that a line has."""
            times = [
                [datetime.fromisoformat(t) for t in re.findall(r">(2026[^<]*Z)<", kept)]
                for kept in re.findall(r"<!--kept-->(.*?)<!--end-->", kml)
            ]
            return [[t - piece[0] for t in piece] for piece in times]

        for _ in range(300):
            parts = []
            for _ in range(rng.randint(1, 4)):
                start = rng.randrange(-6000, 6000)
                end = start + rng.randrange(1, 400)
                span = self._span(text(start), text(end))
                track = "".join(
                    f"<when>{text(at)}</when>" for at in range(start, end, 30)
                )
                half = track.count("<when>") // 2 * len(f"<when>{text(0)}</when>")
                parts.append(
                    rng.choice(
                        [
                            (
                                "<Placemark><!--kept--><gx:MultiTrack><gx:Track>"
                                f"{track[:half]}</gx:Track><gx:Track>{track[half:]}"
                                "</gx:Track></gx:MultiTrack><!--end--></Placemark>"
                            ),
                            (
                                f"<Placemark><!--kept--><gx:Track>{track}</gx:Track>"
                                "<!--end--></Placemark>"
                            ),
                            (
                                f"<Placemark><!--kept-->{span}<!--end--><LineString/>"
                                "</Placemark>"
                            ),
                            f"<Folder><!--kept-->{span}<!--end-->{self.LINE}</Folder>",
                            f"<Folder>{span}</Folder>",
                            f"<LookAt>{span}</LookAt>",
                            (
                                f"<Placemark><Point/><when>{text(start)}</when>"
                                "</Placemark>"
                            ),
                        ]
                    )
                )
            kml = f"<kml><Document>{''.join(parts)}</Document></kml>"
            result = obfuscate_kml_content(kml)
            assert result is not None, kml
            assert obfuscate_kml_content(result) is None, kml
            assert intervals(result) == intervals(kml), kml
            assert self._outside_the_tracks(result) == [], kml
            violations = obfuscate_module._check_content(result)[0]
            # Legs of many days one after the other are one flight, for a
            # person to split
            if not any("Flight runs over" in v for v in violations):
                assert violations == [], kml

    def test_a_span_before_new_year_still_decides_the_year(self, tmp_path):
        kml = (
            "<kml><Placemark><TimeSpan><begin>2025-12-31T23:50:00Z</begin>"
            "<end>2026-01-01T00:30:00Z</end></TimeSpan>"
            "<gx:Track><when>2026-01-01T00:10:00Z</when>"
            "<when>2026-01-01T00:30:00Z</when></gx:Track></Placemark></kml>"
        )
        assert self._rewritten(tmp_path, kml) == [
            "2025-01-01T00:00:00Z",
            "2025-01-01T00:20:00Z",
            "2025-01-01T00:00:00Z",
            "2025-01-01T00:20:00Z",
        ]

    @pytest.mark.parametrize(
        ("beside", "violation"),
        [
            # What the rewrite made of a view of the day before this was fixed
            ("00:00:00", "Flight does not start at 00:00:00 on Jan 1: {start}"),
            ("23:59:59", "Time outside the tracks of its flight: {beside}"),
        ],
    )
    def test_the_check_reports_what_the_old_rewrite_left(
        self, tmp_path, beside, violation
    ):
        start = "09:30:00" if beside == "00:00:00" else "00:00:00"
        start, beside = f"2026-01-01T{start}Z", f"2026-01-01T{beside}Z"
        kml_file = tmp_path / "flight.kml"
        kml_file.write_text(
            f"<kml><LookAt><when>{beside}</when></LookAt><Placemark><gx:Track>"
            f"<when>{start}</when><when>2026-01-01T12:00:00Z</when></gx:Track>"
            "</Placemark></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == [violation.format(start=start, beside=beside)]


class TestTimestampsNotUnderstood:
    """A timestamp the rewrite cannot read is one it cannot move either."""

    @pytest.mark.parametrize(
        "text",
        [
            "1710406320",
            "14.03.2024 09:12",
            "not-a-timestamp",
            # No year in UTC: these stopped the check with a traceback
            "0001-01-01T00:00:00+01:00",
            "9999-12-31T23:59:59-01:00",
        ],
    )
    def test_the_check_reports_it(self, tmp_path, text):
        kml_file = tmp_path / "t.kml"
        kml_file.write_text(f"<kml><when>{text}</when></kml>", encoding="utf-8")
        violations = check_kml(kml_file)[0]
        assert f"Timestamp not understood, remove or fix it: {text}" in violations

    @pytest.mark.parametrize(
        ("whens", "moved"),
        [
            (("0001-01-01T00:00:09Z", "0001-01-01T00:00:01Z"), "0001-01-01T00:00:00Z"),
            (("9999-12-31T23:59:58Z", "9999-12-31T23:59:50Z"), "9999-01-01T00:00:00Z"),
        ],
    )
    def test_a_track_out_of_order_at_the_ends_of_the_calendar(self, whens, moved):
        """A week before the first day or after the last is no date."""
        result = obfuscate_kml_content(_track_kml(*whens))
        assert result is not None
        assert _whens(result) == [moved] * 2

    def test_a_unix_time_in_a_when_makes_the_rewrite_refuse(
        self, tmp_path, monkeypatch, capsys
    ):
        """It used to pass the check and stay in the file as it was."""
        kml_file = tmp_path / "1_DEAGJ_DA20.kml"
        original = (
            "<kml><Placemark><gx:Track><when>1710406320</when>"
            "<gx:coord>12.0 51.5 100</gx:coord></gx:Track></Placemark></kml>"
        )
        kml_file.write_text(original, encoding="utf-8")
        monkeypatch.setattr("sys.argv", ["obfuscate", str(tmp_path)])

        with pytest.raises(SystemExit) as exc_info:
            obfuscate_module.main()

        assert exc_info.value.code == 1
        out = capsys.readouterr().out
        assert "Timestamp not understood" in out
        assert "1710406320" in out
        assert kml_file.read_text(encoding="utf-8") == original


class TestKmz:
    """The obfuscator cannot rewrite inside a zip, and says so."""

    @pytest.fixture
    def kmz(self, tmp_path):
        path = tmp_path / "1_DEAGJ_DA20.kmz"
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("doc.kml", SAMPLE_KML)
        return path

    def test_is_listed_like_the_generator_lists_it(self, tmp_path, kmz):
        assert _list_kml_files(tmp_path).files == [kmz]

    def test_is_not_rewritten(self, kmz, capsys):
        before = kmz.read_bytes()
        assert obfuscate_kml_file(kmz) is False
        assert kmz.read_bytes() == before
        assert "unzip it" in capsys.readouterr().err

    def test_the_check_reports_it(self, tmp_path, kmz):
        assert check_directory(tmp_path).violations == {
            kmz.name: [f"KMZ archive: {obfuscate_module.KMZ_REFUSAL}"]
        }

    def test_a_charterware_name_is_left_as_it_is(self, tmp_path, capsys):
        """Refused as it is: renamed first, the refusal would name a file the
        user never had."""
        path = tmp_path / "2026-01-12_1513h_OE-AKI_LOAV-LOAV.kmz"
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("doc.kml", SAMPLE_KML)

        assert obfuscate_module._obfuscate_listed_files([path]) == 0
        assert list(tmp_path.iterdir()) == [path]
        assert path.name in capsys.readouterr().err

    def test_the_check_fails_on_it(self, tmp_path, kmz, monkeypatch, capsys):
        monkeypatch.setattr("sys.argv", ["obfuscate", str(tmp_path), "--check"])
        with pytest.raises(SystemExit) as exc_info:
            obfuscate_module.main()
        assert exc_info.value.code == 1
        assert "KMZ archive" in capsys.readouterr().out


class TestCheckObfuscated:
    def test_detects_unobfuscated_timestamps_and_names(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(SAMPLE_KML, encoding="utf-8")
        violations = check_kml(kml_file)[0]
        assert any("Name element" in v for v in violations)
        assert any(
            "Flight does not start at 00:00:00 on Jan 1" in v for v in violations
        )

    def test_detects_description_and_route_dates(self, tmp_path):
        (tmp_path / "c.kml").write_text(CHARTERWARE_KML, encoding="utf-8")
        (tmp_path / "r.kml").write_text(ROUTE_NAME_KML, encoding="utf-8")
        assert any("Description date" in v for v in check_kml(tmp_path / "c.kml")[0])
        assert any("Route name date" in v for v in check_kml(tmp_path / "r.kml")[0])

    @pytest.mark.parametrize("kml", [SAMPLE_KML, CHARTERWARE_KML, ROUTE_NAME_KML])
    def test_passes_after_obfuscation(self, tmp_path, kml):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(kml, encoding="utf-8")
        obfuscate_kml_file(kml_file)
        assert check_kml(kml_file)[0] == []

    def test_real_creator_is_a_violation(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(
            '<kml creator="SkyDemon"><when>2025-01-01T00:00:00Z</when></kml>',
            encoding="utf-8",
        )
        violations = check_kml(kml_file)[0]
        assert len(violations) == 1
        assert "SkyDemon" in violations[0]

    def test_generic_creator_is_not_a_violation(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(
            '<kml creator="flown"><when>2025-01-01T00:00:00Z</when></kml>',
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == []

    @pytest.mark.parametrize(
        "kml",
        [
            "<kml><when>2025-01-01T00:00:00.0000000Z</when></kml>",
            "<kml><when>2025-01-01T00:00:00.25Z</when></kml>",
            "<kml><name>test</name></kml>",
            # A year alone, or nothing, gives nothing away
            "<kml><when>2025</when><when></when></kml>",
        ],
    )
    def test_clean_edge_cases(self, tmp_path, kml):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(kml, encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    @pytest.mark.parametrize(
        "extra",
        [
            "<ExtendedData><value>2025-06-14T09:12:00Z</value></ExtendedData>",
            "<description>logged 2025-06-14T09:12:00.123Z</description>",
            "<description>14.06.2025</description>",
            "<description>June 14, 2025</description>",
            "<when>2025-06</when>",
        ],
    )
    def test_dates_anywhere_are_violations(self, tmp_path, extra):
        """A full timestamp has no word boundary between the date and "T"."""
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(
            f"<kml><when>2025-01-01T00:00:00Z</when>{extra}</kml>", encoding="utf-8"
        )
        assert check_kml(kml_file)[0] != []

    def test_prefixed_timestamps_are_checked(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(
            '<kml:kml xmlns:kml="http://www.opengis.net/kml/2.2">'
            "<kml:when>2025-06-14T09:12:00Z</kml:when></kml:kml>",
            encoding="utf-8",
        )
        assert any(
            "Flight does not start at 00:00:00 on Jan 1" in v
            for v in check_kml(kml_file)[0]
        )

    def test_date_only_timestamps_must_be_on_jan_1(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(
            "<kml><when>2025-01-02</when><when>2025-01-01</when></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == ["Timestamp not on Jan 1: 2025-01-02"]

    def test_second_flight_on_another_date_is_a_violation(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(
            "<kml><when>2025-01-01T00:00:00Z</when>"
            "<when>2025-03-14T10:00:00Z</when></kml>",
            encoding="utf-8",
        )
        violations = check_kml(kml_file)[0]
        assert violations == [
            "Flight does not start at 00:00:00 on Jan 1: 2025-03-14T10:00:00Z",
            "Date not on Jan 1: 2025-03-14",
        ]

    @pytest.mark.parametrize(
        "text,stray",
        [
            ("2025-01-01T23:55:00Z 2025-01-02T00:15:00Z", []),
            ("2025-01-03T21:00:00Z", []),
            ("2025-01-04T00:00:00Z", ["2025-01-04"]),
            ("x2025-06-14y", ["2025-06-14"]),
            ("12025-06-145", []),
            ("12.058459 51.550617", []),
            ("02 Jan 2026 and Jan 3 2026", []),
            ("04 Jan 2026", ["04 Jan 2026"]),
            # Only 01.01 passes in the shapes the tool never writes: 02/01 is
            # February 1st in the US
            ("01/01/2026 01.01.2026", []),
            ("02/01/2026", ["02/01/2026"]),
            ("2026/03/10 2026.03.10", ["2026/03/10", "2026.03.10"]),
            ("2026/01/01", []),
            # A year first with a month or day of one digit
            ("2026/8/16 2026-8-16", ["2026/8/16", "2026-8-16"]),
            ("2026/1/1 2026-1-3", []),
            ("2024.3.1", []),
            ("10 MAR 2026", ["10 MAR 2026"]),
            ("10-Mar-2026", ["10-Mar-2026"]),
            ("SkyDemon for iPhone v4.2.2.429", []),
            ("2026&#45;03&#45;10T10:00:00Z", ["2026-03-10"]),
            # Dash-separated, single-digit and two-digit-year numeric dates
            ("14-03-2024", ["14-03-2024"]),
            ("3/14/2024", ["3/14/2024"]),
            ("1/1/2026 01-01-2026", []),
            ("14.03.24", ["14.03.24"]),
            ("01.01.26", []),
            ("track_14-03-2024.kml", ["14-03-2024"]),
            # Compact dates, with a real month and day only
            ("20240314", ["20240314"]),
            ("flight_20240314.kml", ["20240314"]),
            ("20260101 20260103 20261301 12345678", []),
            ("20260104", ["20260104"]),
            # A year and month, an ISO week and an ordinal date
            ("2024-03", ["2024-03"]),
            ("2026-01 2023-2024", []),
            ("2024-W11 2024-W11-3", ["2024-W11", "2024-W11-3"]),
            ("2026-W01", []),
            ("2024-074", ["2024-074"]),
            ("2026-002", []),
            # Month names with ordinals, without a day, and in file names
            ("14th March 2024", ["14th March 2024"]),
            ("March 2024", ["March 2024"]),
            ("January 2026", []),
            ("N123AB_Mar14_2024.kml", ["Mar14_2024"]),
            ("Cessna 172 2024", []),
            # German, like the English ones
            ("Rundflug 16. Mai 2026", ["16. Mai 2026"]),
            ("16.Mrz.2026 Mai 2026", ["16.Mrz.2026", "Mai 2026"]),
            ("1. Januar 2026 Jänner 2026", []),
            ("Flugplatz Mai", []),
            # The year first, and the endings of a day (regression)
            ("EDAQ 2024 August", ["2024 August"]),
            ("2026. augusztus 2026 Jan", ["2026. augusztus"]),
            ("16-\u0433\u043e августа 2026", ["16-\u0433\u043e августа 2026"]),
            ("Log Start: 2025-01-01", []),
            ("Flight Jan 01 2026 03:01PM", []),
            # Unix time in a data value
            ("<value>1710406320</value>", ["1710406320"]),
            ("<gx:value>1710406320000</gx:value>", ["1710406320000"]),
            ('<SimpleData name="t">1710406320</SimpleData>', ["1710406320"]),
            ("<value>1735689600</value>", []),
            # Noon on January 1st: the date passes, the time of day does not
            ("<value>1735732800</value>", ["1735732800"]),
            # Anywhere, not only in a data value
            ("<value>12345</value> 1710406320", ["1710406320"]),
            ("<name>Flight 1710406320</name>", ["1710406320"]),
            ("<description>at 1710406320123 ms</description>", ["1710406320123"]),
            # In microseconds and in nanoseconds
            ("<value>1710406320123456</value>", ["1710406320123456"]),
            ("<value>1710406320123456789</value>", ["1710406320123456789"]),
            # January 1st at midnight, and a microsecond after it
            ("<value>1735689600000000</value>", []),
            ("<value>1735689600000001</value>", ["1735689600000001"]),
            # Part of a longer number, which is none
            ("<value>17104063201</value>", []),
            # The fraction of a decimal number is none either
            ("<value>12.1710406320</value>", []),
            # A dot after a word only separates it
            ("<name>log.1710406320</name>", ["1710406320"]),
            # Ten digits, but not a time of this era
            ("<value>9999999999</value>", []),
            # Numbers that read as a time after today: a phone number (2037),
            # a serial number (2093)
            ("<description>Call 2125551234</description>", []),
            ("<value>3912345678</value>", []),
            # An attribute value is an id or a reference, not text
            ('<Style id="1712345678901"/><styleUrl>#s</styleUrl>', []),
            # So is the id a reference points to, which the obfuscator
            # cannot rewrite either
            (
                '<Style id="1712345678901"/><styleUrl>#1712345678901</styleUrl>',
                [],
            ),
            ("<kml:styleUrl>styles.kml#1712345678901</kml:styleUrl>", []),
            ("<Icon><href>icons.kml#1712345678901</href></Icon>", []),
            ("<Update><targetHref>a.kml#1712345678901</targetHref></Update>", []),
            ("<Alias><sourceHref>m.dae#1712345678901</sourceHref></Alias>", []),
            # The path before the id is read
            ("<styleUrl>flight_1710406320.kml#s</styleUrl>", ["1710406320"]),
            # A "#" elsewhere is no reference
            ("<name>#1710406320</name>", ["1710406320"]),
            (
                "<description>&lt;td data-t='1710406320'&gt;&lt;/td&gt;</description>",
                [],
            ),
            # The dates in an attribute are still found by their shape
            ('<Placemark id="2024-03-14"/>', ["2024-03-14"]),
            # A view is 1234567890 m away (2009-02-13 23:31:30 as a time)
            ("<LookAt><gx:range>1234567890</gx:range></LookAt>", []),
            ("<Camera><altitude>1234567890</altitude></Camera>", []),
            # The same number where a time may be is one
            ("<name>1234567890</name>", ["1234567890"]),
            ("<!-- recorded 1710406320 -->", ["1710406320"]),
        ],
    )
    def test_stray_dates_tolerate_the_days_after_jan_1(self, text, stray):
        assert _find_stray_dates(text) == stray

    def test_a_unix_time_after_today_is_no_flight(self):
        # Noon: never the midnight that passes
        noon = int(datetime.now(UTC).timestamp()) // 86400 * 86400 + 43200
        week_ago = str(noon - 7 * 86400)
        in_a_week = str(noon + 7 * 86400)
        assert _find_stray_dates(f"<name>{week_ago} {in_a_week}</name>") == [week_ago]

    @pytest.mark.parametrize(
        "name",
        [
            "flight_20240314.kml",
            "track_14-03-2024.kml",
            "N123AB_Mar14_2024.kml",
            "log 2024-03.kml",
            "flight 2024W33.kml",
            "EDDS 2025-020.kml",
        ],
    )
    def test_other_file_name_shapes_are_violations(self, tmp_path, name):
        kml_file = tmp_path / name
        kml_file.write_text("<kml/>", encoding="utf-8")
        assert check_kml(kml_file)[0] == [
            f"File name contains a date: {_find_stray_dates(name)[0]}"
        ]

    def test_leftover_temp_file_is_a_violation(self, tmp_path):
        """A rewrite killed before the rename leaves a copy of the flight in a
        file the KML listing ignores."""
        (tmp_path / "a.kml").write_text(
            "<kml><when>2025-01-01T00:00:00Z</when></kml>", encoding="utf-8"
        )
        leftover = tmp_path / ".a.kml.x1y2z3.tmp"
        leftover.write_text(SAMPLE_KML, encoding="utf-8")

        violations = check_directory(tmp_path).violations

        assert list(violations) == [".a.kml.x1y2z3.tmp"]
        assert violations[".a.kml.x1y2z3.tmp"] == [
            "Leftover temporary file of an interrupted rewrite: remove it"
        ]

    def test_directory_check_sees_hidden_files(self, tmp_path):
        """A hidden file would be published by a build all the same."""
        (tmp_path / ".old").mkdir()
        (tmp_path / ".2_y.kml").write_text(SAMPLE_KML, encoding="utf-8")
        (tmp_path / ".old" / "1_x.kml").write_text(SAMPLE_KML, encoding="utf-8")
        (tmp_path / "._1_x.kml").write_bytes(b"\x00\x05\x16\x07 macOS metadata")

        assert set(check_directory(tmp_path).violations) == {".2_y.kml", ".old/1_x.kml"}

    def test_directory_check_includes_subdirectories(self, tmp_path):
        """The generator reads subdirectories, so the check has to see them."""
        (tmp_path / "sub" / "deeper").mkdir(parents=True)
        (tmp_path / "a.kml").write_text(SAMPLE_KML, encoding="utf-8")
        (tmp_path / "sub" / "b.kml").write_text(SAMPLE_KML, encoding="utf-8")
        (tmp_path / "sub" / "deeper" / "c.kml").write_text(SAMPLE_KML, encoding="utf-8")

        assert set(check_directory(tmp_path).violations) == {
            "a.kml",
            "sub/b.kml",
            "sub/deeper/c.kml",
        }
        assert obfuscate_kml_directory(tmp_path) == 3
        assert check_directory(tmp_path).violations == {}

    @pytest.mark.parametrize(
        ("name", "dated"),
        [
            ("2026-08-16", {"2026-08-16/": "2026-08-16"}),
            (
                "August 2026/Sat 16",
                {"August 2026/": "August 2026", "August 2026/Sat 16/": "Sat 16"},
            ),
            (
                "flights/2026/08/16",
                {
                    "flights/2026/08/": "2026/08",
                    "flights/2026/08/16/": "2026/08/16",
                },
            ),
            ("KW33/legs", {"KW33/": "KW33"}),
            ("Ostermontag", {"Ostermontag/": "Ostermontag"}),
            ("evening 1930Z", {"evening 1930Z/": "1930Z"}),
            ("260101_1430", {"260101_1430/": "1430"}),
            ("1755350000", {"1755350000/": "1755350000"}),
        ],
    )
    def test_a_directory_named_after_the_day_is_a_violation(
        self, tmp_path, name, dated, capsys
    ):
        """The repository publishes the path of a file as well as its name.

        Reported once for all of its files, and left by the rewrite.
        """
        directory = tmp_path / name
        directory.mkdir(parents=True)
        for number in (1, 2):
            (directory / f"{number}_DEHYL_DA40.kml").write_text(
                "<kml><name>EDDS</name></kml>", encoding="utf-8"
            )
        assert check_directory(tmp_path).violations == {
            path: [f"Directory name contains a date, rename it by hand: {date}"]
            for path, date in dated.items()
        }
        with (
            patch("sys.argv", ["obfuscate", str(tmp_path)]),
            pytest.raises(SystemExit),
        ):
            main()
        assert directory.is_dir()
        out = capsys.readouterr().out
        assert all(f"{path}: Directory name" in out for path in dated)

    @pytest.mark.parametrize(
        "name", ["2025", "2025/DA20", "D-EHYL/2026", "data/2026-01-01", "RWY 07-25"]
    )
    def test_a_directory_of_a_year_passes(self, tmp_path, name):
        directory = tmp_path / name
        directory.mkdir(parents=True)
        (directory / "1_DEHYL_DA40.kml").write_text(
            "<kml><name>EDDS</name></kml>", encoding="utf-8"
        )
        assert check_directory(tmp_path).violations == {}

    @pytest.mark.parametrize(
        ("name", "scrubbed"),
        [
            ("OE-1608 2026", "OE-1608 2026"),
            ("EDDS D-1608-2026 16 Aug", "EDDS D-1608-2026"),
            # What goes takes the year along, which only the name gives
            ("OE-1608 2026 Summer", "OE-1608 01.01.2026"),
            ("D-1608 2026/08 EDDS", "D-1608 01.01.2026 EDDS"),
            # A hyphen that does not break, which the scan reads as a plain one
            ("D\u20111608 2026 Summer", "D\u20111608 01.01.2026"),
        ],
    )
    def test_the_year_after_the_number_of_a_glider_stays(self, name, scrubbed):
        """A flight without times would have no year after the rewrite."""
        assert _scrubbed_text("name", name) == scrubbed

    def test_a_glider_with_a_number_for_a_registration_keeps_it(self, tmp_path):
        """The digits of D-1012 are October 12th, and next to the year they
        read as that date in names, files and directories (regression)."""
        directory = tmp_path / "D-1012" / "2026"
        directory.mkdir(parents=True)
        kml_file = directory / "1_D-1012_2026.kml"
        content = "<kml><name>ASK 21 D-1012 2026</name></kml>"
        kml_file.write_text(content, encoding="utf-8")
        check = check_directory(tmp_path)
        assert check.violations == {}
        # It may be the day after a country code: a person has to look
        assert check.warnings == {
            "D-1012/2026/1_D-1012_2026.kml": [
                "File name may contain a date: 1012_2026",
                "May be a date, remove it if it is: 1012 2026",
            ]
        }
        assert obfuscate_kml_directory(tmp_path) == 0
        assert kml_file.read_text(encoding="utf-8") == content

    @pytest.mark.parametrize(
        ("name", "violations"),
        [
            (
                "20260816143015.kml",
                [
                    "File name contains a date: 20260816",
                    "File name contains a time of day: 143015",
                ],
            ),
            (
                "flight_202608161430.kml",
                [
                    "File name contains a date: 20260816",
                    "File name contains a time of day: 1430",
                ],
            ),
            (
                "log-2026-08-16-14-30.kml",
                [
                    "File name contains a date: 2026-08-16",
                    "File name contains a date: 08-16-14",
                    "File name contains a time of day: 14-30",
                ],
            ),
        ],
    )
    def test_file_name_with_a_date_and_time_in_one_run(
        self, tmp_path, name, violations
    ):
        """A time of day right after a date no longer hides either."""
        kml_file = tmp_path / name
        kml_file.write_text("<kml/>", encoding="utf-8")
        assert check_kml(kml_file)[0] == violations

    def test_charterware_file_name_with_date_is_a_violation(self, tmp_path):
        kml_file = tmp_path / "2026-01-12_1513h_OE-AKI_LOAV-LOAV.kml"
        kml_file.write_text(
            "<kml><when>2026-01-01T00:00:00Z</when></kml>", encoding="utf-8"
        )
        assert check_kml(kml_file)[0] == [
            "File name contains the flight date: 2026-01-12_1513h_OE-AKI_LOAV-LOAV.kml"
        ]
        renamed = tmp_path / "2026-01-01_0000h_OE-AKI_LOAV-LOAV.kml"
        kml_file.rename(renamed)
        assert check_kml(renamed)[0] == []

    def test_other_file_name_with_date_is_a_violation(self, tmp_path):
        kml_file = tmp_path / "flight 14.06.2025.kml"
        kml_file.write_text("<kml/>", encoding="utf-8")
        assert check_kml(kml_file)[0] == ["File name contains a date: 14.06.2025"]

    @pytest.mark.parametrize(
        ("name", "violation"),
        [
            ("1_DEHYL_1513h.kml", "a time of day: 1513h"),
            ("1_DEHYL_15h13.kml", "a time of day: 15h13"),
            ("1_DEHYL_0930z.kml", "a time of day: 0930z"),
            ("EDDS 0930UTC.kml", "a time of day: 0930UTC"),
            ("EDDS 15:13.kml", "a time of day: 15:13"),
            ("Log_2026-01-01_1430.kml", "a time of day: 1430"),
            ("1_DEHYL_260101_1430.kml", "a time of day: 1430"),
            ("2026-01-01_0000h_OE-AKI_LOAV-LOAV_1513h.kml", "a time of day: 1513h"),
            ("1_DEHYL_1513H.kml", "a time of day: 1513H"),
            ("EDDS 3pm.kml", "a time of day: 3pm"),
            ("Aunt farm 1430 GMT.kml", "a time of day: 1430 GMT"),
            ("EDDS 0930 hours.kml", "a time of day: 0930 hours"),
            ("Block 0930Z-1045Z.kml", "a time of day: 0930Z-1045Z"),
            ("EDDS 1430 Zulu.kml", "a time of day: 1430 Zulu"),
            ("EDDS 14.30Z.kml", "a time of day: 14.30Z"),
            ("EDDS 14h30 UTC.kml", "a time of day: 14h30 UTC"),
            ("EDDS 1430+0200.kml", "a time of day: 1430+0200"),
            ("Aunt farm 2026-01-01 14-30.kml", "a time of day: 14-30"),
            ("Aunt farm 2026-01-01_14-30.kml", "a time of day: 14-30"),
            ("Aunt farm 2026-01-01 14_30.kml", "a time of day: 14_30"),
            ("Aunt farm 2026-01-01 14-30h.kml", "a time of day: 14-30h"),
            ("Aunt farm 2026-01-01 14-30 h.kml", "a time of day: 14-30 h"),
            ("Aunt farm 2026-01-01_14-30h.kml", "a time of day: 14-30h"),
            ("Aunt farm 2026-01-01 14-30 hrs.kml", "a time of day: 14-30 hrs"),
            ("Aunt farm 14.30-15.45 Uhr.kml", "a time of day: 14.30-15.45 Uhr"),
            ("Aunt farm 14.30-15.45Z.kml", "a time of day: 14.30-15.45Z"),
            ("Aunt farm 14.30 bis 15.45 Uhr.kml", "a time of day: 14.30 bis 15.45 Uhr"),
            ("EDDS - EDDF Saturday.kml", "a weekday: Saturday"),
            ("1_DEHYL_Sonntag.kml", "a weekday: Sonntag"),
            # Of January, but not of the days a flight past midnight runs into
            ("EDDS 2025.020.kml", "part of a date: 2025.020"),
        ],
    )
    def test_file_name_with_a_time_or_weekday_is_a_violation(
        self, tmp_path, name, violation
    ):
        """The export takes them out, but the file itself is public."""
        kml_file = tmp_path / name
        kml_file.write_text("<kml/>", encoding="utf-8")
        assert check_kml(kml_file)[0] == [f"File name contains {violation}"]

    @pytest.mark.parametrize(
        "name",
        [
            "1_DEHYL_DA40.kml",
            "12_DEAGJ_C172.kml",
            "3_N1430Z_PA28.kml",
            "4_N1513H_C172.kml",
            "5_DO27.kml",
            "2026-01-01_0003h_RA-1513H_UUBW-UUBW.kml",
        ],
    )
    def test_file_name_without_a_time_passes(self, tmp_path, name):
        kml_file = tmp_path / name
        kml_file.write_text("<kml/>", encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    @settings(max_examples=100)
    @given(slot=st.integers(min_value=0, max_value=24 * 60 - 1))
    def test_only_the_charterware_slot_may_look_like_a_time(
        self, tmp_path_factory, slot
    ):
        """The slot of a renamed Charterware file is a sequence number."""
        time = f"{slot // 60:02d}{slot % 60:02d}h"
        directory = tmp_path_factory.mktemp("slot")
        charterware = directory / f"2026-01-01_{time}_OE-AKI_LOAV-LOAV.kml"
        numbered = directory / f"1_DEHYL_{time}.kml"
        for kml_file in (charterware, numbered):
            kml_file.write_text("<kml/>", encoding="utf-8")
        assert check_kml(charterware)[0] == []
        assert check_kml(numbered)[0] == [f"File name contains a time of day: {time}"]

    @pytest.mark.parametrize(
        ("element", "violation"),
        [
            ("<name>Flight 16<!-- -->.08.2026</name>", "Date not on Jan 1: 16.08.2026"),
            ("<name>Flight 16<?x?>.08.2026</name>", "Date not on Jan 1: 16.08.2026"),
            (
                "<name>Flight 14:<!-- -->30</name>",
                "Time of day gives the flight away, remove it: 14:30",
            ),
            (
                "<name>Sun<!-- -->day flight</name>",
                "Weekday gives the day of the flight away, remove it: Sunday",
            ),
            # A date in the comment itself counts as well
            (
                "<!-- logged 2026-08-16 --><name>EDDS</name>",
                "Date not on Jan 1: 2026-08-16",
            ),
        ],
    )
    def test_a_comment_does_not_hide_a_date(self, tmp_path, element, violation):
        """A reader sees the text of an element without its comments and
        processing instructions, and so does the check."""
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        kml_file.write_text(
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            f"<kml><Placemark>{element}"
            "<when>2026-01-01T00:00:00Z</when></Placemark></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == [violation]

    def test_the_xml_declaration_and_a_comment_pass(self, tmp_path):
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        kml_file.write_text(
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            "<kml><!-- exported --><Placemark><name>EDDS</name>"
            "<when>2026-01-01T00:00:00Z</when></Placemark></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == []

    @pytest.mark.parametrize(
        ("name", "violation"),
        [
            (
                "LKPR - LFPG 16 août 2026",
                "Date not on Jan 1: 16 août 2026",
            ),
            (
                "Lot 16. srpna 2026",
                "Date not on Jan 1: 16. srpna 2026",
            ),
            (
                "samedi",
                "Weekday gives the day of the flight away, remove it: samedi",
            ),
        ],
    )
    def test_a_date_in_another_language_is_a_violation(self, tmp_path, name, violation):
        """They passed the check, and the pre-push hook with it (regression)."""
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        kml_file.write_text(
            f"<kml><Placemark><name>{name}</name>"
            "<when>2026-01-01T00:00:00Z</when></Placemark></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == [violation]

    def test_a_file_name_in_another_language_is_a_violation(self, tmp_path):
        kml_file = tmp_path / "3_DEAGJ_DA20 16 sierpnia.kml"
        kml_file.write_text("<kml/>", encoding="utf-8")
        assert check_kml(kml_file)[0] == [
            "File name contains part of a date: 16 sierpnia"
        ]

    @pytest.mark.parametrize(
        "name",
        [
            "Let 16 kolovoza 2026",
            "Day 2 Stuttgart 2026",
            "16-kolovoza-2026",
            "EDDS August tour 2026",
        ],
    )
    def test_what_may_be_a_date_warns_and_refuses_nothing(self, tmp_path, name):
        """A day, a word and a year the patterns do not know is as often a
        count and a place, and a month apart from its year as often a name,
        which the rewrite leaves: a warning."""
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        kml_file.write_text(
            f"<kml><Placemark><name>{name}</name>"
            "<when>2026-01-01T00:00:00Z</when></Placemark></kml>",
            encoding="utf-8",
        )
        violations, warnings = check_kml(kml_file)
        assert violations == []
        assert len(warnings) == 1
        assert warnings[0].startswith("May be a date, remove it if it is: ")
        assert check_kml(kml_file)[0] == []

    def test_times_as_pilots_write_them_are_found_and_removed(self, tmp_path):
        """They passed the check in a description (regression)."""
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        kml_file.write_text(
            "<kml><Placemark><name>Home strip T/O 1430</name><description>"
            "Flight 161430ZAUG26, landing 1545, TAF EDDS 1612/1718 24008KT FM161400"
            "</description></Placemark></kml>",
            encoding="utf-8",
        )
        for token in ("1430", "161430ZAUG26", "1545", "1612/1718", "FM161400"):
            assert any(v.endswith(token) for v in check_kml(kml_file)[0]), token
        assert obfuscate_kml_file(kml_file) is True
        assert check_kml(kml_file) == ([], [])
        content = kml_file.read_text(encoding="utf-8")
        assert "<name>Home strip T/O</name>" in content
        assert "Flight, landing, TAF EDDS 24008KT</description>" in content

    @pytest.mark.parametrize(
        ("body", "found"),
        [
            ('<Data name="Day"><value>16</value></Data>', "Day 16"),
            ('<SimpleData name="Month">08</SimpleData>', "Month 08"),
            ("<Data name='Month'><value>August</value></Data>", "Month August"),
            ('<Data name="DepartureTime"><value>1430</value></Data>', "1430"),
            (
                (
                    '<k:Data name="Date"><k:displayName>D</k:displayName>\n'
                    "<k:value><![CDATA[160826]]></k:value></k:Data>"
                ),
                "Date 160826",
            ),
            # The first point is at midnight, as every obfuscated flight is;
            # one of the others says it for all
            (
                (
                    '<gx:SimpleArrayData name="time"><gx:value>0000</gx:value>'
                    "<gx:value>1430</gx:value><gx:value>1431</gx:value>"
                    "</gx:SimpleArrayData>"
                ),
                "time 1430",
            ),
            # An empty one before it is none of its name
            (
                (
                    '<gx:SimpleArrayData name="speed"/>'
                    '<gx:SimpleArrayData name="time"><gx:value>1430</gx:value>'
                    "</gx:SimpleArrayData>"
                ),
                "time 1430",
            ),
            (
                (
                    "<description>http://example.org/?y=2026&amp;m=08&amp;d=16"
                    "</description>"
                ),
                "y=2026&m=08&d=16",
            ),
            (
                (
                    "<description><![CDATA[<table><tr><td>Day</td>\n<td>16</td></tr>\n"
                    "<tr><td>Month</td>\n<td>8</td></tr></table>]]></description>"
                ),
                "Day 16 Month 8",
            ),
        ],
    )
    def test_parts_of_a_date_under_names_of_their_own_warn(self, tmp_path, body, found):
        """A number alone passed in silence, whatever its field is called."""
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        kml_file.write_text(_kml(body), encoding="utf-8")
        violations, (warning,) = check_kml(kml_file)
        assert violations == []
        assert warning.endswith(found)
        assert obfuscate_kml_content(_kml(body)) is None

    @pytest.mark.parametrize(
        ("body", "violation"),
        [
            (
                "<description>http://example.org/?d=2026%2D08%2D16</description>",
                "Date not on Jan 1: 2026-08-16",
            ),
            (
                "<href>http://example.org/16%2FAug</href>",
                "Element href contains part of a date, remove it: 16/Aug",
            ),
        ],
    )
    def test_a_date_in_the_percent_codes_of_a_link_fails(
        self, tmp_path, body, violation
    ):
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        kml_file.write_text(_kml(body), encoding="utf-8")
        assert violation in check_kml(kml_file)[0]

    @staticmethod
    def _violations_after_rewrite(tmp_path, body):
        """What keeps a file with one timed track and ``body`` from its rewrite."""
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        kml_file.write_text(
            _kml(
                f"{body}<Placemark><gx:Track><when>2025-06-15T10:17:00Z</when>"
                "<gx:coord>8.0 50.0 300</gx:coord></gx:Track></Placemark>"
            ),
            encoding="utf-8",
        )
        if obfuscate_kml_file(kml_file):
            assert check_kml(kml_file) == ([], [])
            assert body in kml_file.read_text(encoding="utf-8")
            return []
        return check_kml(kml_file)[0]

    @pytest.mark.parametrize(
        "body",
        [
            "<description>See https://maps.example/?q=48.12%2C11.10 once</description>",
            "<description>https://maps.example/?q=48.12%2C11.10&amp;z=9</description>",
            "<href>https://maps.example/@48.12%2C11.10%2C15z</href>",
            "<href>https://maps.example/place/48.12%2C11.10/data</href>",
            # More decimals than a day has, and the month and year of 11.2025
            "<href>https://maps.example/?q=28.4567%2C11.2025</href>",
            "<href>https://maps.example/?q=48.1234%2C11.2025</href>",
        ],
    )
    def test_coordinates_in_the_percent_codes_of_a_link_pass(self, tmp_path, body):
        """The file kept its real times, as the rewrite cannot reach them."""
        assert self._violations_after_rewrite(tmp_path, body) == []

    @pytest.mark.parametrize(
        ("link", "token"),
        [
            # Either half may be the date, and the other the time
            ("?q=14.30%2C16.08", "16.08"),
            ("?q=12.08%2C16.08", "16.08"),
            ("?q=08.2026%2C16.08", "16.08"),
            ("?q=16.08%2C%2014.30", "16.08"),
            # Not what a map calls a place
            ("?d=48.12%2C16.08", "16.08"),
            ("?fuel=48.12%2C16.08", "16.08"),
            # The date goes on
            ("?q=48.12%2C16.08%202026", "16.08"),
            ("?q=48.12%2C16.08%2F2026", "16.08"),
            ("?q=48.12%2C16.08+2026", "16.08"),
            ("?q=48.12%2C16.08%2E2026", "16.08.2026"),
            ("?q=48.12%2C16.08%2E26", "16.08.26"),
            ("?q=48.12%2C16.08.", "16.08."),
            # The same day and month next to the coordinates
            ("?q=48.12%2C16.08&amp;d=16%2E08", "16.08"),
            ("?q=48.12%2C16.08&amp;t=14%3A30", "14:30"),
            ("?q=48.12%2C11.10&amp;d=2026%2D08%2D16", "2026-08-16"),
        ],
    )
    @pytest.mark.parametrize("tag", ["href", "description"])
    def test_a_date_next_to_coordinates_in_a_link_fails(
        self, tmp_path, link, token, tag
    ):
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        body = f"<{tag}>https://maps.example/{link}</{tag}>"
        kml_file.write_text(_kml(body), encoding="utf-8")
        assert any(v.endswith(f" {token}") for v in check_kml(kml_file)[0])

    @pytest.mark.parametrize(
        "body",
        [
            '<Style id="takeoff_1200"/>',
            '<Style id="sn_landing1200"/>',
            '<StyleMap id="arrival-1200-highlight"/>',
            '<Style><LineStyle id="landing_1200"/></Style>',
            "<styleUrl>#landing1200</styleUrl>",
            "<styleUrl>styles.kml#landing_1200</styleUrl>",
            '<Schema name="Fixes" id="arr-1012"/>',
            '<ExtendedData><SchemaData schemaUrl="#arr-1012"/></ExtendedData>',
        ],
    )
    def test_a_flight_word_in_the_id_of_a_style_is_no_time(self, tmp_path, body):
        """The file kept its real times, as the rewrite leaves the ids."""
        assert self._violations_after_rewrite(tmp_path, body) == []

    @pytest.mark.parametrize(
        ("body", "token"),
        [
            # A clock, and what makes the number one
            ('<Style id="s14:30"/>', "14:30"),
            ('<Style id="takeoff_14:30"/>', "14:30"),
            ('<Style id="takeoff_1430Z"/>', "1430Z"),
            ('<Style id="takeoff_1430_utc"/>', "1430"),
            ('<Style id="takeoff_1430_pm"/>', "1430"),
            ('<Style id="takeoff_1430-1545"/>', "1430-1545"),
            ('<Style id="takeoff_1430_1545Z"/>', "1545Z"),
            ('<Style id="Sat_takeoff_1430"/>', "1430"),
            ('<Style id="takeoff_1430_EDDS"/>', "1430"),
            ('<Style id="ETD_1430"/>', "1430"),
            ("<styleUrl>#takeoff_14:30</styleUrl>", "14:30"),
            ('<SchemaData schemaUrl="#takeoff_1430Z"/>', "1430Z"),
            # A date with the time after it
            ('<Style id="landing_2026-08-16_1430"/>', "2026-08-16"),
            ('<Style id="landing_2026-01-01_1430"/>', "1430"),
            ('<Style id="landing_1608_2026"/>', "1608_2026"),
            # Text, and the path of a reference
            ('<Style id="Takeoff 1430"/>', "1430"),
            ("<styleUrl>#Takeoff 1430</styleUrl>", "1430"),
            ("<styleUrl>takeoff_1430.kml#s</styleUrl>", "1430"),
            # What a viewer shows, or an app names after its time
            ('<Data name="T/O 1430"><value>1</value></Data>', "1430"),
            ('<Data name="landing_1430"><value>1</value></Data>', "1430"),
            ('<Schema name="landing_1430" id="s"/>', "1430"),
            ('<Placemark id="takeoff_1430"/>', "1430"),
            ("<name>takeoff_1430</name>", "1430"),
        ],
    )
    def test_a_time_in_or_next_to_an_id_fails(self, tmp_path, body, token):
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        kml_file.write_text(_kml(body), encoding="utf-8")
        assert any(v.endswith(f" {token}") for v in check_kml(kml_file)[0])

    @pytest.mark.parametrize(
        ("pattern", "make"),
        [
            ("_STYLE_ID_PATTERN", lambda size: "<Style" + " " * size),
            ("_STYLE_ID_PATTERN", lambda size: "<Style" + " id" * (size // 3)),
            ("_STYLE_ID_PATTERN", lambda size: '<Style id="' + "a" * size),
            ("_STYLE_ID_PATTERN", lambda size: "<styleUrl>" * (size // 10)),
            ("_STYLE_ID_PATTERN", lambda size: ' schemaUrl="' * (size // 12)),
            ("_LINK_COORDINATES_PATTERN", lambda size: "q=8.1," * (size // 6)),
            ("_LINK_COORDINATES_PATTERN", lambda size: "q=" + "8" * size),
            ("_LINK_COORDINATES_PATTERN", lambda size: "q=8." + "1" * size),
            ("_LINK_COORDINATES_PATTERN", lambda size: "q=8.1,8.1" + " " * size),
        ],
    )
    def test_the_ids_and_the_links_are_found_in_linear_time(self, pattern, make):
        def run(text):
            list(getattr(obfuscate_module, pattern).finditer(text))

        assert growth(run, make, 20_000) < LINEAR_GROWTH

    @pytest.mark.parametrize(
        "make",
        [
            lambda size: '<Data name="' * (size // 12),
            lambda size: "<Data" + " " * size,
            lambda size: "<Data" + " name=" * (size // 6),
            lambda size: '<Data name="Day">' + " " * size,
            lambda size: '<Data name="Day"><![CDATA[' * (size // 26),
        ],
    )
    def test_the_fields_are_found_in_linear_time(self, make):
        def run(text):
            list(obfuscate_module._FIELD_PATTERN.finditer(text))

        assert growth(run, make, 20_000) < LINEAR_GROWTH

    @pytest.mark.parametrize(
        "name",
        [
            "1_DEAGJ_DA20_260816_14-30",
            "16-08-EDDS",
            "16_08-EDDS-EDDP",
            "KW33_EDDS",
            "08-2026-EDDS",
            "EDDS-08-2026",
            "2026-08-EDDS",
            "Skitour Winter 2026",
            "EDDS Q1 2026",
        ],
    )
    def test_a_date_joined_to_a_time_or_a_word_is_refused(self, tmp_path, name):
        """The pattern of each one, or its season, let it pass (regression)."""
        kml_file = tmp_path / f"{name}.kml"
        kml_file.write_text("<kml/>", encoding="utf-8")
        assert check_kml(kml_file)[0] != []

        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        body = f"<Placemark><name>{name}</name></Placemark>"
        kml_file.write_text(_kml(body), encoding="utf-8")
        assert check_kml(kml_file)[0] != []
        assert obfuscate_kml_file(kml_file)
        assert check_kml(kml_file)[0] == []
        assert "26" not in kml_file.read_text(encoding="utf-8").partition("<name>")[2]

    def test_a_file_name_that_may_hold_a_date_warns(self, tmp_path):
        kml_file = tmp_path / "3_DEAGJ_DA20 16 kolovoza 2026.kml"
        kml_file.write_text("<kml/>", encoding="utf-8")
        assert check_kml(kml_file) == (
            [],
            ["File name may contain a date: 16 kolovoza 2026"],
        )

    def test_the_id_of_a_line_style_is_no_date_and_time(self, tmp_path):
        """Google My Maps names its styles by colour and width (regression)"""
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        body = (
            '<Style id="line-010101-1200-nodesc"/><Placemark>'
            "<name>{}</name><styleUrl>#line-010101-1200-nodesc</styleUrl>"
            # Not free text either, which the rewrite would not change
            "<styleUrl>line-010101-1200</styleUrl>"
            "</Placemark>"
        )
        kml_file.write_text(_kml(body.format("EDDS")), encoding="utf-8")
        assert check_kml(kml_file)[0] == []

        kml_file.write_text(_kml(body.format("EDDS 260101_1430")), encoding="utf-8")
        assert check_kml(kml_file)[0] == [
            "Time of day gives the flight away, remove it: 1430"
        ]
        assert obfuscate_kml_file(kml_file)
        assert "<name>EDDS 260101</name>" in kml_file.read_text(encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    def test_the_name_of_a_recorder_file_warns(self, tmp_path):
        """A glider's recorder names its files by the day: August 16th 2026"""
        name = "68GV0FS1"
        kml_file = tmp_path / f"{name}.kml"
        kml_file.write_text(
            f"<kml><Placemark><name>{name}.IGC</name>"
            "<styleUrl>#7C8FA0B1</styleUrl></Placemark></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file) == (
            [],
            [
                "File name may be a flight recorder's, which starts with the date: "
                + name,
                "Name may be a flight recorder's, which starts with the date: " + name,
            ],
        )

    def test_the_directory_check_keeps_the_warnings_apart(self, tmp_path):
        (tmp_path / "1_DEHYL_DA40.kml").write_text(
            "<kml><Placemark><name>Let 16 kolovoza 2026</name>"
            "<when>2026-01-01T00:00:00Z</when></Placemark></kml>",
            encoding="utf-8",
        )
        check = check_directory(tmp_path)
        assert check.violations == {}
        assert list(check.warnings) == ["1_DEHYL_DA40.kml"]
        assert check_directory(tmp_path).violations == {}

    def test_a_directory_whose_name_may_hold_a_date_warns(self, tmp_path):
        directory = tmp_path / "August tour 2026"
        directory.mkdir()
        (directory / "1_DEHYL_DA40.kml").write_text("<kml/>", encoding="utf-8")
        assert check_directory(tmp_path) == (
            {},
            {
                "August tour 2026/": [
                    "Directory name may contain a date: August tour 2026"
                ]
            },
        )

    def test_the_check_prints_the_warnings_and_passes(
        self, tmp_path, monkeypatch, capsys
    ):
        (tmp_path / "1_DEHYL_DA40.kml").write_text(
            "<kml><Placemark><name>Let 16 kolovoza 2026</name>"
            "<when>2026-01-01T00:00:00Z</when></Placemark></kml>",
            encoding="utf-8",
        )
        monkeypatch.setattr("sys.argv", ["obfuscate", str(tmp_path), "--check"])

        obfuscate_module.main()

        captured = capsys.readouterr()
        assert "properly obfuscated" in captured.out
        assert "not refused" in captured.err
        assert "1_DEHYL_DA40.kml: May be a date" in captured.err

    def test_weekday_in_a_file_is_a_violation(self, tmp_path):
        """The timestamps moved to January 1st, the weekday of the flight
        did not."""
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        kml_file.write_text(
            "<kml><Placemark><name>Saturday flight</name>"
            "<when>2026-01-01T00:00:00Z</when></Placemark></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == [
            "Weekday gives the day of the flight away, remove it: Saturday"
        ]

    @pytest.mark.parametrize(
        ("element", "time"),
        [
            ("<name>EDDS 1513h</name>", "1513h"),
            ("<name>Evening flight 18:30</name>", "18:30"),
            ("<description>Off blocks 0930Z</description>", "0930Z"),
            ("<description>logged 2026-01-01T09:12:00Z</description>", "T09:12:00Z"),
            # Zones other than UTC and the German ones, the local time and
            # the hours, with the fraction and the offset along
            ("<name>Home strip - Aunt farm 1430 GMT</name>", "1430 GMT"),
            ("<name>Aunt farm 1430 EST</name>", "1430 EST"),
            ("<name>Aunt farm 14:30 BST</name>", "14:30 BST"),
            ("<name>Aunt farm 1430 local</name>", "1430 local"),
            ("<name>Aunt farm 0930 hours</name>", "0930 hours"),
            ("<name>Aunt farm 14:30 +02:00</name>", "14:30 +02:00"),
            ("<name>Aunt farm 14:30:00.123Z</name>", "14:30:00.123Z"),
        ],
    )
    def test_time_of_day_in_a_file_is_a_violation(self, tmp_path, element, time):
        """The timestamps start at midnight, a time in a name would not."""
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        kml_file.write_text(
            f"<kml><Placemark>{element}"
            "<when>2026-01-01T00:00:00Z</when></Placemark></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == [
            f"Time of day gives the flight away, remove it: {time}"
        ]

    @pytest.mark.parametrize(
        "time",
        [
            "2026-01-01T15:13:00Z",
            "2026-01-01T00:00:01Z",
            "2026-01-01T00:01:00Z",
            "2026-01-02T00:00:00Z",
        ],
    )
    def test_a_flight_starting_at_another_time_is_a_violation(self, tmp_path, time):
        """Only midnight on January 1st gives nothing away."""
        kml_file = tmp_path / "1_DEHYL_DA40.kml"
        kml_file.write_text(
            f"<kml><Placemark><when>{time}</when>"
            "<when>2026-01-03T00:00:00Z</when></Placemark></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == [
            f"Flight does not start at 00:00:00 on Jan 1: {time}"
        ]

    def test_description_time_must_be_midnight(self, tmp_path):
        kml_file = tmp_path / "c.kml"
        kml_file.write_text(
            "<kml><description>Flight Jan 01 2026 03:01PM path of OE-AKI"
            "</description></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == [
            "Description date not on Jan 1 at 12:00AM: Flight Jan 01 2026 03:01PM"
        ]
        kml_file.write_text(
            "<kml><description>Flight Jan 01 2026 12:00AM path of OE-AKI"
            "</description></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == []

    def test_unreadable_file_is_a_violation(self, tmp_path):
        # A file that cannot be read must not be certified as obfuscated
        violations = check_kml(tmp_path / "missing.kml")[0]
        assert len(violations) == 1
        assert "Cannot read file" in violations[0]

    def test_directory_check(self, tmp_path):
        (tmp_path / "a.kml").write_text(SAMPLE_KML, encoding="utf-8")
        (tmp_path / "b.kml").write_text(SAMPLE_KML, encoding="utf-8")
        assert set(check_directory(tmp_path).violations) == {"a.kml", "b.kml"}
        obfuscate_kml_directory(tmp_path)
        assert check_directory(tmp_path).violations == {}


class TestDifferentYearsAndMidnight:
    def test_preserves_different_years(self, tmp_path):
        kml_2026 = SAMPLE_KML.replace("2025-02-04", "2026-06-15").replace(
            "04 Feb 2025", "15 Jun 2026"
        )
        result = obfuscate_kml_content(kml_2026)
        assert result is not None
        assert "2026-01-01T00:00:00.5848380Z" in result
        assert "2026-06-15" not in result

    def test_midnight_crossover(self, tmp_path):
        """A flight across midnight starts at midnight and keeps its length."""
        kml = (
            "<kml><Placemark><name>Log Start: 04 Feb 2025 23:55 Z</name></Placemark>"
            "<when>2025-02-04T23:55:00.0000000Z</when>"
            "<when>2025-02-05T00:15:00.0000000Z</when>"
            "<Placemark><name>Log Stop: 04 Mar 2025 00:15 Z</name></Placemark></kml>"
        )
        result = obfuscate_kml_content(kml)
        assert result is not None
        assert _whens(result) == [
            "2025-01-01T00:00:00.0000000Z",
            "2025-01-01T00:20:00.0000000Z",
        ]
        assert "<name>Log Stop: 2025-01-01</name>" in result
        kml_file = tmp_path / "late.kml"
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0] == []


class TestExtractFrac:
    @pytest.mark.parametrize(
        "ts,expected",
        [
            ("2025-02-04T10:02:15.5848385Z", ".5848385"),
            ("2025-02-04T10:02:15.123", ".123"),
            ("2025-02-04T10:02:15.5+02:00", ".5"),
            ("2025-02-04T10:02:15,5Z", ".5"),
            ("2025-02-04T10:02:15,123456+02:00", ".123456"),
            ("2025-02-04T10:02:15Z", ""),
        ],
    )
    def test_extract(self, ts, expected):
        assert _extract_frac(ts) == expected


class TestProperties:
    @settings(max_examples=100)
    @given(
        st.datetimes(
            # Hypothesis takes naive bounds and adds the time zone itself
            min_value=datetime(2000, 1, 2),  # noqa: DTZ001
            max_value=datetime(2099, 12, 30),  # noqa: DTZ001
            timezones=st.just(UTC),
        ),
        st.lists(st.integers(min_value=0, max_value=3600), min_size=1, max_size=8),
    )
    def test_idempotent_and_deltas_preserved(self, start, gaps):
        start = start.replace(microsecond=0)
        times = [start]
        for gap in gaps:
            times.append(times[-1] + timedelta(seconds=gap))
        content = (
            "<kml>"
            + "".join(f"<when>{t.strftime('%Y-%m-%dT%H:%M:%S')}Z</when>" for t in times)
            + "</kml>"
        )

        once = obfuscate_kml_content(content)
        if once is None:
            # Already at midnight on Jan 1
            assert (start.month, start.day) == (1, 1)
            assert start.time() == datetime.min.time()
            return

        shifted = [_parse_utc(ts) for ts in _whens(once)]
        assert shifted[0] == start.replace(month=1, day=1, hour=0, minute=0, second=0)
        for original_gap, (a, b) in zip(gaps, pairwise(shifted), strict=True):
            assert (b - a) == timedelta(seconds=original_gap)
        assert obfuscate_kml_content(once) is None

    @given(st.text(alphabet="0123456789 -\tAugMai.", max_size=40))
    @example("EDDS 16 Aug 2026")
    @example("116 Aug 2026")
    @example("6 Aug 2026-08-16")
    @example("12026-08-16")
    def test_the_rewrite_knows_every_date_shape_the_parser_reads(self, text):
        """A date DATE_PATTERN finds is one NAME_YEAR_DATE_PATTERN moves."""
        for match in DATE_PATTERN.finditer(text):
            assert NAME_YEAR_DATE_PATTERN.fullmatch(match.group(0)), match.group(0)

    @given(
        st.sampled_from(
            [
                "",
                "EDDS",
                "EDDS to EDDP",
                "Leg 2:",
                "Sat",
                "Home strip",
                # A number and a word that is no month before the date
                "Leg 2 Sat",
                "Abflug 14:30 Uhr",
                "10:45 DLH 1234",
            ]
        ),
        st.sampled_from(
            [
                "%d.%m.%Y",
                "%d %B %Y",
                "%B %d, %Y",
                "%Y/%m/%d",
                "%d-%b-%Y",
                "%Y-%m-%d",
                "%d %b %Y",
            ]
        ),
        st.dates(min_value=date(1950, 1, 1), max_value=date(2099, 12, 31)),
        st.sampled_from(["", "14:30", "1430Z", "(2)", "EDDP", "1"]),
    )
    @example("Leg 2 Sat", "%Y-%m-%d", date(2026, 8, 16), "")
    @example("Abflug 14:30 Uhr", "%Y-%m-%d", date(2026, 8, 16), "")
    def test_a_name_keeps_the_year_of_every_date_form(self, before, form, day, after):
        """What gives the parser a year gives it the same after the rewrite."""
        name = f"{before} {day.strftime(form)} {after}".strip()
        once = _scrubbed_text("name", name)
        years = [
            int(re.findall(r"\d{4}", found[1])[0])
            if (found := flight_log_date(text))
            else None
            for text in (name, once)
        ]
        if years == [None, None]:
            years = [(dated_name(text) or (0, 0, 0))[2] for text in (name, once)]
        assert years == [day.year, day.year]
        assert _scrubbed_text("name", once) == once

    @given(
        st.sampled_from(["", "EDDS ", "EDDS_", "KW33 ", "EDDS KW33, ", "Sat ", "Aug "]),
        st.sampled_from(
            [
                "%Y_%m_%d_%H_%M",
                "%Y_%m_%d_%H_%M_%S",
                "%d_%m_%Y_%H_%M",
                "%d-%m-%Y-%H-%M",
                "%Y-%m-%d_%H-%M",
                "%Y-%m-%d %H:%M:%S",
                "%d.%m.%Y %H.%M",
                "%d %b %Y %H:%M",
            ]
        ),
        st.datetimes(
            min_value=datetime(1950, 1, 1),  # noqa: DTZ001
            max_value=datetime(2099, 12, 31),  # noqa: DTZ001
        ),
        st.sampled_from(["", " EDDP", "_EDDP", ", Sat"]),
    )
    @example("", "%Y_%m_%d_%H_%M", datetime(2026, 8, 16, 14, 30), "")  # noqa: DTZ001
    @example("KW33 ", "%Y-%m-%d_%H-%M", datetime(2026, 8, 16, 14, 30), "")  # noqa: DTZ001
    def test_a_name_keeps_nothing_of_a_date_and_time_but_the_year(
        self, before, form, start, after
    ):
        """The minute stayed behind the new date ("01.01.2026_30"), or took
        its year along with it, and so did a week before it (regression)."""
        name = f"{before}{start.strftime(form)}{after}"
        once = _scrubbed_text("name", name)
        # The check lets the two days after January 1st pass
        numbers = set(re.findall(r"\d+", once)) - {"01", "02", "03"}
        assert numbers == {str(start.year)}, once
        assert self._year(once) == self._year(name) is not None, once
        assert ("EDDS" in name, "EDDP" in name) == ("EDDS" in once, "EDDP" in once)
        assert _scrubbed_text("name", once) == once

    @staticmethod
    def _year(name):
        """The year a name gives the parser, and whether it goes first."""
        if found := flight_log_date(name):
            return True, re.findall(r"\d{4}", found[1])[0]
        dated = dated_name(name) or glider_year(name)
        return dated and (False, dated[2])

    @given(
        st.lists(
            st.sampled_from(
                [
                    "EDDS",
                    "-",
                    "_",
                    " ",
                    " ",
                    "KW33",
                    "Aug",
                    "Sat",
                    "1",
                    "2026-08-16",
                    "2026_08_16",
                    "16-08-2026",
                    "16.08.2025",
                    "17 Aug 2025",
                    "01.01.2024",
                    "_14_30",
                    "-14-30",
                    "_30_05",
                    " 14:30",
                    " Uhr ",
                    "2 Sat ",
                    " 2026",
                    "OE-1608 2024",
                    " Summer",
                ]
            ),
            min_size=1,
            max_size=8,
        )
    )
    @example(["17 Aug 2025", " ", "2026_08_16", "_14_30"])
    @example(["Aug", " ", "2026-08-16"])
    @example(["2 Sat ", "2026-08-16"])
    @example([" 14:30", " Uhr ", " 2026"])
    @example(["OE-1608 2024", " Summer"])
    def test_a_name_of_any_parts_keeps_its_year(self, parts):
        name = "".join(parts)
        once = _scrubbed_text("name", name)
        if (year := self._year(name)) is not None:
            assert self._year(once) == year, once
        assert _scrubbed_text("name", once) == once


class TestCLI:
    def test_check_mode_exits_1_on_violations(self, tmp_path, capsys):
        (tmp_path / "test.kml").write_text(SAMPLE_KML, encoding="utf-8")
        with (
            patch("sys.argv", ["obfuscate", str(tmp_path), "--check"]),
            pytest.raises(SystemExit) as e,
        ):
            main()
        assert e.value.code == 1
        out = capsys.readouterr().out
        assert "violations" in out
        # The way out, for a file an earlier version left at its time of day
        assert "make obfuscate" in out

    def test_check_mode_exits_0_on_clean(self, tmp_path, capsys):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(SAMPLE_KML, encoding="utf-8")
        obfuscate_kml_file(kml_file)
        with patch("sys.argv", ["obfuscate", str(tmp_path), "--check"]):
            main()
        assert "All 1 KML file(s) are properly obfuscated" in capsys.readouterr().out

    def test_check_mode_reports_leftover_temp_files(self, tmp_path, capsys):
        (tmp_path / ".test.kml.abcd.tmp").write_text(SAMPLE_KML, encoding="utf-8")
        with (
            patch("sys.argv", ["obfuscate", str(tmp_path), "--check"]),
            pytest.raises(SystemExit) as e,
        ):
            main()
        assert e.value.code == 1
        assert ".test.kml.abcd.tmp: Leftover temporary file" in capsys.readouterr().out

    def test_nested_files_are_obfuscated_and_named_by_their_path(
        self, tmp_path, capsys
    ):
        (tmp_path / "sub").mkdir()
        (tmp_path / "sub" / "test.kml").write_text(SAMPLE_KML, encoding="utf-8")
        with patch("sys.argv", ["obfuscate", str(tmp_path)]):
            main()
        assert "Obfuscated 1 of 1" in capsys.readouterr().out
        (tmp_path / "sub" / "test.kml").write_text(SAMPLE_KML, encoding="utf-8")
        with (
            patch("sys.argv", ["obfuscate", str(tmp_path), "--check"]),
            pytest.raises(SystemExit),
        ):
            main()
        assert "  sub/test.kml: " in capsys.readouterr().out

    def test_obfuscate_mode(self, tmp_path, capsys):
        (tmp_path / "test.kml").write_text(SAMPLE_KML, encoding="utf-8")
        with patch("sys.argv", ["obfuscate", str(tmp_path)]):
            main()
        assert "Obfuscated 1 of 1" in capsys.readouterr().out

    def test_obfuscate_mode_exits_1_for_a_file_it_could_not_fix(self, tmp_path, capsys):
        # Not a read-only file, which root may write all the same
        (tmp_path / "test.kml").write_text(SAMPLE_KML, encoding="utf-8")
        with (
            patch("sys.argv", ["obfuscate", str(tmp_path)]),
            patch("flown.obfuscate.obfuscate_kml_file", return_value=False),
            pytest.raises(SystemExit) as e,
        ):
            main()
        assert e.value.code == 1
        assert "test.kml: " in capsys.readouterr().out

    def test_each_date_is_reported_once(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(
            "<kml><Placemark><when>2025-01-01T00:00:00Z</when></Placemark>"
            "<ExtendedData>2025-09-21 2025-09-21 2025-09-21</ExtendedData></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == ["Date not on Jan 1: 2025-09-21"]

    def test_numbers_that_are_no_time_pass_the_check(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(
            '<kml><Style id="1712345678901"/>'
            "<Placemark><styleUrl>#1712345678901</styleUrl>"
            "<when>2025-01-01T00:00:00Z</when>"
            "<description>Call 2125551234, serial 3912345678</description>"
            "<LookAt><range>1234567890</range></LookAt></Placemark></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == []

    def test_a_past_unix_time_in_a_name_fails_the_check(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(
            "<kml><Placemark><when>2025-01-01T00:00:00Z</when>"
            "<name>Flight 1710406320</name></Placemark></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == [
            "Unix time not at midnight on Jan 1, remove it: 1710406320"
        ]

    def test_a_past_unix_time_next_to_a_style_reference_fails(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(
            '<kml><Style id="1712345678901"/>'
            "<Placemark><styleUrl>#1712345678901</styleUrl>"
            "<when>2025-01-01T00:00:00Z</when>"
            "<description>Landed 1710406320</description></Placemark></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == [
            "Unix time not at midnight on Jan 1, remove it: 1710406320"
        ]

    def test_a_unix_time_of_day_is_reported_as_one(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        # Noon on January 1st: on the right day, at a time of day
        kml_file.write_text(
            "<kml><Placemark><when>2025-01-01T00:00:00Z</when></Placemark>"
            "<ExtendedData><value>1735732800</value></ExtendedData></kml>",
            encoding="utf-8",
        )
        assert check_kml(kml_file)[0] == [
            "Unix time not at midnight on Jan 1, remove it: 1735732800"
        ]

    def test_exits_1_for_invalid_directory(self, tmp_path, capsys):
        with (
            patch("sys.argv", ["obfuscate", str(tmp_path / "nonexistent")]),
            pytest.raises(SystemExit) as e,
        ):
            main()
        assert e.value.code == 1
        assert "not a directory" in capsys.readouterr().err


class TestUnparsableDates:
    """Dates the patterns match but the calendar rejects.

    In a name they move to January 1st, since the parser reads their year;
    elsewhere they stay as they are.
    """

    def test_description_with_unknown_month(self):
        content = (
            "<kml><when>2025-02-04T09:37:00Z</when>"
            "<description>Flight Foo 12 2025 03:01PM</description></kml>"
        )
        result = obfuscate_module.obfuscate_kml_content(content)
        assert result is not None
        assert "Flight Foo 12 2025 03:01PM" in result
        assert "2025-01-01T00:00:00Z" in result

    def test_description_with_invalid_day(self):
        content = (
            "<kml><when>2025-02-04T09:37:00Z</when>"
            "<description>Flight Feb 31 2025 03:01PM</description></kml>"
        )
        result = obfuscate_module.obfuscate_kml_content(content)
        assert result is not None
        assert "Flight Feb 31 2025 03:01PM" in result

    def test_route_name_with_unknown_month(self):
        content = (
            "<kml><when>2025-02-04T09:37:00Z</when>"
            "<name>EDDS to EDDP - 16 Foo 2025</name></kml>"
        )
        result = obfuscate_module.obfuscate_kml_content(content)
        assert result is not None
        assert "16 Foo 2025" in result

    def test_route_name_with_invalid_day(self):
        """The parser reads the year of a day that does not exist as well."""
        content = (
            "<kml><when>2025-02-04T09:37:00Z</when>"
            "<name>EDDS to EDDP - 31 Feb 2025</name></kml>"
        )
        result = obfuscate_module.obfuscate_kml_content(content)
        assert result == (
            "<kml><when>2025-01-01T00:00:00Z</when>"
            "<name>EDDS to EDDP - 01 Jan 2025</name></kml>"
        )

    def test_route_only_document(self):
        content = "<kml><name>EDDS to EDDP - 16 Aug 2026</name></kml>"
        result = obfuscate_module.obfuscate_kml_content(content)
        assert result == "<kml><name>EDDS to EDDP - 01 Jan 2026</name></kml>"

    def test_an_iso_route_date(self, tmp_path):
        """The parser reads it as the date of the route, as it reads 16 Aug 2026."""
        content = "<kml><name>EDDS to EDDP - 2026-08-16</name></kml>"
        result = obfuscate_module.obfuscate_kml_content(content)
        assert result == "<kml><name>EDDS to EDDP - 2026-01-01</name></kml>"
        kml_file = tmp_path / "route.kml"
        kml_file.write_text(content, encoding="utf-8")
        assert any("Route name date" in v for v in check_kml(kml_file)[0])
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0] == []
        # A day that does not exist moves, as in the other form
        assert (
            obfuscate_kml_content("<kml><name>X - 2026-02-31</name></kml>")
            == "<kml><name>X - 2026-01-01</name></kml>"
        )

    def test_unparsable_dates_alone_give_none(self):
        assert obfuscate_kml_content("<kml><name>X - 31 Foo 2026</name></kml>") is None
        assert (
            obfuscate_kml_content(
                "<kml><description>Flight Foo 12 2026 03:01PM</description></kml>"
            )
            is None
        )


CHARTERWARE_NAME = "2026-01-12_1513h_OE-AKI_LOAV-LOAV.kml"


class TestRenameCharterwareFiles:
    def _write(self, directory, name):
        path = directory / name
        path.write_text(CHARTERWARE_KML, encoding="utf-8")
        return path

    def test_date_and_time_are_removed(self, tmp_path):
        path = self._write(tmp_path, CHARTERWARE_NAME)
        other = self._write(tmp_path, "1_DEAGJ_DA20.kml")

        result = rename_charterware_files([other, path])

        renamed = tmp_path / "2026-01-01_0000h_OE-AKI_LOAV-LOAV.kml"
        assert result == [other, renamed]
        assert renamed.read_text(encoding="utf-8") == CHARTERWARE_KML
        assert not path.exists()
        info = parse_aircraft_from_filename(renamed.name)
        assert info is not None
        assert info.route == "LOAV-LOAV"

    def test_numbers_follow_the_flight_order_per_year(self, tmp_path):
        names = [
            "2026-03-05_0830h_OE-AKI_LOAV-LOAV.kml",
            "2025-07-01_1200h_D-EXYZ_EDDF-EDDM.kml",
            "2026-01-12_1513h_OE-AKI_LOAV-LOAV.kml",
            "2026-02-01_0900h_D-EXYZ_EDDF-EDDM.KML",
        ]
        paths = [self._write(tmp_path, name) for name in names]

        result = rename_charterware_files(paths)

        assert [p.name for p in result] == [
            "2026-01-01_0002h_OE-AKI_LOAV-LOAV.kml",
            "2025-01-01_0000h_D-EXYZ_EDDF-EDDM.kml",
            "2026-01-01_0000h_OE-AKI_LOAV-LOAV.kml",
            "2026-01-01_0001h_D-EXYZ_EDDF-EDDM.KML",
        ]
        assert sorted(p.name for p in tmp_path.iterdir()) == sorted(
            p.name for p in result
        )

    def test_new_files_continue_after_existing_numbers(self, tmp_path):
        self._write(tmp_path, "2026-01-01_0059h_OE-AKI_LOAV-LOAV.kml")
        path = self._write(tmp_path, CHARTERWARE_NAME)

        assert rename_charterware_files([path])[0].name == (
            "2026-01-01_0100h_OE-AKI_LOAV-LOAV.kml"
        )

    def test_existing_files_are_never_replaced(self, tmp_path):
        """A file the scan missed or a dangling symlink still takes the name."""
        (tmp_path / "2026-01-01_0000h_OE-AKI_LOAV-LOAV.kml").symlink_to(
            tmp_path / "missing"
        )
        taken = tmp_path / "2026-01-01_0001h_OE-AKI_LOAV-LOAV.kml"
        taken.write_text("other flight", encoding="utf-8")
        path = self._write(tmp_path, CHARTERWARE_NAME)

        with patch.object(
            obfuscate_module, "_used_charterware_slots", return_value=set()
        ):
            result = rename_charterware_files([path])

        assert result[0].name == "2026-01-01_0002h_OE-AKI_LOAV-LOAV.kml"
        assert taken.read_text(encoding="utf-8") == "other flight"

    def test_free_numbers_below_the_highest_are_used_last(self, tmp_path):
        self._write(tmp_path, "2026-01-01_2359h_OE-AKI_LOAV-LOAV.kml")
        path = self._write(tmp_path, CHARTERWARE_NAME)

        assert rename_charterware_files([path])[0].name == (
            "2026-01-01_0000h_OE-AKI_LOAV-LOAV.kml"
        )

    def test_no_free_number_keeps_the_file(self, tmp_path, capsys):
        path = self._write(tmp_path, CHARTERWARE_NAME)
        with patch.object(
            obfuscate_module,
            "_used_charterware_slots",
            return_value=set(range(obfuscate_module.MINUTES_PER_DAY)),
        ):
            assert rename_charterware_files([path]) == [path]
        assert path.exists()
        assert "no free January 1st name" in capsys.readouterr().err

    def test_rename_failure_keeps_the_file(self, tmp_path, capsys):
        path = self._write(tmp_path, CHARTERWARE_NAME)
        with (
            patch("flown.obfuscate.os.link", side_effect=OSError("denied")),
            patch("flown.obfuscate.os.rename", side_effect=OSError("denied")),
        ):
            assert rename_charterware_files([path]) == [path]
        assert "Cannot rename" in capsys.readouterr().err
        assert path.exists()

    def test_a_name_taken_after_the_scan_is_not_overwritten(self, tmp_path):
        """Another run renaming into the directory must not lose a flight."""
        path = self._write(tmp_path, CHARTERWARE_NAME)
        taken = tmp_path / "2026-01-01_0000h_OE-AKI_LOAV-LOAV.kml"
        real_link = os.link

        def link_after_other_run(src, dst, **kwargs):
            if Path(dst) == taken and not taken.exists():
                taken.write_text("other flight", encoding="utf-8")
            return real_link(src, dst, **kwargs)

        with patch("flown.obfuscate.os.link", side_effect=link_after_other_run):
            renamed = rename_charterware_files([path])

        assert taken.read_text(encoding="utf-8") == "other flight"
        assert renamed == [tmp_path / "2026-01-01_0001h_OE-AKI_LOAV-LOAV.kml"]
        assert not path.exists()

    def test_renames_without_hard_link_support(self, tmp_path):
        path = self._write(tmp_path, CHARTERWARE_NAME)
        with patch("flown.obfuscate.os.link", side_effect=OSError("no links")):
            renamed = rename_charterware_files([path])
        assert renamed == [tmp_path / "2026-01-01_0000h_OE-AKI_LOAV-LOAV.kml"]
        assert renamed[0].exists()
        assert not path.exists()

    def test_obfuscated_names_and_symlinks_are_left_alone(self, tmp_path):
        done = self._write(tmp_path, "2026-01-01_0000h_OE-AKI_LOAV-LOAV.kml")
        target = self._write(tmp_path, "target.txt")
        link = tmp_path / CHARTERWARE_NAME
        link.symlink_to(target)

        assert rename_charterware_files([done, link]) == [done, link]
        assert link.is_symlink()

    def test_unlistable_directory_has_no_used_numbers(self, tmp_path):
        with patch.object(Path, "iterdir", side_effect=OSError("denied")):
            assert obfuscate_module._used_charterware_slots(tmp_path, "2026") == set()

    def test_directory_obfuscation_renames_and_rewrites(self, tmp_path, capsys):
        self._write(tmp_path, CHARTERWARE_NAME)
        (tmp_path / "2026-01-01_0000h_OE-AKI_LOAV-LOAV.kml").write_text(
            obfuscate_kml_content(CHARTERWARE_KML), encoding="utf-8"
        )
        with patch("sys.argv", ["obfuscate", str(tmp_path)]):
            main()
        assert "Obfuscated 1 of 2" in capsys.readouterr().out
        assert sorted(p.name for p in tmp_path.iterdir()) == [
            "2026-01-01_0000h_OE-AKI_LOAV-LOAV.kml",
            "2026-01-01_0001h_OE-AKI_LOAV-LOAV.kml",
        ]
        assert check_directory(tmp_path).violations == {}
        assert obfuscate_kml_directory(tmp_path) == 0


class TestErrorBranches:
    def test_exception_in_one_file_is_logged_and_the_rest_continue(
        self, tmp_path, capsys
    ):
        first = tmp_path / "1.kml"
        second = tmp_path / "2.kml"
        for path in (first, second):
            path.write_text(SAMPLE_KML, encoding="utf-8")

        original = obfuscate_module.obfuscate_kml_file

        def flaky(path):
            if path == first:
                raise RuntimeError("boom")
            return original(path)

        with patch.object(obfuscate_module, "obfuscate_kml_file", side_effect=flaky):
            assert obfuscate_module.obfuscate_kml_files([first, second]) == 1
        assert "Failed to obfuscate" in capsys.readouterr().err
        assert "2025-01-01" in second.read_text(encoding="utf-8")

    def test_os_error_is_logged_without_a_traceback(self, tmp_path, capsys):
        path = tmp_path / "1.kml"
        path.write_text(SAMPLE_KML, encoding="utf-8")

        with patch.object(
            obfuscate_module,
            "obfuscate_kml_file",
            side_effect=PermissionError("read-only"),
        ):
            assert obfuscate_module.obfuscate_kml_files([path]) == 0
        err = capsys.readouterr().err
        assert "Failed to obfuscate" in err
        assert "read-only" in err
        assert "Traceback" not in err

    def test_unlistable_directory_yields_no_files(self, tmp_path):
        with patch.object(Path, "iterdir", side_effect=OSError("denied")):
            assert obfuscate_module._list_kml_files(tmp_path).files == []

    def test_write_flushes_to_disk_before_replacing(self, tmp_path):
        kml_file = tmp_path / "test.kml"
        kml_file.write_text(SAMPLE_KML, encoding="utf-8")
        calls = []
        real_fsync = os.fsync

        def recording_fsync(fd):
            calls.append(fd)
            return real_fsync(fd)

        with patch("flown.cache.os.fsync", side_effect=recording_fsync):
            assert obfuscate_module.obfuscate_kml_file(kml_file) is True
        # Once for the temp file, once for the directory entry
        assert len(calls) == 2


def _kml(body):
    return f"<kml><when>2026-01-01T00:00:00Z</when>{body}</kml>"


class TestNamesAndDescriptions:
    """What the check reports in a name or a description, the rewrite fixes."""

    @pytest.mark.parametrize(
        ("body", "violation", "fixed"),
        [
            (
                "<name>EDDS-EDDP 16 Aug</name>",
                "Name or description contains part of a date: 16 Aug",
                "<name>EDDS-EDDP</name>",
            ),
            (
                "<name>Rundflug 16.08.</name>",
                "Name or description contains part of a date: 16.08.",
                "<name>Rundflug</name>",
            ),
            (
                "<name>Flug 2026 08 16</name>",
                "Date not on Jan 1: 2026 08 16",
                "<name>Flug 01.01.2026</name>",
            ),
            (
                "<name>EDDS 16\u201308\u20132026</name>",
                "Date not on Jan 1: 16\u201308\u20132026",
                "<name>EDDS 01.01.2026</name>",
            ),
            (
                "<name>EDDS 16 Aug 2026</name>",
                "Date not on Jan 1: 16 Aug 2026",
                "<name>EDDS 01 Jan 2026</name>",
            ),
            (
                "<name>Sunday 14:30 local</name>",
                "Weekday gives the day of the flight away, remove it: Sunday",
                "<name></name>",
            ),
            (
                "<name>log 1710406320</name>",
                "Unix time not at midnight on Jan 1, remove it: 1710406320",
                "<name>log</name>",
            ),
            (
                "<name>EDAW 10am-12pm EDAQ</name>",
                "Time of day gives the flight away, remove it: 12pm",
                "<name>EDAW EDAQ</name>",
            ),
            (
                "<description>Off blocks 10 AM, on blocks 11 PM</description>",
                "Time of day gives the flight away, remove it: 10 AM",
                "<description>Off blocks, on blocks</description>",
            ),
            (
                "<description>Flown on 16 Aug, back by 18:00</description>",
                "Name or description contains part of a date: 16 Aug",
                "<description>Flown on, back by</description>",
            ),
            (
                "<name><![CDATA[Trip 16/08 <b>]]></name>",
                "Name or description contains part of a date: 16/08",
                "<name><![CDATA[Trip <b>]]></name>",
            ),
            (
                "<name>Trip 16<!-- -->.08.2026 &amp; back</name>",
                "Date not on Jan 1: 16.08.2026",
                "<name>Trip 01.01.2026 &amp; back</name>",
            ),
            # Times after a date with hyphens or underscores, ranges with a
            # dot and German ranges of days, which left a part behind
            (
                "<name>Aunt farm 2026-01-01 14-30</name>",
                "Time of day gives the flight away, remove it: 14-30",
                "<name>Aunt farm 2026-01-01</name>",
            ),
            (
                "<name>Aunt farm 2026-01-01 14_30</name>",
                "Time of day gives the flight away, remove it: 14_30",
                "<name>Aunt farm 2026-01-01</name>",
            ),
            # With the letter of the clock, which read as a unit
            (
                "<name>Aunt farm 2026-01-01 14-30h</name>",
                "Time of day gives the flight away, remove it: 14-30h",
                "<name>Aunt farm 2026-01-01</name>",
            ),
            (
                "<name>Aunt farm 2026-01-01_14-30 h EDDS</name>",
                "Time of day gives the flight away, remove it: 14-30 h",
                "<name>Aunt farm 2026-01-01 EDDS</name>",
            ),
            (
                "<name>Aunt farm 14.30-15.45 Uhr</name>",
                "Time of day gives the flight away, remove it: 14.30-15.45 Uhr",
                "<name>Aunt farm</name>",
            ),
            (
                "<name>Aunt farm 01.01.2026 14.30-15.45 Uhr</name>",
                "Time of day gives the flight away, remove it: 14.30-15.45 Uhr",
                "<name>Aunt farm 01.01.2026</name>",
            ),
            (
                "<name>Aunt farm 16.-18.08.2026</name>",
                "Date not on Jan 1: 16.-18.08.2026",
                "<name>Aunt farm 01.01.2026</name>",
            ),
            # A range joined by a word, and a hyphenated time after the T
            (
                "<name>Aunt farm 14.30 bis 15.45 Uhr</name>",
                "Time of day gives the flight away, remove it: 14.30 bis 15.45 Uhr",
                "<name>Aunt farm</name>",
            ),
            (
                "<name>Aunt farm 2026-01-01T14-30-00Z EDDS</name>",
                "Time of day gives the flight away, remove it: T14-30-00Z",
                "<name>Aunt farm 2026-01-01 EDDS</name>",
            ),
        ],
    )
    def test_the_rewrite_fixes_what_the_check_reports(
        self, tmp_path, body, violation, fixed
    ):
        kml_file = tmp_path / "flight.kml"
        kml_file.write_text(_kml(body), encoding="utf-8")
        assert violation in check_kml(kml_file)[0]

        assert obfuscate_kml_content(_kml(body)) == _kml(fixed)
        kml_file.write_text(_kml(fixed), encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    def test_a_name_keeps_the_year_the_parser_reads(self, tmp_path):
        kml_file = tmp_path / "flight.kml"
        kml_file.write_text(
            "<kml><Placemark><name>EDDS 16 Aug 2026</name><LineString>"
            "<coordinates>9.2,48.7,400 9.3,48.8,500 9.4,48.9,600</coordinates>"
            "</LineString></Placemark></kml>",
            encoding="utf-8",
        )
        assert [meta["year"] for meta in parse_kml_file(str(kml_file))[2]] == [2026]

        assert obfuscate_kml_file(kml_file)
        assert "<name>EDDS 01 Jan 2026</name>" in kml_file.read_text(encoding="utf-8")
        assert [meta["year"] for meta in parse_kml_file(str(kml_file))[2]] == [2026]
        assert check_kml(kml_file)[0] == []

    @pytest.mark.parametrize(
        ("name", "moved"),
        [
            ("EDDS - EDDF - 16 Mai 2026", "EDDS - EDDF - 01 Jan 2026"),
            ("EDDS 16 Dez 2026", "EDDS 01 Jan 2026"),
            ("EDDS 16 aug 2026", "EDDS 01 Jan 2026"),
            ("EDDS 31 Feb 2025", "EDDS 01 Jan 2025"),
            ("EDDS 2026-02-31", "EDDS 2026-01-01"),
            # The week or the month before it took the moved date along
            ("EDDS KW33 2026-08-16", "EDDS 2026-01-01"),
            ("Aug 2026-08-16 EDDS", "2026-01-01 EDDS"),
        ],
    )
    def test_every_date_the_parser_reads_moves(self, tmp_path, name, moved):
        """German months too: deleting the date would lose the year."""
        assert obfuscate_kml_content(f"<kml><name>{name}</name></kml>") == (
            f"<kml><name>{moved}</name></kml>"
        )

    @pytest.mark.parametrize(
        ("name", "moved"),
        [
            ("EDDF 10:45 DLH 1234", "EDDF DLH 1234"),
            ("Flight 18:05 EWG 2024 to EDDS", "Flight EWG 2024 to EDDS"),
            ("Solo 14:30 for 2000 ft", "Solo for 2000 ft"),
        ],
    )
    def test_a_time_before_a_word_and_a_number_is_no_date(self, name, moved):
        """No year the parser reads, so none is made up of a flight number."""
        assert _scrubbed_text("name", name) == moved

    @pytest.mark.parametrize(
        ("name", "moved"),
        [
            ("EDDS 16 August 2026", "EDDS 01.01.2026"),
            ("EDDS 16.08.2026", "EDDS 01.01.2026"),
            ("EDDS to EDDP - Aug 16, 2026", "EDDS to EDDP - 01.01.2026"),
            ("EDDS 16 Sept 2026", "EDDS 01.01.2026"),
            ("EDDS 16-Aug-2026", "EDDS 01.01.2026"),
            ("EDDS 2026/08/16", "EDDS 01.01.2026"),
            ("EDDS 16. August 2026", "EDDS 01.01.2026"),
            # What stands around it goes as before
            ("EDDS Sa., 16.08.2026, 14:30", "EDDS 01.01.2026"),
            # Only the first names the year
            ("EDDS 16.08.2025 17.08.2026", "EDDS 01.01.2025"),
            ("Sat 16.08.2026 1", "01.01.2026 1"),
            # The date found ends within the time, which goes whole
            ("2026_08_16_14_30", "01.01.2026"),
            ("2026_08_16_14_30_05", "01.01.2026"),
            ("2026_08_16_14_30 EDDS", "01.01.2026 EDDS"),
            ("EDDS_2026_08_16_14_30_05", "EDDS_01.01.2026"),
            # The week would take the new date along
            ("EDDS KW33 16.08.2026", "EDDS 01.01.2026"),
            # Entities on both sides
            ("A &amp; B 16.08.2026 &amp; C", "A &amp; B 01.01.2026 &amp; C"),
        ],
    )
    def test_a_date_in_another_form_keeps_the_year(self, tmp_path, name, moved):
        """The only year of the flight, which the rewrite took out for good."""

        def years():
            return [meta["year"] for meta in parse_kml_file(str(path))[2]]

        path = tmp_path / "flight.kml"
        path.write_text(
            f"<kml><Placemark><name>{name}</name><LineString>"
            "<coordinates>9.2,48.7,400 9.3,48.8,500 9.4,48.9,600</coordinates>"
            "</LineString></Placemark></kml>",
            encoding="utf-8",
        )
        before = years()
        assert before == [int(moved.split("01.01.")[1][:4])]
        assert check_kml(path)[0]
        assert obfuscate_kml_file(path)
        assert f"<name>{moved}</name>" in path.read_text(encoding="utf-8")
        assert years() == before
        assert check_kml(path)[0] == []
        assert not obfuscate_kml_file(path)

    @pytest.mark.parametrize(
        ("name", "kept"), [("EDDS 16.08.26", "EDDS"), ("EDDS 20260816", "EDDS")]
    )
    def test_a_date_without_a_year_of_its_own_goes(self, name, kept):
        assert obfuscate_kml_content(f"<kml><name>{name}</name></kml>") == (
            f"<kml><name>{kept}</name></kml>"
        )

    def test_a_word_that_is_no_month_keeps_its_date(self):
        assert obfuscate_kml_content("<kml><name>X - 16 Foo 2026</name></kml>") is None

    @pytest.mark.parametrize(
        ("description", "scrubbed"),
        [
            (
                "See https://example.org/a//b, Bob,, Carl -- a () b, 16 Aug",
                "See https://example.org/a//b, Bob,, Carl -- a () b",
            ),
            ("Out 16 Aug\nback home\n\nfuel 30", "Out\nback home\n\nfuel 30"),
            ("Trip (16 Aug) home, then 18:00 tea", "Trip home, then tea"),
            ("A - 16 Aug - B", "A - B"),
        ],
    )
    def test_only_what_is_next_to_a_date_changes(self, description, scrubbed):
        content = f"<kml><description>{description}</description></kml>"
        assert obfuscate_kml_content(content) == (
            f"<kml><description>{scrubbed}</description></kml>"
        )

    def test_cdata_stays_cdata(self):
        content = (
            '<kml><description><![CDATA[<a href="https://x.org/p">log</a> '
            "16 Aug]]></description></kml>"
        )
        assert obfuscate_kml_content(content) == (
            '<kml><description><![CDATA[<a href="https://x.org/p">log</a>]]>'
            "</description></kml>"
        )

    def test_a_list_of_dates(self, tmp_path):
        content = "<kml><name>EDDS 2026-08-16 2026-08-17</name></kml>"
        result = obfuscate_kml_content(content)
        assert result == "<kml><name>EDDS 2026-01-01 2026-01-01</name></kml>"
        assert obfuscate_kml_content(result) is None

    @given(
        st.lists(
            st.sampled_from(
                [
                    "EDDS",
                    "-",
                    "16 Aug",
                    "2026-08-16",
                    "16 Mai 2026",
                    "14:30",
                    "Sunday",
                    "KW33",
                    "(",
                    ")",
                    ",",
                    "Sat",
                    "16.08.",
                    "2026",
                    "Bob",
                    "16.VII.2026",
                    "Christmas",
                    "1755350000",
                    "Sa",
                    "Jul/Aug",
                    "08-2026",
                    "CW33",
                    "Summer",
                    "T10Z",
                    "250816",
                    "16082026",
                    "1430",
                ]
            ),
            max_size=8,
        )
    )
    # Found by Hypothesis: each pass of the rewrite took one weekday or year
    # less, and three passes were not enough
    @example(["Sat", "Sat", "Sat", "14:30", "2026-08-16"])
    @example(["16 Aug", "2026", "14:30", "2026", "2026", "2026"])
    def test_the_rewrite_is_idempotent(self, words):
        content = f"<kml><name>{' '.join(words)}</name></kml>"
        once = obfuscate_kml_content(content) or content
        assert obfuscate_kml_content(once) is None

    def test_a_charterware_description_keeps_its_date(self):
        description = (
            "<description>Flight Jan 12 2026 03:01PM path of OE-AKI, Sunday"
            "</description>"
        )
        assert obfuscate_kml_content(_kml(description)) == _kml(
            "<description>Flight Jan 01 2026 12:00AM path of OE-AKI</description>"
        )

    def test_an_obfuscated_name_stays_as_it_is(self):
        assert obfuscate_kml_content(_kml("<name>Log Start: 2026-01-01</name>")) is None
        assert obfuscate_kml_content(_kml("<name>EDDS 01 Jan 2026</name>")) is None


class TestPartsOfDatesInEveryElement:
    """The repository publishes all of a file, not only its names."""

    @pytest.mark.parametrize(
        ("body", "violation", "fixed"),
        [
            (
                "<Snippet>Flown 16 August</Snippet>",
                "Element Snippet contains part of a date: 16 August",
                "<Snippet>Flown</Snippet>",
            ),
            (
                '<Snippet maxLines="2">Sat 16 Aug</Snippet>',
                "Element Snippet contains part of a date: Sat 16 Aug",
                '<Snippet maxLines="2"></Snippet>',
            ),
            (
                "<address>Trip KW33</address>",
                "Element address contains part of a date: KW33",
                "<address>Trip</address>",
            ),
            (
                '<Data name="d"><value>On 16 Aug</value></Data>',
                "Element value contains part of a date: 16 Aug",
                '<Data name="d"><value>On</value></Data>',
            ),
            (
                '<SimpleData name="d">Flug 16.08.</SimpleData>',
                "Element SimpleData contains part of a date: 16.08.",
                '<SimpleData name="d">Flug</SimpleData>',
            ),
            (
                "<kml:value>log_250816</kml:value>",
                "Element kml:value contains part of a date: 250816",
                "<kml:value>log</kml:value>",
            ),
            # The weekdays and times of day there, which the check reports
            # anywhere, go with them
            (
                "<Snippet>Sunday 16 Aug</Snippet>",
                "Weekday gives the day of the flight away, remove it: Sunday",
                "<Snippet></Snippet>",
            ),
            (
                "<Snippet>Back 14:30</Snippet>",
                "Time of day gives the flight away, remove it: 14:30",
                "<Snippet>Back</Snippet>",
            ),
        ],
    )
    def test_the_rewrite_fixes_the_free_text(self, tmp_path, body, violation, fixed):
        kml_file = tmp_path / "flight.kml"
        kml_file.write_text(_kml(body), encoding="utf-8")
        assert violation in check_kml(kml_file)[0]

        assert obfuscate_kml_content(_kml(body)) == _kml(fixed)
        kml_file.write_text(_kml(fixed), encoding="utf-8")
        assert check_kml(kml_file)[0] == []

    @pytest.mark.parametrize(
        ("body", "violation"),
        [
            (
                "<sd:notes>16 Aug</sd:notes>",
                "Element sd:notes contains part of a date, remove it: 16 Aug",
            ),
            (
                "<styleUrl>notes_16Aug.kml#a</styleUrl>",
                "Element styleUrl contains part of a date, remove it: 16Aug",
            ),
            (
                "<Placemark>Flown 16 Aug<name>EDDS</name></Placemark>",
                "Text contains part of a date, remove it: 16 Aug",
            ),
            (
                "<!-- Flight 16 Aug -->",
                "Comment contains part of a date, remove it: 16 Aug",
            ),
            (
                "<!-- a <name>EDDS</name> 16.08. -->",
                "Comment contains part of a date, remove it: 16.08.",
            ),
            # The hyphens of its marks are none of the date's
            (
                "<!--16-08-->",
                "Comment contains part of a date, remove it: 16-08",
            ),
            (
                "<?log 16 August?>",
                "Comment contains part of a date, remove it: 16 August",
            ),
            (
                '<Data name="Flight 16 Aug"><value>1</value></Data>',
                "Name of a field contains part of a date, remove it: 16 Aug",
            ),
            (
                "<gx:SimpleArrayData name='16.08.'/>",
                "Name of a field contains part of a date, remove it: 16.08.",
            ),
            # The value of a point of a track is no free text: the rewrite
            # leaves it alone, but text in it is reported all the same
            (
                "<gx:SimpleArrayData><gx:value>On 16.8</gx:value></gx:SimpleArrayData>",
                "Element gx:value contains part of a date, remove it: 16.8",
            ),
        ],
    )
    def test_anywhere_else_it_goes_by_hand(self, tmp_path, body, violation):
        kml_file = tmp_path / "flight.kml"
        kml_file.write_text(_kml(body), encoding="utf-8")
        assert violation in check_kml(kml_file)[0]
        assert obfuscate_kml_content(_kml(body)) is None

    @pytest.mark.parametrize(
        "body",
        [
            # A number alone outside a name or a description is a number:
            # the speed of a point, the heading of a view
            '<Data name="speed"><value>16.8</value></Data>',
            "<gx:SimpleArrayData><gx:value>16.8</gx:value></gx:SimpleArrayData>",
            "<gx:SimpleArrayData><gx:value>26.08</gx:value></gx:SimpleArrayData>",
            "<SimpleData name='n'>260816</SimpleData>",
            "<LookAt><heading>12.10</heading><tilt>16.08</tilt></LookAt>",
            "<LookAt><longitude>11.16082025</longitude></LookAt>",
            # The id after the "#" of a reference, which an attribute declares
            "<styleUrl>#style_16Aug</styleUrl>",
            "<Style id='16Aug'/><!-- 16 circuits --><?log 1.0?>",
            # What a SkyDemon log holds
            "<Style id='a'/><styleUrl>#downArrowIcon</styleUrl>",
            "<altitudeMode>relativeToGround</altitudeMode><extrude>1</extrude>",
            "<color>7f00ffff</color><width>4</width>",
            "<href>http://maps.google.com/mapfiles/kml/pal4/icon28.png</href>",
            # January 1st
            "<Snippet>Flown 01 Jan</Snippet><address>KW1</address>",
        ],
    )
    def test_what_passes(self, tmp_path, body):
        kml_file = tmp_path / "flight.kml"
        kml_file.write_text(_kml(body), encoding="utf-8")
        assert check_kml(kml_file)[0] == []
        assert obfuscate_kml_content(_kml(body)) is None

    def test_a_number_alone_in_a_name_is_still_scrubbed(self):
        assert obfuscate_kml_content(_kml("<name>16.8</name>")) == _kml("<name></name>")

    def test_the_text_of_a_balloon_style_is_scrubbed(self):
        body = "<text><![CDATA[<b>$[name]</b> 16 Aug]]></text>"
        assert obfuscate_kml_content(_kml(body)) == _kml(
            "<text><![CDATA[<b>$[name]</b>]]></text>"
        )

    @pytest.mark.parametrize(
        "make",
        [
            lambda size: "<a " * size,
            lambda size: "> " * size + "x",
            lambda size: "<a>" + " " * size + "x",
            lambda size: '<a b="' + "c" * size,
        ],
    )
    def test_the_scan_takes_linear_time(self, make):
        ratio = growth(obfuscate_module._partial_date_violations, make, 1_000)
        assert ratio < LINEAR_GROWTH


class TestCreators:
    def test_every_creator_is_checked_and_replaced(self, tmp_path):
        content = (
            '<kml creator="flown"><Document creator="SkyDemon Mobile">'
            "<when>2026-01-01T00:00:00Z</when></Document></kml>"
        )
        kml_file = tmp_path / "flight.kml"
        kml_file.write_text(content, encoding="utf-8")
        assert check_kml(kml_file)[0] == [
            "Creator identifies the recording device: SkyDemon Mobile"
        ]

        result = obfuscate_kml_content(content)
        assert result is not None
        assert "SkyDemon" not in result
        kml_file.write_text(result, encoding="utf-8")
        assert check_kml(kml_file)[0] == []


class TestFlightsOfSeveralDays:
    def test_legs_on_several_days_have_to_be_split(self, tmp_path):
        # Every leg starts less than twelve hours after the one before ends
        legs = "".join(
            f"<Placemark><gx:Track><when>{start}</when><when>{end}</when>"
            "</gx:Track></Placemark>"
            for start, end in (
                ("2026-08-16T08:00:00Z", "2026-08-16T20:00:00Z"),
                ("2026-08-17T06:00:00Z", "2026-08-17T18:00:00Z"),
                ("2026-08-18T04:00:00Z", "2026-08-18T16:00:00Z"),
                ("2026-08-19T02:00:00Z", "2026-08-19T10:00:00Z"),
            )
        )
        content = f'<kml xmlns:gx="http://www.google.com/kml/ext/2.2">{legs}</kml>'
        kml_file = tmp_path / "trip.kml"
        kml_file.write_text(obfuscate_kml_content(content) or content, encoding="utf-8")
        violations = check_kml(kml_file)[0]
        assert (
            "Flight runs over 4 days, more than the 3 from Jan 1 the check lets "
            "pass: split the file into one per day of flying"
        ) in violations


class TestRenameDatedFiles:
    def test_a_date_leaves_the_name(self, tmp_path):
        dated = tmp_path / "1_DEHYL_DA40_16Aug.kml"
        dated.write_text(_kml(""), encoding="utf-8")
        assert check_kml(dated)[0] == ["File name contains part of a date: 16Aug"]

        assert rename_dated_files([dated]) == [tmp_path / "1_DEHYL_DA40.kml"]
        assert not dated.exists()
        assert check_kml(tmp_path / "1_DEHYL_DA40.kml")[0] == []

    @pytest.mark.parametrize(
        ("name", "renamed"),
        [
            ("Flight 2026-08-16 1430Z.kml", "Flight.kml"),
            ("EDDS_Sunday_16.08.kml", "EDDS.kml"),
            ("trip-KW33.KML", "trip.KML"),
            # The year first after an underscore (regression)
            ("1_DEHYL_DA40_2026_Aug_16.kml", "1_DEHYL_DA40.kml"),
            ("Flug_2026_Mai.kml", "Flug.kml"),
            ("Repules_2026_augusztus_16_DA40.kml", "Repules_DA40.kml"),
            ("Lot_16.VII.2026_DA40.kml", "Lot_DA40.kml"),
            # The time after a short date of January 1st (regression)
            ("1_DEHYL_260101_143012.kml", "1_DEHYL_260101.kml"),
        ],
    )
    def test_names(self, tmp_path, name, renamed):
        path = tmp_path / name
        path.write_text(_kml(""), encoding="utf-8")
        assert rename_dated_files([path]) == [tmp_path / renamed]

    def test_a_name_without_a_date_stays(self, tmp_path):
        path = tmp_path / "1_DEHYL_DA40.kml"
        path.write_text(_kml(""), encoding="utf-8")
        assert rename_dated_files([path]) == [path]

    def test_no_file_is_replaced(self, tmp_path, caplog):
        taken = tmp_path / "1_DEHYL_DA40.kml"
        taken.write_text("mine", encoding="utf-8")
        dated = tmp_path / "1_DEHYL_DA40_16Aug.kml"
        dated.write_text(_kml(""), encoding="utf-8")

        assert rename_dated_files([dated]) == [dated]
        assert taken.read_text(encoding="utf-8") == "mine"
        assert "Cannot rename" in caplog.text

    def test_a_name_that_is_only_a_date_stays(self, tmp_path, caplog):
        path = tmp_path / "16Aug.kml"
        path.write_text(_kml(""), encoding="utf-8")
        assert rename_dated_files([path]) == [path]
        assert "nothing is left" in caplog.text

    def test_charterware_names_move_to_jan_first(self, tmp_path):
        path = tmp_path / CHARTERWARE_NAME
        path.write_text(_kml(""), encoding="utf-8")
        assert rename_dated_files([path]) == [
            tmp_path / "2026-01-01_0000h_OE-AKI_LOAV-LOAV.kml"
        ]

    @pytest.mark.parametrize(
        ("name", "renamed"),
        [
            ("1_DEHYL_DA40_16_08.kml", "1_DEHYL_DA40.kml"),
            ("1_D-EHYL_DA40-16-08-2026.kml", "1_D-EHYL_DA40.kml"),
        ],
    )
    def test_a_type_with_digits_stays(self, tmp_path, name, renamed):
        path = tmp_path / name
        path.write_text(_kml(""), encoding="utf-8")
        assert rename_dated_files([path]) == [tmp_path / renamed]

    def test_no_rename_changes_the_aircraft(self, tmp_path, caplog):
        # Without its date the third part would be a type of its own
        path = tmp_path / "1_DEHYL_16Aug_DA40.kml"
        path.write_text(_kml(""), encoding="utf-8")
        assert rename_dated_files([path]) == [path]
        assert "the aircraft it names would change" in caplog.text

    def test_the_rest_of_a_charterware_name_loses_its_dates(self, tmp_path):
        path = tmp_path / "2026-01-12_1513h_OE-AKI_LOAV-LOAV_Sunday.kml"
        path.write_text(_kml(""), encoding="utf-8")
        renamed = tmp_path / "2026-01-01_0000h_OE-AKI_LOAV-LOAV.kml"
        assert rename_dated_files([path]) == [renamed]
        assert check_kml(renamed)[0] == []

    def test_make_obfuscate_fixes_the_name(self, tmp_path):
        (tmp_path / "3_DEAGJ_DA20_Sat_16.08.kml").write_text(_kml(""), encoding="utf-8")
        with patch("sys.argv", ["obfuscate", str(tmp_path)]):
            main()
        assert [path.name for path in tmp_path.iterdir()] == ["3_DEAGJ_DA20.kml"]
        assert check_directory(tmp_path).violations == {}


class TestRenamedNamesAreClean:
    """The renamer leaves nothing the check would report, however it nests."""

    @pytest.mark.parametrize(
        ("name", "renamed"),
        [
            ("EDDS Sat 14:30 16 Aug 2026.kml", "EDDS.kml"),
            ("LOWW_Fri_0930Z_2026-08-14.kml", "LOWW.kml"),
            ("Sa 14.30 Uhr 16.08.2026 EDDS.kml", "EDDS.kml"),
            ("EDDS Sat Sat 2026-08-16.kml", "EDDS.kml"),
            ("EDDS Heiligabend.kml", "EDDS.kml"),
            ("EDDS 16.VII.2026.kml", "EDDS.kml"),
            ("Aunt farm 2026-08-16 14-30.kml", "Aunt farm.kml"),
            ("Aunt farm 2026-08-16_14-30.kml", "Aunt farm.kml"),
            ("Aunt farm 2026-08-16 14-30h.kml", "Aunt farm.kml"),
            ("Aunt farm 2026-08-16 14-30 h.kml", "Aunt farm.kml"),
            ("Aunt farm 2026-08-16_14-30h.kml", "Aunt farm.kml"),
            ("Aunt farm 2026-08-16 14-30 hrs.kml", "Aunt farm.kml"),
            ("Aunt farm 16.08.2026 14.30-15.45 Uhr.kml", "Aunt farm.kml"),
            ("Aunt farm 16.-18.08.2026.kml", "Aunt farm.kml"),
        ],
    )
    def test_names(self, tmp_path, name, renamed):
        path = tmp_path / name
        path.write_text(_kml(""), encoding="utf-8")
        assert rename_dated_files([path]) == [tmp_path / renamed]
        assert check_kml(tmp_path / renamed)[0] == []

    @given(
        st.lists(
            st.sampled_from(
                [
                    "EDDS",
                    "Bob",
                    "Sat",
                    "Fri",
                    "Sa",
                    "14:30",
                    "0930Z",
                    "14.30 Uhr",
                    "16 Aug 2026",
                    "2026-08-16",
                    "16.08.2026",
                    "16.VII.2026",
                    "16Aug",
                    "Sunday",
                    "Christmas",
                    "1755350000",
                    "250816",
                    "16082026",
                    "16-08",
                ]
            ),
            min_size=1,
            max_size=7,
        ),
        st.sampled_from([" ", "_", "-"]),
    )
    def test_a_rename_is_final(self, words, separator):
        stem = separator.join(words)
        undated = obfuscate_module._undated_stem(stem)
        if undated is None:
            # Nothing to take out: the check finds nothing either
            undated = stem
        elif undated:
            assert obfuscate_module._undated_stem(undated) is None
        for found in (
            find_date_tokens(undated, skip_near_jan_first=True),
            find_partial_date_tokens(undated),
            find_time_tokens(undated),
            find_weekday_tokens(undated),
            find_holiday_tokens(undated),
        ):
            assert found == [], (stem, undated)


class TestPassesOfTheRewrite:
    """The rewrite takes out again what its last pass left, a bounded
    number of times."""

    @pytest.mark.parametrize(
        "run",
        [
            lambda text: obfuscate_module._scrubbed_text("name", text),
            obfuscate_module._undated_stem,
        ],
    )
    @pytest.mark.parametrize("unit", ["Aug2", "Sommer2026"])
    def test_a_text_that_shows_a_date_whenever_one_goes_is_linear(self, run, unit):
        """Only the last "Aug2" of "Aug2Aug2" is a date, and the one before
        it once that is gone: a pass for every date took quadratic time,
        8.5 s for 2,000 characters (regression)."""
        ratio = growth(run, lambda size: unit * (size // len(unit)), 300)
        assert ratio < LINEAR_GROWTH

    def test_a_few_such_dates_all_go(self):
        assert obfuscate_kml_content(_kml("<name>EDDS Aug2Aug2Aug2</name>")) == (
            _kml("<name>EDDS</name>")
        )

    def test_a_text_still_changing_after_the_last_pass_is_for_a_person(self, tmp_path):
        """The rewrite leaves the file as it was, and the check reports it."""
        content = _kml(f"<name>EDDS {'Aug2' * (MOST_PASSES + 1)}</name>")
        rewritten = obfuscate_kml_content(content)
        assert rewritten is not None
        assert "<name>EDDS Aug2</name>" in rewritten
        kml_file = tmp_path / "flight.kml"
        kml_file.write_text(content, encoding="utf-8")
        assert not obfuscate_kml_file(kml_file)
        assert kml_file.read_text(encoding="utf-8") == content
        assert check_kml(kml_file)[0] == [
            "Name or description contains part of a date: Aug2"
        ]

    def test_a_file_name_still_changing_after_the_last_pass_stays(self, tmp_path):
        path = tmp_path / f"EDDS {'Aug2' * (MOST_PASSES + 1)}.kml"
        path.write_text(_kml(""), encoding="utf-8")
        assert rename_dated_files([path]) == [path]
        assert check_kml(path)[0]


class TestCheckSkipsCanonicalTimestamps:
    """The catch-all scan skips the timestamps the rewrite writes (speed)."""

    @pytest.mark.parametrize(
        "when",
        [
            "<when>2026-01-01T00:00:00Z</when>",
            "<gx:when>2026-01-03T23:59:59.8171100Z</gx:when>",
            "\n        <begin>2026-01-02T12:00:00Z</begin>",
        ],
    )
    def test_skipped(self, when):
        assert obfuscate_module.CANONICAL_TIMESTAMP_PATTERN.fullmatch(when)

    @pytest.mark.parametrize(
        "when",
        [
            # A day the catch-all fails, a zone, a comment, another tag
            "<when>2026-01-04T00:00:00Z</when>",
            "<when>2026-01-01T00:00:00+02:00</when>",
            "<when>2026-01-01T00:00<!-- -->:00Z</when>",
            "<when>2026-01-01T00:00:00Z</begin>",
        ],
    )
    def test_scanned(self, when):
        assert not obfuscate_module.CANONICAL_TIMESTAMP_PATTERN.fullmatch(when)

    @pytest.mark.parametrize(
        "pattern",
        [
            obfuscate_module.COORDINATES_PATTERN,
            obfuscate_module.CANONICAL_TIMESTAMP_PATTERN,
        ],
    )
    def test_a_long_blank_run_takes_no_quadratic_time(self, pattern):
        """The indent is matched from the start of its run, once."""
        # 80 K took a millisecond; scanned again from each blank, 11.7 s
        ratio = growth(
            lambda text: pattern.sub("", text),
            lambda size: " " * size + "x",
            10_000,
        )
        assert ratio < LINEAR_GROWTH

    def test_the_indent_still_goes_with_the_tag(self):
        text = (
            "<a>\n    <coordinates>1,2</coordinates>"
            "\n  <when>2026-01-01T00:00:00Z</when></a>"
        )
        stripped = obfuscate_module.CANONICAL_TIMESTAMP_PATTERN.sub(
            "", obfuscate_module.COORDINATES_PATTERN.sub("", text)
        )
        assert stripped == "<a></a>"


class TestCheckSeesThroughMarkup:
    def test_a_date_split_by_cdata(self, tmp_path):
        path = tmp_path / "1_DEHYL_DA40.kml"
        path.write_text(
            _kml("<description>Flight 16.<![CDATA[08]]>.2026</description>"),
            encoding="utf-8",
        )
        assert "Date not on Jan 1: 16.08.2026" in check_kml(path)[0]

    # The HTML of a description, in CDATA and escaped
    @pytest.mark.parametrize("written", ["<![CDATA[{}]]>", None])
    @pytest.mark.parametrize(
        ("text", "violation"),
        [
            ("16&nbsp;Aug&nbsp;2026", "Date not on Jan 1: 16 Aug 2026"),
            ("16.&nbsp;8.&nbsp;2026", "Date not on Jan 1: 16. 8. 2026"),
            (
                "Sat&nbsp;16&nbsp;Aug",
                "Name or description contains part of a date: Sat 16 Aug",
            ),
            (
                "<td>16</td><td>Aug</td><td>2026</td>",
                "Date split by HTML tags, remove it: 16 Aug 2026",
            ),
            (
                "<td>16</td><td>08</td><td>2026</td>",
                "Date split by HTML tags, remove it: 16 08 2026",
            ),
            (
                "<b>16</b>.<b>08</b>.2026",
                "Date split by HTML tags, remove it: 16.08.2026",
            ),
            (
                '16<span class="x">th</span> <i>Aug</i>',
                "Date split by HTML tags, remove it: 16th Aug",
            ),
            ("16<br/>Aug", "Date split by HTML tags, remove it: 16 Aug"),
            ("14<b>:30</b>", "Date split by HTML tags, remove it: 14:30"),
        ],
    )
    def test_html_hides_no_date(self, tmp_path, written, text, violation):
        """Reported, for a person to take out: the file was certified."""
        body = written.format(text) if written else html.escape(text)
        content = _kml(f"<description>Flown {body}</description>")
        path = tmp_path / "1_DEHYL_DA40.kml"
        path.write_text(obfuscate_kml_content(content) or content, encoding="utf-8")
        found = [line.replace("\xa0", " ") for line in check_kml(path)[0]]
        assert found == [violation]

    @pytest.mark.parametrize(
        "text",
        [
            # The cells of a table of numbers
            "<td>16</td><td>8</td><td>26</td>",
            "<td>120</td><td>816</td>",
            "<td>2000</td><td>1012</td>",
            "<b>01</b>.<b>01</b>.2026",
            '<a href="https://x.org/?a=1&amp;b=2">log</a> &amp; <b>253&deg;</b>',
        ],
    )
    def test_html_without_a_date_passes(self, tmp_path, text):
        path = tmp_path / "1_DEHYL_DA40.kml"
        path.write_text(
            _kml(f"<description><![CDATA[{text}]]></description>"), encoding="utf-8"
        )
        assert check_kml(path)[0] == []

    def test_a_date_between_tags_is_reported_once(self, tmp_path):
        path = tmp_path / "1_DEHYL_DA40.kml"
        path.write_text(
            _kml("<Snippet><![CDATA[<b>16 Aug 2026</b><br>EDDS]]></Snippet>"),
            encoding="utf-8",
        )
        assert check_kml(path)[0] == ["Date not on Jan 1: 16 Aug 2026"]

    def test_cdata_around_a_whole_text_is_scanned_once(self):
        content = "<description><![CDATA[EDDS 2026-01-01]]></description>"
        assert obfuscate_module._with_markup_dropped(content) == content

    def test_a_holiday(self, tmp_path):
        path = tmp_path / "1_DEHYL_DA40.kml"
        path.write_text(_kml("<name>Heiligabend bei Oma</name>"), encoding="utf-8")
        assert check_kml(path)[0] == [
            "Holiday gives the day of the flight away, remove it: Heiligabend"
        ]
        assert obfuscate_kml_content(path.read_text(encoding="utf-8")) == _kml(
            "<name>bei Oma</name>"
        )

    @pytest.mark.parametrize(
        ("name", "kept"),
        [
            ("Home strip Columbus Day", "Home strip"),
            ("Aunt farm CW33", "Aunt farm"),
            ("Aunt farm 08-2026", "Aunt farm"),
            ("Lake strip Jul/Aug 2026", "Lake strip 01.01.2026"),
            ("Lake strip Sommer 2026", "Lake strip"),
            ("Lake strip Q3 2026", "Lake strip"),
            ("Lake strip 2026-01-01T10Z", "Lake strip 2026-01-01"),
        ],
    )
    def test_the_shapes_of_2026_10_fail_and_go(self, tmp_path, name, kept):
        """They passed the check and were published until 2026-10."""
        path = tmp_path / "1_DEHYL_DA40.kml"
        path.write_text(_kml(f"<name>{name}</name>"), encoding="utf-8")
        assert check_kml(path)[0]
        rewritten = obfuscate_kml_content(path.read_text(encoding="utf-8"))
        assert rewritten == _kml(f"<name>{kept}</name>")
        path.write_text(rewritten, encoding="utf-8")
        assert check_kml(path)[0] == []

    def test_a_holiday_in_the_file_name(self, tmp_path):
        path = tmp_path / "1_DEHYL_DA40_Christmas.kml"
        path.write_text(_kml(""), encoding="utf-8")
        assert check_kml(path)[0] == ["File name contains a holiday: Christmas"]

    def test_a_place_named_after_a_holiday(self, tmp_path):
        path = tmp_path / "1_DEHYL_DA40.kml"
        path.write_text(_kml("<name>YPXM Christmas Island</name>"), encoding="utf-8")
        assert check_kml(path)[0] == []

    def test_a_roman_month(self, tmp_path):
        path = tmp_path / "1_DEHYL_DA40.kml"
        path.write_text(
            _kml("<name>Aunt farm 16.VII.2026 - Home strip</name>"), encoding="utf-8"
        )
        assert check_kml(path)[0] == ["Date not on Jan 1: 16.VII.2026"]

    @pytest.mark.parametrize(
        "text",
        [
            "Section 2. IV of the AIP",
            "Leg 3. II done",
            "Trip 2026. V speeds checked",
            "SkyDemon v.2024 export",
            "Flown in 2026. I liked it",
        ],
    )
    def test_text_that_only_looks_like_a_roman_month(self, tmp_path, text):
        content = _kml(f"<description>{text}</description>")
        path = tmp_path / "1_DEHYL_DA40.kml"
        path.write_text(content, encoding="utf-8")
        assert check_kml(path)[0] == []
        assert obfuscate_kml_content(content) is None


@pytest.mark.skipif(os.geteuid() == 0, reason="root lists any directory")
class TestUnlistedDirectories:
    def test_a_directory_that_cannot_be_listed_fails_the_check(self, tmp_path):
        (tmp_path / "1_DEHYL_DA40.kml").write_text(_kml(""), encoding="utf-8")
        locked = tmp_path / "locked"
        locked.mkdir()
        (locked / "2_DEHYL_DA40.kml").write_text(_kml(""), encoding="utf-8")
        locked.chmod(0)
        try:
            assert check_directory(tmp_path).violations == {
                "locked/": [
                    (
                        "Cannot list the directory, so its files are not "
                        "checked: fix its permissions"
                    )
                ]
            }
        finally:
            locked.chmod(0o755)

    def test_the_check_of_an_unlistable_directory_fails(self, tmp_path, capsys):
        locked = tmp_path / "locked"
        locked.mkdir()
        locked.chmod(0)
        try:
            with (
                patch("sys.argv", ["obfuscate", str(locked), "--check"]),
                pytest.raises(SystemExit) as exit_info,
            ):
                main()
        finally:
            locked.chmod(0o755)
        assert exit_info.value.code == 1
        assert "Cannot list the directory" in capsys.readouterr().out
