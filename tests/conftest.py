"""Pytest configuration and shared fixtures for flown tests.

The cache directory is redirected to one of the session, and then of each test,
through the production ``FLOWN_CACHE_DIR`` setting. A small fixture airports.csv
and the runways.csv of its airports are installed there so no test needs the
network, and any attempt to download either database or an elevation tile
fails loudly. ``FLOWN_SITE_URL`` and ``FLOWN_SITE_TITLE`` are cleared for every test.
"""

import json
import os
import shutil
import tempfile
import time
from concurrent.futures import Future
from pathlib import Path
from unittest.mock import patch

import pytest
from hypothesis import settings

# The functions under property tests take microseconds, but a GC pause or a
# busy CI runner (the suite runs under xdist) can still trip the default
# 200 ms deadline and report a flaky test; without it Hypothesis only
# reports failing examples. CI replays the same examples on every run
# (derandomize, as Hypothesis's own "ci" profile does): one drawn there by
# chance would fail a pull request that did not touch the code it found
# wrong, or hold back the flights of a push to main. New examples are drawn
# by the weekly run instead (the properties job of test.yml, with
# FLOWN_HYPOTHESIS_EXPLORE=1), ten times as many for a test that sets no
# number of its own, with nothing to remember them in but the blob it
# prints to reproduce a failure; the examples found that way are pinned
# with @example in the tests. A local run draws new ones every time, and
# keeps those that failed in .hypothesis/.
EXPLORE_ENV = "FLOWN_HYPOTHESIS_EXPLORE"
settings.register_profile("no-deadline", deadline=None)
settings.register_profile(
    "fixed-ci",
    parent=settings.get_profile("no-deadline"),
    derandomize=True,
    database=None,
    print_blob=True,
)
settings.register_profile(
    "explore",
    parent=settings.get_profile("no-deadline"),
    derandomize=False,
    database=None,
    print_blob=True,
    max_examples=1000,
)
if os.environ.get(EXPLORE_ENV) == "1":
    settings.load_profile("explore")
elif os.environ.get("CI") or os.environ.get("GITHUB_ACTIONS"):
    settings.load_profile("fixed-ci")
else:
    settings.load_profile("no-deadline")

_TEST_CACHE_DIR: Path | None = None

FIXTURE_AIRPORTS_CSV = Path(__file__).parent / "fixtures" / "airports.csv"
FIXTURE_RUNWAYS_CSV = Path(__file__).parent / "fixtures" / "runways.csv"


def parse_kml_file(kml_file, cache_path=None):
    """Parse a KML file, without the cache, into ``(coordinates, paths, metadata)``.

    The result is stored in the cache entry ``cache_path`` with the landings
    of its paths, as a build stores it (see ``parse_inputs.parse_inline``).
    """
    from flown.parser import parse_and_cache

    return parse_and_cache(kml_file, cache_path)[0]


def parse_kml_coordinates(kml_file):
    """Parse a KML file as the pipeline does, from the parse cache if it has it."""
    from flown.parser import load_cached_entry

    cached, cache_path = load_cached_entry(kml_file)
    if cached is not None:
        return cached.coordinates, cached.path_groups, cached.path_metadata
    return parse_kml_file(kml_file, cache_path)


class FlatTiles:
    """Ground at one elevation everywhere, without any tile (a TileSource).

    With a flat model the ground of a flight is the line between its fields,
    as the page draws it without a ground column.
    """

    def __init__(self, elevation_m=0.0):
        self.elevation_m = elevation_m

    def pixels(self, wanted):
        from array import array

        return {
            tile: array("d", [self.elevation_m]) * len(indices)
            for tile, indices in wanted.items()
        }


class FakeExecutor:
    """A ProcessPoolExecutor stand-in whose futures fail with a given error."""

    def __init__(self, error):
        self.error = error
        self.cancelled = False

    def __call__(self, *args, **kwargs):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def submit(self, fn, *args):
        future: Future[object] = Future()
        future.set_exception(self.error)
        return future

    def shutdown(self, wait=True, cancel_futures=False):
        self.cancelled = self.cancelled or cancel_futures


class InlineExecutor(FakeExecutor):
    """A ProcessPoolExecutor stand-in that runs the work in the test process."""

    def __init__(self):
        super().__init__(None)

    def submit(self, fn, *args):
        future: Future[object] = Future()
        future.set_result(fn(*args))
        return future


# Set by a copy of the repository whose data/ holds flights of its own (see
# doc/hosting.md): the tests written against the flights of this one are
# skipped there rather than failing its every build
OWN_FLIGHTS_ENV = "FLOWN_OWN_FLIGHTS"


def pytest_collection_modifyitems(config, items):
    """Skip the tests marked ``repo_data`` with ``FLOWN_OWN_FLIGHTS=1``."""
    if os.environ.get(OWN_FLIGHTS_ENV) != "1":
        return
    skip = pytest.mark.skip(reason=f"{OWN_FLIGHTS_ENV}=1: data/ holds other flights")
    for item in items:
        if item.get_closest_marker("repo_data"):
            item.add_marker(skip)


def pytest_configure(config):
    """Point the cache at a private directory, for the fixtures of the session."""
    # Set once per session, before any test runs, and read at its end
    global _TEST_CACHE_DIR  # noqa: PLW0603
    _TEST_CACHE_DIR = Path(tempfile.mkdtemp(prefix="flown_test_"))
    os.environ["FLOWN_CACHE_DIR"] = str(_TEST_CACHE_DIR)


def missing_frontend_build():
    """The files of `npm run build` that flown/static/ lacks.

    Read at call time, from the module, like ``missing_build_files`` does.
    """
    from flown import site_assets

    built = (
        *(f"css/{name}" for name in site_assets.CSS_FILES),
        *(f"vendor/{name}" for name in site_assets.VENDOR_FILES),
    )
    return [
        *(bundle.name for bundle in site_assets.BUNDLE_FILES if not bundle.is_file()),
        *(name for name in built if not (site_assets.STATIC_DIR / name).is_file()),
    ]


def pytest_terminal_summary(terminalreporter, exitstatus, config):
    """Say why a run failed when the frontend was never built.

    Every test that builds a site fails without the bundles, each with an
    error of its own (the export returns False, a fixture finds no
    index.html); one line here names the cause and the fix.
    """
    if exitstatus == pytest.ExitCode.OK:
        return
    missing = missing_frontend_build()
    if missing:
        terminalreporter.write_sep("=", "the frontend is not built", red=True)
        terminalreporter.write_line(
            f"flown/static/ lacks {', '.join(missing)}. The tests that "
            "build a site need them: run `npm run build` first (`make test` "
            "does)."
        )


def pytest_unconfigure(config):
    """Clean up the private cache directory after all tests complete."""
    if _TEST_CACHE_DIR and _TEST_CACHE_DIR.exists():
        shutil.rmtree(_TEST_CACHE_DIR, ignore_errors=True)
    os.environ.pop("FLOWN_CACHE_DIR", None)


def _install_airport_fixtures(directory):
    now = time.time()
    for fixture in (FIXTURE_AIRPORTS_CSV, FIXTURE_RUNWAYS_CSV):
        cached = directory / fixture.name
        shutil.copyfile(fixture, cached)
        os.utime(cached, (now, now))


def cached_in(directory):
    """Use ``directory`` as the cache directory, for a ``with``."""
    return patch.dict(os.environ, {"FLOWN_CACHE_DIR": str(directory)})


@pytest.fixture(scope="session", autouse=True)
def airport_fixture_csv():
    """Install the fixture airports.csv and runways.csv as the (fresh) cache."""
    assert _TEST_CACHE_DIR is not None
    _install_airport_fixtures(_TEST_CACHE_DIR)


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    """Fail loudly if anything tries to download the airport database or tiles.

    An AssertionError is none of the errors the elevation tile download
    degrades on, so it fails the test from the download thread.
    """

    def _refuse(*args, **kwargs):
        raise AssertionError("Unexpected network access in tests")

    monkeypatch.setattr("flown.airport_lookup.urlopen", _refuse)
    # The tiles are fetched over a connection of http.client, not urlopen
    monkeypatch.setattr("flown.terrain_fetch.HTTPSConnection", _refuse)


@pytest.fixture(autouse=True)
def no_site_url(monkeypatch):
    """No site URL from the shell: with one, every build would draw images.

    The tests of the link previews set their own.
    """
    monkeypatch.delenv("FLOWN_SITE_URL", raising=False)
    monkeypatch.delenv("FLOWN_SITE_TITLE", raising=False)


@pytest.fixture(autouse=True)
def no_old_names(monkeypatch, tmp_path_factory):
    """No kml-heatmap cache or variable of the machine the tests run on.

    The command line warns about them (see cli._warn_about_old_names), which
    every test of its output would see on a machine that has them.
    """
    for name in [name for name in os.environ if name.startswith("KML_HEATMAP_")]:
        monkeypatch.delenv(name)
    missing = tmp_path_factory.getbasetemp() / "no-kml-heatmap-cache"
    monkeypatch.setattr("flown.cli._old_cache_dir", lambda: missing)


@pytest.fixture(autouse=True)
def no_worker_limit(monkeypatch):
    """Lift the cap on workers, and allow processes, again after each test.

    It is one setting per process, which ``--jobs`` and the browser build
    set, and a test that set it left every later test of its pytest worker
    with one worker, failing those that count them in a random order.
    """
    monkeypatch.setattr("flown.workers._worker_limit", None)
    monkeypatch.setattr("flown.workers._processes_allowed", True)


@pytest.fixture(autouse=True)
def private_caches(monkeypatch, tmp_path_factory):
    """Give every test a cache directory of its own, with the fixture databases.

    Entries are keyed by what they were made of, so two tests writing the
    same KML file would otherwise share an entry and skip the parse (and its
    log output) depending on the order they run in, and a test that changes
    how a database is read, or which recordings are one flight, would read
    what another test kept of the same input.
    """
    directory = tmp_path_factory.mktemp("cache")
    _install_airport_fixtures(directory)
    monkeypatch.setenv("FLOWN_CACHE_DIR", str(directory))
    return directory


@pytest.fixture(autouse=True)
def reset_airport_cache():
    """Forget the databases this process loaded, around each test."""
    import flown.airport_lookup as airport_lookup_module

    airport_lookup_module.databases.reset()
    yield
    airport_lookup_module.databases.reset()


#: How many times larger the large input of :func:`growth` is than the small one
GROWTH_FACTOR = 8

#: The most :func:`growth` may come to for work that is linear in its input.
#: Linear work comes to about GROWTH_FACTOR (constant costs bring it below),
#: quadratic work to its square, 64: a regex that backtracked from every
#: position of a long run measured 60 here.
LINEAR_GROWTH = 2.5 * GROWTH_FACTOR


def growth(run, make, small, repeats=3):
    """How much longer ``run(make(n))`` takes for a GROWTH_FACTOR times larger ``n``.

    A guard against catastrophic backtracking that holds on any machine: a
    fixed number of seconds failed on a CI runner busy with other work,
    which slows the small input and the large one alike and leaves their
    ratio as it is. The time counted is that of the processor for this
    process, which the other processes of a busy machine (the workers of
    ``pytest -n auto`` among them) do not add to as they do to the time on
    the clock: that ratio came to 22 for a linear scan. The two inputs are
    timed in turn, ``repeats`` times each, so a stretch of load slows both,
    and the fastest run of each counts.
    """
    texts = (make(small), make(small * GROWTH_FACTOR))
    fastest = [float("inf")] * len(texts)
    for _ in range(repeats):
        for i, text in enumerate(texts):
            started = time.process_time()
            run(text)
            fastest[i] = min(fastest[i], time.process_time() - started)
    return fastest[1] / fastest[0]


def parse_data(path):
    """The payload of a data file of the site."""
    return json.loads(Path(path).read_text(encoding="utf-8"))


@pytest.fixture(name="parse_data")
def parse_data_fixture():
    """The ``parse_data`` helper as a fixture."""
    return parse_data


def segments_by_id(year_file):
    """The segments of a parsed year file, one entry per path id as a string.

    The file lays them out column by column across its paths (see
    ``tests.codec.split_segments``); a test reads one path at a time.
    """
    from tests.codec import split_segments

    return {str(path_id): entry for path_id, entry in split_segments(year_file).items()}


def decoded_segments(entry):
    """A segments entry of a year file as the frontend reads it.

    The rows on disk are scaled integers stored as differences, column
    by column (see
    ``flown.segment_codec``). Tests that care about the values rather
    than the encoding go through here.
    """
    from flown.segment_codec import COORDINATE_SCALE
    from tests.codec import decode_rows

    start = [value / COORDINATE_SCALE for value in entry["start"]]
    return start, decode_rows(entry["start"], entry["columns"])


@pytest.fixture
def decode_entry():
    """Fixture form of :func:`decoded_segments`."""
    return decoded_segments


#: The modules of the package whose code cannot change what a cache entry
#: holds: where it is kept, what is logged and which errors are raised
WITHOUT_EFFECT_MODULES = frozenset({"__init__", "cache", "exceptions", "logger"})


def package_imports(*modules):
    """``modules`` and every module of the package they import, by name."""
    import ast

    package = Path(__file__).parent.parent / "flown"
    seen: set[str] = set()
    pending = list(modules)
    while pending:
        module = pending.pop()
        if module in seen:
            continue
        seen.add(module)
        tree = ast.parse((package / f"{module}.py").read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.level == 1:
                pending.extend(
                    [node.module]
                    if node.module
                    else [alias.name for alias in node.names]
                )
    return {module for module in seen if (package / f"{module}.py").is_file()}


@pytest.fixture(autouse=True)
def _log_to_stdout():
    """Put the log back on stdout after a test that ran ``--list``.

    The command line moves it to stderr for the process, and the tests run in
    a random order: the next one to read the log found nothing on stdout.
    """
    from flown.logger import set_info_stream

    yield
    set_info_stream("stdout")


def flights_of(paths, metadata, landings=None, smoothed=None):
    """The flights of paths built by hand, as the parse hands them on."""
    from flown.parse_inputs import Flight

    none = [None] * len(paths)
    return [
        Flight(*columns)
        for columns in zip(
            paths, metadata, landings or none, smoothed or none, strict=True
        )
    ]


def place_airports(paths, metadata):
    """``published_airports`` of every path, with the markers put in ``metadata``."""
    from flown.export_plan import published_airports

    flights = flights_of(paths, metadata)
    airports = published_airports(flights, list(range(len(flights))), 0)
    metadata[:] = [flight.metadata for flight in flights]
    return airports


def export_all(
    paths, metadata, airports, output_dir, available_flags=(), smoothed=None, **keys
):
    """``export_all_data`` of paths built by hand, as the pipeline calls it."""
    from flown.data_exporter import export_all_data
    from flown.export_plan import ExportPlan, select_exported_paths
    from flown.geometry import CoordinateExtent
    from flown.landings import path_landings
    from flown.path_content import is_exportable_path

    flights = flights_of(paths, metadata, path_landings(paths), smoothed)
    plan = ExportPlan(
        flights=flights,
        selection=select_exported_paths(
            flights, [is_exportable_path(path) for path in paths]
        ),
        extent=CoordinateExtent(0, 0, 0, 0),
        unique_airports=airports,
        countries=[],
        available_flags=list(available_flags),
    )
    return export_all_data(plan, output_dir, **keys)
