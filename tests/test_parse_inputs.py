"""Tests for the parse stage (flown/parse_inputs.py)."""

import os
import shutil
import subprocess
import sys
import zipfile
from concurrent.futures import Future
from concurrent.futures.process import BrokenProcessPool
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

import flown.airport_lookup as lookup_module
import flown.parse_inputs as parse_module
from flown.exceptions import (
    FlownError,
    InvalidInputError,
)
from flown.parse_inputs import (
    UNEXPECTED_PARSE_ERROR,
    ParsedFile,
    _parse_with_error_handling,
    load_cached,
    no_flight_reason,
    parse_kml_files,
)
from flown.parser import parse_and_cache
from flown.types import TrackPoint
from flown.workers import configure_workers
from tests.conftest import (
    FIXTURE_AIRPORTS_CSV,
    FIXTURE_RUNWAYS_CSV,
    FakeExecutor,
    InlineExecutor,
)
from tests.kml_samples import (
    CLAMPED_KML,
    ONE_POINT_LINE_KML,
    PARTLY_DATED_KML,
    ROUTE_PLAN_KML,
    TRACK_KML,
    WAYPOINTS_KML,
    write_kml,
)


class _NoPool:
    def __init__(self, *args, **kwargs):
        raise AssertionError("no process pool expected")


class TestParseWithoutAPool:
    def test_small_files_are_parsed_inline(self, tmp_path):
        files = [
            write_kml(tmp_path / "10_DEAGJ_DA20.kml", 2026),
            write_kml(tmp_path / "2_DEAGJ_DA20.kml", 2025),
        ]
        with patch("flown.workers.ProcessPoolExecutor", _NoPool):
            flights = parse_kml_files(files)
        assert [flight.metadata["year"] for flight in flights] == [2026, 2025]
        # Which file each path is of, folders and all (see duplicates._one_file)
        assert [flight.metadata["source"] for flight in flights] == files

    def test_cached_files_are_read_here_and_only_the_rest_goes_to_the_pool(
        self, tmp_path, monkeypatch
    ):
        cached = write_kml(tmp_path / "1_DEAGJ_DA20.kml", 2025)
        parse_kml_files([cached])
        fresh = write_kml(tmp_path / "2_DEAGJ_DA20.kml", 2026)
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
            flights = parse_kml_files([cached, fresh])
        assert submitted == [fresh]
        assert [flight.metadata["year"] for flight in flights] == [2025, 2026]

    def test_without_processes_large_files_are_parsed_here(self, tmp_path, monkeypatch):
        """The databases are not pickled for workers that never come."""
        files = [
            write_kml(tmp_path / "1_DEAGJ_DA20.kml"),
            write_kml(tmp_path / "2_DEAGJ_DA20.kml", 2026),
        ]
        monkeypatch.setattr("flown.parse_inputs.INLINE_PARSE_MAX_BYTES", -1)
        configure_workers(1, processes=False)
        with (
            patch("flown.parse_inputs.pickle.dumps") as dumps,
            patch("flown.parse_inputs.WorkerPool") as pool,
        ):
            flights = parse_kml_files(files)
        dumps.assert_not_called()
        pool.assert_not_called()
        assert [flight.metadata["year"] for flight in flights] == [2025, 2026]

    def test_a_kmz_counts_with_the_kml_inside_for_the_pool(self, tmp_path, monkeypatch):
        """The archive is a fraction of the KML the parse reads."""
        kml = TRACK_KML.format(year=2025).replace(
            "</kml>", "<!--" + " " * 200_000 + "--></kml>"
        )
        kmz = tmp_path / "1_DEAGJ_DA20.kmz"
        with zipfile.ZipFile(kmz, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("doc.kml", kml)
        assert kmz.stat().st_size < 100_000
        monkeypatch.setattr("flown.parse_inputs.POOLED_CACHE_MIN_BYTES", 100_000)
        monkeypatch.setattr("flown.parse_inputs.POOLED_CACHE_MIN_WORKERS", 1)
        # The stand-in parses nothing, so no coordinates come back
        with (
            patch("flown.parse_inputs._parse_in_pool") as parse_in_pool,
            pytest.raises(InvalidInputError),
        ):
            parse_kml_files([str(kmz)])
        parse_in_pool.assert_called_once()

    def test_many_files_read_their_cache_entries_in_the_pool(
        self, tmp_path, monkeypatch, capsys
    ):
        """Hits and misses alike go to the workers, which look the cache up."""
        cached = tmp_path / "1_DEAGJ_DA20.kml"
        # A gx:coord outside the track: a warning the cache keeps
        cached.write_text(
            TRACK_KML.format(year=2025).replace(
                "</Document>",
                "<Placemark><gx:coord>12.0 51.0 100</gx:coord></Placemark></Document>",
            )
        )
        parse_kml_files([str(cached)])
        capsys.readouterr()
        fresh = write_kml(tmp_path / "2_DEAGJ_DA20.kml", 2026)
        monkeypatch.setattr("flown.parse_inputs.POOLED_CACHE_MIN_BYTES", -1)
        monkeypatch.setattr("flown.parse_inputs.POOLED_CACHE_MIN_WORKERS", 1)
        pool = InlineExecutor()
        submitted = []
        real_submit = pool.submit

        def submit(fn, *args):
            submitted.append((fn, args))
            return real_submit(fn, *args)

        parsed = []

        def parse(kml_file, *args):
            parsed.append(kml_file)
            return parse_and_cache(kml_file, *args)

        with (
            patch.object(pool, "submit", submit),
            patch("flown.workers.ProcessPoolExecutor", pool),
            patch("flown.parse_inputs.parse_and_cache", parse),
        ):
            flights = parse_kml_files([str(cached), fresh])

        assert submitted == [
            (parse_module._load_or_parse, (str(cached), None)),
            (parse_module._load_or_parse, (fresh, None)),
        ]
        # Only the miss is parsed, the hit's warning is logged again
        assert parsed == [fresh]
        assert "gx:coord element(s) outside of gx:Track" in capsys.readouterr().err
        assert [flight.metadata["year"] for flight in flights] == [2025, 2026]

    def test_without_an_airport_database_no_landing_is_counted(self, tmp_path, capsys):
        lookup_module.databases.use({})
        lookup_module.databases.runways = {}
        files = [write_kml(tmp_path / "1_DEAGJ_DA20.kml", 2025)]

        landings = [flight.landings for flight in parse_kml_files(files)]

        assert landings == [None]
        assert "No airport database: the landings are not counted" in (
            capsys.readouterr().err
        )

    def test_warm_cache_needs_no_pool(self, tmp_path, monkeypatch):
        files = [write_kml(tmp_path / f"{i}_DEAGJ_DA20.kml", 2025) for i in (1, 2)]
        first = parse_kml_files(files)
        monkeypatch.setattr("flown.parse_inputs.INLINE_PARSE_MAX_BYTES", -1)
        with patch("flown.workers.ProcessPoolExecutor", _NoPool):
            assert parse_kml_files(files) == first

    def test_a_warm_cache_reads_no_runways(self, tmp_path):
        """The parse cache keeps the landings, which are all they are for:
        the build settles on their file without reading it (40 ms)."""
        files = [write_kml(tmp_path / f"{i}_DEAGJ_DA20.kml", 2025) for i in (1, 2)]
        first = parse_kml_files(files)
        lookup_module.databases.reset()

        assert parse_kml_files(files) == first
        assert lookup_module.databases.runways is None
        assert lookup_module.databases.runways_pinned()

    def test_an_uncached_file_is_hashed_once(self, tmp_path):
        """The cache key of the lookup is where the parse is stored."""
        from flown import parser_cache

        files = [write_kml(tmp_path / f"{i}_DEAGJ_DA20.kml", 2025) for i in (1, 2)]
        hashed = []
        real_digest = parser_cache._content_digest

        def digest(path):
            hashed.append(path.name)
            return real_digest(path)

        with patch.object(parser_cache, "_content_digest", digest):
            parse_kml_files(files)
            assert sorted(hashed) == ["1_DEAGJ_DA20.kml", "2_DEAGJ_DA20.kml"]
            hashed.clear()
            # And the entry was written, with the landings: the next run
            # reads it, and finds no landing either
            with (
                patch("flown.parse_inputs.parse_and_cache", side_effect=AssertionError),
                patch("flown.parser.path_landings", side_effect=AssertionError),
            ):
                parse_kml_files(files)

    def test_unreadable_cache_is_a_miss(self, tmp_path):
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml")
        with patch("flown.parse_inputs.load_cached_entry", side_effect=OSError):
            flights = parse_kml_files([kml_file])
        assert len(flights) == 1

    def test_pipeline_error_inline_stops_the_run(self, tmp_path):
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml")
        with (
            patch(
                "flown.parse_inputs._parse_with_error_handling",
                side_effect=FlownError("Airport database unavailable"),
            ),
            pytest.raises(FlownError, match="Airport database unavailable"),
        ):
            parse_kml_files([kml_file])

    def test_unexpected_error_inline_is_logged(self, tmp_path, capsys):
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml")
        with (
            patch(
                "flown.parse_inputs._parse_with_error_handling",
                side_effect=RuntimeError("unexpected"),
            ),
            pytest.raises(FlownError, match=r"1 of 1 file\(s\) failed to parse"),
        ):
            parse_kml_files([kml_file])
        assert "Unexpected error processing" in capsys.readouterr().err


class TestNoFlightReason:
    """Why a file with coordinates gives the export no path."""

    @pytest.mark.parametrize(
        ("template", "reason"),
        [
            (WAYPOINTS_KML, "no track of two or more valid points"),
            (ONE_POINT_LINE_KML, "no track of two or more valid points"),
            (ROUTE_PLAN_KML, "no track of two or more points with altitudes above"),
            (CLAMPED_KML, "no track of two or more points with altitudes above"),
        ],
    )
    def test_says_what_the_file_holds(self, tmp_path, template, reason):
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml", template=template)
        entry = load_cached(kml_file)
        assert isinstance(entry, Path)
        parsed = _parse_with_error_handling(kml_file, entry)
        assert (no_flight_reason(parsed) or "").startswith(reason)
        # The same from the parse cache
        cached = load_cached(kml_file)
        assert isinstance(cached, ParsedFile)
        assert cached == parsed


class TestParseWithErrorHandling:
    def test_nonexistent_file_returns_empty_result(self):
        parsed = _parse_with_error_handling("/nonexistent/file.kml")
        assert parsed.kml_file == "/nonexistent/file.kml"
        assert parsed.point_count == 0
        assert parsed.flights == []
        # What a build that skips the file says about it
        assert "No such file" in (parsed.error or "")

    def test_invalid_kml_returns_empty_result(self, tmp_path):
        path = tmp_path / "bad.kml"
        path.write_text("<not-kml>garbage")
        parsed = _parse_with_error_handling(str(path))
        assert (parsed.point_count, parsed.flights) == (0, [])
        assert parsed.error

    def test_a_bug_of_the_parse_logs_its_traceback(self, tmp_path, capsys):
        """Only a KMLParseError or OSError is what is wrong with the file."""
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml")
        with patch(
            "flown.parse_inputs.parse_and_cache",
            side_effect=ValueError("landing bug"),
        ):
            assert _parse_with_error_handling(kml_file) == ParsedFile(
                kml_file, error=UNEXPECTED_PARSE_ERROR
            )
        err = capsys.readouterr().err
        assert "Unexpected error processing" in err
        assert "Traceback" in err
        assert "landing bug" in err

    def test_a_file_too_large_for_the_memory_here_is_named_so(self, tmp_path):
        """In the browser's one process: the others may still fit."""
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml")
        with patch("flown.parse_inputs.parse_and_cache", side_effect=MemoryError):
            assert parse_module.parse_inline(kml_file, None) == ParsedFile(
                kml_file, error=parse_module.OUT_OF_MEMORY_PARSE_ERROR
            )

    def test_reduces_coordinates_to_count(self, tmp_path):
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml")
        parsed = _parse_with_error_handling(kml_file)
        assert parsed.kml_file == kml_file
        assert parsed.point_count == 3
        assert len(parsed.flights) == 1
        assert parsed.flights[0].metadata["year"] == 2025


class TestParseKmlFiles:
    @pytest.fixture(autouse=True)
    def _in_a_pool(self, monkeypatch):
        """These files are small enough to be parsed inline; use the pool."""
        monkeypatch.setattr("flown.parse_inputs.INLINE_PARSE_MAX_BYTES", -1)

    def test_merges_results_in_input_order(self, tmp_path):
        files = [
            write_kml(tmp_path / "10_DEAGJ_DA20.kml", 2026),
            write_kml(tmp_path / "2_DEAGJ_DA20.kml", 2025),
        ]

        flights = parse_kml_files(files)

        assert len(flights) == 2
        assert [flight.metadata["filename"] for flight in flights] == [
            "10_DEAGJ_DA20.kml",
            "2_DEAGJ_DA20.kml",
        ]
        assert all(isinstance(p, TrackPoint) for flight in flights for p in flight.path)

    def test_same_basename_in_two_directories_keeps_input_order(self, tmp_path):
        """Path ids follow this order, so it must not depend on worker timing."""
        files = [
            write_kml(tmp_path / "2025" / "1_DEAGJ_DA20.kml", 2025),
            write_kml(tmp_path / "2026" / "1_DEAGJ_DA20.kml", 2026),
        ]

        years = [
            [flight.metadata["year"] for flight in parse_kml_files(files)]
            for _ in range(3)
        ]

        assert years == [[2025, 2026]] * 3

    def test_a_file_that_fails_to_parse_fails_the_run(self, tmp_path):
        """A site without one of the flights must not be published quietly."""
        bad = tmp_path / "bad.kml"
        bad.write_text("<not-kml>garbage")
        good = write_kml(tmp_path / "1_DEAGJ_DA20.kml")

        with pytest.raises(FlownError, match="1 of 2 file"):
            parse_kml_files([str(bad), good])

    def test_no_coordinates_raises(self, tmp_path):
        empty = tmp_path / "empty.kml"
        empty.write_text("<kml><Document/></kml>")
        with pytest.raises(FlownError, match=r"1 of 1 file\(s\) hold no flight"):
            parse_kml_files([str(empty)])

    def test_a_file_without_a_flight_fails_the_run(self, tmp_path, capsys):
        clamped = write_kml(tmp_path / "2_DEAGJ_DA20.kml", template=CLAMPED_KML)
        good = write_kml(tmp_path / "1_DEAGJ_DA20.kml")

        with pytest.raises(FlownError, match="1 of 2 file"):
            parse_kml_files([clamped, good])
        assert f"{clamped}: no track of two or more points" in capsys.readouterr().err

    def test_files_that_name_no_aircraft_are_named_in_one_line(self, tmp_path, capsys):
        """An export left as the tool named it builds, but belongs to no
        aircraft in the filter and the statistics."""
        files = [
            write_kml(tmp_path / "1_DEAGJ_DA20.kml"),
            write_kml(tmp_path / "export.kml"),
            write_kml(tmp_path / "flight.kml", 2026),
        ]

        parse_kml_files(files)

        err = capsys.readouterr().err
        assert (
            "2 file(s) name no aircraft (export.kml, flight.kml): their flights "
            "belong to none; name them N_REGISTRATION_TYPE.kml" in err
        )
        assert err.count("name no aircraft") == 1

    def test_a_path_without_a_year_next_to_a_flight_is_no_error(self, tmp_path):
        """The file still has a flight to export; the path is left out later."""
        flights = parse_kml_files(
            [write_kml(tmp_path / "1.kml", template=PARTLY_DATED_KML)]
        )
        assert len(flights) == 2
        assert {flight.metadata["year"] for flight in flights} == {2025, None}

    def test_crashed_worker_pool_falls_back_to_sequential_parsing(
        self, tmp_path, capsys
    ):
        files = [
            write_kml(tmp_path / "1_DEAGJ_DA20.kml", 2025),
            write_kml(tmp_path / "2_DEAGJ_DA20.kml", 2026),
        ]
        pools = iter([FakeExecutor(BrokenProcessPool("crashed")), InlineExecutor()])
        initargs = []

        def pool(*args, **kwargs):
            initargs.append(kwargs["initargs"])
            return next(pools)

        with patch("flown.workers.ProcessPoolExecutor", side_effect=pool):
            flights = parse_kml_files(files)

        # Both pools get the databases and their fingerprint (see init_worker)
        assert len(initargs) == 2
        assert initargs[1] == initargs[0]
        assert len(initargs[1]) == 4
        assert len(flights) == 2
        assert [flight.metadata["filename"] for flight in flights] == [
            "1_DEAGJ_DA20.kml",
            "2_DEAGJ_DA20.kml",
        ]
        assert "parsing the 2 remaining file(s) one at a time" in (
            capsys.readouterr().err
        )

    def test_a_file_that_crashes_its_own_worker_is_named(self, tmp_path):
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml")
        with (
            patch(
                "flown.workers.ProcessPoolExecutor",
                FakeExecutor(BrokenProcessPool("crashed")),
            ),
            pytest.raises(FlownError, match=r"crashed on .*1_DEAGJ_DA20"),
        ):
            parse_kml_files([kml_file])

    def test_pipeline_error_in_a_worker_stops_the_run(self, tmp_path, capsys):
        """An error that is not about one file (the airport database) is fatal."""
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml")
        executor = FakeExecutor(FlownError("Airport database unavailable"))
        with (
            patch("flown.workers.ProcessPoolExecutor", executor),
            pytest.raises(FlownError, match="Airport database unavailable"),
        ):
            parse_kml_files([kml_file])
        assert executor.cancelled
        assert "Traceback" not in capsys.readouterr().err

    def test_a_pool_that_cannot_start_parses_here(self, tmp_path, caplog):
        """No semaphores in a sandbox: the files are parsed all the same."""
        files = [write_kml(tmp_path / f"{i}_DEAGJ_DA20.kml") for i in (1, 2)]
        with patch(
            "flown.workers.ProcessPoolExecutor",
            MagicMock(side_effect=OSError("no semaphores")),
        ):
            flights = parse_kml_files(files)

        assert len(flights) == 2
        assert "going on in this process" in caplog.text

    def test_a_worker_out_of_memory_parses_one_file_at_a_time(self, tmp_path):
        """The retry runs each file alone, in a worker of its own."""
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml")
        pools = [FakeExecutor(MemoryError()), InlineExecutor()]
        with patch("flown.workers.ProcessPoolExecutor", MagicMock(side_effect=pools)):
            flights = parse_kml_files([kml_file])

        assert len(flights) == 1

    def test_a_bug_in_the_retry_fails_that_file_only(self, tmp_path, capsys):
        """After a crash, one file's bug is named as in the first pass."""
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml")
        pools = [
            FakeExecutor(BrokenProcessPool("crashed")),
            FakeExecutor(IndexError("a bug")),
        ]
        with (
            patch("flown.workers.ProcessPoolExecutor", MagicMock(side_effect=pools)),
            pytest.raises(FlownError, match=r"1 of 1 file\(s\) failed to parse"),
        ):
            parse_kml_files([kml_file])
        assert "Unexpected error processing" in capsys.readouterr().err

    def test_a_pipeline_error_in_the_retry_stops_the_run(self, tmp_path):
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml")
        pools = [
            FakeExecutor(BrokenProcessPool("crashed")),
            FakeExecutor(FlownError("Airport database unavailable")),
        ]
        with (
            patch("flown.workers.ProcessPoolExecutor", MagicMock(side_effect=pools)),
            pytest.raises(FlownError, match="Airport database unavailable"),
        ):
            parse_kml_files([kml_file])

    def test_a_file_out_of_memory_costs_no_other_parse(self, tmp_path):
        """f1 to f9 are parsed once; only f0 goes again, on its own."""
        files = [write_kml(tmp_path / f"{i}_DEAGJ_DA20.kml") for i in range(10)]
        parsed: list[str] = []

        class Pool(InlineExecutor):
            def submit(self, fn, *args):
                future: Future[object] = Future()
                if args[0] == files[0] and files[0] not in parsed:
                    parsed.append(files[0])
                    future.set_exception(MemoryError())
                else:
                    parsed.append(args[0])
                    future.set_result(fn(*args))
                return future

        with patch(
            "flown.workers.ProcessPoolExecutor",
            MagicMock(side_effect=lambda *_a, **_k: Pool()),
        ):
            flights = parse_kml_files(files)

        assert len(flights) == 10
        assert sorted(parsed) == sorted([files[0], *files])

    def test_unexpected_worker_error_is_logged(self, tmp_path, capsys):
        kml_file = write_kml(tmp_path / "1_DEAGJ_DA20.kml")
        with (
            patch(
                "flown.workers.ProcessPoolExecutor",
                FakeExecutor(RuntimeError("unexpected")),
            ),
            pytest.raises(FlownError, match=r"1 of 1 file\(s\) failed to parse"),
        ):
            parse_kml_files([kml_file])
        assert "Unexpected error processing" in capsys.readouterr().err

    def test_debug_output_from_forkserver_workers(self, tmp_path):
        """Workers start via forkserver; --debug must still show their output."""
        input_dir = tmp_path / "input"
        input_dir.mkdir()
        kml_file = write_kml(input_dir / "1_DEAGJ_DA20.kml")
        # The child process does not see the in-process network guard, so it
        # gets its own cache directory with a fresh copy of the fixture
        cache_dir = tmp_path / "cache"
        cache_dir.mkdir()
        shutil.copyfile(FIXTURE_AIRPORTS_CSV, cache_dir / "airports.csv")
        shutil.copyfile(FIXTURE_RUNWAYS_CSV, cache_dir / "runways.csv")
        result = subprocess.run(  # noqa: S603
            [
                sys.executable,
                "-m",
                "flown",
                "--debug",
                kml_file,
                "--output-dir",
                str(tmp_path / "out"),
            ],
            capture_output=True,
            text=True,
            check=False,
            cwd=Path(__file__).parent.parent,
            env={**os.environ, "FLOWN_CACHE_DIR": str(cache_dir)},
        )

        assert result.returncode == 0, result.stderr
        # Emitted by a parse worker process
        assert "DEBUG: Found 1 gx:Track element(s)" in result.stdout
        # Emitted by the parent, which loads the airport database before the pool
        assert "airports from cache" in result.stdout
        assert "Downloading" not in result.stdout
