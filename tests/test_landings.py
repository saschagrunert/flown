"""Tests for the landing detector (flown.landings).

Most flights here are drawn leg by leg around a made-up field, so each rule
of the detector is tried on its own; the sample flights of data/ and the
fixture airport and runway databases check that it reads a real log.
"""

import math
import os
import random
from datetime import UTC, datetime
from itertools import groupby
from pathlib import Path
from typing import cast

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

import flown.airport_lookup as lookup_module
import flown.landings as landings_module
from flown.airport_lookup import (
    REQUIRE_DATABASE_ENV,
    AirportRecord,
    RunwayEnd,
    RunwayLine,
    load_runway_database,
)
from flown.constants import FEET_TO_METERS
from flown.exceptions import AirportDatabaseError
from flown.geometry import planar_km
from flown.landings import (
    FIELD_RADIUS_KM,
    ON_RUNWAY_METRES,
    Field,
    FieldIndex,
    FlightLandings,
    _Fix,
    _on_runway_metres,
    detect_path_landings,
    field_index,
    name_airports,
    path_landings,
)
from flown.parser import parse_and_cache
from flown.types import PathMetadata, TrackPoint
from tests.conftest import export_all, parse_data, parse_kml_coordinates

DATA_DIR = Path(__file__).parent.parent / "data"
# Takeoffs, full stops, touch-and-goes and go-arounds of the first sample
# flights, with the fixture airport and runway databases; flights added to
# data/ after them are read but left out of the totals
COUNTED_FLIGHTS = 107
TOTALS = [112, 90, 161, 20]

# A field with one runway, 09/27, and the altitude its logger reads there
FIELD = Field("EXMP", 50.0, 8.0, 500.0, (RunwayEnd("09", 90.0), RunwayEnd("27", 270.0)))
FIELDS = FieldIndex([FIELD])
LOGGED_GROUND_FT = 520.0
KNOTS_TO_METRES_PER_SECOND = 1852 / 3600
FIX_SECONDS = 5


class Flight:
    """A track drawn leg by leg: a fix every ``fix_seconds`` seconds."""

    def __init__(
        self, lat=50.0, lon=8.004, alt_ft=LOGGED_GROUND_FT, fix_seconds=FIX_SECONDS
    ):
        self.lat, self.lon, self.alt_ft, self.t = lat, lon, alt_ft, 0.0
        self.fix_seconds = fix_seconds
        self.points = [self._point()]

    def _point(self):
        return TrackPoint(self.lat, self.lon, self.alt_ft * FEET_TO_METERS, self.t)

    def leg(self, seconds, knots, fpm=0.0, heading=270.0, floor=LOGGED_GROUND_FT):
        """Fly ``seconds`` at a groundspeed, a vertical speed and a heading.

        The altitude never goes below ``floor``, the ground as logged.
        """
        for _ in range(round(seconds / self.fix_seconds)):
            metres = knots * KNOTS_TO_METRES_PER_SECOND * self.fix_seconds
            self.lat += metres * math.cos(math.radians(heading)) / 111_320
            self.lon += (
                metres
                * math.sin(math.radians(heading))
                / (111_320 * math.cos(math.radians(self.lat)))
            )
            self.alt_ft = max(floor, self.alt_ft + fpm * self.fix_seconds / 60)
            self.t += self.fix_seconds
            self.points.append(self._point())
        return self

    def takeoff(self):
        """Taxi, roll and climb 1000 ft westward off runway 27."""
        return self.leg(60, 10).leg(20, 55).leg(120, 70, 500)

    def circuit(self):
        """Crosswind, downwind and a base leg down to 500 ft above the field."""
        return self.leg(60, 90, 0, 0).leg(150, 90, 0, 90).leg(60, 80, -500, 180)

    def final(self, lowest_ft=LOGGED_GROUND_FT, heading=270.0):
        """Descend on runway 27 to ``lowest_ft`` (the ground by default)."""
        return self.leg(90, 70, -500, heading, lowest_ft)

    def stop(self):
        """Roll out and taxi off."""
        return self.leg(10, 55).leg(10, 30).leg(30, 10)

    def touch_and_go(self):
        """Roll on the runway and climb away."""
        return self.leg(10, 55).leg(80, 70, 700)


def _landing_on(end, ground_ft) -> Flight:
    """A straight-in landing on a runway end the list places."""
    lat, lon, bearing, _ = end.line
    # 90 seconds at 70 kt, to a touchdown 300 m past the threshold
    metres = 90 * 70 * KNOTS_TO_METRES_PER_SECOND - 300
    lat -= metres * math.cos(math.radians(bearing)) / 111_320
    lon -= (
        metres
        * math.sin(math.radians(bearing))
        / (111_320 * math.cos(math.radians(lat)))
    )
    flight = Flight(lat, lon, ground_ft + 750)
    flight.leg(90, 70, -500, bearing, ground_ft)
    flight.leg(10, 55, 0, bearing, ground_ft).leg(40, 10, 0, bearing, ground_ft)
    return flight


def _strip(lat, lon, heading, metres, placed) -> tuple[RunwayEnd, RunwayEnd]:
    """Both ends of a runway centred on a place, which the list may not place."""

    def end(towards):
        back = math.radians(towards + 180)
        line = RunwayLine(
            lat + metres / 2 * math.cos(back) / 111_320,
            lon + metres / 2 * math.sin(back) / (111_320 * math.cos(math.radians(lat))),
            towards,
            metres,
        )
        designator = f"{round(towards / 10):02d}"
        return RunwayEnd(designator, towards, line if placed else None)

    return end(heading), end(heading + 180)


def _detect(flight_or_points, fields=FIELDS) -> FlightLandings:
    """What a timed flight did, which the detector always reads."""
    points = getattr(flight_or_points, "points", flight_or_points)
    found = detect_path_landings(points, fields)
    assert found is not None
    return found


def _nearest(
    index: FieldIndex, lat: float, lon: float, radius_km: float = FIELD_RADIUS_KM
) -> Field:
    near = index.nearest(lat, lon, radius_km)
    assert near is not None
    return near[0]


class TestTheRules:
    def test_a_takeoff_and_a_full_stop(self):
        flight = Flight().takeoff().circuit().final().stop()

        assert _detect(flight) == FlightLandings(
            takeoffs=1,
            landings=1,
            touchdowns=[("EXMP", "27")],
            departure="EXMP",
            arrival="EXMP",
        )

    def test_a_touch_and_go_climbs_away_without_stopping(self):
        flight = Flight().takeoff().circuit().final().touch_and_go()
        flight.circuit().final().stop()

        found = _detect(flight)

        assert (found.landings, found.touch_and_goes, found.go_arounds) == (1, 1, 0)
        assert found.touchdowns == [("EXMP", "27"), ("EXMP", "27")]
        # A touch-and-go is no arrival; the full stop after it is
        assert (found.departure, found.arrival) == ("EXMP", "EXMP")

    def test_beside_a_runway_is_not_on_it(self):
        """The centreline goes on for ever, and so does the ground beside it."""
        ends = _strip(50.0, 8.0, 90, 1000, placed=True)
        north = 1 / 111_320

        def off_by(metres):
            return _on_runway_metres(_Fix(50.0 + metres * north, 8.0, 500, 0), ends)

        assert off_by(30) == pytest.approx(30, abs=1)
        assert off_by(ON_RUNWAY_METRES + 20) is None

    def test_a_touch_and_go_in_a_sparse_log_is_no_glitch(self):
        """A fix every half a minute: the one on the runway is hundreds of
        feet below those around it, and was smoothed up to the line between
        them (regression: a go-around)."""
        flight = Flight(fix_seconds=30.0).leg(60, 10).leg(120, 70, 500)
        flight.leg(60, 90, 0, 0).leg(150, 90, 0, 90).leg(60, 80, 0, 180)
        flight.leg(120, 70, -500).leg(120, 70, 500).leg(300, 90, 0, 90)

        found = _detect(flight)

        assert (found.touch_and_goes, found.go_arounds) == (1, 0)

    def test_the_departure_is_the_field_of_the_first_takeoff_alone(self):
        """A takeoff 14 km east of the field, where the database has none,
        then a full stop at the field and a takeoff from it (regression: the
        second takeoff was the departure)."""
        flight = (
            Flight(lon=8.204)
            .takeoff()
            .leg(310, 90, 0, 270)
            .circuit()
            .final()
            .stop()
            .takeoff()
        )

        found = _detect(flight)

        assert (found.takeoffs, found.landings) == (2, 1)
        assert found.departure is None

    @pytest.mark.parametrize("knots", [25, 30, 35, 38, 42])
    def test_an_aircraft_that_never_gets_fast_takes_off_and_lands(self, knots):
        """A paramotor or a trike: no takeoff roll of 45 kt over the ground.

        It never left the ground, so its flight had no landing (regression).
        """
        flight = Flight().leg(60, 5).leg(240, knots, 500).leg(600, knots)
        flight.leg(600, knots, 0, 90).leg(300, knots, -500, 90).leg(60, 5)

        found = _detect(flight)

        assert (found.takeoffs, found.landings, found.touch_and_goes) == (1, 1, 0)
        assert (found.departure, found.arrival) == ("EXMP", "EXMP")

    def test_a_drive_over_a_hill_is_no_takeoff(self):
        """To the field from a home 14 km away, 500 ft up and down again: a
        takeoff there would make the arrival at the field a landing."""
        flight = Flight(lon=8.2).leg(60, 0.5).leg(400, 40, 75).leg(280, 40, -110)
        flight.leg(60, 5).takeoff().circuit().final().stop()

        found = _detect(flight)

        assert (found.takeoffs, found.landings) == (1, 1)
        assert (found.departure, found.arrival) == ("EXMP", "EXMP")

    def test_a_drive_up_a_steep_road_is_no_takeoff(self):
        """Home from the field and to it on a road of 4 to 5 %, 50 km/h: 300 ft
        in three minutes, as quickly as a paramotor climbs (regression: the
        drive home left the flight without an arrival, the one to the field
        without a departure and with a landing by car)."""
        flight = Flight().takeoff().circuit().final().stop()
        flight.leg(120, 0.5).leg(150, 27).leg(300, 27, 120).leg(120, 0.5)
        # From a home 600 ft below the field, 8 km east of it
        low = LOGGED_GROUND_FT - 600
        uphill = Flight(lon=8.115, alt_ft=low).leg(60, 0.5, floor=low)
        uphill.leg(300, 27, 120, floor=low).leg(280, 27).leg(120, 0.5)
        uphill.takeoff().circuit().final().stop()

        for found in (_detect(flight), _detect(uphill)):
            assert (found.takeoffs, found.landings) == (1, 1)
            assert (found.departure, found.arrival) == ("EXMP", "EXMP")

    def test_a_drive_after_a_flight_recorded_from_the_air_on(self):
        """Without its takeoff, but too fast for a paramotor: the drive home up
        the steep road is none either."""
        flight = Flight(alt_ft=LOGGED_GROUND_FT + 1000).circuit().final().stop()
        flight.leg(120, 0.5).leg(150, 27).leg(300, 27, 120).leg(120, 0.5)

        found = _detect(flight)

        assert (found.takeoffs, found.landings) == (0, 1)
        assert found.arrival == "EXMP"

    @pytest.mark.parametrize("known", [True, False])
    def test_a_slow_takeoff_counts_though_the_wind_makes_it_fast_later(self, known):
        """Off the ground at 38 kt, then 50 kt with the wind over the field it
        passes: that is no takeoff roll there."""
        passed = FIELD._replace(ident="PASS", lon=7.8)
        flight = Flight().leg(60, 5).leg(240, 38, 500)
        # Climbing on past the other field, or far from any
        flight.leg(300, 38).leg(600, 50).leg(60, 50, 500)
        flight.leg(120, 50, 0, 90).leg(600, 50, 0, 90).leg(780, 38, 0, 90)
        flight.leg(300, 38, -500, 90).leg(60, 5)

        found = _detect(flight, FieldIndex([FIELD, passed] if known else [FIELD]))

        assert found.takeoffs == 1
        assert found.departure == "EXMP"

    @pytest.mark.parametrize("height_ft", [180, 200, 290])
    def test_a_fast_drive_home_above_the_field_keeps_a_slow_flight(self, height_ft):
        """A paramotor's pilot drives home at 90 km/h on a road above the
        field: no roll of a fast aircraft, which would take the flight before
        it for a drive."""
        flight = Flight().leg(60, 3).leg(200, 28, 300).leg(300, 30, 0, 0)
        flight.leg(300, 30, 0, 180).leg(200, 28, -300, 90).leg(60, 3)
        landed = _detect(flight)
        flight.leg(60, 0.5).leg(150, 27, height_ft / 2.5, 90)
        flight.leg(120, 48.6, 0, 0).leg(300, 27, 0, 0).leg(120, 0.5)

        found = _detect(flight)

        assert (landed.takeoffs, landed.landings) == (1, 1)
        assert found.landings == 1
        assert found.touchdowns == landed.touchdowns

    def test_a_slow_aircraft_low_over_a_field_has_not_left_it(self):
        """From a meadow 21 km away, then 46 kt with the wind 240 ft above the
        field: that is no departure."""
        flight = Flight(lon=8.3).leg(60, 3).leg(200, 20, 360, 270)
        flight.leg(1200, 30, -48, 270).leg(300, 46, 0, 270)

        found = _detect(flight)

        assert found.departure is None

    def test_a_slow_takeoff_after_a_landing_is_measured_from_its_field(self):
        """From a strip the database lacks to the field, 1,000 ft below it,
        and on, climbing only once it is away from the field."""
        high = LOGGED_GROUND_FT + 1000
        flight = Flight(lon=8.2, alt_ft=high).leg(60, 5).leg(120, 30, 500)
        flight.leg(600, 30).leg(240, 30, -500).leg(300, 5)
        landed = _detect(flight)
        flight.leg(60, 30, 200).leg(400, 30).leg(120, 30, 200).leg(300, 30)

        found = _detect(flight)

        assert (landed.takeoffs, landed.landings) == (1, 1)
        assert (landed.departure, landed.arrival) == (None, "EXMP")
        assert (found.takeoffs, found.landings) == (2, 1)
        assert (found.departure, found.arrival) == (None, None)

    def test_a_takeoff_after_the_last_full_stop_leaves_no_arrival(self):
        """It left for a field the landings never saw (regression)."""
        flight = Flight().takeoff().circuit().final().stop().takeoff().leg(600, 100)

        found = _detect(flight)

        assert (found.takeoffs, found.landings) == (2, 1)
        assert (found.departure, found.arrival) == ("EXMP", None)

    def test_a_touch_and_go_slower_than_the_contact_speed_is_a_go_around(self):
        """Between STOP_KNOTS and CONTACT_KNOTS no contact is recorded.

        A touch-and-go at 30 kt over the ground (into a strong headwind) is
        therefore counted as a go-around, the same flight at 40 kt as a
        touch-and-go. This documents the rule; it is not a goal.
        """
        slow = Flight().takeoff().circuit().leg(90, 30, -500).leg(10, 30)
        slow.leg(80, 30, 700).circuit().final().stop()
        fast = Flight().takeoff().circuit().leg(90, 40, -500).leg(10, 40)
        fast.leg(80, 40, 700).circuit().final().stop()

        slow_found, fast_found = _detect(slow), _detect(fast)

        assert (slow_found.touch_and_goes, slow_found.go_arounds) == (0, 1)
        assert (fast_found.touch_and_goes, fast_found.go_arounds) == (1, 0)

    def test_the_takeoff_roll_is_no_touch_and_go(self):
        """A touchdown only counts after a climb of 400 ft."""
        flight = Flight().takeoff().leg(300, 90, 0, 0)

        found = _detect(flight)

        assert (found.takeoffs, found.landings, found.touch_and_goes) == (1, 0, 0)

    def test_a_go_around_on_the_runway(self):
        """Low over the runway and away again, without touching down."""
        flight = Flight().takeoff().circuit().final(LOGGED_GROUND_FT + 150)
        flight.leg(80, 70, 700).circuit().final().stop()

        found = _detect(flight)

        assert (found.landings, found.touch_and_goes, found.go_arounds) == (1, 0, 1)
        assert found.touchdowns == [("EXMP", "27")]

    def test_the_climb_away_is_one_go_around(self):
        """Through the approach band once, however often the logger writes.

        From 70 ft a fix every second is still below 400 ft when the climb
        of 300 ft is complete, and the climb on from there is no second one.
        """
        flight = Flight(fix_seconds=1).takeoff().circuit()
        flight.final(LOGGED_GROUND_FT + 70).leg(80, 70, 700).circuit().final().stop()

        found = _detect(flight)

        assert (found.landings, found.touch_and_goes, found.go_arounds) == (1, 0, 1)

    def test_a_low_pass_without_a_roll_is_a_go_around(self):
        """Down to 10 ft over the runway at one fix and climbing at the next.

        Within CONTACT_FT of the ground, but never rolling on it (regression:
        it was a touch-and-go).
        """
        flight = Flight().takeoff().circuit().leg(60, 70, -490)
        flight.leg(80, 70, 700).circuit().final().stop()

        found = _detect(flight)

        assert (found.landings, found.touch_and_goes, found.go_arounds) == (1, 0, 1)
        assert found.touchdowns == [("EXMP", "27")]

    def test_a_level_pass_above_the_earlier_rolls_is_a_go_around(self):
        """Level, but 25 ft above where the touch-and-go rolled."""
        flight = Flight().takeoff().circuit().final().touch_and_go()
        flight.circuit().final(LOGGED_GROUND_FT + 25).leg(80, 70, 700)
        flight.circuit().final().stop()

        found = _detect(flight)

        assert (found.landings, found.touch_and_goes, found.go_arounds) == (1, 1, 1)
        assert found.touchdowns == [("EXMP", "27"), ("EXMP", "27")]

    def test_a_roll_between_sparse_fixes_cannot_be_told(self):
        """A fix every 10 s: the low pass stays a touch-and-go."""
        flight = Flight(fix_seconds=10).takeoff().circuit().leg(60, 70, -490)
        flight.leg(80, 70, 700).circuit().final().stop()

        found = _detect(flight)

        assert (found.landings, found.touch_and_goes, found.go_arounds) == (1, 1, 0)

    def test_a_fix_lost_beside_the_low_stretch_cannot_be_told(self):
        """Two fixes 5 s apart near the ground, after a gap of 10 s.

        The stretch is too short for a roll, but one could hide in the gap:
        the fix the logger lost.
        """
        flight = Flight().takeoff().circuit().leg(60, 70, -490)
        lowest = len(flight.points) - 1
        flight.leg(80, 70, 700).circuit().final().stop()
        flight.points[lowest + 1] = flight.points[lowest + 1]._replace(
            alt=(LOGGED_GROUND_FT + 8) * FEET_TO_METERS
        )
        del flight.points[lowest - 1]

        found = _detect(flight)

        assert (found.landings, found.touch_and_goes, found.go_arounds) == (1, 1, 0)

    def test_a_roll_with_a_lost_altitude_is_no_earlier_roll(self):
        """The logger reads 300 ft under the ground through the first roll.

        Kept as the first roll's lowest point, it would put the second one
        300 ft above it and make it a go-around.
        """
        flight = Flight().takeoff().circuit().final()
        lost = len(flight.points) - 4
        flight.touch_and_go().circuit().final().touch_and_go()
        flight.circuit().final().stop()
        for index in range(lost, lost + 5):
            flight.points[index] = flight.points[index]._replace(
                alt=(LOGGED_GROUND_FT - 300) * FEET_TO_METERS
            )

        found = _detect(flight)

        assert (found.landings, found.touch_and_goes, found.go_arounds) == (1, 2, 0)

    def test_a_low_pass_across_the_runway_is_nothing(self):
        """No roll and no runway to line up with: neither of the two."""
        flight = Flight().takeoff().leg(60, 90, 0, 0).leg(60, 90, 0, 90)
        flight.leg(60, 80, -500, 180).leg(60, 80, -490, 180).leg(80, 70, 700, 180)
        flight.leg(60, 90, 0, 270).circuit().final().stop()

        found = _detect(flight)

        assert (found.landings, found.touch_and_goes, found.go_arounds) == (1, 0, 0)

    def test_a_low_pass_across_the_runways_is_no_go_around(self):
        flight = Flight().takeoff().leg(60, 90, 0, 0).leg(60, 90, 0, 90)
        flight.leg(60, 80, -500, 180).leg(60, 80, 0, 180, LOGGED_GROUND_FT + 150)
        flight.leg(80, 70, 700, 180)

        assert _detect(flight).go_arounds == 0

    def test_a_stop_far_above_the_field_is_no_landing(self):
        """A gap in the timestamps reads as a stop wherever it happens."""
        flight = Flight().takeoff().leg(60, 90, 0, 0).leg(120, 5, 0, 90)
        flight.leg(60, 90, 0, 180).leg(60, 90, 0, 270)

        found = _detect(flight)

        assert (found.landings, found.touch_and_goes) == (0, 0)

    def test_a_dropped_altitude_is_no_touchdown(self):
        """Some loggers lose the altitude for a fix or two now and then."""
        flight = Flight().takeoff().circuit()
        # On the downwind leg, at the ground of the field
        for index in (-25, -24):
            flight.points[index] = flight.points[index]._replace(
                alt=LOGGED_GROUND_FT * FEET_TO_METERS
            )
        flight.final().stop()

        found = _detect(flight)

        assert (found.landings, found.touch_and_goes, found.go_arounds) == (1, 0, 0)

    def test_the_logger_offset_moves_the_ground(self):
        """A logger reading 300 ft high still lands on the field."""
        high = LOGGED_GROUND_FT + 300
        flight = Flight(alt_ft=high).leg(60, 10, floor=high).leg(20, 55, floor=high)
        flight.leg(120, 70, 500, floor=high).leg(60, 90, 0, 0).leg(150, 90, 0, 90)
        flight.leg(60, 80, -500, 180).leg(90, 70, -500, 270, high)
        flight.leg(10, 55, floor=high).leg(40, 10, floor=high)

        found = _detect(flight)

        assert (found.takeoffs, found.landings) == (1, 1)

    @pytest.mark.parametrize("elevation_ft", [500.0, None])
    @pytest.mark.parametrize(
        ("knots", "bank", "fix_seconds"), [(48, 40, 2), (48, 40, 4), (38, 35, 1)]
    )
    def test_a_glider_in_a_thermal_does_not_taxi(
        self, knots, bank, fix_seconds, elevation_ft
    ):
        """Back where it was after a circle, it read as slow, and its thermals
        as the ground: it landed in mid-air (regression)."""
        speed = knots * KNOTS_TO_METRES_PER_SECOND
        turn = math.degrees(9.81 * math.tan(math.radians(bank)) / speed) * fix_seconds
        flight = Flight(fix_seconds=fix_seconds).leg(60, 10)
        # The winch, then four thermals with a glide back after each
        flight.leg(12, 55).leg(40, 55, 1800)
        for _ in range(4):
            for circling in range(round(400 / fix_seconds)):
                flight.leg(fix_seconds, knots, 300, circling * turn)
            flight.leg(120, 50, -700, 90).leg(120, 50, -250, 270)
        while flight.alt_ft > LOGGED_GROUND_FT + 700:
            flight.leg(60, 60, -500, 90).leg(60, 60, -500, 270)
        flight.leg(100, 50, -500).stop()

        found = _detect(flight, FieldIndex([FIELD._replace(elevation_ft=elevation_ft)]))

        assert (found.takeoffs, found.landings, found.touch_and_goes) == (1, 1, 0)

    @pytest.mark.parametrize(
        ("fix_seconds", "jitter_m"), [(0.1, 1.0), (0.2, 3.0), (0.5, 6.0), (1, 12.0)]
    )
    def test_jitter_does_not_hide_the_taxiing(self, fix_seconds, jitter_m):
        """Summed fix by fix the jitter was faster than any taxiing, so nothing
        told that the logger reads 150 ft high: no landing (regression)."""
        flight = Flight(fix_seconds=fix_seconds).takeoff().circuit().final().stop()
        rng = random.Random(1)  # noqa: S311 - jitter, not secrets
        points = [
            point._replace(
                lat=point.lat + rng.gauss(0, jitter_m) / 111_320,
                lon=point.lon + rng.gauss(0, jitter_m) / 71_555,
                alt=point.alt + 150 * FEET_TO_METERS,
            )
            for point in flight.points
        ]

        found = _detect(points)

        assert (found.takeoffs, found.landings) == (1, 1)
        assert (found.departure, found.arrival) == ("EXMP", "EXMP")

    def test_a_flight_that_starts_in_the_air_can_land(self):
        flight = Flight(alt_ft=LOGGED_GROUND_FT + 1000).circuit().final().stop()

        found = _detect(flight)

        assert (found.takeoffs, found.landings) == (0, 1)

    def test_the_runway_is_the_nearest_end(self):
        """Snapped to the runway list, whatever the variation."""
        field = FIELD._replace(runways=(RunwayEnd("08", 84.0), RunwayEnd("26", 264.0)))
        flight = Flight().takeoff().circuit().final().stop()

        found = _detect(flight, FieldIndex([field]))

        assert found.touchdowns == [("EXMP", "26")]

    def test_no_runway_far_off_the_track(self):
        field = FIELD._replace(runways=(RunwayEnd("18", 180.0), RunwayEnd("36", 0.0)))
        flight = Flight().takeoff().circuit().final().stop()

        found = _detect(flight, FieldIndex([field]))

        assert found.touchdowns == [("EXMP", None)]

    @pytest.mark.parametrize(
        "ident", ["EDDF", "EDDP", "EDDB", "EDDM", "EDDL", "EDDK", "EDBM"]
    )
    def test_the_centreline_tells_parallels_apart(self, ident):
        """Their headings do not: every landing at EDDF was on 07C or 25C
        (regression)."""
        elevation_m = lookup_module.lookup_airport_elevation(ident)
        assert elevation_m is not None
        parallels = [
            end
            for end in load_runway_database()[ident]
            if end.designator.endswith(("L", "C", "R")) and end.line is not None
        ]
        assert parallels

        found = {
            end.designator: _detect(
                _landing_on(end, elevation_m / FEET_TO_METERS), field_index()
            ).touchdowns
            for end in parallels
        }

        assert found == {end.designator: [(ident, end.designator)] for end in parallels}

    def test_parallels_too_close_together_are_their_number(self):
        """30 and 30L at EDAU are 25 m apart, closer than a GPS and the
        thresholds of the list tell."""
        ends = {end.designator: end for end in load_runway_database()["EDAU"]}

        for flown in ("30", "30L"):
            found = _detect(_landing_on(ends[flown], 322.0), field_index())
            assert found.touchdowns == [("EDAU", "30")]

    def test_a_parallel_strip_beyond_the_touchdown_does_not_take_it(self):
        """A grass strip that begins 1 km past the threshold, 60 m to the
        right, and a track that is nearer to its centreline (regression)."""
        # 1.5 km through the reference point, and 0.7 km 1 km further west
        north = 50.0 + 60 / 111_320
        field = FIELD._replace(
            runways=(
                *_strip(50.0, 8.0, 90, 1500, True),
                *(
                    end._replace(designator=f"{end.designator}{side}")
                    for end, side in zip(
                        _strip(north, 7.9916, 90, 700, True), "LR", strict=True
                    )
                ),
            )
        )
        flight = Flight(lat=north, lon=8.0565, alt_ft=LOGGED_GROUND_FT + 750)
        flight.leg(90, 70, -500).stop()
        # On the strip itself it is the strip's
        on_strip = Flight(lat=north, lon=8.0420, alt_ft=LOGGED_GROUND_FT + 750)
        on_strip.leg(90, 70, -500).stop()

        assert _detect(flight, FieldIndex([field])).touchdowns == [("EXMP", "27")]
        assert _detect(on_strip, FieldIndex([field])).touchdowns == [("EXMP", "27R")]

    @pytest.mark.parametrize(
        ("placed", "strip_lon", "strip_placed"),
        [
            (True, 8.0098, False),
            (False, 8.0098, False),
            # Across the approach, which the list tells as well
            (True, 8.0135, True),
        ],
    )
    def test_a_strip_beside_the_threshold_does_not_take_the_landing(
        self, placed, strip_lon, strip_placed
    ):
        """Its reference point is 0.7 km from that of the field, and nearer to
        the touchdown, but its runway lies across the track (regression)."""
        # A runway of 1.5 km, east to west through the reference point
        field = FIELD._replace(runways=_strip(50.0, 8.0, 90, 1500, placed))
        strip = Field(
            "NEAR",
            50.0005,
            strip_lon,
            500.0,
            _strip(50.0005, strip_lon, 20, 500, strip_placed),
        )
        # The first fix on the ground is just past the threshold of 27
        flight = Flight(lon=8.0565, alt_ft=LOGGED_GROUND_FT + 750)
        flight.leg(90, 70, -500).stop()

        found = _detect(flight, FieldIndex([field, strip]))

        assert (found.landings, found.touchdowns) == (1, [("EXMP", "27")])
        assert found.arrival == "EXMP"
        # Without the field it stays the nearest one's, on no runway of it
        alone = _detect(flight, FieldIndex([strip]))
        assert alone.touchdowns == [("NEAR", None)]

    @pytest.mark.parametrize("final_seconds", [10, 15])
    @pytest.mark.parametrize(
        ("lat", "lon", "placed", "own_placed"),
        [
            # 1.5 km away, where the list does not place the runway
            (50.0, 7.979, False, True),
            # 4.2 km away, its runway on a line with the touchdown
            (50.029, 7.963, True, True),
            (50.029, 7.963, True, False),
        ],
    )
    def test_a_late_turn_to_final_stays_at_the_field(
        self, final_seconds, lat, lon, placed, own_placed
    ):
        """The track to the touchdown is that of the base leg still, which lines
        up with a runway of another field alone (regression)."""
        field = FIELD._replace(runways=_strip(50.0, 8.0, 90, 1000, own_placed))
        other = Field("AWAY", lat, lon, 500.0, _strip(lat, lon, 140, 800, placed))
        flight = Flight().leg(60, 10).leg(20, 50).leg(120, 50, 500)
        flight.leg(60, 50, 0, 180).leg(280, 50, 0, 90)
        # Base and final end 300 m east of the reference point, on the runway
        base = 50
        turn = final_seconds * 50 * KNOTS_TO_METRES_PER_SECOND
        flight.leg(5, 50)
        flight.lat = 50.0 - base * 50 * KNOTS_TO_METRES_PER_SECOND / 111_320
        flight.lon = 8.0042 + turn / (111_320 * math.cos(math.radians(50.0)))
        flight.leg(base, 50, -1000, 0).leg(final_seconds, 50, -1000)
        flight.leg(10, 40).leg(10, 28).leg(60, 10)

        found = _detect(flight, FieldIndex([field, other]))

        assert (found.landings, found.arrival) == (1, "EXMP")
        assert found.touchdowns == [("EXMP", None)]

    @pytest.mark.parametrize(
        ("lon", "touchdown"), [(8.0229, ("AWAY", "27")), (7.965, ("EXMP", None))]
    )
    def test_a_runway_the_list_does_not_place_is_near(self, lon, touchdown):
        """It lines up with the track where that of the nearest field does not,
        but further than 2 km away it is not the one touched down on."""
        field = FIELD._replace(runways=(RunwayEnd("18", 180.0), RunwayEnd("36", 0.0)))
        # The touchdown is 0.8 km east of the nearest field
        flight = Flight(lon=8.0113 + 0.0453, alt_ft=LOGGED_GROUND_FT + 750)
        flight.leg(90, 70, -500).stop()

        found = _detect(
            flight, FieldIndex([field, FIELD._replace(ident="AWAY", lon=lon)])
        )

        assert found.touchdowns == [touchdown]

    def test_a_runway_it_is_on_comes_before_one_the_list_does_not_place(self):
        """Both line up with the track where the nearest field's does not: the
        one 30 m beside the touchdown is nearer than the one 1 km away."""
        field = FIELD._replace(runways=(RunwayEnd("18", 180.0), RunwayEnd("36", 0.0)))
        flight = Flight(lon=8.0113 + 0.0453, alt_ft=LOGGED_GROUND_FT + 750)
        flight.leg(90, 70, -500).stop()
        lat, lon = 50.0 + 30 / 111_320, 8.03
        on_it = FIELD._replace(
            ident="ON", lat=50.012, runways=_strip(lat, 8.0113, 90, 1000, placed=True)
        )
        near = FIELD._replace(ident="NEAR", lon=lon)

        found = _detect(flight, FieldIndex([field, near, on_it]))

        assert found.touchdowns == [("ON", "27")]

    @staticmethod
    def _pass_reading(heights, fix_seconds):
        """A flight past the field along its runway, away from it at both ends,
        and the heights above it the logger read on the way over."""
        flight = Flight(
            lon=8.1, alt_ft=LOGGED_GROUND_FT + 1000, fix_seconds=fix_seconds
        )
        flight.leg(100, 90, -300).leg(60, 90)
        first = len(flight.points)
        flight.leg(len(heights) * fix_seconds, 90).leg(120, 90)
        assert flight.alt_ft == LOGGED_GROUND_FT + 500
        for index, height in enumerate(heights, start=first):
            flight.points[index] = flight.points[index]._replace(
                alt=(FIELD.elevation_ft + height) * FEET_TO_METERS
            )
        return flight

    def test_an_altitude_that_jumps_near_a_field_is_no_go_around(self):
        """300 ft lost within two seconds and back as quickly 20 s later, too
        little for a glitch the smoothing takes out."""
        flight = self._pass_reading([370, *[220] * 20, 370], 1)

        assert _detect(flight) == FlightLandings()

    def test_an_altitude_below_the_ground_is_no_touchdown(self):
        """The logger loses its altitude over 15 seconds, down to 80 ft under the
        field, and has it back once it is past it."""
        flight = self._pass_reading([290, 90, *[-80] * 8, 215], 5)

        assert _detect(flight) == FlightLandings()

    def test_a_drive_up_a_gentle_road_is_no_takeoff(self):
        """400 ft up in ten minutes, in a recording without a flight: too slow
        a climb for the slowest aircraft."""
        flight = Flight().leg(60, 0.5).leg(600, 27, 40).leg(120, 0.5)

        assert _detect(flight).takeoffs == 0

    def test_a_stale_first_fix_is_no_start_in_the_air(self):
        """The jump from where the last recording ended is no groundspeed, so
        the takeoff after it counts."""
        flight = Flight().takeoff().circuit().final().stop()
        flight.points[0] = flight.points[0]._replace(lat=51.0)

        found = _detect(flight)

        assert (found.takeoffs, found.landings) == (1, 1)

    def test_the_fewest_fixes_that_are_read(self):
        points = Flight().leg(45, 10).points
        assert len(points) == 10

        assert detect_path_landings(points, FIELDS) == FlightLandings()
        assert detect_path_landings(points[1:], FIELDS) is None

    def test_a_field_without_an_elevation_stands_on_its_taxiing(self):
        field = FIELD._replace(elevation_ft=None)
        flight = Flight().takeoff().circuit().final().stop()

        found = _detect(flight, FieldIndex([field]))

        assert (found.takeoffs, found.landings) == (1, 1)

    def test_a_field_without_runways_gives_none(self):
        """And a go-around there needs no runway to line up with."""
        field = FIELD._replace(runways=())
        flight = Flight().takeoff().circuit().final(LOGGED_GROUND_FT + 150)
        flight.leg(80, 70, 700).circuit().final().stop()

        found = _detect(flight, FieldIndex([field]))

        assert found.touchdowns == [("EXMP", None)]
        assert found.go_arounds == 1

    def test_down_and_stopped_between_two_fixes(self):
        """A gap in the log over the touchdown and the roll."""
        flight = Flight().takeoff().circuit().final(LOGGED_GROUND_FT + 200)
        flight.t += 60
        flight.lon -= 0.001
        flight.alt_ft = LOGGED_GROUND_FT
        flight.leg(60, 5)

        found = _detect(flight)

        assert (found.landings, found.touch_and_goes) == (1, 0)
        # The fixes before the gap are more than half a minute away: no track
        assert found.touchdowns == [("EXMP", None)]

    def test_a_log_that_ends_on_the_runway_lands(self):
        flight = Flight().takeoff().circuit().final().leg(10, 55)

        found = _detect(flight)

        assert (found.landings, found.touchdowns) == (1, [("EXMP", "27")])

    def test_a_log_that_ends_in_the_takeoff_roll(self):
        flight = Flight().leg(60, 10).leg(20, 55)

        assert _detect(flight).takeoffs == 0

    def test_nothing_is_read_from_an_untimed_flight(self):
        flight = Flight().takeoff().circuit().final().stop()
        untimed = [point._replace(ts=None) for point in flight.points]

        assert detect_path_landings(untimed, FIELDS) is None

    def test_a_clock_that_runs_backwards_is_not_read(self):
        flight = Flight().takeoff().circuit().final().stop()
        points = list(flight.points)
        points[5], points[6] = points[6], points[5]

        assert detect_path_landings(points, FIELDS) is None

    def test_no_field_no_landing(self):
        """A takeoff counts anywhere, a touchdown only at a field."""
        flight = Flight().takeoff().circuit().final().stop()

        found = _detect(flight, FieldIndex([]))

        assert found == FlightLandings(takeoffs=1)

    def test_a_circuit_across_the_antimeridian(self):
        """The field on the 180th meridian, half the circuit to the west of it
        and half to the east, where the longitudes start again at -180."""
        field = FIELD._replace(ident="ANTI", lon=180.0)
        flight = Flight().takeoff().circuit().final().stop()
        points = [
            point._replace(lon=(point.lon + 172.0 + 180.0) % 360.0 - 180.0)
            for point in flight.points
        ]
        assert min(point.lon for point in points) < 0 < max(p.lon for p in points)

        assert _detect(points, FieldIndex([field])) == FlightLandings(
            takeoffs=1,
            landings=1,
            touchdowns=[("ANTI", "27")],
            departure="ANTI",
            arrival="ANTI",
        )

    def test_the_first_fixes_of_a_receiver_share_a_time(self):
        """Their scatter reads as speed; the recording still starts on the ground."""
        flight = Flight().takeoff().circuit().final().stop()
        scattered = [
            TrackPoint(50.0 + i * 0.001, 8.004, LOGGED_GROUND_FT * FEET_TO_METERS, 0.0)
            for i in range(5)
        ]

        found = _detect(scattered + flight.points[1:])

        assert (found.takeoffs, found.landings) == (1, 1)


class TestFieldIndex:
    def test_the_nearest_field_within_the_radius(self):
        near = Field("NEAR", 50.01, 8.0, 0.0)
        far = Field("FARR", 50.03, 8.0, 0.0)
        index = FieldIndex([far, near])

        assert _nearest(index, 50.0, 8.0) is near
        assert index.nearest(50.0, 8.0, radius_km=0.5) is None
        assert len(index) == 2

    def test_fields_across_a_cell_boundary(self):
        index = FieldIndex([Field("EAST", 50.0, 8.0001, 0.0)])

        assert _nearest(index, 50.0, 7.9999).ident == "EAST"

    def test_a_field_two_cells_away_in_the_far_north(self):
        """At 70 degrees a cell is 3.8 km wide; 4.5 km east is two cells on."""
        index = FieldIndex([Field("NORD", 70.0, 8.217, 0.0)])

        assert _nearest(index, 70.0, 8.099).ident == "NORD"

    def test_fields_across_the_antimeridian(self):
        index = FieldIndex([Field("EAST", 50.0, -179.9999, 0.0)])

        near = index.nearest(50.0, 179.9999)
        assert near is not None
        assert near[0].ident == "EAST"
        # 0.0002 degrees of longitude at 50 degrees north, not 359.9998
        assert near[1] == pytest.approx(0.0143, abs=1e-4)
        assert _nearest(index, 50.0, 180.0).ident == "EAST"

    @settings(max_examples=200, deadline=None)
    @given(
        st.lists(
            st.tuples(
                st.floats(-85.0, 85.0), st.floats(-180.0, 179.999), st.booleans()
            ),
            min_size=1,
            max_size=20,
        ),
        st.floats(-85.0, 85.0),
        st.floats(-180.0, 179.999),
        st.floats(-0.05, 0.05),
        st.floats(-0.2, 0.2),
    )
    def test_the_same_as_looking_at_every_field(self, places, lat, lon, d_lat, d_lon):
        """The cells kept per cell miss none, wherever in it the fix is."""
        fields = [
            # Some right next to the fix, wherever the others are
            Field(
                f"F{i}",
                lat + d_lat if close else p_lat,
                lon + d_lon if close else p_lon,
                0.0,
            )
            for i, (p_lat, p_lon, close) in enumerate(places)
        ]
        index = FieldIndex(fields)
        # A first fix in the cell keeps its fields for the second one
        index.nearest(math.floor(lat * 10) / 10 + 0.0001, lon)
        found = index.nearest(lat, lon)
        distances = [planar_km(lat, lon, f.lat, f.lon) for f in fields]
        within = [d for d in distances if d <= FIELD_RADIUS_KM]
        if not within:
            assert found is None
        else:
            assert found is not None
            assert found[1] == min(within)

    def test_only_airports_with_runways_are_fields(self):
        airports = {
            "EDAQ": AirportRecord(51.55, 12.05, "Halle-Oppin", "DE", 106.0),
            "EDXX": AirportRecord(51.0, 12.0, "Hospital heliport", "DE"),
        }
        runways = {"EDAQ": (RunwayEnd("11", 109.0), RunwayEnd("29", 289.0))}

        index = field_index(airports, runways)

        assert len(index) == 1
        field = _nearest(index, 51.55, 12.05)
        assert field.ident == "EDAQ"
        assert field.elevation_ft == pytest.approx(106.0 / FEET_TO_METERS)
        assert field.runways == runways["EDAQ"]

    def test_without_a_runway_list_every_airport_is_a_field(self):
        airports = {"EDXX": AirportRecord(51.0, 12.0, "Somewhere", "DE")}

        index = field_index(airports, {})

        assert len(index) == 1
        assert _nearest(index, 51.0, 12.0).elevation_ft is None

    @pytest.mark.parametrize("runways", [{}, None])
    def test_a_heliport_or_a_closed_airport_is_no_field(self, runways):
        """Though it has a numbered runway.

        A touchdown next to it is not credited to it: KDAA and the KZ19
        heliport are 270 m apart.
        """
        ends = (RunwayEnd("16", 160.0), RunwayEnd("34", 340.0))
        airports = {
            "KDAA": AirportRecord(38.715, -77.181, "Davison", "US"),
            "KZ19": AirportRecord(38.716, -77.179, "Heliport", "US", field=False),
            "EDUS": AirportRecord(51.6, 13.73, "Closed", "DE", field=False),
        }
        given = dict.fromkeys(airports, ends) if runways is None else runways

        index = field_index(airports, given)

        assert len(index) == 1
        assert _nearest(index, 38.716, -77.179).ident == "KDAA"


@pytest.mark.repo_data
class TestSampleFlights:
    """The fixture databases hold EDAQ and its runways 11/29, and EDAY and
    its 05/23."""

    def _landings(self, name):
        _, groups, _ = parse_kml_coordinates(str(DATA_DIR / name))
        return _detect(groups[0], field_index())

    def test_circuits_at_the_home_field(self):
        found = self._landings("2_DEAGJ_DA20.kml")

        assert (found.takeoffs, found.landings, found.touch_and_goes) == (1, 1, 7)
        assert found.go_arounds == 0
        assert found.touchdowns == [("EDAQ", "29")] * 8

    def test_the_other_runway(self):
        found = self._landings("75_DEHYL_DA40.kml")

        assert found.touchdowns == [("EDAQ", "11")]

    def test_a_flight_with_glitches_in_its_log(self):
        """Altitudes of 0 and a lost fix near EDAQ read as no touchdown."""
        found = self._landings("88_DELGD_C182.kml")

        # LOAG, where it landed, is not in the fixture database
        assert (found.takeoffs, found.landings, found.touch_and_goes) == (1, 0, 0)

    def test_a_logger_that_lost_its_height_on_final(self):
        """Flight 91 reads 1,000 ft low for the last two minutes of its
        approach; with them on the line between the fixes either side, its
        track still leads to the runway."""
        found = self._landings("91_DELGD_C182.kml")

        assert (found.takeoffs, found.landings, found.touch_and_goes) == (1, 1, 0)
        assert found.touchdowns == [("EDAQ", "29")]

    def test_a_low_pass_that_never_rolled_is_a_go_around(self):
        """Flight 106 passed EDAY 6 ft above the field at one fix and
        climbed away without a roll: a go-around, before its landing
        there."""
        found = self._landings("106_DESST_C172.kml")

        assert (found.takeoffs, found.landings) == (1, 1)
        assert (found.touch_and_goes, found.go_arounds) == (0, 1)
        assert found.touchdowns == [("EDAY", "23")]

    def test_every_sample_flight_is_read(self):
        paths = {}
        for kml in DATA_DIR.glob("*.kml"):
            _, groups, _ = parse_kml_coordinates(str(kml))
            paths[int(kml.name.split("_")[0])] = groups[0]

        found = {
            number: landings
            for number, landings in zip(
                paths, path_landings(list(paths.values())), strict=True
            )
            if landings is not None
        }

        assert len(found) == len(paths)
        # Every touchdown is on a runway of its field
        runways = load_runway_database()
        for landings in found.values():
            for airport, runway in landings.touchdowns:
                assert runway in {end.designator for end in runways[airport]}
        # What the fixture databases let it find; with the full ones the
        # counted flights land 114 times and touch and go 173 times
        counted = [found[number] for number in range(1, COUNTED_FLIGHTS + 1)]
        totals = [
            sum(getattr(landings, key) for landings in counted)
            for key in ("takeoffs", "landings", "touch_and_goes", "go_arounds")
        ]
        assert totals == TOTALS


class TestNameAirports:
    """The airports of a path whose name tells none (fixture databases)."""

    LANDED = FlightLandings(takeoffs=1, landings=1, departure="EDAQ", arrival="EDDP")

    def _named(self, name, landings=LANDED, **keys):
        metadata = cast("PathMetadata", {"airport_name": name, **keys})
        name_airports(metadata, landings)
        return metadata.get("start_airport"), metadata.get("end_airport")

    def test_a_name_without_an_airport_gets_the_fields(self):
        assert self._named("Flight with Anna") == (
            "EDAQ Halle-Oppin",
            "EDDP Leipzig/Halle",
        )

    @pytest.mark.parametrize("name", ["SOLO flight", "TEST flight", "GOLF course"])
    def test_a_word_shaped_like_a_code_is_no_airport(self, name):
        """Only a code the database knows tells the flight's airports."""
        assert self._named(name) == ("EDAQ Halle-Oppin", "EDDP Leipzig/Halle")

    @pytest.mark.parametrize(
        "name",
        [
            "Lesson 5 - EDAQ to EDDP",
            "N123AB - EDAQ to EDDP",
            "Halle (EDAQ) - Leipzig (EDDP)",
            "EDAQ EDDP",
            "10 Jun 2025 - EDAQ to EDDP",
        ],
    )
    def test_a_name_with_both_codes_that_is_no_route_gets_the_fields(self, name):
        """As a whole it was published as one airport."""
        assert self._named(name) == ("EDAQ Halle-Oppin", "EDDP Leipzig/Halle")

    def test_a_route_with_one_code_of_the_fields_it_was_at_gets_both(self):
        """ "KTRM - L08": the other field has no code of ICAO."""
        assert self._named("EDAQ - L08") == ("EDAQ Halle-Oppin", "EDDP Leipzig/Halle")
        assert self._named("EDDS - L08") == (None, None)

    def test_a_field_the_database_does_not_name_keeps_its_code(self):
        found = FlightLandings(takeoffs=1, departure="EXMP")
        assert self._named("Flight", found) == ("EXMP", None)

    def test_a_recording_that_starts_in_the_air_gets_the_arrival_alone(self):
        found = FlightLandings(landings=1, arrival="EDDP")
        assert self._named("Flight", found) == (None, "EDDP Leipzig/Halle")

    @pytest.mark.parametrize(
        ("name", "keys"),
        [
            # A single airport, a route with codes and one without
            ("EDDS", {}),
            ("EDAQ", {}),
            # Codes that are not those of the fields it was at
            ("Lesson 5 - EDAQ to EDDS", {}),
            # A code the database lacks, which is all of the name but its date
            ("EDXX 14.03.2020", {}),
            ("EDDS - EDDF", {"start_airport": "EDDS", "end_airport": "EDDF"}),
            ("Home strip - Aunt farm", {"start_airport": "Home strip"}),
        ],
    )
    def test_a_name_that_tells_its_airports_keeps_them(self, name, keys):
        assert self._named(name, **keys) == (
            keys.get("start_airport"),
            keys.get("end_airport"),
        )

    def test_a_parse_names_them(self, tmp_path):
        """Through the parse, which keeps them with its landings."""
        lat, lon = 51.552223, 12.053889
        flight = Flight(lat, lon + 0.004).takeoff().circuit().final().stop()
        whens = "".join(
            f"<when>{datetime.fromtimestamp(1742032800 + p.ts, UTC):%Y-%m-%dT%H:%M:%SZ}"
            f"</when><gx:coord>{p.lon} {p.lat} {p.alt}</gx:coord>"
            for p in flight.points
        )
        kml_file = tmp_path / "1_DEAGJ_DA20.kml"
        kml_file.write_text(
            '<kml xmlns="http://www.opengis.net/kml/2.2" '
            'xmlns:gx="http://www.google.com/kml/ext/2.2"><Document><Placemark>'
            f"<name>Flight</name><gx:Track>{whens}</gx:Track></Placemark>"
            "</Document></kml>",
            encoding="utf-8",
        )

        (_, _, metadata), _ = parse_and_cache(str(kml_file))

        assert metadata[0]["airport_name"] == "Flight"
        assert (metadata[0]["start_airport"], metadata[0]["end_airport"]) == (
            "EDAQ Halle-Oppin",
            "EDAQ Halle-Oppin",
        )

    @pytest.mark.parametrize("exporter", ["tar1090", "GPSBabel"])
    def test_the_layouts_of_other_exporters_say_the_same(self, tmp_path, exporter):
        """tar1090 parts a track where the aircraft lands, with 0 m on the
        ground, and GPSBabel writes a line and timed Points."""
        lat, lon = 51.552223, 12.053889
        flight = Flight(lat, lon + 0.004).takeoff().circuit().final().touch_and_go()
        flight.circuit().final().stop()
        points = [
            point._replace(lat=round(point.lat, 6), lon=round(point.lon, 6))
            for point in flight.points
        ]

        def when(point):
            moment = datetime.fromtimestamp(1742032800 + point.ts, UTC)
            return f"<when>{moment:%Y-%m-%dT%H:%M:%SZ}</when>"

        if exporter == "tar1090":
            ground_m = LOGGED_GROUND_FT * FEET_TO_METERS
            body = ""
            for ground, group in groupby(points, lambda point: point.alt == ground_m):
                track = "".join(
                    f"{when(p)}<gx:coord>{p.lon} {p.lat} {0 if ground else p.alt}"
                    "</gx:coord>"
                    for p in group
                )
                mode = "" if ground else "<altitudeMode>absolute</altitudeMode>"
                body += (
                    "<Placemark><name>D-EAGJ</name>"
                    f"<gx:Track>{mode}{track}</gx:Track></Placemark>"
                )
            assert body.count("<gx:Track>") == 5
        else:
            body = "".join(
                f"<Placemark><TimeStamp>{when(p)}</TimeStamp><Point>"
                f"<coordinates>{p.lon},{p.lat},{p.alt}</coordinates></Point>"
                "</Placemark>"
                for p in points
            )
            line = " ".join(f"{p.lon},{p.lat},{p.alt}" for p in points)
            body += (
                "<Placemark><name>Path</name><LineString><coordinates>"
                f"{line}</coordinates></LineString></Placemark>"
            )
        kml_file = tmp_path / "1_DEAGJ_DA20.kml"
        kml_file.write_text(
            '<kml xmlns="http://www.opengis.net/kml/2.2" '
            'xmlns:gx="http://www.google.com/kml/ext/2.2"><Document>'
            f"{body}</Document></kml>",
            encoding="utf-8",
        )

        (_, paths, (metadata,)), landings = parse_and_cache(str(kml_file))

        assert [len(path) for path in paths] == [len(points)]
        assert landings == path_landings([points])
        assert landings[0] is not None
        assert (landings[0].landings, landings[0].touch_and_goes) == (1, 1)
        assert metadata["end_airport"] == "EDAQ Halle-Oppin"

    def test_without_landings_nothing_changes(self):
        assert self._named("Flight", None) == (None, None)
        assert self._named("Flight", FlightLandings()) == (None, None)


class TestExport:
    def test_the_path_info_carries_the_landings(self, tmp_path):
        """At EDAQ of the fixture databases, landing on its runway 29."""
        lat, lon = 51.552223, 12.053889
        flight = Flight(lat, lon + 0.004).takeoff().circuit().final().touch_and_go()
        flight.circuit().final().stop()
        # Not the same flight, which the export would leave out as a copy
        untimed = [
            point._replace(lat=point.lat + 0.1, ts=None) for point in flight.points
        ]
        metadata: PathMetadata = {
            "start_point": [lat, lon + 0.004],
            "airport_name": "EDAQ Halle-Oppin",
            "year": 2025,
        }

        export_all(
            [flight.points, untimed],
            [metadata, metadata],
            [],
            tmp_path,
            available_flags=[],
        )

        timed_info, untimed_info = parse_data(tmp_path / "2025" / "data.json")[
            "path_info"
        ]
        assert (
            timed_info["landings"],
            timed_info["touch_and_goes"],
            timed_info["go_arounds"],
        ) == (1, 1, 0)
        assert timed_info["touchdowns"] == [["EDAQ", "29"], ["EDAQ", "29"]]
        for key in ("landings", "touch_and_goes", "go_arounds", "touchdowns"):
            assert key not in untimed_info


_RUNWAY_HEADER = (
    "airport_ident,closed,le_ident,le_latitude_deg,le_longitude_deg,"
    "le_heading_degT,he_ident,he_latitude_deg,he_longitude_deg,"
    "he_heading_degT\n"
)


def _read_runways(tmp_path, rows):
    """The runways of ``rows`` of a list, read as the cache is.

    See AirportDatabases.load_runways.
    """
    path = tmp_path / "runways.csv"
    path.write_text(_RUNWAY_HEADER + "\n".join(rows) + "\n", encoding="utf-8")
    loaded = lookup_module._read_database(
        path, lookup_module._runway_rows, lookup_module.RUNWAY_COLUMNS
    )
    assert loaded is not None
    return loaded[0]


class TestRunwayDatabase:
    def test_the_fixture_runways(self):
        runways = load_runway_database()

        (low, high) = runways["EDAQ"]
        assert low[:2] == ("11", 109.0)
        assert high[:2] == ("29", 289.0)
        assert low.line is not None
        assert low.line.bearing == pytest.approx(114.7, abs=0.1)
        assert low.line.length_m == pytest.approx(1120, abs=1)
        assert low.line[:2] == (51.5541, 12.0453)
        assert high.line is not None
        assert high.line.bearing == pytest.approx(294.7, abs=0.1)
        assert high.line.length_m == low.line.length_m
        assert high.line[:2] == (51.5499, 12.06)
        # A closed runway is none, and neither is a helipad
        assert all(end.designator != "09" for end in runways["EDAU"])

    def test_designators_and_headings(self, tmp_path):
        rows = [
            # Headings from the list
            "AAAA,0,8L,,,84,26R,,,264",
            # From the thresholds
            "BBBB,0,18,50.01,8.0,,36,50.0,8.0,",
            # From the designator
            "CCCC,0,03,,,,21,,,",
            # One end has a heading, the other is derived
            "DDDD,0,,,,,27,,,268",
            # One end without a heading
            "GGGG,0,,,,,27,,,",
            # A pad and a closed runway are no runways
            "EEEE,0,H1,,,,,,,",
            "FFFF,1,09,,,90,27,,,270",
            # Of an airport whose code airports.csv has (AirportRecord.ident)
            "DE-0001,0,09,,,90,27,,,270",
            # A true heading, gliders and ultralights, arrivals and departures
            "HHHH,0,16T,,,,34T,,,",
            "IIII,0,09G,,,,27U,,,",
            "JJJJ,0,10A,,,,28D,,,",
            # Compass points, with a letter for parallels, and a bearing
            "KKKK,0,N,,,,S,,,",
            "LLLL,0,NEL,,,,SWR,,,",
            "MMMM,0,,,,,S30W,,,",
            # A water lane and words are no runways
            "NNNN,0,09W,,,,27W,,,",
            "OOOO,0,ALL,,,,WAY,,,",
        ]
        runways = _read_runways(tmp_path, rows)

        assert runways["AAAA"] == (RunwayEnd("08L", 84.0), RunwayEnd("26R", 264.0))
        (low, high) = runways["BBBB"]
        assert (low.designator, high.designator) == ("18", "36")
        assert low.heading == pytest.approx(180.0)
        assert high.heading == pytest.approx(0.0)
        assert runways["CCCC"] == (RunwayEnd("03", 30.0), RunwayEnd("21", 210.0))
        assert runways["DDDD"] == (RunwayEnd("27", 268.0),)
        assert runways["GGGG"] == (RunwayEnd("27", 270.0),)
        assert runways["HHHH"] == (RunwayEnd("16T", 160.0), RunwayEnd("34T", 340.0))
        assert runways["IIII"] == (RunwayEnd("09G", 90.0), RunwayEnd("27U", 270.0))
        assert runways["JJJJ"] == (RunwayEnd("10A", 100.0), RunwayEnd("28D", 280.0))
        assert runways["KKKK"] == (RunwayEnd("N", 0.0), RunwayEnd("S", 180.0))
        assert runways["LLLL"] == (RunwayEnd("NEL", 45.0), RunwayEnd("SWR", 225.0))
        assert runways["MMMM"] == (RunwayEnd("S30W", 210.0),)
        assert set(runways) == {
            "AAAA",
            "BBBB",
            "CCCC",
            "DDDD",
            "GGGG",
            "HHHH",
            "IIII",
            "JJJJ",
            "KKKK",
            "LLLL",
            "MMMM",
            "DE-0001",
        }

    def test_a_strip_beside_a_runway_is_left_out(self, tmp_path):
        """No track tells them apart: the runway keeps its name (LSZG, EDST)."""
        runways = _read_runways(
            tmp_path,
            [
                "AAAA,0,08,,,84,26,,,264",
                "AAAA,0,08G,,,86,26G,,,266",
                "AAAA,0,08L,,,86,26R,,,266",
                # Beside by the designators: a strip without thresholds or
                # headings has the magnetic heading of its designator
                "BBBB,0,12,,,135,30,,,315",
                "BBBB,0,12G,,,,30G,,,",
                # A water lane named by compass point
                "CCCC,0,01,,,5,19,,,185",
                "CCCC,0,N,,,,S,,,",
                # A strip across the runway stays, and so do the strips of a
                # field without a runway
                "DDDD,0,07,,,70,25,,,250",
                "DDDD,0,11U,,,,29U,,,",
                "EEEE,0,09G,,,,27G,,,",
                "FFFF,0,NE,,,,SW,,,",
            ],
        )

        def designators(ident):
            return [end.designator for end in runways[ident]]

        assert designators("AAAA") == ["08", "26", "08L", "26R"]
        assert designators("BBBB") == ["12", "30"]
        assert designators("CCCC") == ["01", "19"]
        assert designators("DDDD") == ["07", "25", "11U", "29U"]
        assert designators("EEEE") == ["09G", "27G"]
        assert designators("FFFF") == ["NE", "SW"]

        field = FIELD._replace(runways=runways["AAAA"])
        flight = Flight().takeoff().circuit().final().stop()
        found = _detect(flight, FieldIndex([field]))
        # 26 or 26R, which the list does not place: the number they share
        assert found.touchdowns == [("EXMP", "26")]
        # A field of strips alone counts its landings on them
        field = FIELD._replace(runways=runways["EEEE"])
        found = _detect(flight, FieldIndex([field]))
        assert (found.landings, found.touchdowns) == (1, [("EXMP", "27G")])

    def test_a_wrong_heading_of_the_list_is_left_out(self, tmp_path):
        runways = _read_runways(
            tmp_path,
            [
                # The other end's (LKCE): the thresholds say which is which
                "AAAA,0,13,50.7115,14.5629,309,31,50.7074,14.5705,129",
                # Without thresholds, far off its designator (EGCJ)
                "BBBB,0,01,,,1,19,,,19",
                # ... where the number of the designator stands in for both
                # (EPKR), or a heading 90 off for one (IS41): neither end
                # takes the other's reversed
                "EEEE,0,16,,,16,34,,,34",
                "FFFF,0,09,,,,27,,,360",
                # Near the designator but not the thresholds: those are wrong
                "CCCC,0,09,50.0,8.01,92,27,50.0,8.0,272",
                # Off the thresholds by a little: the list is kept
                "DDDD,0,09,50.0,8.0,93,27,50.0,8.01,273",
            ],
        )

        (low, high) = runways["AAAA"]
        assert low.heading == pytest.approx(130.4, abs=0.1)
        assert high.heading == pytest.approx(310.4, abs=0.1)
        assert runways["BBBB"] == (RunwayEnd("01", 1.0), RunwayEnd("19", 181.0))
        assert runways["EEEE"] == (RunwayEnd("16", 160.0), RunwayEnd("34", 340.0))
        assert runways["FFFF"] == (RunwayEnd("09", 90.0), RunwayEnd("27", 270.0))
        assert runways["CCCC"] == (RunwayEnd("09", 92.0), RunwayEnd("27", 272.0))
        # Only thresholds that agree with the heading place the runway
        (low, high) = runways["DDDD"]
        assert (low.heading, high.heading) == (93.0, 273.0)
        length_m = pytest.approx(715.0, abs=1.0)
        assert low.line == (50.0, 8.0, pytest.approx(90.0), length_m)
        assert high.line == (50.0, 8.01, pytest.approx(270.0), length_m)

    def test_ends_that_name_two_strips_keep_their_headings(self, tmp_path):
        """EBHC: arrivals on 04, departures on 13."""
        runways = _read_runways(
            tmp_path,
            ["AAAA,0,04A,,,,13D,,,", "BBBB,0,04A,,,42,13D,,,", "CCCC,0,,,,,13D,,,"],
        )

        assert runways["AAAA"] == (RunwayEnd("04A", 40.0), RunwayEnd("13D", 130.0))
        assert runways["BBBB"] == (RunwayEnd("04A", 42.0), RunwayEnd("13D", 130.0))
        assert runways["CCCC"] == (RunwayEnd("13D", 130.0),)

    def test_a_missing_list_leaves_the_runways_out(self, monkeypatch, tmp_path):
        monkeypatch.setattr(lookup_module, "RUNWAYS_CACHE_FILE", tmp_path / "no.csv")
        monkeypatch.setattr(
            lookup_module, "RUNWAYS_DOWNLOAD_FAILED_MARKER", tmp_path / "failed"
        )
        (tmp_path / "failed").touch()

        assert load_runway_database() == {}

    def test_a_required_list_that_is_missing_fails(self, monkeypatch, tmp_path):
        monkeypatch.setattr(lookup_module, "RUNWAYS_CACHE_FILE", tmp_path / "no.csv")
        monkeypatch.setattr(
            lookup_module, "RUNWAYS_DOWNLOAD_FAILED_MARKER", tmp_path / "failed"
        )
        (tmp_path / "failed").touch()
        monkeypatch.setitem(os.environ, REQUIRE_DATABASE_ENV, "1")

        with pytest.raises(AirportDatabaseError, match=REQUIRE_DATABASE_ENV):
            load_runway_database()

    def test_a_list_that_cannot_be_read_leaves_the_runways_out(self, monkeypatch):
        def broken(path, rows, columns, stored=None):
            raise OSError("unreadable")

        monkeypatch.setattr(lookup_module, "_read_database", broken)

        assert load_runway_database() == {}

    def test_the_list_is_loaded_once_per_process(self):
        assert load_runway_database() is load_runway_database()


class TestFieldsOfThisProcess:
    def test_the_fields_are_built_once_for_the_databases(self):
        first = landings_module._fields_of_this_process()
        assert landings_module._fields_of_this_process() is first

    def test_the_fields_follow_the_databases_after_a_reset(self):
        """A refresh resets the databases: the fields come from the new ones."""
        before = landings_module._fields_of_this_process()
        lookup_module.databases.reset()
        lookup_module.databases.use(
            {"EXMP": AirportRecord(50.0, 8.0, "Example", "DE", 150.0)}
        )
        lookup_module.databases.runways = {"EXMP": FIELD.runways}

        after = landings_module._fields_of_this_process()

        assert after is not before
        assert len(after) == 1


class TestApproachTrack:
    @pytest.mark.parametrize(("metres", "told"), [(190, False), (210, True)])
    def test_a_heading_takes_200_metres(self, metres, told):
        """The last half minute of a hover taxi has no heading to go by."""
        fixes = [
            landings_module._Fix(50.0, 8.0 + i / 6 * metres / 71_555, 400.0, 5.0 * i)
            for i in range(7)
        ]

        track = landings_module._approach_track(fixes, [fix.t for fix in fixes], 6)

        assert (track is not None) == told
        assert track is None or track == pytest.approx(90, abs=0.1)
