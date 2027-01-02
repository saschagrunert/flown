"""Tests for the generation pipeline (flown/pipeline.py)."""

import errno
import json
import logging
import os
import re
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch

import pytest
from lxml import html as lxml_html

import flown.cache as cache_module
import flown.pipeline as pipeline_module
from flown import path_content
from flown.exceptions import (
    ExportError,
    FlownError,
    InvalidInputError,
    OutputRefusedError,
)
from flown.export_plan import (
    TRIMMED_AWAY_REASON,
    trimmed_away_files,
)
from flown.geometry import CoordinateExtent
from flown.landings import FlightLandings
from flown.listing import list_flights
from flown.parse_inputs import (
    parse_files,
    parse_kml_files,
)
from flown.pipeline import (
    BuildOptions,
    FlightDataExport,
    _export_site,
    _serve_hint,
    build_site,
    export_flight_data,
    preflight,
)
from flown.previews import encode_path_id
from flown.site_output import STABLE_MTIMES_ENV, STAGING_PREFIX, SiteOutput
from flown.types import PathMetadata, TrackPoint
from flown.workers import configure_workers
from tests.conftest import (
    InlineExecutor,
    decoded_segments,
    flights_of,
    parse_kml_coordinates,
    segments_by_id,
)
from tests.kml_samples import (
    CLAMPED_KML,
    PARKED_KML,
    PARTLY_DATED_KML,
    TRACK_KML,
    UNDATED_KML,
    write_kml,
)

DATA_DIR = Path(__file__).parent.parent / "data"

MAP_BOUNDS = re.compile(r'"bounds":\[\[([-\d.]+),([-\d.]+)\],\[([-\d.]+),([-\d.]+)\]\]')


def _map_bounds(out):
    """The [[min_lat, min_lon], [max_lat, max_lon]] of a generated map_config.js."""
    match = MAP_BOUNDS.search((out / "map_config.js").read_text())
    assert match, "map_config.js has no bounds"
    min_lat, min_lon, max_lat, max_lon = map(float, match.groups())
    return [[min_lat, min_lon], [max_lat, max_lon]]


def _tree(directory):
    """Every file below ``directory`` with its content."""
    return {
        path.relative_to(directory).as_posix(): path.read_bytes()
        for path in sorted(directory.rglob("*"))
        if path.is_file()
    }


def _stages(directory):
    return [p for p in directory.rglob("*") if p.name.startswith(STAGING_PREFIX)]


@pytest.fixture
def bundle(tmp_path_factory, monkeypatch):
    """A stand-in application bundle.

    The Python tests run without `npm run build`, and the pipeline refuses to
    generate a site without the bundle.
    """
    static = tmp_path_factory.mktemp("static")
    bundle = static / "mapApp.bundle.js"
    bundle.write_text("/* test bundle */", encoding="utf-8")
    features = static / "features.bundle.js"
    features.write_text("/* test features */", encoding="utf-8")
    wrapped = static / "wrapped.bundle.js"
    wrapped.write_text("/* test wrapped */", encoding="utf-8")
    search = static / "search.bundle.js"
    search.write_text("/* test search */", encoding="utf-8")
    phone = static / "phone.bundle.js"
    phone.write_text("/* test phone */", encoding="utf-8")
    extras = static / "extras.bundle.js"
    extras.write_text("/* test extras */", encoding="utf-8")
    monkeypatch.setattr("flown.site_assets.BUNDLE_FILE", bundle)
    monkeypatch.setattr("flown.site_assets.FEATURES_BUNDLE_FILE", features)
    monkeypatch.setattr("flown.site_assets.WRAPPED_BUNDLE_FILE", wrapped)
    monkeypatch.setattr("flown.site_assets.SEARCH_BUNDLE_FILE", search)
    monkeypatch.setattr("flown.site_assets.PHONE_BUNDLE_FILE", phone)
    monkeypatch.setattr("flown.site_assets.EXTRAS_BUNDLE_FILE", extras)
    monkeypatch.setattr(
        "flown.site_assets.BUNDLE_FILES",
        (bundle, features, wrapped, search, phone, extras),
    )
    return bundle


class TestCoordinateExtent:
    def test_of_empty_list_is_none(self):
        assert CoordinateExtent.of([]) is None

    def test_of_points(self):
        extent = CoordinateExtent.of([TrackPoint(50.0, 8.0), TrackPoint(52.0, 7.0)])
        assert extent == CoordinateExtent(50.0, 52.0, 7.0, 8.0)

    def test_across_the_antimeridian_takes_the_short_way(self):
        """Fiji: from -179 to 179 the map opened on the whole world."""
        extent = CoordinateExtent.of(
            [TrackPoint(-17.0, 178.5), TrackPoint(-16.0, -179.0), TrackPoint(-18, 179)]
        )
        assert extent == CoordinateExtent(-18.0, -16.0, 178.5, 181.0)
        assert extent.bounds(5) == [[-18.0, 178.5], [-16.0, 181.0]]

    def test_around_the_world_the_shorter_way(self):
        points = [TrackPoint(0, -118), TrackPoint(0, 13), TrackPoint(0, 151)]
        extent = CoordinateExtent.of(points)
        assert extent == CoordinateExtent(0, 0, 13, 242)


@pytest.mark.usefixtures("bundle")
class TestExportSite:
    def test_the_landings_stay_with_their_paths(self, tmp_path, parse_data):
        """A path without a year first: the landings of the next one are its own."""
        undated = [TrackPoint(52.0, 10.0, 1.0), TrackPoint(52.1, 10.1, 2.0)]
        dated = [TrackPoint(50.0, 8.0, 100.0), TrackPoint(51.0, 9.0, 200.0)]
        metadata: list[PathMetadata] = [
            {"year": None, "start_point": [52.0, 10.0, 1.0], "airport_name": ""},
            {"year": 2025, "start_point": [50.0, 8.0, 100.0], "airport_name": ""},
        ]
        landings = [
            FlightLandings(landings=9, touchdowns=[("XXXX", None)]),
            FlightLandings(landings=1, touchdowns=[("EDDK", "14L")]),
        ]
        out = tmp_path / "out"

        _export_site(
            flights_of([undated, dated], metadata, landings),
            out / "index.html",
            out / "data",
            BuildOptions(),
        )

        info = parse_data(out / "data" / "2025" / "data.json")["path_info"]
        assert [(p["landings"], p["touchdowns"]) for p in info] == [
            (1, [["EDDK", "14L"]])
        ]

    def test_exports_and_excludes_yearless_paths(self, tmp_path, parse_data):
        coords = [
            TrackPoint(50.0, 8.5, 100.0),
            TrackPoint(50.9, 7.1, 200.0),
            TrackPoint(52.0, 10.0, 1.0),
        ]
        paths = [coords[:2], [coords[2], TrackPoint(52.1, 10.1, 2.0)]]
        metadata: list[PathMetadata] = [
            {
                "year": 2025,
                "start_point": [50.0, 8.5, 100.0],
                "airport_name": "EDDF Frankfurt Main - EDDK Cologne Bonn",
                "aircraft_registration": "D-EAGJ",
                "aircraft_type": "DA20",
                "filename": "1_DEAGJ_DA20.kml",
            },
            {
                "year": None,
                "start_point": [52.0, 10.0, 1.0],
                "airport_name": "EDDH - EDDW",
            },
        ]
        out = tmp_path / "out"

        result = _export_site(
            flights_of(paths, metadata),
            out / "index.html",
            out / "data",
            BuildOptions(),
            {"D-EAGJ": "Katana"},
        )

        # The map is fitted to the exported path only
        assert _map_bounds(out) == [[50.0, 7.1], [50.9, 8.5]]
        assert result.years == [2025]
        site_metadata = parse_data(out / "data" / "metadata.json")
        assert site_metadata["aircraft_models"] == {"D-EAGJ": "Katana"}
        year = parse_data(out / "data" / "2025" / "data.json")
        assert len(year["path_info"]) == 1
        airports = parse_data(out / "data" / "airports.json")["airports"]
        assert [airport["name"] for airport in airports] == [
            "EDDF Frankfurt Main",
            "EDDK Cologne Bonn",
        ]
        assert sorted(p.name for p in (out / "data").iterdir()) == [
            "2025",
            "airports.json",
            "metadata.json",
        ]
        assert (out / "index.html").exists()
        assert _stages(out) == []

    def test_endpoint_markers_belong_to_individual_paths(self, tmp_path, parse_data):
        # The first flight names the same route as the second, but only
        # records the cruise. The third uses plain names for the same fields.
        cruise = [TrackPoint(50.0, 8.0 + i * 0.01, 3000.0) for i in range(100)]
        route = [TrackPoint(50.0379, 8.5622, 100.0), TrackPoint(50.8659, 7.1427, 100.0)]
        alias = [point._replace(alt=101.0) for point in route]
        paths = [cruise, route, alias]
        metadata: list[PathMetadata] = [
            {
                "year": 2025,
                "start_point": [path[0].lat, path[0].lon, path[0].alt or 0],
                "airport_name": name,
            }
            for path, name in zip(
                paths,
                ["EDDF - EDDK", "EDDF - EDDK", "Home strip - Away field"],
                strict=True,
            )
        ]
        out = tmp_path / "out"
        _export_site(
            flights_of(paths, metadata),
            out / "index.html",
            out / "data",
            BuildOptions(),
        )
        info = parse_data(out / "data" / "2025" / "data.json")["path_info"]
        assert "start_airport" not in info[0]
        assert "end_airport" not in info[0]
        for flight in info[1:]:
            assert flight["start_airport"] == "EDDF"
            assert flight["end_airport"] == "EDDK"
        assert all("airport_markers" not in meta for meta in metadata)

    def test_airports_leave_out_excluded_paths(self, tmp_path, parse_data):
        """A path without an export must not publish its location either."""
        paths = [
            [TrackPoint(50.0, 8.5, 100.0), TrackPoint(50.9, 7.1, 200.0)],
            # A single point (a waypoint placemark with an altitude)
            [TrackPoint(49.5678, 10.1234, 320.0)],
            # A recording that never moved
            [TrackPoint(47.654321, 7.123456, 400.0)] * 3,
        ]
        metadata: list[PathMetadata] = [
            {
                "year": 2025,
                "start_point": [50.0, 8.5, 100.0],
                "airport_name": "EDDF Frankfurt Main - EDDK Cologne Bonn",
            },
            {
                "year": 2025,
                "start_point": [49.5678, 10.1234, 320.0],
                "airport_name": "Home Strip",
            },
            {
                "year": 2025,
                "start_point": [47.654321, 7.123456, 400.0],
                "airport_name": "Secret Strip",
            },
        ]
        out = tmp_path / "out"

        _export_site(
            flights_of(paths, metadata),
            out / "index.html",
            out / "data",
            BuildOptions(),
        )

        airports = parse_data(out / "data" / "airports.json")["airports"]
        assert [airport["name"] for airport in airports] == [
            "EDDF Frankfurt Main",
            "EDDK Cologne Bonn",
        ]

    def test_names_the_airports_without_a_code(self, tmp_path, parse_data, caplog):
        """A route between two people publishes their names as airports."""
        path = [TrackPoint(50.0, 8.0, 100.0), TrackPoint(51.0, 9.0, 200.0)]
        metadata: list[PathMetadata] = [
            {
                "year": 2025,
                "start_point": [50.0, 8.0, 100.0],
                "airport_name": "EDDF Frankfurt Main - EDDK Cologne Bonn",
            },
            {
                "year": 2025,
                "start_point": [52.0, 10.0, 100.0],
                "airport_name": "Anna Mueller - Bob Smith",
            },
        ]
        moved = [TrackPoint(52.0, 10.0, 100.0), TrackPoint(52.5, 10.5, 200.0)]
        out = tmp_path / "out"

        _export_site(
            flights_of([path, moved], metadata),
            out / "index.html",
            out / "data",
            BuildOptions(),
        )

        airports = parse_data(out / "data" / "airports.json")["airports"]
        assert {"Anna Mueller", "Bob Smith"} <= {
            airport["name"] for airport in airports
        }
        warnings = [r.getMessage() for r in caplog.records if r.levelname == "WARNING"]
        assert any(
            "2 airport name(s) not from the airport database" in message
            and "'Anna Mueller', 'Bob Smith'" in message
            and "EDDF" not in message
            for message in warnings
        ), warnings

    def test_names_the_airports_that_may_hold_a_date(self, tmp_path, caplog):
        """A date in a language the patterns do not know stays in the name."""
        path = [TrackPoint(50.0, 8.0, 100.0), TrackPoint(51.0, 9.0, 200.0)]
        metadata: list[PathMetadata] = [
            {
                "year": 2025,
                "start_point": [50.0, 8.0, 100.0],
                "airport_name": "Polje 16 kolovoza 2025 - EDDK Cologne Bonn",
            },
        ]
        out = tmp_path / "out"

        _export_site(
            flights_of([path], metadata),
            out / "index.html",
            out / "data",
            BuildOptions(),
        )

        warnings = [r.getMessage() for r in caplog.records if r.levelname == "WARNING"]
        assert any(
            "1 airport name(s) that may hold a date" in message
            and "'Polje 16 kolovoza 2025'" in message
            and "EDDK" not in message
            for message in warnings
        ), warnings

    def test_trimmed_ends_are_not_published(self, tmp_path, parse_data):
        """--trim-ends: the parking spot widens nothing and is in no file."""
        start = 1748736000.0
        # East at 97 kt for an hour, a fix every 10 s; about 500 m a fix
        path = [
            TrackPoint(50.0, 8.0 + 0.007 * i, 500.0, start + i * 10) for i in range(361)
        ]
        metadata: list[PathMetadata] = [
            {
                "year": 2025,
                "start_point": [50.0, 8.0, 500.0],
                "airport_name": "EDDF Frankfurt Main - EDDK Cologne Bonn",
                "aircraft_registration": "D-EAGJ",
                "filename": "1_DEAGJ_DA20.kml",
            }
        ]
        out = tmp_path / "out"

        _export_site(
            flights_of([path], metadata),
            out / "index.html",
            out / "data",
            BuildOptions(trim_ends=600),
        )

        # The first and the last fix within 600 m of either end are gone
        assert _map_bounds(out) == [[50.0, 8.014], [50.0, 10.506]]

    def test_a_trimmed_flight_is_drawn_smoothed_as_the_whole(
        self, tmp_path, parse_data
    ):
        """Flight 91 trimmed by a kilometre ends within its approach glitch,
        which the year file draws as the whole flight smooths it (see
        TestTrimPaths), not 600 ft below the sea."""
        _, groups, metadata = parse_kml_coordinates(str(DATA_DIR / "91_DELGD_C182.kml"))
        out = tmp_path / "out"

        _export_site(
            flights_of(groups, metadata),
            out / "index.html",
            out / "data",
            BuildOptions(trim_ends=1000),
        )

        (data_file,) = (out / "data").glob("*/data.json")
        (entry,) = segments_by_id(parse_data(data_file)).values()
        assert min(row[2] for row in decoded_segments(entry)[1]) > 300

    def test_a_flight_the_trim_takes_out_fails_the_run(self, tmp_path, capsys):
        """A recording of taxiing alone would leave the site without it."""
        start = 1748736000.0
        # 15 m a fix, 300 m in all: shorter than the two trimmed ends
        taxi = [
            TrackPoint(50.0, 8.0 + 0.0002 * i, 100.0, start + i * 10) for i in range(21)
        ]
        flight = [
            TrackPoint(50.0, 8.0 + 0.007 * i, 500.0, start + i * 10) for i in range(361)
        ]
        metadata: list[PathMetadata] = [
            {
                "year": 2025,
                "start_point": [50.0, 8.0, 100.0],
                "airport_name": "",
                "source": source,
                "filename": Path(source).name,
            }
            for source in ("in/1_DEAGJ_DA20.kml", "in/2_DEAGJ_DA20.kml")
        ]
        out = tmp_path / "out"

        with pytest.raises(InvalidInputError, match=r"1 file\(s\) hold no flight once"):
            _export_site(
                flights_of([taxi, flight], metadata),
                out / "index.html",
                out / "data",
                BuildOptions(trim_ends=600),
            )
        assert f"in/1_DEAGJ_DA20.kml: {TRIMMED_AWAY_REASON}" in capsys.readouterr().err

        def gone(paths, trimmed, metadata):
            return trimmed_away_files(
                flights_of(paths, metadata), flights_of(trimmed, metadata)
            )

        # Without the trim it is a flight
        assert gone([taxi, flight], [taxi, flight], metadata) == []
        # Another path of the file that is left keeps it
        both = [metadata[0], metadata[0]]
        trimmed = [taxi[:1], flight]
        assert gone([taxi, flight], trimmed, both) == []
        # ... also when it comes first
        assert gone([flight, taxi], trimmed[::-1], both) == []
        assert gone([taxi, flight], trimmed, metadata) == ["in/1_DEAGJ_DA20.kml"]
        # A path without a year is left out anyway
        undated: PathMetadata = {**metadata[0], "year": None}
        assert gone([taxi], [taxi[:1]], [undated]) == []

    def test_trimmed_ends_place_no_airport_at_the_parking_spot(
        self, tmp_path, parse_data
    ):
        """A field the database does not know is marked where the path starts:
        where it starts once trimmed, not where it was parked."""
        start = 1748736000.0
        # On the ground for the first and the last few fixes
        path = [
            TrackPoint(
                50.0,
                8.0 + 0.007 * i,
                100.0 if i < 5 or i > 355 else 800.0,
                start + i * 10,
            )
            for i in range(361)
        ]
        metadata: list[PathMetadata] = [
            {
                "year": 2025,
                "start_point": [50.0, 8.0, 100.0],
                "airport_name": "Wiese Nord - Wiese Sued",
                "aircraft_registration": "D-EAGJ",
                "filename": "1_DEAGJ_DA20.kml",
            }
        ]
        out = tmp_path / "out"

        _export_site(
            flights_of([path], metadata),
            out / "index.html",
            out / "data",
            BuildOptions(trim_ends=600),
        )

        airports = parse_data(out / "data" / "airports.json")["airports"]
        assert airports, "the route places its fields"
        assert all(airport["lon"] >= 8.014 for airport in airports), airports
        # The parse's metadata is left as it was: the parse cache keeps it
        assert metadata[0]["start_point"] == [50.0, 8.0, 100.0]

    def test_a_dropped_recording_adds_no_airport_and_no_extent(
        self, tmp_path, parse_data
    ):
        """A phone that recorded the flight of the panel GPS, and started
        before it somewhere else, is dropped: its start must not widen the
        map or publish an airport either."""
        start = 1748736000.0  # 2025-06-01T00:00:00Z
        # East at 97 kt for an hour, a fix every 10 s, to EDDF
        panel = [
            TrackPoint(
                50.0, 6.04 + 0.007 * i, 100.0 if i == 0 else 500.0, start + i * 10
            )
            for i in range(361)
        ]
        # Started 20 minutes before, 13 km away, on the drive to the
        # airfield, then the same flight
        phone = [
            TrackPoint(49.9, 5.94, 100.0, start - 1200),
            TrackPoint(49.95, 5.99, 100.0, start - 600),
            *panel,
        ]
        metadata: list[PathMetadata] = [
            {
                "year": 2025,
                "start_point": [50.0, 6.04, 100.0],
                "airport_name": "Home strip - EDDF Frankfurt Main",
                "aircraft_registration": "D-EAGJ",
                "filename": "panel.kml",
            },
            {
                "year": 2025,
                "start_point": [49.9, 5.94, 100.0],
                "airport_name": "Other strip - EDDF Frankfurt Main",
                "filename": "phone.kml",
            },
        ]
        out = tmp_path / "out"

        _export_site(
            flights_of([panel, phone], metadata),
            out / "index.html",
            out / "data",
            BuildOptions(),
        )

        year = parse_data(out / "data" / "2025" / "data.json")
        assert len(year["path_info"]) == 1
        assert _map_bounds(out) == [[50.0, 6.04], [50.0, 8.56]]
        airports = parse_data(out / "data" / "airports.json")["airports"]
        assert [airport["name"] for airport in airports] == [
            "Home strip",
            "EDDF Frankfurt Main",
        ]

    def test_a_skipped_copy_adds_no_airport(self, tmp_path, parse_data):
        """The same flight under another file name and route name."""
        path = [
            TrackPoint(50.0, 8.5, 100.0),
            TrackPoint(50.5, 7.8, 500.0),
            TrackPoint(50.9, 7.1, 100.0),
        ]
        metadata: list[PathMetadata] = [
            {
                "year": 2025,
                "start_point": [50.0, 8.5, 100.0],
                "airport_name": "EDDF Frankfurt Main - EDDK Cologne Bonn",
                "filename": "a.kml",
            },
            {
                "year": 2025,
                "start_point": [50.0, 8.5, 100.0],
                "airport_name": "EDFE Egelsbach - EDDK Cologne Bonn",
                "filename": "copy of a.kml",
            },
        ]
        out = tmp_path / "out"

        _export_site(
            flights_of([path, list(path)], metadata),
            out / "index.html",
            out / "data",
            BuildOptions(),
        )

        airports = parse_data(out / "data" / "airports.json")["airports"]
        assert [airport["name"] for airport in airports] == [
            "EDDF Frankfurt Main",
            "EDDK Cologne Bonn",
        ]

    def test_every_path_is_checked_for_export_once(self, tmp_path):

        paths = [
            [TrackPoint(50.0, 8.0, 100.0), TrackPoint(51.0, 9.0, 200.0)],
            [TrackPoint(49.5678, 10.1234, 320.0)],
        ]
        metadata: list[PathMetadata] = [
            {"year": 2025, "start_point": [50.0, 8.0, 100.0], "airport_name": ""},
            {"year": 2025, "start_point": [49.5, 10.1, 320.0], "airport_name": ""},
        ]
        checked = []
        real_check = path_content.is_exportable_path

        def check(path):
            checked.append(len(path))
            return real_check(path)

        out = tmp_path / "out"
        with patch("flown.export_plan.is_exportable_path", check):
            _export_site(
                flights_of(paths, metadata),
                out / "index.html",
                out / "data",
                BuildOptions(),
            )
        assert checked == [2, 1]

    def test_nothing_exportable_raises_before_writing(self, tmp_path):
        paths = [[TrackPoint(50.0, 8.0, 100.0), TrackPoint(51.0, 9.0, 200.0)]]
        metadata: list[PathMetadata] = [
            {"year": None, "start_point": [50.0, 8.0, 100.0], "airport_name": ""}
        ]
        out = tmp_path / "out"

        with pytest.raises(FlownError, match="No flight paths"):
            _export_site(
                flights_of(paths, metadata),
                out / "index.html",
                out / "data",
                BuildOptions(),
            )

        assert not out.exists()


class TestExportFlightData:
    """The data files alone, for the build in the browser (flown.browser)."""

    def test_writes_the_data_files_and_nothing_of_the_page(self, tmp_path):
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")
        data = tmp_path / "site"

        result = export_flight_data([kml_file], data)

        assert result == FlightDataExport(
            years=[2025],
            extent=CoordinateExtent(51.13, 51.55, 12.05, 13.76),
            airports=2,
            flights=1,
        )
        assert json.loads((data / "metadata.json").read_text())["available_years"] == [
            2025
        ]
        assert (data / "airports.json").is_file()
        assert (data / "2025" / "data.json").is_file()
        assert not (data / "index.html").exists()
        assert not (data / "map_config.js").exists()
        assert not (tmp_path / "site.html").exists()

    def test_takes_the_aircraft_file_it_is_given(self, tmp_path):
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")
        aircraft = tmp_path / "input" / "aircraft.json"
        aircraft.write_text(json.dumps({"DEAGJ": "Diamond DA20"}))

        export_flight_data([kml_file], tmp_path / "site", aircraft_files=[aircraft])

        metadata = json.loads((tmp_path / "site" / "metadata.json").read_text())
        assert metadata["aircraft_models"] == {"D-EAGJ": "Diamond DA20"}

    def test_an_invalid_file_fails_as_the_site_build_does(self, tmp_path, capsys):
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")
        bad = tmp_path / "input" / "2_DEAGJ_DA20.kml"
        bad.write_text("not xml")

        with pytest.raises(InvalidInputError, match="1 of 2"):
            export_flight_data([kml_file, str(bad)], tmp_path / "site")

        assert not (tmp_path / "site").exists()

    def test_nothing_to_export_is_refused(self, tmp_path):
        kml_file = write_kml(tmp_path / "input" / "1.kml", template=UNDATED_KML)

        with pytest.raises(InvalidInputError, match="hold no flight to export"):
            export_flight_data([kml_file], tmp_path / "site")


class TestBuildLog:
    """What a build says: its steps by default, every file with --debug."""

    @staticmethod
    def _build(tmp_path, count):
        files = [
            write_kml(tmp_path / "input" / f"{i}_DEAGJ_DA20.kml", 2020 + i)
            for i in range(1, count + 1)
        ]
        out = tmp_path / f"out{count}"
        build_site(files, str(out / "index.html"), str(out / "data"))

    @pytest.mark.usefixtures("bundle")
    def test_the_files_do_not_add_lines(self, tmp_path, caplog):
        """Three for every input, and one for every file of the site, hid the
        warnings of a build."""
        counts = []
        for files in (1, 5):
            caplog.clear()
            self._build(tmp_path, files)
            lines = [r.getMessage() for r in caplog.records if r.levelname == "INFO"]
            assert not any("_DEAGJ_DA20.kml" in line for line in lines)
            assert any(f"points from {files} file(s)" in line for line in lines)
            assert sum("assets" in line for line in lines) == 1
            counts.append(len(lines))

        assert counts[0] == counts[1]

    @pytest.mark.usefixtures("bundle")
    def test_debug_names_every_file(self, tmp_path, caplog):
        with caplog.at_level(logging.DEBUG, logger="flown"):
            self._build(tmp_path, 2)

        for name in ("1_DEAGJ_DA20.kml", "2_DEAGJ_DA20.kml"):
            assert f"points from {name}" in caplog.text
        assert "styles.css: " in caplog.text
        assert "index.html: " in caplog.text

    def test_a_long_parse_says_how_far_it_is(self, tmp_path, caplog, monkeypatch):
        files = [
            write_kml(tmp_path / f"{i}_DEAGJ_DA20.kml", 2020 + i) for i in range(1, 4)
        ]
        monkeypatch.setattr("flown.parse_inputs.PROGRESS_SECONDS", 0)
        with caplog.at_level(logging.INFO, logger="flown"):
            parse_kml_files(files)

        assert [
            r.getMessage()
            for r in caplog.records
            if r.getMessage().startswith("  Read")
        ][:3] == [f"  Read {i} of 3 files" for i in (1, 2, 3)]


class TestCreateProgressiveHeatmap:
    def test_refuses_overlapping_output_dir(self, tmp_path, capsys):
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml")
        with pytest.raises(OutputRefusedError) as failure:
            build_site([kml_file], str(tmp_path.parent / "index.html"), str(tmp_path))
        assert "Refusing" in str(failure.value)
        assert not (tmp_path / "airports.json").exists()

    def test_a_symlink_in_the_site_is_a_refusal(self, tmp_path):
        """Not a failed build: the CLI exits with 2 for it, as documented."""
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")
        out = tmp_path / "out"
        victim = tmp_path / "victim.json"
        victim.write_text("precious")
        (out / "data").mkdir(parents=True)
        (out / "data" / "airports.json").symlink_to(victim)

        with pytest.raises(OutputRefusedError, match="symlink"):
            build_site([kml_file], str(out / "index.html"), str(out / "data"))

        assert victim.read_text() == "precious"

    def test_refuses_when_aircraft_json_dir_overlaps(self, tmp_path):
        input_dir = tmp_path / "input"
        input_dir.mkdir()
        kml_file = write_kml(input_dir / "1_DEAGJ_DA20.kml")
        aircraft = tmp_path / "out" / "data" / "aircraft.json"
        aircraft.parent.mkdir(parents=True)
        aircraft.write_text("{}")
        out = tmp_path / "out"
        with pytest.raises(FlownError):
            build_site(
                [kml_file], str(out / "index.html"), str(out / "data"), [aircraft]
            )

    @pytest.mark.usefixtures("bundle")
    def test_a_busy_output_fails_before_any_work(self, tmp_path):
        """It was found only once every flight was parsed and compared."""
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")
        out = tmp_path / "out"
        with (
            SiteOutput(out, out / "data"),
            patch("flown.pipeline.parse_kml_files") as parse,
            pytest.raises(FlownError, match="Another run is writing to"),
        ):
            build_site([kml_file], str(out / "index.html"), str(out / "data"))
        parse.assert_not_called()

        # Asked, not held: the next run takes it
        preflight(out / "index.html", out / "data", [kml_file])
        with SiteOutput(out, out / "data"):
            pass

    def test_missing_bundle_fails_before_any_work(self, tmp_path, capsys, monkeypatch):
        missing = tmp_path / "static" / "missing.js"
        monkeypatch.setattr("flown.site_assets.BUNDLE_FILE", missing)
        monkeypatch.setattr("flown.site_assets.BUNDLE_FILES", (missing,))
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")
        out = tmp_path / "out"

        with pytest.raises(FlownError) as failure:
            build_site([kml_file], str(out / "index.html"), str(out / "data"))

        # Said once, by the exception the command line prints
        assert "Built frontend file not found" not in capsys.readouterr().err
        assert "Built frontend file not found" in str(failure.value)
        assert "npm run build" in str(failure.value)
        assert "pip install" not in str(failure.value)
        assert not out.exists()

    @pytest.mark.usefixtures("bundle")
    def test_bundles_without_their_stylesheets_are_no_build(self, tmp_path):
        """As an `npm run build` from before it minified them left the checkout:
        the message called the stylesheet a JavaScript bundle."""
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")
        out = tmp_path / "out"

        with (
            patch("flown.site_assets.CSS_DIR_NAME", "css-not-built"),
            pytest.raises(
                FlownError, match=r"^Built frontend file not found: css-not-built/"
            ),
        ):
            build_site([kml_file], str(out / "index.html"), str(out / "data"))
        assert not out.exists()

    def test_an_installed_package_without_bundles_is_installed_again(
        self, tmp_path, monkeypatch
    ):
        """The build in the checkout does not reach it, and the message named
        every file of it by its whole path."""
        static = tmp_path / "site-packages" / "flown" / "static"
        monkeypatch.setattr("flown.site_assets.STATIC_DIR", static)
        monkeypatch.setattr(
            "flown.site_assets.BUNDLE_FILES", (static / "a.js", static / "b.js")
        )
        monkeypatch.setattr("flown.pipeline.FRONTEND_DIR", static.parent / "frontend")
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")
        out = tmp_path / "out"

        with pytest.raises(FlownError) as failure:
            build_site([kml_file], str(out / "index.html"), str(out / "data"))

        message = str(failure.value)
        assert "then 'pip install .' again" in message
        assert message.count(str(static)) == 1
        assert "a.js and " in message

    @pytest.mark.usefixtures("bundle")
    @pytest.mark.parametrize(
        ("years", "started"), [((2025,), False), ((2025, 2026), True)]
    )
    def test_the_worker_server_starts_before_an_export_in_a_pool(
        self, tmp_path, years, started
    ):
        """Its process imports the package while this one plans the export;
        a year file written here needs none."""
        files = [
            write_kml(tmp_path / "input" / f"{index}_DEAGJ_DA20.kml", year)
            for index, year in enumerate(years, 1)
        ]
        out = tmp_path / "out"
        configure_workers(None, processes=False)

        with patch("flown.pipeline.start_worker_server") as start:
            assert build_site(files, str(out / "index.html"), str(out / "data"))

        assert start.called is started

    @pytest.mark.usefixtures("bundle")
    def test_the_build_time_is_read_once(self, tmp_path, monkeypatch, caplog):
        """map_config.js and the file times share a day, and a bad
        SOURCE_DATE_EPOCH is reported once."""
        monkeypatch.delenv(STABLE_MTIMES_ENV, raising=False)
        monkeypatch.setenv("SOURCE_DATE_EPOCH", "yesterday")
        out = tmp_path / "out"
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")
        assert build_site([kml_file], str(out / "index.html"), str(out / "data"))
        warnings = [
            record.getMessage()
            for record in caplog.records
            if "SOURCE_DATE_EPOCH" in record.getMessage()
        ]
        assert len(warnings) == 1
        built_on = json.loads(
            (out / "map_config.js").read_text().removeprefix("window.MAP_CONFIG=")[:-1]
        )["builtOn"]
        midnight = datetime.fromtimestamp((out / "index.html").stat().st_mtime, UTC)
        assert midnight.strftime("%Y-%m-%d") == built_on

    @pytest.mark.usefixtures("bundle")
    def test_no_valid_files(self, tmp_path):
        with pytest.raises(FlownError):
            build_site(
                [str(tmp_path / "missing.kml")],
                str(tmp_path / "o" / "index.html"),
                str(tmp_path / "o" / "data"),
            )

    @pytest.mark.usefixtures("bundle")
    def test_output_dir_equal_to_input_dir_is_refused(self, tmp_path, capsys):
        """The site files would land next to the KML files, and stale
        tool-owned files (a foreign manifest.json) would be removed."""
        input_dir = tmp_path / "input"
        kml_file = write_kml(input_dir / "1_DEAGJ_DA20.kml")
        (input_dir / "manifest.json").write_text("{}")

        with pytest.raises(FlownError) as failure:
            build_site(
                [kml_file], str(input_dir / "index.html"), str(input_dir / "data")
            )

        assert "Refusing to use output directory" in str(failure.value)
        assert (input_dir / "manifest.json").read_text() == "{}"
        assert not (input_dir / "index.html").exists()

    @pytest.mark.usefixtures("bundle")
    def test_data_dir_outside_the_output_dir_is_refused(self, tmp_path, capsys):
        """The page loads the data directory by its name, next to itself."""
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")

        with pytest.raises(FlownError) as failure:
            build_site(
                [kml_file],
                str(tmp_path / "a" / "index.html"),
                str(tmp_path / "b" / "data"),
            )

        assert "must be directly inside the output directory" in str(failure.value)
        assert not (tmp_path / "a").exists()
        assert not (tmp_path / "b").exists()

    @pytest.mark.usefixtures("bundle")
    def test_one_invalid_input_fails_the_run(self, tmp_path, capsys):
        input_dir = tmp_path / "input"
        input_dir.mkdir()
        good = write_kml(input_dir / "1_DEAGJ_DA20.kml")
        empty = input_dir / "2_DEAGJ_DA20.kml"
        empty.write_text("")

        with pytest.raises(FlownError) as failure:
            build_site(
                [good, str(empty)],
                str(tmp_path / "o" / "index.html"),
                str(tmp_path / "o" / "data"),
            )

        assert "1 of 2 input file(s) are not valid" in str(failure.value)
        assert isinstance(failure.value, InvalidInputError)
        assert not (tmp_path / "o").exists()

    @pytest.mark.usefixtures("bundle")
    def test_no_coordinates(self, tmp_path):
        """The line usage.md documents, naming the file, as for one of many."""
        input_dir = tmp_path / "input"
        input_dir.mkdir()
        (input_dir / "empty.kml").write_text("<kml><Document/></kml>")
        out = tmp_path / "out"
        with pytest.raises(FlownError) as failure:
            build_site(
                [str(input_dir / "empty.kml")],
                str(out / "index.html"),
                str(out / "data"),
            )
        assert str(failure.value) == (
            "1 of 1 file(s) hold no flight to export (empty.kml, see above); fix or "
            "remove them"
        )

    @pytest.mark.usefixtures("bundle")
    def test_no_input_at_all(self, tmp_path, monkeypatch):
        """A caller of the library with no files: refused before any parse."""
        monkeypatch.setattr(
            pipeline_module,
            "parse_kml_files",
            lambda *args, **kwargs: pytest.fail("parsed nothing"),
        )
        with pytest.raises(InvalidInputError, match="No valid KML files"):
            build_site(
                [], str(tmp_path / "o" / "index.html"), str(tmp_path / "o" / "data")
            )

    @pytest.mark.usefixtures("bundle")
    def test_every_file_invalid(self, tmp_path):
        """Not "No valid KML files to process!", which usage.md never named."""
        files = []
        for index in range(5):
            empty = tmp_path / f"{index}.kml"
            empty.write_text("")
            files.append(str(empty))
        with pytest.raises(InvalidInputError) as failure:
            build_site(
                files, str(tmp_path / "o" / "index.html"), str(tmp_path / "o" / "data")
            )
        assert str(failure.value) == (
            "5 of 5 input file(s) are not valid KML files (0.kml, 1.kml, 2.kml "
            "and 2 more, see above); fix or remove them"
        )

    @pytest.mark.usefixtures("bundle")
    def test_no_path_with_a_year_is_an_error(self, tmp_path, capsys):
        kml_file = write_kml(tmp_path / "input" / "track.kml", template=UNDATED_KML)
        out = tmp_path / "out"

        with pytest.raises(FlownError) as failure:
            build_site([kml_file], str(out / "index.html"), str(out / "data"))

        err = capsys.readouterr().err
        assert f"{kml_file}: no track with a determinable year" in err
        assert "1 of 1 file(s) hold no flight to export" in str(failure.value)
        assert isinstance(failure.value, InvalidInputError)
        assert not (out / "index.html").exists()

    @pytest.mark.usefixtures("bundle")
    @pytest.mark.parametrize(
        ("template", "reason"),
        [
            (UNDATED_KML, "no track with a determinable year"),
            (CLAMPED_KML, "no track of two or more points with altitudes above"),
            (PARKED_KML, "every track with a year stays on one spot"),
        ],
    )
    def test_a_file_without_a_flight_fails_the_run(
        self, tmp_path, capsys, template, reason
    ):
        """Its points count, but the site would be published without it."""
        good = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")
        bad = write_kml(tmp_path / "input" / "2_DEAGJ_DA20.kml", template=template)
        out = tmp_path / "out"

        with pytest.raises(FlownError) as failure:
            build_site([good, bad], str(out / "index.html"), str(out / "data"))

        err = capsys.readouterr().err
        assert f"{bad}: {reason}" in err
        assert good not in err
        assert "1 of 2 file(s) hold no flight to export" in str(failure.value)
        assert not out.exists()

    @pytest.mark.usefixtures("bundle")
    def test_a_copy_of_a_flight_does_not_fail_the_run(self, tmp_path):
        """The export skips it with a warning, and the flight is on the site."""
        files = [
            write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml"),
            write_kml(tmp_path / "input" / "2_DEAGJ_DA20.kml"),
        ]
        out = tmp_path / "out"

        assert build_site(files, str(out / "index.html"), str(out / "data"))

    @pytest.mark.usefixtures("bundle")
    def test_map_bounds_leave_out_excluded_paths(self, tmp_path):
        files = [
            write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml"),
            write_kml(tmp_path / "input" / "2.kml", template=PARTLY_DATED_KML),
        ]
        out = tmp_path / "out"

        assert build_site(files, str(out / "index.html"), str(out / "data"))

        assert _map_bounds(out) == [[51.13, 12.05], [51.55, 13.76]]

    @pytest.mark.usefixtures("bundle")
    def test_export_failure_raises(self, tmp_path, capsys):
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")
        out = tmp_path / "out"
        with (
            patch(
                "flown.pipeline.export_all_data",
                side_effect=RuntimeError("Failed to process year 2025"),
            ),
            pytest.raises(FlownError) as failure,
        ):
            build_site([kml_file], str(out / "index.html"), str(out / "data"))
        assert str(failure.value) == "Export failed: Failed to process year 2025"
        assert isinstance(failure.value, ExportError)
        assert not (out / "index.html").exists()

    @pytest.mark.usefixtures("bundle")
    def test_a_bug_in_the_export_keeps_its_traceback_for_debug(self, tmp_path, caplog):
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")
        out = tmp_path / "out"
        with (
            caplog.at_level(logging.DEBUG, logger="flown"),
            patch(
                "flown.export_plan.deduplicate_airports",
                side_effect=ValueError("invalid literal for int()"),
            ),
            pytest.raises(ExportError, match="invalid literal"),
        ):
            build_site([kml_file], str(out / "index.html"), str(out / "data"))
        failed = [r for r in caplog.records if r.getMessage() == "Export failed"]
        assert len(failed) == 1
        assert failed[0].levelno == logging.DEBUG
        assert isinstance(failed[0].exc_info[1], ValueError)

    @pytest.mark.usefixtures("bundle")
    def test_full_disk_leaves_the_previous_site(self, tmp_path, capsys):
        out = tmp_path / "out"
        first = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml", 2025)
        assert build_site([first], str(out / "index.html"), str(out / "data"))
        previous = _tree(out)

        second = write_kml(tmp_path / "input" / "2_DEAGJ_DA20.kml", 2026)
        real_atomic_write = cache_module.atomic_write

        def atomic_write(path, write):
            if path.name == "data.json":
                raise OSError(errno.ENOSPC, "No space left on device")
            return real_atomic_write(path, write)

        with (
            patch("flown.data_exporter.atomic_write", atomic_write),
            pytest.raises(ExportError) as failure,
        ):
            build_site([first, second], str(out / "index.html"), str(out / "data"))

        assert "Export failed" in str(failure.value)
        assert "No space left on device" in str(failure.value)
        assert "Traceback" not in capsys.readouterr().err
        assert _tree(out) == previous
        assert _stages(out) == []

    @pytest.mark.usefixtures("bundle")
    def test_failure_after_the_data_export_leaves_the_previous_site(self, tmp_path):
        out = tmp_path / "out"
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml", 2025)
        assert build_site([kml_file], str(out / "index.html"), str(out / "data"))
        previous = _tree(out)

        other = write_kml(tmp_path / "input" / "2_DEAGJ_DA20.kml", 2026)
        with (
            patch(
                "flown.pipeline.package_assets",
                side_effect=PermissionError(errno.EACCES, "Permission denied"),
            ),
            pytest.raises(ExportError),
        ):
            build_site([kml_file, other], str(out / "index.html"), str(out / "data"))

        assert _tree(out) == previous
        assert _stages(out) == []

    @pytest.mark.usefixtures("bundle")
    def test_symlinked_site_file_is_not_written_through(self, tmp_path, capsys):
        out = tmp_path / "out"
        out.mkdir()
        victim = tmp_path / "victim.txt"
        victim.write_text("precious")
        # A site of an earlier run, or the run stops before the symlink
        (out / "map_config.js").write_text("window.MAP_CONFIG={};")
        (out / "manifest.json").symlink_to(victim)
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")

        with pytest.raises(FlownError) as failure:
            build_site([kml_file], str(out / "index.html"), str(out / "data"))

        assert "symlink" in str(failure.value)
        assert victim.read_text() == "precious"
        assert not (out / "index.html").exists()
        assert not (out / "data" / "metadata.json").exists()

    @pytest.mark.usefixtures("bundle")
    def test_a_site_of_its_own_is_not_replaced(self, tmp_path, capsys):
        """docs/ is where many a project keeps its own site."""
        out = tmp_path / "out"
        out.mkdir()
        (out / "index.html").write_text("my own page")
        (out / "README.md").write_text("docs")
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")

        with pytest.raises(FlownError) as failure:
            build_site([kml_file], str(out / "index.html"), str(out / "data"))

        assert "--force" in str(failure.value)
        assert isinstance(failure.value, OutputRefusedError)
        assert _tree(out) == {"README.md": b"docs", "index.html": b"my own page"}

        assert build_site(
            [kml_file],
            str(out / "index.html"),
            str(out / "data"),
            options=BuildOptions(force=True),
        )
        assert (out / "index.html").read_text() != "my own page"
        assert (out / "README.md").read_text() == "docs"
        # The site is the tool's now, and the next run replaces it as such
        assert build_site([kml_file], str(out / "index.html"), str(out / "data"))

    @pytest.mark.usefixtures("bundle")
    @pytest.mark.parametrize(
        "marker", ["map_config.js", "data/metadata.json", "unrelated.txt"]
    )
    def test_a_site_of_an_earlier_run_is_replaced(self, tmp_path, marker):
        out = tmp_path / "out"
        (out / marker).parent.mkdir(parents=True)
        (out / marker).write_text(
            {
                "map_config.js": "window.MAP_CONFIG={};",
                "data/metadata.json": '{"available_years": [], "year_file_bytes": {}}',
            }.get(marker, "")
        )
        if marker == "unrelated.txt":
            # Nothing a run would replace is there
            (out / "CNAME").write_text("maps.example.org")
        else:
            (out / "index.html").write_text("an earlier page")
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")

        assert build_site([kml_file], str(out / "index.html"), str(out / "data"))

    @pytest.mark.usefixtures("bundle")
    def test_stable_mtimes_on_request(self, tmp_path, monkeypatch):
        monkeypatch.setenv("FLOWN_STABLE_MTIMES", "1")
        out = tmp_path / "out"
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")

        assert build_site([kml_file], str(out / "index.html"), str(out / "data"))

        files = [path for path in out.rglob("*") if path.is_file()]
        assert files
        assert all(path.stat().st_mtime < 1.3e9 for path in files)

    @pytest.mark.usefixtures("bundle")
    def test_stale_bundle_source_map_is_removed(self, tmp_path):
        out = tmp_path / "out"
        out.mkdir()
        (out / "map_config.js").write_text("window.MAP_CONFIG={};")
        (out / "mapApp.bundle.js.map").write_text("{}")
        (out / "CNAME").write_text("maps.example.org")
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")

        assert build_site([kml_file], str(out / "index.html"), str(out / "data"))

        assert not (out / "mapApp.bundle.js.map").exists()
        assert (out / "mapApp.bundle.js").exists()
        assert (out / "features.bundle.js").exists()
        assert (out / "wrapped.bundle.js").exists()
        assert (out / "search.bundle.js").exists()
        assert (out / "phone.bundle.js").exists()
        assert (out / "extras.bundle.js").exists()
        assert (out / "CNAME").read_text() == "maps.example.org"

    @pytest.mark.usefixtures("bundle")
    @pytest.mark.parametrize("private", [False, True])
    def test_a_robots_txt_of_its_own_is_left_alone(self, tmp_path, private):
        """robots.txt belongs to whoever runs the server: --private only adds
        the meta tag to the page."""
        out = tmp_path / "out"
        out.mkdir()
        (out / "map_config.js").write_text("window.MAP_CONFIG={};")
        (out / "robots.txt").write_text("User-agent: *\nAllow: /\n")
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")

        assert build_site(
            [kml_file],
            str(out / "index.html"),
            str(out / "data"),
            options=BuildOptions(private=private),
        )

        assert (out / "robots.txt").read_text() == "User-agent: *\nAllow: /\n"
        assert ('content="noindex, nofollow"' in (out / "index.html").read_text()) is (
            private
        )

    @pytest.mark.usefixtures("bundle")
    def test_output_below_input_directory(self, tmp_path):
        """The documented ``flown flight.kml --output-dir out`` layout."""
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml")
        out = tmp_path / "out"
        assert (
            build_site([kml_file], str(out / "index.html"), str(out / "data"))
            is not None
        )
        assert (out / "data" / "2025" / "data.json").exists()

    @pytest.mark.usefixtures("bundle")
    def test_end_to_end_with_aircraft_data(self, tmp_path, parse_data):
        input_dir = tmp_path / "input"
        input_dir.mkdir()
        kml_file = write_kml(input_dir / "1_DEAGJ_DA20.kml")
        aircraft = input_dir / "aircraft.json"
        aircraft.write_text(json.dumps({"D-EAGJ": "Diamond Katana"}))
        out = tmp_path / "out"
        out.mkdir()

        assert (
            build_site(
                [kml_file], str(out / "index.html"), str(out / "data"), [aircraft]
            )
            is not None
        )

        assert (out / "index.html").exists()
        meta = parse_data(out / "data" / "metadata.json")
        assert meta["available_years"] == [2025]
        assert meta["aircraft_models"] == {"D-EAGJ": "Diamond Katana"}
        year = parse_data(out / "data" / "2025" / "data.json")
        assert len(year["path_info"]) == 1

    @pytest.mark.usefixtures("bundle")
    def test_removing_an_input_file_keeps_the_other_path_ids(
        self, tmp_path, parse_data
    ):
        """Path ids end up in shared links, which must keep their flights."""
        # Every file flies through a different waypoint
        kml_files = [
            write_kml(
                tmp_path / "input" / f"{index + 1}_DEAGJ_DA20.kml",
                year,
                TRACK_KML.replace("12.5 51.4", f"12.{index + 1} 51.4"),
            )
            for index, year in enumerate((2025, 2026, 2025, 2025, 2026))
        ]

        def ids_by_waypoint(out):
            ids = {}
            for data_file in sorted((out / "data").glob("*/data.json")):
                for path_id, entry in segments_by_id(parse_data(data_file)).items():
                    _, rows = decoded_segments(entry)
                    ids[rows[0][1]] = int(path_id)
            return ids

        everything = tmp_path / "all"
        fewer = tmp_path / "fewer"
        assert build_site(
            kml_files, str(everything / "index.html"), str(everything / "data")
        )
        removed = kml_files.pop(0)
        assert build_site(kml_files, str(fewer / "index.html"), str(fewer / "data"))

        before = ids_by_waypoint(everything)
        after = ids_by_waypoint(fewer)
        assert len(before) == 5
        assert removed.endswith("1_DEAGJ_DA20.kml")
        del before[12.1]
        assert after == before


@pytest.mark.usefixtures("bundle")
class TestLinkPreviews:
    SITE = "https://example.org/flights"

    @pytest.fixture(autouse=True)
    def _previews(self, monkeypatch):
        """No pool, and images that take no time."""
        monkeypatch.setattr(os, "process_cpu_count", lambda: 1)
        monkeypatch.setattr(
            "flown.previews.render_preview",
            lambda tracks: b"\x89PNG " + str(len(tracks)).encode(),
        )

    @staticmethod
    def _inputs(tmp_path):
        return [
            write_kml(
                tmp_path / "input" / f"{index + 1}_DEAGJ_DA20.kml",
                year,
                TRACK_KML.replace("12.5 51.4", f"12.{index + 1} 51.4"),
            )
            for index, year in enumerate((2025, 2026))
        ]

    @staticmethod
    def _previews_of(out):
        return sorted(
            path.relative_to(out).as_posix()
            for pattern in ("y/*", "f/*", "preview.png")
            for path in out.glob(pattern)
        )

    @staticmethod
    def _meta(page, key):
        tree = lxml_html.fromstring(page.read_text())
        return [
            element.get("content")
            for element in tree.iter("meta")
            if key in (element.get("property"), element.get("name"))
        ]

    @staticmethod
    def _ids(out, parse_data):
        """The flights of each year, as their pages are named."""
        return {
            data_file.parent.name: [
                encode_path_id(info["id"])
                for info in parse_data(data_file)["path_info"]
            ]
            for data_file in sorted((out / "data").glob("*/data.json"))
        }

    def test_a_page_and_an_image_for_the_site_every_year_and_flight(
        self, tmp_path, parse_data
    ):
        out = tmp_path / "out"

        assert build_site(
            self._inputs(tmp_path),
            str(out / "index.html"),
            str(out / "data"),
            options=BuildOptions(site_url=self.SITE),
        )

        ids = self._ids(out, parse_data)
        flights = [*ids["2025"], *ids["2026"]]
        assert self._previews_of(out) == sorted(
            [
                "preview.png",
                "y/2025.html",
                "y/2025.png",
                "y/2026.html",
                "y/2026.png",
                *(f"f/{flight}.html" for flight in flights),
                *(f"f/{flight}.png" for flight in flights),
            ]
        )
        # Every flight alone, every year and the site with all of them
        assert (out / "f" / f"{flights[0]}.png").read_bytes() == b"\x89PNG 1"
        assert (out / "preview.png").read_bytes() == b"\x89PNG 2"
        index = out / "index.html"
        assert self._meta(index, "og:image") == [f"{self.SITE}/preview.png"]
        assert self._meta(index, "og:url") == [f"{self.SITE}/"]
        assert self._meta(index, "twitter:card") == ["summary_large_image"]
        stub = (out / "f" / f"{ids['2026'][0]}.html").read_text()
        assert f"url=../?y=2026&amp;p={ids['2026'][0]}&amp;sv=4" in stub

    def test_the_site_url_comes_from_the_environment(self, tmp_path, monkeypatch):
        monkeypatch.setenv("FLOWN_SITE_URL", f"{self.SITE}/")
        out = tmp_path / "out"

        assert build_site(
            self._inputs(tmp_path)[:1], str(out / "index.html"), str(out / "data")
        )

        assert self._meta(out / "index.html", "og:image") == [
            f"{self.SITE}/preview.png"
        ]
        assert (out / "preview.png").is_file()

    @pytest.mark.parametrize("option", [None, "Flights from EDAQ"])
    def test_the_site_is_called_what_its_owner_says(
        self, tmp_path, monkeypatch, option
    ):
        monkeypatch.setenv("FLOWN_SITE_TITLE", "Flights of a club")
        out = tmp_path / "out"

        assert build_site(
            self._inputs(tmp_path),
            str(out / "index.html"),
            str(out / "data"),
            options=BuildOptions(site_title=option),
        )

        title = option or "Flights of a club"
        assert self._meta(out / "index.html", "og:title") == [title]
        assert self._meta(out / "index.html", "og:description") == [
            "A map of 2 flights from 2025 to 2026"
        ]
        assert json.loads((out / "manifest.json").read_text())["name"] == title
        stub = next((out / "f").glob("*.html"))
        assert self._meta(stub, "og:title")[0].endswith(f" · {title}")

    def test_without_a_site_url_the_pages_go_without_images(self, tmp_path):
        out = tmp_path / "out"

        assert build_site(
            self._inputs(tmp_path), str(out / "index.html"), str(out / "data")
        )

        files = self._previews_of(out)
        assert len(files) == 4
        assert all(name.endswith(".html") for name in files)
        index = out / "index.html"
        assert self._meta(index, "og:image") == []
        assert self._meta(index, "og:url") == []
        assert self._meta(index, "twitter:card") == ["summary"]

    def test_a_removed_flight_takes_its_page_and_image_along(
        self, tmp_path, parse_data
    ):
        out = tmp_path / "out"
        inputs = self._inputs(tmp_path)
        assert build_site(
            inputs,
            str(out / "index.html"),
            str(out / "data"),
            options=BuildOptions(site_url=self.SITE),
        )
        (gone,) = self._ids(out, parse_data)["2026"]
        (out / "notes.txt").write_text("mine")

        assert build_site(
            inputs[:1],
            str(out / "index.html"),
            str(out / "data"),
            options=BuildOptions(site_url=self.SITE),
        )

        (kept,) = self._ids(out, parse_data)["2025"]
        assert gone != kept
        assert self._previews_of(out) == sorted(
            [
                "preview.png",
                "y/2025.html",
                "y/2025.png",
                f"f/{kept}.html",
                f"f/{kept}.png",
            ]
        )
        assert (out / "notes.txt").read_text() == "mine"

    def test_dropping_the_site_url_removes_the_images(self, tmp_path):
        out = tmp_path / "out"
        inputs = self._inputs(tmp_path)
        assert build_site(
            inputs,
            str(out / "index.html"),
            str(out / "data"),
            options=BuildOptions(site_url=self.SITE),
        )

        assert build_site(
            inputs,
            str(out / "index.html"),
            str(out / "data"),
            options=BuildOptions(site_url=""),
        )

        files = self._previews_of(out)
        assert len(files) == 4
        assert all(name.endswith(".html") for name in files)

    def test_a_relative_site_url_fails_before_any_work(self, tmp_path, capsys):
        out = tmp_path / "out"

        with pytest.raises(FlownError) as failure:
            build_site(
                self._inputs(tmp_path),
                str(out / "index.html"),
                str(out / "data"),
                options=BuildOptions(site_url="flights/"),
            )

        assert "absolute http(s) address" in str(failure.value)
        assert isinstance(failure.value, InvalidInputError)
        assert not out.exists()

    def test_another_name_for_the_page_fails_before_any_work(self, tmp_path):
        """It parsed and exported everything, then found no index.html."""
        out = tmp_path / "out"

        with pytest.raises(InvalidInputError, match="always index"):
            build_site(self._inputs(tmp_path), str(out / "map.html"), str(out / "data"))

        assert not out.exists()


class TestServeHint:
    def test_serves_the_directory_of_the_site(self):
        """Not the directory it runs in, as python -m http.server alone does."""
        assert _serve_hint("docs/index.html") == (
            "View it over HTTP: python -m http.server 8000 --bind 127.0.0.1 -d "
            "docs, then open http://127.0.0.1:8000/"
        )

    def test_a_directory_with_a_space(self):
        assert _serve_hint("my site/index.html") == (
            "View it over HTTP: python -m http.server 8000 --bind 127.0.0.1 -d "
            "'my site', then open http://127.0.0.1:8000/"
        )


class TestListFlights:
    def test_every_reason_a_flight_is_left_out(self, tmp_path):
        files = [
            write_kml(tmp_path / "1_DEAGJ_DA20.kml"),
            write_kml(tmp_path / "2_DEAGJ_DA20.kml", template=UNDATED_KML),
            write_kml(tmp_path / "3_DEAGJ_DA20.kml", template=PARKED_KML),
            write_kml(tmp_path / "4_DEAGJ_DA20.kml", template=CLAMPED_KML),
            write_kml(tmp_path / "5.kml", template="not valid xml <"),
            write_kml(tmp_path / "6.kml", template="<kml><Document/></kml>"),
        ]

        rows = list_flights(files).rows

        assert [(Path(row.file).name, row.skipped) for row in rows] == [
            ("1_DEAGJ_DA20.kml", ""),
            ("2_DEAGJ_DA20.kml", "no determinable year"),
            ("3_DEAGJ_DA20.kml", "stays on one spot"),
            (
                "4_DEAGJ_DA20.kml",
                (
                    "no track of two or more points with altitudes above sea "
                    "level (a 2D line, such as a route plan, and a clampToGround "
                    "or relativeToGround track have none)"
                ),
            ),
            ("5.kml", "failed to parse"),
            (
                "6.kml",
                "no valid coordinates (no LineString, gx:Track or Point with one)",
            ),
        ]
        # A build of them fails on every file but the first
        assert [row.fails_build for row in rows] == [False] + [True] * 5
        assert list_flights(files).failing_files == files[1:]
        first = rows[0]
        assert (first.year, first.aircraft, first.timed) == (2025, "D-EAGJ", True)
        assert first.airports.startswith("EDAQ")
        # A name that is no route
        assert rows[1].airports == "somewhere"
        assert rows[2].airports == "EDAQ Halle-Oppin"

    def test_a_flight_the_trim_takes_out_fails_the_build(self, tmp_path):
        """As the build refuses it (see pipeline.trimmed_away_files)."""
        # About 200 m from end to end
        taxi = TRACK_KML.replace("12.5 51.4", "12.0515 51.5505").replace(
            "13.76 51.13", "12.053 51.551"
        )
        # Four points: the trim keeps the two in the middle
        flight = TRACK_KML.replace(
            "<gx:coord>12.5 51.4 800</gx:coord>",
            "<gx:coord>12.5 51.4 800</gx:coord>"
            "<when>{year}-03-15T10:15:00Z</when><gx:coord>13.0 51.3 800</gx:coord>",
        )
        files = [
            write_kml(tmp_path / "1_DEAGJ_DA20.kml", template=flight),
            write_kml(tmp_path / "2_DEAGJ_DA20.kml", template=taxi),
        ]

        assert list_flights(files).failing_files == []
        listing = list_flights(files, trim_ends=600)
        assert listing.failing_files == files[1:]
        # It moved: the reason of the build, not that it never did
        assert "--trim-ends" in listing.rows[1].skipped

    @pytest.mark.usefixtures("bundle")
    def test_a_slow_flight_keeps_its_airport_after_a_drive(self, tmp_path, parse_data):
        """At 38 kt only its landings tell it from the drive home, 25 km from
        the field: the list and the build name the arrival from them."""
        lat, lon, alt = 51.552223, 12.053889, 106.0
        fixes = []
        # Seconds, knots north and east, and metres up: a wait, a round trip,
        # a wait and the drive
        for seconds, north, east, up in (
            (300, 0, 0, 0),
            (600, 38, 0, 500),
            (600, -38, 0, -500),
            (300, 0, 0, 0),
            (1500, 0, 32, 0),
        ):
            for _ in range(seconds // 5):
                lat += north * 5 * 1.852 / 3600 / 111.2
                lon += east * 5 * 1.852 / 3600 / 69.1
                alt += up * 5 / seconds
                fixes.append((lon, lat, alt))
        track = "".join(
            f"<when>2025-01-01T{i // 720:02d}:{i // 12 % 60:02d}:{i % 12 * 5:02d}Z"
            f"</when><gx:coord>{lon:.6f} {lat:.6f} {alt:.0f}</gx:coord>"
            for i, (lon, lat, alt) in enumerate(fixes)
        )
        kml = write_kml(
            tmp_path / "1_DEAGJ_DA20.kml",
            template=PARKED_KML.replace("<name>EDAQ<", "<name>EDAQ - EDAQ<").partition(
                "<when>"
            )[0]
            + track
            + "</gx:Track></Placemark></Document></kml>",
        )
        out = tmp_path / "out"

        assert list_flights([kml]).rows[0].airports == (
            "EDAQ Halle-Oppin - EDAQ Halle-Oppin"
        )
        build_site([kml], str(out / "index.html"), str(out / "data"))
        (info,) = parse_data(out / "data" / "2025" / "data.json")["path_info"]
        assert info["end_airport"] == "EDAQ Halle-Oppin"

    def test_names_the_airports_without_a_code(self, tmp_path):
        """The airports the build would publish, of the published paths only."""
        people = TRACK_KML.replace("EDAQ - EDDC", "Anna Mueller - Bob Smith")
        files = [
            write_kml(tmp_path / "1_DEAGJ_DA20.kml", template=people),
            # Never published, so neither is its name
            write_kml(
                tmp_path / "2_DEAGJ_DA20.kml",
                template=UNDATED_KML.replace("somewhere", "Carl - Dora"),
            ),
        ]

        assert list_flights(files).free_text_airports == ["Anna Mueller", "Bob Smith"]
        # Next to a field with a code, the names are that field's
        coded = write_kml(tmp_path / "3_DEAGJ_DA20.kml")
        assert list_flights([coded, *files]).free_text_airports == []

    def test_parses_many_files_in_the_pool(self, tmp_path, monkeypatch):
        """As a build does, see pipeline._load_or_parse_here."""
        files = [
            write_kml(tmp_path / "1_DEAGJ_DA20.kml"),
            write_kml(tmp_path / "2_DEAGJ_DA20.kml", year=2026),
        ]
        monkeypatch.setattr("flown.parse_inputs.INLINE_PARSE_MAX_BYTES", -1)
        pool = InlineExecutor()
        submitted = []
        real_submit = pool.submit

        def submit(fn, *args):
            submitted.append(args[0])
            return real_submit(fn, *args)

        with (
            patch.object(pool, "submit", submit),
            patch("flown.workers.ProcessPoolExecutor", pool),
        ):
            rows = list_flights(files).rows

        assert sorted(submitted) == files
        assert [(row.file, row.year) for row in rows] == [
            (files[0], 2025),
            (files[1], 2026),
        ]

    def test_a_second_recording_of_a_flight(self, tmp_path, monkeypatch):
        files = [
            write_kml(tmp_path / "1_DEAGJ_DA20.kml"),
            # Not an exact copy, which the list names as one
            write_kml(
                tmp_path / "2_DEAGJ_DA20.kml",
                year=2026,
                template=TRACK_KML.replace("12.5 51.4", "12.6 51.4"),
            ),
        ]
        # Found by where it was when; here the second is taken for one
        monkeypatch.setattr(
            "flown.export_plan.drop_overlapping_paths",
            lambda by_year, *_: {2025: by_year[2025]},
        )

        rows = list_flights(files).rows

        assert rows[1].skipped == "the same flight as another recording"

    def test_files_of_one_name_in_two_folders_are_two_files(self, tmp_path):
        """As the build tells them apart, by their paths."""
        files = [
            write_kml(tmp_path / "a" / "1_DEAGJ_DA20.kml"),
            write_kml(tmp_path / "b" / "1_DEAGJ_DA20.kml"),
        ]

        parsed = parse_files(files, {})

        assert [
            [flight.metadata["source"] for flight in entry.flights] for entry in parsed
        ] == [[files[0]], [files[1]]]


class TestPipelineErrors:
    @pytest.mark.usefixtures("bundle")
    def test_a_parse_that_fails_on_the_way_is_an_export_error(self, tmp_path):
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")
        out = tmp_path / "out"
        with (
            patch(
                "flown.pipeline.parse_kml_files",
                side_effect=OSError("disk gone"),
            ),
            pytest.raises(ExportError, match="disk gone"),
        ):
            build_site([kml_file], str(out / "index.html"), str(out / "data"))

    @pytest.mark.usefixtures("bundle")
    def test_an_input_error_of_the_export_keeps_its_kind(self, tmp_path):
        kml_file = write_kml(tmp_path / "input" / "1_DEAGJ_DA20.kml")
        out = tmp_path / "out"
        with (
            patch(
                "flown.pipeline._export_site",
                side_effect=InvalidInputError("No flight paths"),
            ),
            pytest.raises(InvalidInputError, match=r"^No flight paths$"),
        ):
            build_site([kml_file], str(out / "index.html"), str(out / "data"))
