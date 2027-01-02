"""Tests for what a build publishes (flown/export_plan.py)."""

from pathlib import Path
from typing import cast

import pytest

from flown.exceptions import (
    FlownError,
)
from flown.export_plan import (
    _drop_paths_without_year,
    _map_extent,
    trim_paths,
)
from flown.geometry import CoordinateExtent, trim_span
from flown.path_segments import (
    path_duration,
    process_path_segments,
    without_altitude_spikes,
)
from flown.types import PathMetadata, TrackPoint
from tests.conftest import (
    flights_of,
    parse_kml_coordinates,
)

DATA_DIR = Path(__file__).parent.parent / "data"


class TestMapExtent:
    def test_covers_every_path(self):
        paths = [
            [TrackPoint(50.0, 8.0, 1.0), TrackPoint(51.0, 9.0, 1.0)],
            [TrackPoint(50.5, 8.5, 1.0), TrackPoint(50.2, 9.5, 1.0)],
        ]
        assert _map_extent(paths) == CoordinateExtent(50.0, 51.0, 8.0, 9.5)

    def test_nothing_to_export_raises(self):
        with pytest.raises(FlownError, match="No flight paths"):
            _map_extent([])


class TestDropPathsWithoutYear:
    def test_excludes_paths_without_year(self, capsys):
        paths = [[TrackPoint(1, 1, 1)], [TrackPoint(2, 2, 2)], [TrackPoint(3, 3, 3)]]
        # Partial metadata: the function only reads the year and the names
        metadata = cast(
            "list[PathMetadata]",
            [
                {"year": 2025, "filename": "a.kml"},
                {"year": None, "filename": "b.kml", "airport_name": "Somewhere"},
                {"filename": "c.kml"},
            ],
        )

        flights = flights_of(paths, metadata)
        assert _drop_paths_without_year(flights) == flights[:1]
        err = capsys.readouterr().err
        assert "b.kml (Somewhere)" in err
        assert "c.kml" in err


class TestTrimPaths:
    @staticmethod
    def _flight(name: str) -> tuple[list[TrackPoint], PathMetadata]:
        _, groups, metadata = parse_kml_coordinates(str(DATA_DIR / name))
        return groups[0], metadata[0]

    def test_a_trim_that_ends_in_a_glitch_keeps_it_smoothed(self):
        """Flight 91, its last two minutes 1,000 ft low: trimmed by a
        kilometre, it ends within them, which read alone as flown, 600 ft
        below the sea. They keep the smoothing of the whole flight."""
        path, metadata = self._flight("91_DELGD_C182.kml")
        smoothed = without_altitude_spikes(path)
        span = trim_span(path, 1000, smoothed)
        assert min(p.alt or 0.0 for p in without_altitude_spikes(path[span])) < -150

        [flight] = trim_paths(flights_of([path], [metadata]), 1000)

        # As recorded, for the ids, which hash the altitudes
        assert flight.path == path[span]
        assert all(a is b for a, b in zip(flight.path, path[span], strict=True))
        assert flight.smoothed == smoothed[span]
        assert min(p.alt or 0.0 for p in smoothed[span]) > 90

    @pytest.mark.parametrize(
        ("name", "metres", "end"),
        [("95_DEAGJ_DA20.kml", 300, 0), ("88_DELGD_C182.kml", 1000, -1)],
    )
    def test_an_end_on_a_steep_climb_keeps_its_altitude(self, name, metres, end):
        """Flight 95 trimmed by 300 m starts on a steep climb logged
        sparsely, flight 88 trimmed by a kilometre ends on one: the first or
        the last fix read as a glitch, and went 100 ft up to the line of the
        fixes after or before it."""
        path, metadata = self._flight(name)
        smoothed = without_altitude_spikes(path)
        span = trim_span(path, metres, smoothed)
        # The flight can have climbed or sunk there, whatever is trimmed
        assert without_altitude_spikes(path[span])[end].alt == path[span][end].alt

        [flight] = trim_paths(flights_of([path], [metadata]), metres)

        assert flight.smoothed == smoothed[span]
        assert smoothed[span][end].alt == path[span][end].alt

    @pytest.mark.parametrize("share", [None, 0.5])
    def test_a_line_without_times_keeps_its_speed(self, share):
        """Its time span is the whole flight's: of a trimmed path, it made
        the flight slower the more was trimmed."""
        path = [TrackPoint(50.0 + i * 0.001, 8.5, 500.0) for i in range(200)]
        metadata: PathMetadata = {
            "start_point": [50.0, 8.5, 500.0],
            "airport_name": "EDDF - EDDM",
            "timestamp": "2025-01-01T10:00:00Z",
            "end_timestamp": "2025-01-01T10:06:00Z",
        }
        if share is not None:
            metadata["span_share"] = share
        whole = process_path_segments(path, path_duration(metadata)).rows

        [trimmed] = trim_paths(flights_of([path], [metadata]), 3000)
        rows = process_path_segments(trimmed.path, path_duration(trimmed.metadata)).rows

        assert len(rows) < len(whole) - 40
        assert {row[3] for row in rows} == {row[3] for row in whole}
        assert whole[0][3] > 0
        # The parse's own metadata stays as it was
        assert metadata.get("span_share") == share

    def test_no_trim_leaves_the_smoothing_to_the_export(self):
        path, metadata = self._flight("91_DELGD_C182.kml")

        flights = flights_of([path], [metadata])

        assert trim_paths(flights, 0) == flights
        assert flights[0].smoothed is None
