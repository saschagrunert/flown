"""The generation pipeline: parse, deduplicate, export, then package.

The flights come from ``parse_inputs`` and what is published of them from
``export_plan``, the data files from ``data_exporter``, the page and the files
the site is made of from ``site_assets``. This module is about the order the
stages run in, what they hand each other and how a failure is reported (the
exceptions of ``exceptions``, which ``cli`` turns into its exit status).
"""

import gc
import os
import shlex
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import TYPE_CHECKING

from .aircraft import merge_aircraft_data
from .cache import cache_dir
from .data_exporter import ExportResult, export_all_data, export_needs_a_pool
from .exceptions import (
    ExportError,
    FlownError,
    InvalidInputError,
    OutputRefusedError,
)
from .export_plan import plan_export
from .logger import logger
from .parse_inputs import Flight, SkippedFile, parse_kml_files, validated_files
from .previews import (
    SITE_TITLE,
    SITE_TITLE_ENV,
    SITE_URL_ENV,
    normalize_site_title,
    normalize_site_url,
    site_description,
    write_previews,
)
from .site_assets import (
    CODE_FILES,
    FRONTEND_DIR,
    SITE_FILE_PATTERNS,
    SITE_FILES,
    build_time,
    missing_build_files,
    package_assets,
    render_html,
    warn_about_a_stale_bundle,
)
from .site_output import (
    STABLE_MTIMES_ENV,
    SiteOutput,
    day_start,
    refuse_busy_output,
)
from .validation import foreign_site_files, validate_output_dir
from .workers import start_worker_server

if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence

    from .geometry import CoordinateExtent
    from .terrain import TileSource

__all__ = [
    "BuildOptions",
    "FlightDataExport",
    "build_site",
    "export_flight_data",
    "foreign_output_error",
    "preflight",
]


def _serve_hint(output_file: str | Path) -> str:
    """How to view a site: it only works over HTTP, not opened from disk.

    The command serves the site's directory, as usage.md has it: a plain
    ``python -m http.server`` would serve the directory it runs in.
    """
    site_dir = shlex.quote(str(Path(output_file).parent))
    return (
        "View it over HTTP: python -m http.server 8000 --bind 127.0.0.1 -d "
        f"{site_dir}, then open http://127.0.0.1:8000/"
    )


@dataclass(frozen=True)
class BuildOptions:
    """How a site is built, beyond its inputs and where it goes."""

    #: Where the ground under the flights comes from (see ``flown.terrain``).
    #: None leaves it out of the year files; the command line passes
    #: ``TerrariumTiles`` unless told not to
    terrain: TileSource | None = None
    #: Replace the files of a site that no earlier run wrote (an
    #: ``index.html`` of its own, see ``foreign_output_error``), which is
    #: refused otherwise
    force: bool = False
    #: The public address of the site, which its link preview images are
    #: named by (see ``previews``). None takes it from ``FLOWN_SITE_URL``, and
    #: without either the pages go without images
    site_url: str | None = None
    #: What the site is called in the tab and the previews. None takes it from
    #: ``FLOWN_SITE_TITLE``, and without either it is called Flown
    site_title: str | None = None
    #: Ask search engines not to index the site (a robots meta tag in the page)
    private: bool = False
    #: Leave out the ground of every flight before its takeoff and after its
    #: landing, and its points within that many metres of where the rest
    #: starts and ends (see ``geometry.trim_span``): the taxiing, and the spot
    #: the aircraft is parked on
    trim_ends: float = 0


def _resolved(options: BuildOptions) -> BuildOptions:
    """``options`` checked, with the address and the title of the environment.

    Raises ``InvalidInputError`` for those no site can be built with.
    """
    if options.trim_ends < 0:
        raise InvalidInputError(
            f"trim_ends must not be negative, not {options.trim_ends}"
        )
    site_url, site_title = options.site_url, options.site_title
    try:
        site_url = normalize_site_url(
            site_url if site_url is not None else os.environ.get(SITE_URL_ENV)
        )
    except ValueError as e:
        raise InvalidInputError(str(e)) from None
    return replace(
        options,
        site_url=site_url,
        site_title=normalize_site_title(
            site_title if site_title is not None else os.environ.get(SITE_TITLE_ENV)
        ),
    )


def _export_site(
    flights: Sequence[Flight],
    output_file: Path,
    data_dir: Path,
    options: BuildOptions,
    aircraft_data: dict[str, str] | None = None,
) -> ExportResult:
    """Export the data, render the page and package its assets.

    Everything is staged first and published at the end (see ``SiteOutput``),
    so a failure at any step leaves the previous site in the output as it was.
    ``options`` are those of ``build_site``, resolved (see ``_resolved``).
    """
    site_title = options.site_title or SITE_TITLE
    # The workers of the export fork from a process that imports the
    # package first, while this one plans (see start_worker_server)
    if export_needs_a_pool(flights):
        start_worker_server()
    plan = plan_export(flights, trim_metres=options.trim_ends)

    data_dir_name = data_dir.name
    # Read once: the day of map_config.js and that of the file times are
    # the same, and an invalid SOURCE_DATE_EPOCH is reported once
    built_at = build_time()
    with SiteOutput(
        output_file.parent,
        data_dir,
        SITE_FILES,
        SITE_FILE_PATTERNS,
        stable_mtimes=os.environ.get(STABLE_MTIMES_ENV) == "1",
        build_day=day_start(built_at),
        code_files=CODE_FILES,
    ) as site:
        result = export_all_data(plan, site.data_stage, aircraft_data, options.terrain)
        # The page opens on the latest year, see resolveYearSelection
        render_html(
            site.site_stage / output_file.name,
            max(result.years, default=None),
            options.site_url,
            options.private,
            site_title,
            site_description(len(result.flights), result.years),
        )
        package_assets(
            site.site_stage,
            plan.extent,
            data_dir_name,
            plan.countries,
            built_at,
            result.years,
            site_title,
        )
        write_previews(
            site.site_stage,
            [flight.path for flight in plan.flights],
            result.flights,
            options.site_url,
            site_title,
        )

        logger.info("Publishing the site to %s", output_file.parent)
        site.publish(result.years)

    return result


def foreign_output_error(output_file: str | Path, data_dir: str | Path) -> str | None:
    """Why a run must not write into the output directory, None when it may.

    It may not when it would replace files there that no earlier run wrote
    (see ``validation.foreign_site_files``).
    """
    output = Path(output_file)
    found = foreign_site_files(
        output.parent, data_dir, [output.name, *SITE_FILES], SITE_FILE_PATTERNS
    )
    if not found:
        return None
    return (
        f"Refusing to replace {len(found)} file(s) in {output.parent} that no "
        f"earlier run of flown wrote, such as {found[0]}: choose another "
        "output directory, or pass --force to replace them"
    )


def preflight(
    output_file: str | Path,
    data_dir: str | Path,
    inputs: Sequence[str | Path],
    force: bool = False,
) -> None:
    """Refuse a run that could not make a site, before it writes anything.

    Raises ``InvalidInputError`` for a page that is no ``index.html``, which
    is the one name ``SiteOutput`` publishes a site under,
    ``OutputRefusedError`` for an output directory that overlaps the
    ``inputs`` or contains the private cache, a data directory the page
    could not reach and files of a site no earlier run wrote (unless ``force``, see
    ``foreign_output_error``), and ``FlownError`` when another run is writing
    there or the bundles are missing, which would make a page without its
    application.
    """
    if Path(output_file).name != "index.html":
        raise InvalidInputError(
            f"The page of a site is always index.html, not {Path(output_file).name}"
        )
    output_dir = Path(output_file).resolve().parent
    if Path(data_dir).resolve().parent != output_dir:
        raise OutputRefusedError(
            f"The data directory {data_dir} must be directly inside the output "
            f"directory {output_dir}, where the page looks for it"
        )
    is_safe, error_msg = validate_output_dir(output_dir, inputs)
    if not is_safe:
        raise OutputRefusedError(error_msg or "Unsafe output directory")
    caches = cache_dir()
    if caches.resolve().is_relative_to(output_dir):
        raise OutputRefusedError(
            f"The cache directory {caches} must be outside the output "
            f"directory {output_dir}: it holds the original flight dates and positions"
        )
    foreign = None if force else foreign_output_error(output_file, data_dir)
    if foreign:
        raise OutputRefusedError(foreign)
    refuse_busy_output(output_dir)
    missing = missing_build_files()
    if missing:
        more = f" and {len(missing) - 1} more" if len(missing) > 1 else ""
        # Without the sources this is the installed package, which a build
        # in the checkout does not change
        build = (
            "run 'npm run build' to generate it"
            if FRONTEND_DIR.is_dir()
            else "run 'npm run build' in the checkout, then 'pip install .' again"
        )
        raise FlownError(
            f"Built frontend file not found: {missing[0]}{more} ({build}); "
            "the input files were left unchanged"
        )


def _export_failed(e: Exception) -> ExportError:
    """The one-line error for a failed export; a bug's traceback under --debug."""
    if not isinstance(e, OSError | FlownError):
        # A ValueError or RuntimeError is a bug as often as bad input, and
        # the line printed says nothing of where it was raised
        logger.debug("Export failed", exc_info=e)
    return ExportError(f"Export failed: {e}")


@dataclass(frozen=True)
class FlightDataExport:
    """What ``export_flight_data`` wrote, and what the map opens on."""

    years: list[int]
    extent: CoordinateExtent
    airports: int
    flights: int
    # The files left out, with the reason, where the export skips them
    skipped: list[SkippedFile] = field(default_factory=list)


def export_flight_data(
    kml_files: list[str],
    data_dir: str | Path,
    aircraft_files: Sequence[Path] = (),
    terrain: TileSource | None = None,
    skip_unusable: bool = False,
    flags: Iterable[str] | None = None,
) -> FlightDataExport:
    """Write the data files of the flights into ``data_dir``, and nothing else.

    The page in the browser builds the flights someone drops on it this way
    (see ``flown.browser``): it has the page already, and needs the year
    files and the two index files of those flights, as ``export_all_data``
    writes them, plus the extent the map is fitted to, which
    ``map_config.js`` carries for a published site. ``data_dir`` is expected
    to be empty or missing. The inputs are validated and parsed as
    ``build_site`` does, and raise the same errors; with
    ``skip_unusable``, a file that cannot be used is left out instead and
    named in the result, as long as another one gives a flight. ``flags``
    are the country codes the page has a flag for, None for those of this
    checkout (see ``plan_export``).
    """
    skipped: list[SkippedFile] | None = [] if skip_unusable else None
    valid_files = validated_files(kml_files, skipped)
    try:
        try:
            flights = parse_kml_files(valid_files, skipped)
        except (ValueError, OSError) as e:
            raise ExportError(str(e)) from e
        plan = plan_export(flights, flags)
        aircraft_data = (
            merge_aircraft_data(list(aircraft_files)) if aircraft_files else None
        )
        try:
            result = export_all_data(plan, data_dir, aircraft_data, terrain)
        except InvalidInputError:
            raise
        except (ValueError, RuntimeError, OSError, FlownError) as e:
            raise _export_failed(e) from e
        return FlightDataExport(
            years=result.years,
            extent=plan.extent,
            airports=len(plan.unique_airports),
            flights=len(plan.selection.exported()),
            skipped=skipped or [],
        )
    finally:
        gc.unfreeze()


def build_site(
    kml_files: list[str],
    output_file: str = "index.html",
    data_dir: str = "data",
    aircraft_files: Sequence[Path] = (),
    options: BuildOptions | None = None,
) -> ExportResult:
    """Generate the site: the page, its assets and the data files.

    Returns what the export produced. Raises ``InvalidInputError`` for
    inputs that cannot make a site (a missing or invalid KML file, one
    without a flight, a relative ``site_url``, an ``output_file`` not named
    ``index.html``), ``OutputRefusedError`` for an output directory it must
    not write, ``ExportError`` when writing the site failed on the way, and
    ``FlownError`` for the rest (a missing bundle, a required database or
    tile that is unavailable). A previous site in the output is then left as
    it was.

    ``options`` are the defaults of ``BuildOptions`` unless given.
    """
    options = _resolved(options or BuildOptions())

    # Stage 0: Refuse a run that could not make a site
    preflight(output_file, data_dir, [*kml_files, *aircraft_files], options.force)
    warn_about_a_stale_bundle()

    # Stage 1: Validate and parse
    valid_files = validated_files(kml_files)

    try:
        try:
            flights = parse_kml_files(valid_files)
        except (ValueError, OSError) as e:
            raise ExportError(str(e)) from e

        # Stage 2: Export the data, the page and the assets
        aircraft_data = (
            merge_aircraft_data(list(aircraft_files)) if aircraft_files else None
        )
        try:
            result = _export_site(
                flights, Path(output_file), Path(data_dir), options, aircraft_data
            )
        except InvalidInputError, OutputRefusedError:
            raise
        except (ValueError, RuntimeError, OSError, FlownError) as e:
            raise _export_failed(e) from e

        logger.info("  %s", _serve_hint(output_file))
        return result
    finally:
        # The parsed flights go back to the collector (see
        # parse_inputs.parse_kml_files)
        gc.unfreeze()
