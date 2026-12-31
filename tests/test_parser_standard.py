"""Tests for parser_standard module."""

import itertools
from datetime import UTC, datetime
from unittest.mock import MagicMock

import pytest

from flown.aircraft import AircraftInfo
from flown.parser_common import empty_placemark_metadata
from flown.parser_standard import (
    _seconds_on,
    join_split_lines,
    process_standard_coordinates,
)
from flown.types import FlightPath, FlightPathGroup, PathMetadata, TrackPoint


def _elem(text):
    elem = MagicMock()
    elem.text = text
    return elem


def _run(elements, metadata=None, kml_file="test.kml"):
    coordinates: FlightPath = []
    path_groups: FlightPathGroup = []
    path_metadata: list[PathMetadata] = []
    process_standard_coordinates(
        elements,
        metadata or {},
        kml_file,
        coordinates,
        path_groups,
        path_metadata,
        None,
    )
    return coordinates, path_groups, path_metadata


class TestProcessStandardCoordinates:
    def test_none_text_skipped(self):
        assert _run([_elem(None)]) == ([], [], [])

    def test_empty_text_skipped(self):
        assert _run([_elem("   ")]) == ([], [], [])

    def test_single_point_is_no_path(self):
        """A waypoint would otherwise register an airport at its position."""
        coordinates, path_groups, path_metadata = _run([_elem("8.5,50.0,100.0")])
        assert coordinates == [TrackPoint(50.0, 8.5, 100.0, None)]
        assert path_groups == []
        assert path_metadata == []

    def test_two_points_form_a_path(self):
        coordinates, path_groups, path_metadata = _run(
            [_elem("8.5,50.0,100.0 8.6,50.1,150.0")]
        )
        assert path_groups == [coordinates]
        assert path_metadata[0]["start_point"] == [50.0, 8.5, 100.0]
        assert path_metadata[0]["filename"] == "test.kml"

    def test_space_after_comma_is_tolerated(self):
        """Google Earth accepts "lon, lat, alt" tuples; the split must not tear them."""
        coordinates, path_groups, _ = _run(
            [_elem("8.5, 50.0, 100.0\n8.6, 50.1,\t150.0 8.7,50.2,200.0")]
        )
        assert [(p.lat, p.lon, p.alt) for p in coordinates] == [
            (50.0, 8.5, 100.0),
            (50.1, 8.6, 150.0),
            (50.2, 8.7, 200.0),
        ]
        assert path_groups == [coordinates]

    def test_multi_point_path(self):
        coordinates, path_groups, _ = _run(
            [_elem("8.5,50.0,100.0 8.6,50.1,150.0 8.7,50.2,200.0")]
        )
        assert len(coordinates) == 3
        assert path_groups == [coordinates]

    def test_invalid_coordinates_skipped(self):
        coordinates, path_groups, _ = _run(
            [_elem("invalid 8.5,50.0,100.0 also-invalid 8.6,50.1,150.0")]
        )
        assert coordinates == [
            TrackPoint(50.0, 8.5, 100.0, None),
            TrackPoint(50.1, 8.6, 150.0, None),
        ]
        assert len(path_groups) == 1

    def test_metadata_lookup(self):
        elem = _elem("8.5,50.0,100.0 8.6,50.1,150.0")
        metadata = {
            id(elem): {
                "airport_name": "EDDS",
                "start_airport": None,
                "end_airport": None,
                "timestamp": "2025-02-04T10:35:01Z",
                "end_timestamp": None,
                "year": 2025,
            }
        }
        _, _, path_metadata = _run([elem], metadata)
        assert path_metadata[0]["airport_name"] == "EDDS"
        assert path_metadata[0]["timestamp"] == "2025-02-04T10:35:01Z"
        assert path_metadata[0]["year"] == 2025

    def test_missing_metadata_uses_empty_defaults(self):
        _, _, path_metadata = _run([_elem("8.5,50.0,100.0 8.6,50.1,150.0")])
        empty = empty_placemark_metadata()
        assert path_metadata[0]["airport_name"] == ""
        assert path_metadata[0]["timestamp"] == empty["timestamp"]
        assert path_metadata[0]["year"] is None

    def test_newline_separated_coordinates(self):
        coordinates, _, _ = _run([_elem("8.5,50.0,100.0\n8.6,50.1,150.0")])
        assert len(coordinates) == 2

    def test_multiple_elements(self):
        _, path_groups, path_metadata = _run(
            [
                _elem("8.5,50.0,100.0 8.6,50.1,150.0"),
                _elem("9.0,51.0,200.0 9.1,51.1,250.0"),
            ]
        )
        assert len(path_groups) == 2
        assert len(path_metadata) == 2

    def test_coordinates_without_altitude_are_not_paths(self, capsys):
        coordinates, path_groups, path_metadata = _run(
            [_elem("8.5,50.0 8.6,50.1")], kml_file="dir/1_DEAGJ_DA20.kml"
        )
        assert coordinates == [
            TrackPoint(50.0, 8.5, None, None),
            TrackPoint(50.1, 8.6, None, None),
        ]
        assert path_groups == []
        assert path_metadata == []
        # The file still has points, so nothing else would reveal the lost flight
        assert "1_DEAGJ_DA20.kml: 1 line(s) without usable altitudes were ignored" in (
            capsys.readouterr().err
        )

    def test_point_without_altitude_is_not_reported(self, capsys):
        _run([_elem("8.5,50.0")])
        assert capsys.readouterr().err == ""

    def test_aircraft_info_of_the_file_is_used(self):
        coordinates: FlightPath = []
        path_groups: FlightPathGroup = []
        path_metadata: list[PathMetadata] = []
        process_standard_coordinates(
            [_elem("8.5,50.0,100.0 8.6,50.1,150.0")],
            {},
            "whatever.kml",
            coordinates,
            path_groups,
            path_metadata,
            AircraftInfo("D-EAGJ", "DA20"),
        )
        assert path_metadata[0]["aircraft_registration"] == "D-EAGJ"
        assert path_metadata[0]["aircraft_type"] == "DA20"

    def test_invalid_altitude_point_excluded_from_path(self, capsys):
        coordinates, path_groups, _ = _run([_elem("8.5,50.0,999999 8.6,50.1,150.0")])
        assert len(coordinates) == 2
        assert coordinates[0].alt is None
        # One usable altitude is no path, and the line is reported as ignored
        assert path_groups == []
        assert "1 line(s) without usable altitudes" in capsys.readouterr().err

    def test_damaged_lines_of_two_points_say_so(self, capsys):
        """Dropped whole, they were counted nowhere."""
        points = [
            f"8.5;50.{i:02}" if i % 4 == 3 else f"8.5,50.{i:02},150" for i in range(12)
        ]
        _run([_elem(f"{a} {b}") for a, b in itertools.pairwise(points)])
        assert ": 5 of 22 points left out" in capsys.readouterr().err

    @pytest.mark.parametrize("bad", ["8.6;50.1;150", "8.6,50.1", "8.6,150.1,150"])
    def test_a_line_that_loses_many_of_its_points_says_so(self, bad, capsys):
        good = " ".join(f"8.5,50.{i:02},150" for i in range(8))
        _, path_groups, _ = _run([_elem(f"{good} {bad} {bad}")])
        assert len(path_groups[0]) == 8
        assert ": 2 of 10 points left out" in capsys.readouterr().err

        # A few are none to speak of
        _run([_elem(f"{good} 8.5,50.08,150 {bad}")])
        assert capsys.readouterr().err == ""

    def test_negative_altitude_kept(self):
        _, path_groups, _ = _run([_elem("8.5,50.0,-50 8.6,50.1,150.0")])
        assert path_groups[0][0].alt == -50.0


class TestPositionSpikes:
    """A point far off a line without times (see spikes.distance_spikes)."""

    def _line(self, count=600):
        return [f"{8.0 + 0.0007 * i:.5f},50.0,500" for i in range(count)]

    def test_a_spike_leaves_the_path_and_the_heat(self):
        """It stretched the map to the equator, and made the average speed of
        the line so fast that every groundspeed came out unknown
        (regression)."""
        points = self._line()
        points[300] = "8.21,0.0,500"
        points[301] = "8.2107,0.0001,500"

        coordinates, path_groups, _ = _run([_elem(" ".join(points))])

        assert len(coordinates) == len(path_groups[0]) == 598
        assert min(point.lat for point in coordinates) == 50.0

    def test_zeroed_points_at_the_start(self):
        points = self._line()
        points[0] = points[1] = "13.0,0.0,500"

        coordinates, _, _ = _run([_elem(" ".join(points))])

        assert len(coordinates) == 598
        assert min(point.lat for point in coordinates) == 50.0

    def test_points_far_off_at_an_end_stay(self):
        """Without times, a far end is no stale fix: the line may start
        there, or go on there after an outage (regression)."""
        points = self._line()
        points[0] = points[1] = "13.0,52.0,500"
        points[-8:] = [f"{9.0 + 0.0007 * i:.5f},51.0,500" for i in range(8)]

        coordinates, _, _ = _run([_elem(" ".join(points))])

        assert len(coordinates) == 600

    def test_the_far_fixes_of_an_out_and_back_with_an_outage_stay(self):
        """Dense near the field, a few fixes 120 km out after an outage, and
        back: without times no glitch can be told from it (regression: the
        turning point was dropped)."""
        points = self._line()
        points[300:305] = [f"{9.7 + 0.0007 * i:.5f},50.0,500" for i in range(5)]

        coordinates, _, _ = _run([_elem(" ".join(points))])

        assert len(coordinates) == 600

    def test_the_long_last_leg_of_a_route_stays(self):
        """Forty points a kilometre apart, then 120 km straight to the
        destination (regression: the destination was dropped)."""
        route = [f"{8.0 + 0.014 * i:.4f},50.0,500" for i in range(40)]
        route.append("10.2,50.9,500")

        coordinates, _, _ = _run([_elem(" ".join(route))])

        assert len(coordinates) == 41

    def test_a_route_of_long_legs_stays(self):
        """A route plan: few points, each tens of kilometres from the last."""
        route = "8.0,50.0,500 8.5,50.4,500 9.3,50.1,500 10.0,51.0,500 8.0,50.0,500"

        coordinates, _, _ = _run([_elem(route)])

        assert len(coordinates) == 5


def test_joined_pieces_remember_the_climb_without_rescanning(monkeypatch):
    from flown import parser_standard

    visited = 0
    original = parser_standard._height_range

    def counted(path):
        nonlocal visited
        visited += len(path)
        return original(path)

    monkeypatch.setattr(parser_standard, "_height_range", counted)
    # The climb was many pieces ago when the flight comes down. The next
    # piece starts at the same spot but belongs to another flight.
    points = [
        TrackPoint(50.0, 8.0 + i / 1000, alt)
        for i, alt in enumerate([100.0, *[500.0] * 100, 100.0, 300.0])
    ]
    paths = [points[i : i + 2] for i in range(len(points) - 1)]
    metadata: list[PathMetadata] = [
        {"airport_name": "A", "start_point": [path[0].lat, path[0].lon]}
        for path in paths
    ]
    joined, _ = parser_standard.join_split_lines(paths, metadata)
    assert joined == [points[:-1], points[-2:]]
    assert visited <= 2 * len(points)


def _fixes(origin, legs):
    """A track east from ``origin`` (degrees), a fix a second.

    Each leg is its number of fixes, the metres east and the metres up from
    one to the next, from a height of 300 m on.
    """
    points = [TrackPoint(50.0, origin, 300.0)]
    for count, east, up in legs:
        for _ in range(count):
            last = points[-1]
            assert last.alt is not None
            points.append(
                TrackPoint(50.0, last.lon + east / 71_600, last.alt + up, None)
            )
    return points


# Parked, with the jitter of a receiver, then the taxi to the runway
_TAXI_OUT = [(1, 2, 0), (1, -2, 0)] * 10 + [(40, 5, 0)]
_TAXI_IN = [(40, 5, 0)] + [(1, 2, 0), (1, -2, 0)] * 10
# At one height, and never more than 2.5 km from where it began
_CIRCUIT = [(50, 50, 0), (100, -50, 0), (50, 50, 0)]
_FLIGHT = [*_TAXI_OUT, (50, 50, 8), (50, 50, 0), (50, 50, -8), *_TAXI_IN]


def _split(points, fixes, meta):
    """The lines of ``fixes`` steps each that share their first and last point."""
    paths = [points[i : i + fixes + 1] for i in range(0, len(points) - 1, fixes)]
    return paths, [dict(meta, start_point=[path[0].lat, path[0].lon]) for path in paths]


class TestTracksWrittenFixByFix:
    """One short line per fix, from the parking position to the next one."""

    @pytest.mark.parametrize("fixes", [1, 5, 10, 50])
    @pytest.mark.parametrize(
        "legs",
        [
            _FLIGHT,
            # To a field 200 m lower, and to one 200 m higher
            [*_TAXI_OUT, (25, 50, 8), (50, 50, 0), (50, 50, -8), *_TAXI_IN],
            [*_TAXI_OUT, (50, 50, 8), (50, 50, 0), (25, 50, -8), *_TAXI_IN],
            # At one height, as an exporter without altitudes writes it
            [*_TAXI_OUT, (150, 50, 0), *_TAXI_IN],
            [*_TAXI_OUT, *_CIRCUIT, *_TAXI_IN],
        ],
        ids=["level", "lower", "higher", "no-heights", "circuit"],
    )
    @pytest.mark.parametrize(
        "times",
        [
            {},
            {
                "timestamp": "2025-06-15T10:00:00Z",
                "end_timestamp": "2025-06-15T11:00:00Z",
            },
        ],
        ids=["untimed", "timespan"],
    )
    def test_a_flight_from_stand_to_stand_is_one(self, fixes, legs, times):
        points = _fixes(8.0, legs)
        lines = _split(points, fixes, {"airport_name": "EDDS - EDDP", **times})
        joined, metadata = join_split_lines(*lines)
        assert joined == [points]
        assert len(metadata) == 1

    def test_the_time_of_each_fix_goes_on_to_the_end(self):
        points = _fixes(8.0, _FLIGHT)
        paths, metadata = _split(points, 1, {"airport_name": "A"})
        times = [
            f"2025-06-15T10:{i // 60:02d}:{i % 60:02d}Z" for i in range(len(paths))
        ]
        for meta, time in zip(metadata, times, strict=True):
            meta["timestamp"] = time
        joined, metadata = join_split_lines(paths, metadata)
        assert joined == [points]
        assert metadata[0]["timestamp"] == times[0]
        assert metadata[0]["end_timestamp"] == times[-1]

    def test_two_flights_in_a_row_stay_two(self):
        points = _fixes(8.0, [*_FLIGHT, *_FLIGHT])
        joined, _ = join_split_lines(*_split(points, 1, {"airport_name": "D-EABC"}))
        assert len(joined) == 2
        # The second begins on the ground, at the latest on short final
        assert joined[0][-1] == joined[1][0]
        assert joined[1][0].alt is not None
        assert joined[1][0].alt <= 330.0

    @pytest.mark.parametrize("flown", [[(150, 50, 0)], _CIRCUIT])
    def test_whole_flights_at_one_height_stay_apart(self, flown):
        """The standstill at the end still tells a flight without altitudes,
        circuits too (regression: they never got far from the field, which made
        a taxi of them)."""
        legs = [*_TAXI_OUT, *flown, *_TAXI_IN]
        first = _fixes(8.0, legs)
        second = _fixes(first[-1].lon, legs)
        metadata: list[PathMetadata] = [
            {"airport_name": "D-EABC", "start_point": [50.0, path[0].lon]}
            for path in (first, second)
        ]
        joined, _ = join_split_lines([first, second], metadata)
        assert joined == [first, second]

    def test_the_jitter_of_an_hour_on_the_ground_is_no_flight(self):
        """It adds up to 7 km: taken for a flight, the hour before the takeoff
        would be one of its own."""
        parked = _fixes(8.0, [(1, 2, 0), (1, -2, 0)] * 1800)
        flight = _fixes(parked[-1].lon, [(40, 5, 0), *_CIRCUIT, *_TAXI_IN])
        metadata: list[PathMetadata] = [
            {"airport_name": "D-EABC", "start_point": [50.0, path[0].lon]}
            for path in (parked, flight)
        ]
        joined, _ = join_split_lines([parked, flight], metadata)
        assert joined == [parked + flight[1:]]


def _timed(origin, begin, legs, higher=0.0):
    """A track east from ``origin`` with a fix every 5 s from ``begin`` on (see
    ``_fixes``), ``higher`` by some metres, and its metadata."""
    times = [begin + i * 5.0 for i in range(1 + sum(count for count, _, _ in legs))]
    path = [
        TrackPoint(point.lat, point.lon, point.alt + higher, ts)
        for point, ts in zip(_fixes(origin, legs), times, strict=True)
    ]
    first, last = (
        datetime.fromtimestamp(ts, UTC).isoformat() for ts in (times[0], times[-1])
    )
    metadata: PathMetadata = {
        "airport_name": "EDDS - EDDP",
        "start_point": [path[0].lat, path[0].lon],
        "timestamp": first,
        "end_timestamp": last,
    }
    return path, metadata


# 100 kt, in metres per fix
_CRUISE = 257
_NOON = 1_750_000_000.0


class TestTimedTracksCutInFlight:
    """The altitudes of a piece do not tell the ground, its speeds do."""

    @pytest.mark.parametrize("gap", [0, 20, 60])
    @pytest.mark.parametrize(
        ("first", "second"),
        [
            # Cut where it is about to climb again, from the lowest height of
            # the second piece
            (
                [(20, _CRUISE, 60), (20, _CRUISE, 0), (10, _CRUISE, -50)],
                [(10, _CRUISE, 50), (20, _CRUISE, 0)],
            ),
            # Recorded from the cruise on, and down to that height again
            (
                [(20, _CRUISE, 0), (10, _CRUISE, 50), (10, _CRUISE, -50)],
                [(20, _CRUISE, 20), (20, _CRUISE, -30)],
            ),
        ],
        ids=["climbs", "came-down"],
    )
    def test_the_pieces_are_one_flight(self, first, second, gap):
        """One was a flight without an arrival, the other one with a departure
        from nowhere (regression)."""
        before, before_meta = _timed(8.0, _NOON, first)
        end = before[-1]
        after, after_meta = _timed(
            end.lon + gap / 5 * _CRUISE / 71_600, end.ts + gap, second, end.alt - 300
        )

        joined, _ = join_split_lines(
            [before, after], [before_meta, after_meta], timed=True
        )

        assert len(joined) == 1

    @pytest.mark.parametrize(
        ("start", "gap", "takeoff"),
        [
            # Parked at the field, right after
            (500, 10, [(20, 0, 0), (20, _CRUISE, 30)]),
            # Recorded from the takeoff roll on, once it stood for a while
            (500, 90, [(20, 180, 0), (20, _CRUISE, 30)]),
            (1500, 1200, [(20, 180, 0), (20, _CRUISE, 30)]),
        ],
        ids=["parked", "rolling", "much-later"],
    )
    def test_the_next_flight_after_a_fast_final_stays_one(self, start, gap, takeoff):
        before, before_meta = _timed(
            8.0, _NOON, [(20, _CRUISE, 40), (20, _CRUISE, -38)]
        )
        end = before[-1]
        after, after_meta = _timed(end.lon + start / 71_600, end.ts + gap, takeoff)

        joined, _ = join_split_lines(
            [before, after], [before_meta, after_meta], timed=True
        )

        assert len(joined) == 2

    @pytest.mark.parametrize(("every", "seconds"), [(5, 10), (4, 12), (1, 10)])
    def test_a_speed_is_measured_over_ten_seconds(self, every, seconds):
        points = [TrackPoint(48.0, 8.0, 0.0, _NOON + every * i) for i in range(20)]

        assert _seconds_on(points).ts == _NOON + seconds
        assert _seconds_on(reversed(points)).ts == points[-1].ts - seconds
        assert _seconds_on(points[:2]) == points[1]
