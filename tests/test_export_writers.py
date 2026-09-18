"""Tests for export_writers module."""

import pytest

from kml_heatmap.export_writers import (
    export_airports_data,
    export_metadata,
    exported_country_codes,
)


def _airport(name, lat=48.6899, lon=9.2220, timestamps=None, is_at_path_end=False):
    return {
        "name": name,
        "lat": lat,
        "lon": lon,
        "timestamps": timestamps or [],
        "is_at_path_end": is_at_path_end,
    }


class TestExportAirportsData:
    def test_names_of_routes_and_markers(self, tmp_path, parse_js):
        airports = [
            _airport("EDDS Stuttgart - EDDP Leipzig"),
            _airport("EDDS Stuttgart - EDDP Leipzig", is_at_path_end=True),
            _airport("Log Start: 04 Feb 2025"),
            _airport(None),
        ]
        export_airports_data(airports, str(tmp_path))
        data = parse_js(tmp_path / "airports.js", "KML_AIRPORTS")
        names = [airport["name"] for airport in data["airports"]]
        assert names == ["EDDS Stuttgart", "EDDP Leipzig"]

    def test_valid_airport_with_country(self, tmp_path, parse_js):
        airports = [_airport("EDDS Stuttgart", timestamps=["t1"])]
        filepath, size = export_airports_data(airports, str(tmp_path))

        assert filepath == str(tmp_path / "airports.js")
        assert size == (tmp_path / "airports.js").stat().st_size
        data = parse_js(tmp_path / "airports.js", "KML_AIRPORTS")
        assert data == {
            "airports": [
                {
                    "country": "DE",
                    "lat": 48.6899,
                    "lon": 9.222,
                    "name": "EDDS Stuttgart",
                }
            ]
        }

    def test_timestamps_never_exported(self, tmp_path, parse_js):
        export_airports_data(
            [_airport("EDDS Stuttgart", timestamps=["t1"])], str(tmp_path)
        )
        data = parse_js(tmp_path / "airports.js", "KML_AIRPORTS")
        assert "timestamps" not in data["airports"][0]
        assert "icao" not in data["airports"][0]

    def test_country_of_an_airport_name_with_dash(self, tmp_path, parse_js):
        """The deduplicator stores one airport, not "EDAQ ... - LFBN ..."."""
        airports = [
            _airport("LFBN Niort - Marais Poitevin", lat=46.31, is_at_path_end=True)
        ]
        export_airports_data(airports, str(tmp_path))
        data = parse_js(tmp_path / "airports.js", "KML_AIRPORTS")
        assert data["airports"][0]["name"] == "LFBN Niort - Marais Poitevin"
        assert data["airports"][0]["country"] == "FR"

    def test_unknown_icao_has_no_country(self, tmp_path, parse_js):
        export_airports_data([_airport("ZZZZ Nowhere")], str(tmp_path))
        data = parse_js(tmp_path / "airports.js", "KML_AIRPORTS")
        assert "country" not in data["airports"][0]

    def test_route_name_uses_position(self, tmp_path, parse_js):
        airports = [
            _airport("EDDS Stuttgart - EDDP Leipzig", is_at_path_end=False),
            _airport(
                "EDDS Stuttgart - EDDP Leipzig",
                lat=51.42,
                lon=12.23,
                is_at_path_end=True,
            ),
        ]
        export_airports_data(airports, str(tmp_path))
        data = parse_js(tmp_path / "airports.js", "KML_AIRPORTS")
        assert [a["name"] for a in data["airports"]] == [
            "EDDS Stuttgart",
            "EDDP Leipzig",
        ]

    @pytest.mark.parametrize("name", ["", "Unknown", "Log Start: 04 Feb 2025", None])
    def test_invalid_names_filtered(self, tmp_path, name, parse_js):
        export_airports_data([_airport(name)], str(tmp_path))
        data = parse_js(tmp_path / "airports.js", "KML_AIRPORTS")
        assert data["airports"] == []

    def test_every_deduplicated_airport_is_written(self, tmp_path, parse_js):
        """Merging nearby airports is the deduplicator's job, not the writer's."""
        airports = [
            _airport("EDDS Stuttgart", timestamps=["t1"]),
            _airport("EDDS Stuttgart", lat=48.68991, lon=9.22201, timestamps=["t2"]),
        ]
        export_airports_data(airports, str(tmp_path))
        data = parse_js(tmp_path / "airports.js", "KML_AIRPORTS")
        assert len(data["airports"]) == 2

    def test_flight_count_never_exported(self, tmp_path, parse_js):
        """The frontend counts flights per active filter; see export_writers."""
        airports = [_airport("EDDS Stuttgart", timestamps=["t1", "t2", "t3"])]
        export_airports_data(airports, str(tmp_path))
        data = parse_js(tmp_path / "airports.js", "KML_AIRPORTS")
        assert "flight_count" not in data["airports"][0]

    def test_empty_list(self, tmp_path, parse_js):
        export_airports_data([], str(tmp_path))
        data = parse_js(tmp_path / "airports.js", "KML_AIRPORTS")
        assert data == {"airports": []}


class TestExportMetadata:
    def _export(self, tmp_path, **overrides):
        kwargs = {
            "min_groundspeed_knots": 50.0,
            "max_groundspeed_knots": 180.0,
            "available_years": [2025, 2024],
            "year_file_bytes": {"2024": 10, "2025": 20},
            "aircraft_models": {"D-EHYL": "Diamond Star", "D-EAGJ": "Katana"},
            "output_dir": str(tmp_path),
        }
        kwargs.update(overrides)
        return export_metadata(**kwargs)

    def test_d2_shape(self, tmp_path, parse_js):
        filepath, size = self._export(tmp_path)
        assert filepath == str(tmp_path / "metadata.js")
        assert size == (tmp_path / "metadata.js").stat().st_size
        data = parse_js(tmp_path / "metadata.js", "KML_METADATA")
        assert data == {
            "min_groundspeed_knots": 50.0,
            "max_groundspeed_knots": 180.0,
            "available_years": [2024, 2025],
            "year_file_bytes": {"2024": 10, "2025": 20},
            "aircraft_models": {"D-EAGJ": "Katana", "D-EHYL": "Diamond Star"},
            "available_flags": [],
        }
        # The frontend computes the statistics itself
        assert "stats" not in data
        # Written with sorted keys, so a re-export is byte identical
        content = (tmp_path / "metadata.js").read_text()
        assert content.index('"D-EAGJ"') < content.index('"D-EHYL"')
        assert list(data) == sorted(data)

    @pytest.mark.parametrize(
        "min_speed,max_speed,expected_min,expected_max",
        [
            (float("inf"), 150, 0.0, 150),
            (float("nan"), float("nan"), 0.0, 0.0),
            (float("-inf"), float("-inf"), 0.0, 0.0),
            (50.0, float("inf"), 50.0, 0.0),
        ],
        ids=["inf-min", "nan-both", "neg-inf-both", "inf-max"],
    )
    def test_non_finite_speeds_become_zero(
        self, tmp_path, min_speed, max_speed, expected_min, expected_max, parse_js
    ):
        self._export(
            tmp_path, min_groundspeed_knots=min_speed, max_groundspeed_knots=max_speed
        )
        data = parse_js(tmp_path / "metadata.js", "KML_METADATA")
        assert data["min_groundspeed_knots"] == expected_min
        assert data["max_groundspeed_knots"] == expected_max

    def test_groundspeed_rounding(self, tmp_path, parse_js):
        self._export(
            tmp_path, min_groundspeed_knots=55.678, max_groundspeed_knots=199.123
        )
        data = parse_js(tmp_path / "metadata.js", "KML_METADATA")
        assert data["min_groundspeed_knots"] == 55.7
        assert data["max_groundspeed_knots"] == 199.1


class TestExportedCountryCodes:
    """Which countries an export visited, for the flags the site publishes."""

    def test_lists_each_country_once_sorted(self):
        airports = [
            _airport("EDDF Frankfurt"),
            _airport("EDDM Munich"),
            _airport("LOWW Vienna"),
        ]

        assert exported_country_codes(airports) == ["AT", "DE"]

    def test_skips_what_no_country_is_known_for(self):
        assert exported_country_codes([_airport("Some Field")]) == []
