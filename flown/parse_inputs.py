"""The first stage of a build: the input files validated, read and parsed.

From the parse cache or from the files, here or in a process pool, merged in
input order. A file that gives the export no flight fails the run, or is
left out and named with the reason for the build in the page (see
``SkippedFile``). ``--list`` reads its files through this as well.
"""

import contextlib
import gc
import pickle
import time
from concurrent.futures import as_completed
from concurrent.futures.process import BrokenProcessPool
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING

from .airport_lookup import (
    database_fingerprint,
    load_airport_database,
    load_runway_database,
    pin_runway_database,
)
from .exceptions import FlownError, InvalidInputError, KMLParseError
from .logger import logger
from .parser import load_cached_entry, parse_and_cache, parse_size
from .parser_cache import prune_stale_cache_entries
from .path_content import is_exportable_path
from .validation import validate_kml_file
from .workers import (
    WorkerPool,
    default_worker_count,
    parse_worker_count,
    processes_allowed,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator, Sequence

    from .airport_lookup import AirportRecord
    from .landings import FlightLandings
    from .types import FlightPath, FlightPathGroup, PathMetadata

__all__ = [
    "Flight",
    "ParsedFile",
    "SkippedFile",
    "UnusableInputsError",
    "load_cached",
    "no_flight_reason",
    "parse_files",
    "parse_inline",
    "parse_kml_files",
    "some_names",
    "validated_files",
]

# Files that are not in the parse cache are parsed in this process up to
# this many bytes in total, and in a process pool beyond. Starting the pool
# costs about as much as parsing 4.5 MiB of KML (4.6 MiB of data/ built in
# 890 ms either way with 16 workers; 4 MiB 15 to 20 ms faster here, 5 MiB
# 50 ms faster in the pool, with 4 workers as with 16), and 4.5 MiB take
# about 70 MB of memory to parse, which the main process can well afford.
INLINE_PARSE_MAX_BYTES = 9 * 512 * 1024
# Files the parse cache holds are read in this process, unless there is this
# much KML and at least POOLED_CACHE_MIN_WORKERS cores to read their entries
# in the pool: 3090 files (494 MB, 4.7 million points) took 3.4 s here and
# 2.0 s in 16 workers, 1030 of them (165 MB) 1.1 and 0.8 s, and 103 of them
# 0.1 s here and 0.3 s in the pool, which takes time to start.
POOLED_CACHE_MIN_BYTES = 128 * 1024 * 1024
POOLED_CACHE_MIN_WORKERS = 8
# How often a parse of many files says how far it is
PROGRESS_SECONDS = 5.0
# Why a file the parse failed on with a bug failed, as a build names it
UNEXPECTED_PARSE_ERROR = "an unexpected error while reading it"
# Why a file the parse ran out of memory on in this process failed
OUT_OF_MEMORY_PARSE_ERROR = "too large for the memory available"


@dataclass(frozen=True)
class SkippedFile:
    """An input file left out of a build that skips them, and why."""

    kml_file: str
    reason: str


class UnusableInputsError(InvalidInputError):
    """No file of a build that skips them gave a flight, with why for each."""

    def __init__(self, left_out: Sequence[SkippedFile]) -> None:
        self.left_out = left_out
        reasons = "; ".join(
            f"{Path(entry.kml_file).name}: {entry.reason}" for entry in left_out[:3]
        )
        more = f"; and {len(left_out) - 3} more" if len(left_out) > 3 else ""
        super().__init__(f"No file holds a flight to export ({reasons}{more})")


def some_names(files: Sequence[str]) -> str:
    """The names of the first files of a list, and how many more there are."""
    shown = ", ".join(Path(kml_file).name for kml_file in files[:3])
    return f"{shown} and {len(files) - 3} more" if len(files) > 3 else shown


def validated_files(
    kml_files: list[str], skipped: list[SkippedFile] | None = None
) -> list[str]:
    """The inputs that are valid KML files; raises when any of them is not.

    A file that cannot be used fails the run: a site published without one
    of the flights, and exit status 0, would hide it until someone notices
    the flight is missing. So does a file that parses but holds no flight to
    export (see ``no_flight_reason``). With ``skipped``, an invalid file is
    left out instead and named there, unless none is valid (see
    ``_usable_results``).
    """
    valid_files = []
    invalid: list[SkippedFile] = []
    for kml_file in kml_files:
        is_valid, error_msg = validate_kml_file(kml_file)
        if not is_valid:
            logger.error("  %s", error_msg)
            invalid.append(SkippedFile(kml_file, error_msg or "not a valid KML file"))
        else:
            valid_files.append(kml_file)

    if skipped is not None and invalid:
        if not valid_files:
            raise UnusableInputsError(invalid)
        skipped.extend(invalid)
    elif invalid:
        raise InvalidInputError(
            f"{len(invalid)} of {len(kml_files)} input file(s) are not valid "
            f"KML files ({some_names([entry.kml_file for entry in invalid])}, "
            "see above); fix or remove them"
        )

    # No input at all (a caller of the library; the CLI refuses it first)
    if not valid_files:
        raise InvalidInputError("No valid KML files to process!")
    return valid_files


@dataclass(frozen=True, slots=True)
class Flight:
    """One path of an input file, as the stages of a build hand it on."""

    path: FlightPath
    metadata: PathMetadata
    #: What it did at the fields, found with the parse and kept in the parse
    #: cache (see ``landings.path_landings``)
    landings: FlightLandings | None = None
    #: The path with the glitches of its altitudes smoothed over as in the
    #: whole flight, where it was trimmed (see ``export_plan.trim_paths``);
    #: None where the export smooths it
    smoothed: FlightPath | None = None


@dataclass
class ParsedFile:
    """What a parse worker sends back to the main process.

    The flat coordinate list stays in the worker: the main process only
    needs its size, which keeps the data crossing the process boundary (and
    held in the parent) to the flight paths themselves.
    """

    kml_file: str
    point_count: int = 0
    flights: list[Flight] = field(default_factory=list)
    # For a file without a path: whether a point of it has no altitude above
    # sea level (see no_flight_reason)
    altitudes_missing: bool = False
    # Why a file failed to parse, for a build that names it (_usable_results)
    error: str | None = None


def _parse_with_error_handling(
    kml_file: str, cache_path: Path | None = None
) -> ParsedFile:
    """Parse a KML file in a worker and reduce the result for the parent.

    ``cache_path`` is the parse cache entry the parent looked up and missed
    (see ``parser.load_cached_entry``); the result is stored there, with
    the landings of its paths.
    """
    try:
        (coordinates, path_groups, path_metadata), landings = parse_and_cache(
            kml_file, cache_path
        )
    except (OSError, KMLParseError) as e:
        logger.error("Error processing %s: %s", kml_file, e)
        return ParsedFile(kml_file, error=str(e))
    except ValueError, TypeError:
        # The parser turns what is wrong with a file into a KMLParseError:
        # anything else is a bug of the parse or the landings, and its
        # traceback says where
        logger.exception("Unexpected error processing %s", kml_file)
        return ParsedFile(kml_file, error=UNEXPECTED_PARSE_ERROR)
    return _parsed_file(kml_file, coordinates, path_groups, path_metadata, landings)


def _parsed_file(
    kml_file: str,
    coordinates: FlightPath,
    path_groups: FlightPathGroup,
    path_metadata: list[PathMetadata],
    landings: list[FlightLandings | None],
) -> ParsedFile:
    """The parse of a file as the parent gets it (see ``ParsedFile``)."""
    return ParsedFile(
        kml_file,
        len(coordinates),
        [
            Flight(path, metadata, found)
            for path, metadata, found in zip(
                path_groups, path_metadata, landings, strict=True
            )
        ],
        altitudes_missing=not path_groups
        and any(point.alt is None for point in coordinates),
    )


def load_cached(kml_file: str) -> ParsedFile | Path | None:
    """The parse result of a file from the parse cache.

    On a miss the cache entry to store the parse in, or None without one.
    """
    try:
        cached, cache_path = load_cached_entry(kml_file)
    except OSError:
        return None
    if cached is None:
        return cache_path
    return _parsed_file(
        kml_file,
        cached.coordinates,
        cached.path_groups,
        cached.path_metadata,
        cached.landings,
    )


def _load_or_parse(kml_file: str, _cache_path: Path | None = None) -> ParsedFile:
    """The parse of a file, from the parse cache if it has it, in a worker.

    The second argument, the cache entry of ``_parse_in_pool``, is not used:
    the worker looks the entry up itself. The collector is paused
    meanwhile, see ``_collector_paused``.
    """
    enabled = gc.isenabled()
    gc.disable()
    try:
        cached = load_cached(kml_file)
        if isinstance(cached, ParsedFile):
            return cached
        return _parse_with_error_handling(kml_file, cached)
    finally:
        if enabled:
            gc.enable()


def parse_inline(
    kml_file: str,
    cache_path: Path | None,
    parse: Callable[[str, Path | None], ParsedFile] | None = None,
) -> ParsedFile:
    """Parse a file in this process, with the error handling of a worker.

    ``parse`` is what a worker would run for it (see ``_parse_in_pool``),
    ``_parse_with_error_handling`` by default.
    """
    try:
        return (parse or _parse_with_error_handling)(kml_file, cache_path)
    except FlownError:
        raise
    # No bug: the file is too large for this process (the browser's, whose
    # memory is small), and the others may well fit
    except MemoryError:
        logger.error("Out of memory processing %s", kml_file)
        return ParsedFile(kml_file, error=OUT_OF_MEMORY_PARSE_ERROR)
    # A bug in the parser shows on this one file, with its traceback, and
    # the run reports the file as failed instead of dying without a name
    except Exception:  # noqa: BLE001
        logger.exception("Unexpected error processing %s", kml_file)
        return ParsedFile(kml_file, error=UNEXPECTED_PARSE_ERROR)


def _file_bytes(kml_files: list[str]) -> int:
    """The KML the files hold, that inside a KMZ counted uncompressed.

    The pool gates below are about the work and the memory a parse takes,
    which the document decides, not the archive (see ``parse_size``).
    """
    return sum(parse_size(kml_file) for kml_file in kml_files)


def _parse_in_pool(
    uncached: Sequence[tuple[str, Path | None]],
    record: Callable[[ParsedFile], None],
    airports: dict[str, AirportRecord],
    parse: Callable[[str, Path | None], ParsedFile] = _parse_with_error_handling,
) -> None:
    """Parse files in a process pool, handing each result to ``record``.

    ``uncached`` pairs each file with its parse cache entry (see
    ``_parse_with_error_handling``); ``parse`` is what a worker runs for
    each, ``_load_or_parse`` to look the cache up there. The workers get the
    airport and runway databases the parent loaded (see
    ``workers.init_worker``).
    """
    if not processes_allowed():
        # No worker to hand the databases to, which are not pickled for
        # nothing then: every file is parsed here (see configure_workers)
        for kml_file, cache_path in uncached:
            record(parse_inline(kml_file, cache_path, parse))
        return
    kml_files = [kml_file for kml_file, _ in uncached]
    cache_paths = dict(uncached)
    level = logger.getEffectiveLevel()
    database = pickle.dumps(airports, protocol=pickle.HIGHEST_PROTOCOL)
    # Pinned already, as the cache keys cover them (see parse_kml_files)
    runways = pickle.dumps(load_runway_database(), protocol=pickle.HIGHEST_PROTOCOL)
    # Of the two as read here, which the workers' cache keys take as well
    fingerprint = database_fingerprint()
    done: set[str] = set()
    pool_broken = False
    # The files a worker ran out of memory on, parsed again one at a time
    out_of_memory: list[str] = []
    # A pool that cannot start parses here (see WorkerPool)
    with WorkerPool(
        parse_worker_count(kml_files),
        "parsing the KML files",
        (level, database, runways, fingerprint),
    ) as executor:
        future_to_file = {
            executor.submit(parse, f, cache_paths[f]): f for f in kml_files
        }
        for future in as_completed(future_to_file):
            try:
                parsed = future.result()
            except MemoryError:
                # Out of memory while others parsed large files at the same
                # time; the other files go on
                out_of_memory.append(future_to_file[future])
                continue
            except BrokenProcessPool:
                # Usually a worker killed for running out of memory: every
                # file not parsed yet is lost with the pool
                pool_broken = True
                break
            except FlownError:
                # Not a problem of this one file (the airport database, say),
                # so every other file would fail the same way
                executor.shutdown(wait=True, cancel_futures=True)
                raise
            # As in parse_inline: one file's bug, named with its traceback
            except Exception:  # noqa: BLE001
                kml_file = future_to_file[future]
                logger.exception("Unexpected error processing %s", kml_file)
                parsed = ParsedFile(kml_file, error=UNEXPECTED_PARSE_ERROR)
            done.add(parsed.kml_file)
            record(parsed)

    if pool_broken or out_of_memory:
        remaining = [f for f in kml_files if f not in done]
        logger.warning(
            "  A parser worker process %s; parsing the %d remaining "
            "file(s) one at a time",
            "crashed" if pool_broken else "ran out of memory",
            len(remaining),
        )
        # Still in a worker: a file that is too large to parse must not take
        # the main process down with it, and one at a time names the file
        with WorkerPool(
            1,
            "parsing the KML files one at a time",
            (level, database, runways, fingerprint),
        ) as executor:
            for kml_file in remaining:
                try:
                    parsed = executor.submit(
                        parse, kml_file, cache_paths[kml_file]
                    ).result()
                except BrokenProcessPool, MemoryError:
                    raise FlownError(
                        f"A parser worker process crashed on {kml_file}, possibly "
                        "out of memory; run with --debug for details"
                    ) from None
                except FlownError:
                    raise
                # As in the pool above: one file's bug, named with its traceback
                except Exception:  # noqa: BLE001
                    logger.exception("Unexpected error processing %s", kml_file)
                    parsed = ParsedFile(kml_file, error=UNEXPECTED_PARSE_ERROR)
                record(parsed)


def _load_or_parse_here(
    valid_files: list[str],
    record: Callable[[ParsedFile], None],
    airports: dict[str, AirportRecord],
) -> None:
    """Read the parse cache in this process and parse what it misses.

    The misses are parsed here as well up to ``INLINE_PARSE_MAX_BYTES``, in
    a process pool beyond.
    """
    # The files to parse, with the cache entry to store each one in
    uncached: list[tuple[str, Path | None]] = []
    for kml_file in valid_files:
        cached = load_cached(kml_file)
        if isinstance(cached, ParsedFile):
            record(cached)
        else:
            uncached.append((kml_file, cached))

    if (
        uncached
        and _file_bytes([kml_file for kml_file, _ in uncached]) > INLINE_PARSE_MAX_BYTES
    ):
        _parse_in_pool(uncached, record, airports)
    else:
        for kml_file, cache_path in uncached:
            record(parse_inline(kml_file, cache_path))


def parse_files(
    valid_files: list[str], airports: dict[str, AirportRecord]
) -> list[ParsedFile]:
    """The parses of files, in their order, as a build reads or parses them.

    From the parse cache, and the misses here or in a process pool (see
    ``_load_or_parse_here``); ``--list`` reads its files through this.
    """
    results: list[ParsedFile] = []
    _load_or_parse_here(valid_files, results.append, airports)
    order = {kml_file: index for index, kml_file in enumerate(valid_files)}
    results.sort(key=lambda parsed: order[parsed.kml_file])
    for parsed in results:
        _mark_source(parsed)
    return results


def _mark_source(parsed: ParsedFile) -> None:
    """Name the file of its paths in their metadata (``source``).

    Two folders may hold files of one name: the duplicates tell them apart
    by it (see ``duplicates._one_file``), as ``--list`` must as the build.
    """
    for flight in parsed.flights:
        flight.metadata["source"] = parsed.kml_file


@contextlib.contextmanager
def _collector_paused() -> Iterator[None]:
    """Pause the cyclic garbage collector, and freeze what exists after.

    Parsing or loading a few million points creates as many objects, none
    of them part of a cycle, and every few hundred thousand of them the
    collector walks all of them again: at 4.7 million points that took
    close to half the time of loading the parse cache. Afterwards they live
    until the export is written, so they are frozen out of the collector's
    walks (``gc.freeze``) for the rest of the run: sampling the ground under
    them was a third slower otherwise. ``build_site`` hands
    them back to the collector when it is done.
    """
    enabled = gc.isenabled()
    gc.disable()
    try:
        yield
    finally:
        gc.freeze()
        if enabled:
            gc.enable()


def parse_kml_files(
    valid_files: list[str],
    skipped: list[SkippedFile] | None = None,
) -> list[Flight]:
    """Parse KML files and merge the results in input order.

    Files the parse cache holds are read from it in this process: a worker
    pool takes longer to start than reading them does, unless there are many
    of them (see ``POOLED_CACHE_MIN_BYTES``), when every file goes to the
    pool. Of the rest, a few small files are parsed here as well (up to
    ``INLINE_PARSE_MAX_BYTES``), anything more in a process pool.

    The input order decides the path ids, so the merge must not depend on
    which worker finished first or on the file names: two directories may
    well contain files with the same name. A file
    that fails to parse or holds no flight fails the run, or with
    ``skipped`` is left out and named there with the reason (see
    ``_usable_results``).
    """
    parse_start = time.time()
    # Load (and if needed download) the airport database once in the parent:
    # the workers get it from here instead of each reading the CSV, and the
    # cache keys below see the same database as they do
    airports = load_airport_database()
    # The runways as well: the landings of a parse are found at the fields
    # of both, and the cache keys cover both (see database_fingerprint).
    # Read once a landing is looked for, which a parse cache hit never does
    pin_runway_database()
    if not airports:
        logger.warning("No airport database: the landings are not counted")
    prune_stale_cache_entries()

    # After the databases, whose download says so itself and may take a while
    logger.info("Parsing %d KML file(s)...", len(valid_files))

    results: list[ParsedFile] = []
    said = time.monotonic()

    def record(parsed: ParsedFile) -> None:
        nonlocal said
        results.append(parsed)
        logger.debug(
            "  [%d/%d] %s", len(results), len(valid_files), Path(parsed.kml_file).name
        )
        if time.monotonic() - said >= PROGRESS_SECONDS:
            said = time.monotonic()
            logger.info("  Read %d of %d files", len(results), len(valid_files))

    with _collector_paused():
        if (
            default_worker_count() >= POOLED_CACHE_MIN_WORKERS
            and _file_bytes(valid_files) > POOLED_CACHE_MIN_BYTES
        ):
            _parse_in_pool(
                [(kml_file, None) for kml_file in valid_files],
                record,
                airports,
                _load_or_parse,
            )
        else:
            _load_or_parse_here(valid_files, record, airports)

        input_order = {kml_file: index for index, kml_file in enumerate(valid_files)}
        results.sort(key=lambda parsed: input_order[parsed.kml_file])
        parse_time = time.time() - parse_start
        usable = _usable_results(results, valid_files, skipped)
        total_points = 0
        flights: list[Flight] = []
        for parsed in usable:
            total_points += parsed.point_count
            _mark_source(parsed)
            flights.extend(parsed.flights)

    logger.info(
        "  Read %s points from %d file(s) in %.1f s",
        f"{total_points:,}",
        len(usable),
        parse_time,
    )
    return flights


def _usable_results(
    results: list[ParsedFile],
    valid_files: list[str],
    skipped: list[SkippedFile] | None,
) -> list[ParsedFile]:
    """The parses that give the export a flight, of ``results`` in order.

    A file that failed to parse, or holds no flight to export (see
    ``no_flight_reason``), fails the run: a site published without one of
    the flights would hide it until someone notices. With ``skipped`` it is
    left out instead and named there with the reason, unless no file is
    left at all: the build in the page goes on with the rest, and says
    which files it left out and why (see ``flown.browser``).
    """
    by_file = {parsed.kml_file: parsed for parsed in results}
    failed: list[SkippedFile] = []
    without_flight: list[SkippedFile] = []
    for kml_file in valid_files:
        parsed = by_file.get(kml_file)
        # A file without a result at all failed as well
        if parsed is None or parsed.error is not None:
            error = parsed.error if parsed is not None else None
            failed.append(SkippedFile(kml_file, error or "could not be read"))
            continue
        reason = no_flight_reason(parsed)
        if reason is not None:
            logger.error("%s: %s", kml_file, reason)
            without_flight.append(SkippedFile(kml_file, reason))
    left_out = {entry.kml_file for entry in failed + without_flight}
    usable = [parsed for parsed in results if parsed.kml_file not in left_out]
    if skipped is not None and usable:
        skipped.extend(failed + without_flight)
    elif skipped is not None and left_out:
        # With the files the validation left out already, in one message
        raise UnusableInputsError(skipped + failed + without_flight)
    # Every file failing is no case of its own: the line says how many, and
    # names them, as for one of many ("No coordinates found in any KML
    # files" read as if the files had parsed)
    elif failed:
        raise InvalidInputError(
            f"{len(failed)} of {len(valid_files)} file(s) failed to parse "
            f"({some_names([entry.kml_file for entry in failed])}, see above); "
            "fix or remove them"
        )
    elif without_flight:
        raise InvalidInputError(
            f"{len(without_flight)} of {len(valid_files)} file(s) hold no flight "
            f"to export ({some_names([entry.kml_file for entry in without_flight])}"
            ", see above); fix or remove them"
        )
    # Their flights build, but count for no aircraft in the filter and the
    # statistics: a name the tool exported (export.kml) says nothing
    unnamed = [
        parsed.kml_file
        for parsed in usable
        if not any(
            flight.metadata.get("aircraft_registration")
            or flight.metadata.get("aircraft_type")
            for flight in parsed.flights
        )
    ]
    if unnamed:
        logger.warning(
            "%d file(s) name no aircraft (%s): their flights belong to none; "
            "name them N_REGISTRATION_TYPE.kml, such as 1_DEHYL_DA40.kml",
            len(unnamed),
            some_names(unnamed),
        )
    return usable


def no_flight_reason(parsed: ParsedFile) -> str | None:
    """Why a file that parsed gives the export no path, None if it does.

    Such a file fails the run like one that does not parse: the site would
    be published without its flight. A path without a year or one that
    never moves is only left out while another path of the file is
    exported. A path that the export drops as a recording of a flight
    another file holds as well (see ``duplicates``) counts: the flight is
    on the site.
    """
    if not parsed.point_count:
        # A well-formed document without a single valid point
        return "no valid coordinates (no LineString, gx:Track or Point with one)"
    if not parsed.flights:
        if not parsed.altitudes_missing:
            # Every point has an altitude, so none of them was on a line of
            # two or more valid ones: a waypoint, a field marked on the map,
            # or a line of which only one point was valid
            return "no track of two or more valid points (waypoints are none)"
        return (
            "no track of two or more points with altitudes above sea level "
            "(a 2D line, such as a route plan, and a clampToGround or "
            "relativeToGround track have none)"
        )
    dated = [
        flight.path
        for flight in parsed.flights
        if flight.metadata.get("year") is not None
    ]
    if not dated:
        return "no track with a determinable year"
    if not any(is_exportable_path(path) for path in dated):
        return "every track with a year stays on one spot"
    return None
