# Usage

How to run the generator: the file names it reads, the aircraft models, the
Makefile, the container image and the Python package, and every command-line
option. The [README](../README.md#quick-start) has the requirements and the
quick start, [Adding flights](adding-flights.md) the workflow for a new flight,
and [Troubleshooting](troubleshooting.md) says what to do when one does not come
out as expected.

## KML file naming convention

The tool detects and supports **two KML filename formats**. The extension is
matched case-insensitively (`.kml` and `.KML`).

### SkyDemon format

```text
N_REGISTRATION_TYPE.kml
```

**Example:** `1_DEHYL_DA40.kml`

Where:

- `N` - Sequential flight number (e.g., `1`, `42`, `87`)
- `REGISTRATION` - Aircraft registration without hyphen. The hyphen is restored
  from a table of ICAO registration prefixes (`DEHYL` becomes `D-EHYL`, `OEAKI`
  becomes `OE-AKI`)
- `TYPE` - Aircraft type designator (e.g., `DA40`, `C172`), see below

A registration has to look like one (capitals and digits, at least one letter);
a name such as `2025_summer_trip.kml` names no aircraft. It is published with
every flight, so it also has to start with an ICAO nationality mark: the part
before its hyphen, or any mark it starts with when written without one (`DEHYL`,
`OEAKI`, `9HABC`, `VH-ABC`). A mark of one character takes as many after it as
that state gives (four for `D`, `F`, `G`, `I`, `M`, `C` and `2`, three for `Z`,
three or four for `P`, three to five for `B`), and a US registration is `N` with
a digit other than zero and at most two letters at the end (`N12345`, `N123AB`).
Anything else (`1_ANNA_DA40.kml`, `1_MIKE_DA40.kml`) is dropped with a warning
and the type stays; a name that happens to have the shape of a registration
(`DAVID`, D-AVID) still passes. A name with more than three parts
(`7_DEAGJ_DA20_copy.kml`) keeps the first three and drops the rest with a
warning. Flight dates are not included in filenames for privacy.

The hyphen is restored for these nationality prefixes: `2`, `4O`, `5B`, `9A`,
`9H`, `CS`, `D`, `E7`, `EC`, `EI`, `ES`, `EW`, `F`, `G`, `HA`, `HB`, `I`, `LN`,
`LX`, `LY`, `LZ`, `M`, `OE`, `OH`, `OK`, `OM`, `OO`, `OY`, `PH`, `S5`, `SE`,
`SP`, `SX`, `TC`, `TF`, `UR`, `YL`, `YR`, `YU`, `Z3` and `ZA`. For a prefix not
in the list, write the registration with its hyphen in the file name
(`3_VH-ABC_C172.kml`); without it the registration is used as written. Files are
numbered sequentially in chronological order and processed in numeric order.

The type is published, so only an aircraft type designator is taken, in any case
and published in capitals (`da40` becomes `DA40`): a base of up to six letters
and digits that starts with a letter (`DA40`, `EC135`, `DA40NG`, `PA`), then at
most two hyphen groups, each starting with a digit (`PA-28-181`, `DR400-180`,
`G-109B`) or a variant of one or two letters right after a digit (`DA40-NG`),
and a digit somewhere in it. Of the types of letters alone, only the ICAO
designators for aircraft without a designator of their own are taken (`GLID`,
`ULAC`, `BALL`, `GYRO`, `SHIP`, `UHEL`, `PARA`, `ZZZZ`); any other is dropped
with a warning, a real designator as well as a name (`ANNA`), and so is anything
else (`DA40 with Anna`, `DA40-ANNA`).

Nor are times of day or weekdays: the type is published, so a `TYPE` that is one
(`1_DEHYL_1513h.kml`, `1_DEHYL_15h13.kml`, `1_DEHYL_Saturday.kml`) is left out
of the site, like a date (`1_DEHYL_2026-08-16.kml`), and
`make check-obfuscation` fails on the name. A type that names a day, a week, a
part of the year or an hour with the shape of a designator (`SAT16`, `SAT-16`,
`FRI13`, `LUN16`, `W33`, `W33-2`, `Q3`, `Q326`, `H2`, `AM10`) is dropped with a
warning as well; `DO27`, `MI8`, `W3`, `Q400` and `H125` stay. A day and a month
after a type and its hyphen are taken out of it (`DA20-2608` and `DA20-16-08`
are `DA20`, `PA-28-1608` is `PA-28`), and the check fails on the name; groups of
four digits that are no day and month stay (`A350-1000`).

### Charterware format

```text
YYYY-MM-DD_HHMMh_REGISTRATION_ROUTE.kml
```

**Example:** `2026-01-12_1513h_OE-AKI_LOAV-LOAV.kml`

Where:

- `YYYY-MM-DD` - Flight date with hyphens (validated)
- `HHMMh` - Flight time with 'h' suffix (validated)
- `REGISTRATION` - Aircraft registration with hyphen (e.g., `OE-AKI`, `D-EXYZ`)
- `ROUTE` - Route in DEPARTURE-ARRIVAL format (e.g., `LOAV-LOAV`, `EDDF-EDDM`)

The flight date used for the year filter is taken from the file's contents (the
`<description>` element, for a file without timestamps), never from the
filename. The year is that of the UTC time: a flight in the first hours of
January 1st east of Greenwich counts to the year before. Neither the date nor
the time of the name reaches the site.

Obfuscating the files renames them (see
[Privacy](privacy.md#obfuscating-the-kml-files-themselves)): the date becomes
January 1st of the same year and the time slot a sequence number per year and
directory, written as a time (`0000h`, `0001h`, ..., `0059h`, `0100h`). The
example becomes `2026-01-01_0000h_OE-AKI_LOAV-LOAV.kml`, and the next flight of
2026 in the same directory `2026-01-01_0001h_...`. Files are numbered in the
order of their original names, after the highest number already present, so the
names keep sorting in flight order. An existing file is never replaced.

**Note:** Charterware KML files do not include per-point timestamps. As
coordinates are not at fixed intervals, the tool does not attempt to infer
timing or speed data for Charterware files. The Groundspeed layer and the flight
time statistics are unavailable when viewing Charterware-only data. Altitude
visualization, path selection, and all other features remain available.

### Why these formats

The filename formats enable:

- **Aircraft filtering** - Filter map by specific aircraft registration
- **Per-aircraft statistics** - View distance and flight time per aircraft
- **Aircraft model lookup** - Full model names from `aircraft.json`
- **Route information** - Charterware files include departure and arrival
  airports

Without these formats, files will still be processed and paths will be
displayed, and they count towards the totals, but they belong to no aircraft:

- They are not in the aircraft filter, and selecting an aircraft hides them
- They appear in no per-aircraft statistics
- No aircraft model is looked up for them

## Aircraft model data

Model names are public. The exporter strips recognized dates and times from
them, but you should still check the labels for private notes.

Aircraft model names are resolved from an `aircraft.json` file, a manually
maintained mapping of registrations (written as the map shows them; a key
without the hyphen, `DEHYL`, is read as `D-EHYL`) to full model names. The file
is looked up in the directory of every input file and in each directory above it
up to the directory given on the command line, so an `aircraft.json` in `data/`
covers the flights in `data/2025/` as well. The files found are merged into one
list that applies to every flight, wherever it lies. When two of them name the
same registration, a file in a subdirectory wins over one in a directory above
it, for the flights outside that subdirectory too, and otherwise the file found
first (in the order of the input files) wins:

```json
{
  "D-EAGJ": "Diamond DA-20A-1 Katana",
  "D-EHYL": "Diamond DA-40TDI Diamond Star"
}
```

When adding a new aircraft, add its registration and model to this file. Without
an entry the aircraft shows the type from the file name instead.

## Multiple directories

You can process KML files from several files and directories at once.
Directories are scanned with their subdirectories, and each directory given has
its own `aircraft.json` (see [Aircraft model data](#aircraft-model-data)); the
search for one never goes above it:

```bash
python -m flown data/ data-new/ extra_flight.kml --output-dir combined
```

The tool detects the format of each file and processes them accordingly.

## With an API key (optional)

**CARTO** - The base map is CARTO's dark-matter vector style, drawn by MapLibre
GL JS. It is free within CARTO's fair use limit and works without a key today,
but CARTO asks everyone to get one and may require it for vector tiles as it
already does for raster ones. The key goes on the style request and on every
tile, glyph and sprite request that follows from it. No other style is
supported: the heat steps the style's place names back and fades its border
bands, the satellite imagery goes in among its ground layers and the airport
codes are placed with its labels, all by the names of its layers.

```bash
# Pass the key on the command line or export it in the environment
make CARTO_API_KEY=your_carto_key

# Then serve
make serve
```

The key is published with the site by design (see
[SECURITY.md](../SECURITY.md#public-tile-api-key)): restrict it to your site's
domain (referrer restriction) in the CARTO dashboard. The `site` job of the
`test` workflow reads it from the `CARTO_API_KEY` repository secret.

The Aviation layer needs no key: its tiles come from
[open flightmaps](https://www.openflightmaps.org/), which covers most of Europe
and a few other regions and is credited on the map. Nor does the Satellite
switch (see [Satellite imagery](output.md#satellite-imagery)).

## Makefile variables and targets

Variables:

- `CONTAINER_RUNTIME` - Container runtime; auto-detects `podman`, then `docker`
- `INPUT_DIR` - Directory with the KML files (default: `data`)
- `OUTPUT_DIR` - Output directory (default: `docs`); it must not be `INPUT_DIR`,
  lie inside it or contain it, and the two need different base names
- `CACHE_DIR` - Host directory mounted as `/cache`, a relative one from where
  `make` runs (default: `FLOWN_CACHE_DIR` when it is set, else `~/.cache/flown`,
  see [Cache directory](output.md#cache-directory)). Keep it outside
  `OUTPUT_DIR`.
- `FLOWN_ARGS` - More [options](#command-line-options) for the generator, which
  `make build` adds to its command:
  `make build FLOWN_ARGS="--private --trim-ends 300"`. Not `--obfuscate-inputs`,
  which cannot write the inputs, mounted read-only (`make obfuscate` rewrites
  them), nor `--output-dir` and `--cache-dir`, which are `OUTPUT_DIR` and
  `CACHE_DIR` here.
- `HOST_BIND` - Address `make serve` binds on the host (default: `127.0.0.1`;
  use `0.0.0.0` for the local network)
- `PORT` - Host port for `make serve` (default: `8000`)
- `E2E_ARGS` - The options of Playwright `make e2e` runs the tests with
  (default: every project but the two of the visual snapshots)
- `LINT_BASE` - The branch `make lint` checks the commits since, as the CI lint
  job does (default: `origin/main`)
- `CARTO_API_KEY` - Tile API key (passed by name, never printed)
- `FLOWN_SITE_URL` - The address the site is published at, for the link preview
  images (see `--site-url`)
- `FLOWN_SITE_TITLE` - What the site is called (see `--site-title`)
- `SOURCE_DATE_EPOCH`, `FLOWN_COMMIT`, `FLOWN_REPOSITORY`,
  `FLOWN_STABLE_MTIMES`, `FLOWN_REQUIRE_AIRPORT_DB` and
  `FLOWN_REQUIRE_TERRAIN` - Passed into the container of `make build` when set
  (the commit and the repository are taken from your checkout otherwise)

`make help` lists the targets with the current values of the variables. What it
does not say: the end-of-file and whitespace checks of `make lint` fix what they
find in place, as the pre-commit hooks do, and each check of it is a target of
its own as well, such as `make lint-dates` or `make lint-mypy` (`LINT_CHECKS` in
the Makefile). `make build`, `make obfuscate` and `make check-obfuscation` warn
when your clone holds flights the remote does not have and no pre-push hook
checks them (`make hooks` installs it).

Only `build`, `serve` and `serve-build`, and `e2e`, `visual` and `visual-update`
for the tests, need podman or docker; `clean` also removes the image when one of
them is installed, and `obfuscate` and `check-obfuscation` run in the image
where `python` is not Python 3.14. The rest (`test`, `lint`, `format`, `lock`,
`hooks`, `help`) run locally, from the virtual environment and `node_modules`
(see [CONTRIBUTING.md](../CONTRIBUTING.md)). With docker the containers run as
your user id so that generated files are not owned by root; with podman the
Makefile adds `--userns=keep-id` so that the same user id works inside the
container. The containers of `build` and `serve` run with `--cap-drop=ALL` and
`--security-opt=no-new-privileges`, `make serve` with `--read-only` as well, and
on a host with SELinux under its confinement: the directories mounted carry `:z`
(`:Z` for the cache), so podman and docker relabel them for the container rather
than leaving it unconfined. Point `INPUT_DIR` and `OUTPUT_DIR` at directories
that hold nothing but the flights and the site: they keep that label.

## Docker usage

If you prefer using Docker directly. Input files are read and left alone, so
their directory is mounted read-only (drop the `:ro` to pass
`--obfuscate-inputs`, which rewrites them too). Mount the
[cache directory](output.md#cache-directory) so the OurAirports database and the
elevation tiles are not downloaded on every run, and run as your user id so the
output is owned by you (add `--userns=keep-id` with rootless podman):

```bash
# Build the image
docker build -t flown .
mkdir -p out ~/.cache/flown

# Generate out/ from the KML files in data/
docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD/data:/data/data:ro" -v "$PWD/out:/data/out" \
  -v ~/.cache/flown:/cache \
  flown data --output-dir out

# With the API key (inherited from the environment, its value is not echoed)
docker run --rm --user "$(id -u):$(id -g)" -e CARTO_API_KEY \
  -v "$PWD/data:/data/data:ro" -v "$PWD/out:/data/out" \
  -v ~/.cache/flown:/cache \
  flown data --output-dir out

# Debug output
docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD/data:/data/data:ro" -v "$PWD/out:/data/out" \
  -v ~/.cache/flown:/cache \
  flown --debug data --output-dir out

# Serve the generated site on http://127.0.0.1:8000/ (mounts out/ only, read-only)
docker run --rm -p 127.0.0.1:8000:8000 -e BIND_HOST=0.0.0.0 \
  -v "$PWD/out:/data:ro" --entrypoint python flown /app/serve.py
```

The image runs as an unprivileged user, uses `/data` as its working directory
and `FLOWN_CACHE_DIR=/cache`. `make build` and `make serve` also pass
`-e HOME=/tmp`, since the user id they run as has no entry in the image's
password database; the commands above go without it, because the cache is
`/cache` either way and the tool falls back to a directory under the temp
directory when it has no home (see
[Cache directory](output.md#cache-directory)). `serve.py` serves `DATA_DIR`
(default `/data`) and reads `BIND_HOST` (default `127.0.0.1`, hence `0.0.0.0`
inside the container), `PORT` (default `8000`) and `OPEN_URL`, the address it
prints (default `http://localhost:PORT/`; `make serve` passes the host's). It
sends `Cache-Control: no-store`, for development; the headers of a published
site are in [Hosting](hosting.md#headers-and-compression).

## Python usage

From a fresh clone, install the Python dependencies into a virtual environment
and build the frontend bundle (it is not committed, and the generator refuses to
run without it):

```bash
uv sync --locked && source .venv/bin/activate   # the runtime dependencies uv.lock pins
npm ci && npm run build

python -m flown your_track.kml   # writes docs/; use --output-dir for another place

# Serve it over HTTP, then open http://127.0.0.1:8000/
python -m http.server 8000 --bind 127.0.0.1 -d docs
```

`uv sync --locked` uses the exact release of Python that `.python-version` names
and downloads it where it is missing. An older uv does not know a new release
and stops with `No interpreter found for Python`: update uv, or have it take any
Python 3.14 that is installed or that it knows with
`uv sync --locked --python 3.14`.

Without [uv](https://docs.astral.sh/uv/), install them from the ranges of
`pyproject.toml` instead of the first two lines, after the build:
`pip install .` copies the bundles into the package. Do not leave out the
virtual environment: a Python from uv, Homebrew or a Linux distribution refuses
to install into itself (`externally-managed-environment`).

```bash
npm ci && npm run build
python3.14 -m venv .venv && source .venv/bin/activate && pip install .
```

Opening `docs/index.html` from disk does not work (see
[Quick start](../README.md#quick-start)). To publish the directory, see
[Hosting](hosting.md).

`pip install .` also provides the `flown` console script and ships the templates
and static assets, except the country flags: a site built from the installed
package shows the country code in their place.

## Command-line options

```text
flown [--version] [--output-dir DIR] [--force] [--site-url URL]
            [--site-title TITLE] [--list]
            [-q] [--debug] [--obfuscate-inputs] [--private]
            [--trim-ends METRES] [--no-terrain] [--cache-dir DIR]
            [--refresh-airports] [--jobs N] path [path ...]
```

`flown --help` lists the options in the groups below; `--version` prints the
version and exits.

- `path` - KML or KMZ files and/or directories. Directories are scanned with
  their subdirectories for `.kml` and `.kmz` files (case-insensitive) and
  processed in numeric order per directory; the AppleDouble files of macOS
  (`._1_x.kml`) and `.git` are skipped. `aircraft.json` is looked up next to
  every input file and above it (see
  [Aircraft model data](#aircraft-model-data)). A missing path or a directory
  that cannot be listed stops the run. A file named twice is read once.

Output:

- `--output-dir DIR` - Output directory (default: `docs`). The tool refuses to
  run if the output directory is the directory of an input file or contains one,
  or is a directory it must never clean out (`/`, the home directory). An output
  directory below the input directory is fine, so `flown flight.kml` in the
  file's directory writes to `./docs/`. It also refuses an output directory that
  holds files the site is made of (an `index.html`, a `styles.css`, a
  `data/airports.json` and the like) but no sign of an earlier run
  (`map_config.js` or `data/metadata.json` as this tool writes them, files of
  other tools by those names do not count): many a project keeps a site of its
  own in `docs/`, and the run would replace it file by file.
- `--force` - Replace the files of a site in the output directory that no
  earlier run wrote (see `--output-dir`)
- `--site-url URL` - The address the site is published at, such as
  `https://example.org/flights` (default: `FLOWN_SITE_URL`). A link preview
  names its image by an absolute URL, which the build cannot know by itself:
  with the address the site, each year and each flight get a preview image (see
  [Link previews](output.md#link-previews)), without it the previews go without
  one. CI fills it in from the Pages configuration.
- `--site-title TITLE` - What the site is called in the browser tab, by the
  brand on the map, in the link previews and on a home screen, such as
  `"Flights from EDAQ"` (default: `FLOWN_SITE_TITLE`, else `Flown`). It is
  published as it is, and a name in it says whose flights they are (see
  [Privacy](privacy.md#kept)). CI takes it from the repository variable
  `FLOWN_SITE_TITLE`.
- `--list` - Print a table of every flight in the inputs (file, year, aircraft,
  airports as the site names them, without their dates, points, whether it has
  times) and, for each one the site would leave out, why: no year, a recording
  that never moves, a copy or a second recording of another flight. A file the
  build refuses (empty, not valid KML, does not parse, holds no flight to
  export) is marked "fails the build", since a build of it fails and publishes
  nothing. Below the table it names the airport names not from the airport
  database the site would publish (see [Privacy](privacy.md#kept)). It writes no
  site and downloads no elevation tiles; the parse cache and the airport
  database are used and filled as by a build. With `--trim-ends` it lists the
  flights trimmed, as the site would publish them; `--obfuscate-inputs` cannot
  go with it (a usage error, as it rewrites nothing). It exits with 0, or with 2
  when a build of the inputs would fail, as the build would.
- `-q`, `--quiet` - Print only warnings and errors, and one line at the end
  naming the output directory and the years in it
- `--debug` - Show debug output (it wins over `--quiet`)

Privacy:

- `--obfuscate-inputs` - Also rewrite the input KML files themselves, in place
  and irreversibly, so that the files on disk carry no real dates either. Off by
  default: the generated site never carries a flight date finer than the year
  whatever the inputs hold (see [Privacy](privacy.md)), so this is about the KML
  files, not about what gets published. Like `make obfuscate`, it also takes the
  dates out of names, descriptions and file names and renames the files that
  held one (see [Privacy](privacy.md#obfuscating-the-kml-files-themselves)).
  Keep a copy of the originals first. A `.kmz` input is refused: the dates
  inside a zip archive can be neither checked nor rewritten, so unzip it and
  keep the `.kml` file.
- `--private` - Ask search engines not to index the site: the page gets a
  `<meta name="robots" content="noindex, nofollow">` (the link preview pages
  carry `noindex` in every build). The site stays public to anyone who has the
  address. The tool writes no `robots.txt`; see
  [Hosting](hosting.md#keeping-it-out-of-search-engines) for keeping crawlers
  out entirely.
- `--trim-ends METRES` - Leave out the ground at both ends of every flight, so
  the taxiing and the spot the aircraft is parked on are not published (default:
  0, keep them; 300 covers most fields). Where the times show the takeoff and
  the landing roll, everything before the one and after the other goes first (a
  stale fix, a drive to or from the field); then the points within `METRES` of
  where the rest starts and ends. A recording that never leaves that distance is
  left out, and a file left without any flight that way stops the run, as a file
  without a flight does (see [The run stops](troubleshooting.md#the-run-stops)).
  The times show the takeoff only after a wait on level ground no higher than
  the lowest the recording was before it, so a drive is left out from a home at
  the height of the field or up to 300 ft above it: a recording that starts or
  ends on the move, or at a home 30 m or more below the field or 300 ft or more
  above it, keeps its drive but for the `METRES` around where it starts or ends.
  Switch the logger on and off at the field to keep a drive out. The KML files
  keep their ends, so this hides nothing while they are public, as those in
  `data/` of a repository on GitHub are, and the `site` job of the workflow
  builds without it unless the repository variable `FLOWN_ARGS` names it. See
  [Privacy](privacy.md#kept).

Network and cache:

- `--no-terrain` - Do not sample the ground under the flights from the elevation
  tiles (see [Elevation data](output.md#elevation-data)); nothing is downloaded
  for it, and the 3D view puts each flight on a line between its airfields
- `--cache-dir DIR` - Where the OurAirports database, the elevation tiles, the
  link preview images and the parse cache are kept (default: `FLOWN_CACHE_DIR`,
  else `~/.cache/flown`). The cache must be outside the output directory. It
  holds original flight dates and locations, even with `--trim-ends`. If you
  previously kept a cache there, move it out before publishing again. Changing
  the setting leaves the old files in place.
- `--refresh-airports` - Download the OurAirports airport and runway lists again
  instead of using the cached copies, which are otherwise renewed every 30 days.
  It marks the cached copies expired rather than deleting them, and a complete
  download replaces them; offline, the run goes on with them and warns
  `Could not refresh the airport database, using the cached copy`, as it does
  when a download after 30 days fails.
- `--jobs N` - Use at most `N` worker processes for parsing, decoding elevation
  tiles, exporting and drawing the link previews (default: one per CPU the
  process may use, within a container's CPU quota; the parse takes no more than
  one per 2.5 MB of KML and the export one per 10,000 points, as a worker
  process costs more than it saves below that)

### How the output directory is written

Every file is written into a hidden staging directory inside the output first
and moved into place only when the whole site was generated, so a run that fails
while generating leaves the previous site untouched. Only a failure while the
finished files are moved into place (a disk filling up in that moment) can leave
a mix, which the next run repairs. Two runs cannot write to one output directory
at the same time; the second one stops. Afterwards the tool removes only its own
files that the new site no longer has (the files of years that dropped out, a
stale `mapApp.bundle.js.map`) and leaves anything else in the output directory
alone, such as a `CNAME` or a `robots.txt` of your own. A `404.html` is one of
its own files, though: every build replaces the one there. It never writes
through a symlink: a symlink in place of one of its files stops the run. With
`FLOWN_STABLE_MTIMES=1` every published file gets a modification time taken from
its content (some day between 2001 and 2010), so a server that derives its ETags
from it, as GitHub Pages does, keeps them for the files a new build did not
change; CI sets it for the deployed site. Leave it off for a server that
compares the times by age (`python -m http.server`). Without it a file is dated
to 00:00 UTC of the build day (`SOURCE_DATE_EPOCH`, see
[Privacy](privacy.md#what-can-still-date-a-flight)), never the time of the
build: a bundle, stylesheet or icon a build did not change keeps its time, every
file the flights decide (the data, the page, the flags and previews) gets the
build day, and one that changed again on the same day gets a second more each
time. A time that is no such day, left by an older build or another tool, or a
later day than the build day (a build dated back with `SOURCE_DATE_EPOCH`), is
replaced by the build day; a file dated back that way may be answered with 304
by a server that compares the times by age, so serve such a site with
`FLOWN_STABLE_MTIMES=1` or a server that compares for equality. The directories
a build writes in (the output and data directories, the years, `vendor/`,
`flags/` and the previews) get the build day as well, or one fixed time in 2001
with `FLOWN_STABLE_MTIMES=1`. The headers a host should send are in
[Hosting](hosting.md#headers-and-compression).

### Exit status

Every failure ends in one line on stderr, `Error: ...`, after the messages that
led to it; a usage error ends in `flown: error: ...` after the usage text
instead. The exit status says what kind it was:

- `0` - The site was written (or, with `--list`, the table printed of inputs a
  build accepts).
- `2` - The command cannot work with what it was given: a usage error (an
  unknown option, `--jobs 0`), a missing input path, no KML files, an input file
  that is not valid KML or cannot be parsed (such as an empty file, a symlink or
  a `.kmz` without a `.kml` in it), an input file without a flight to export (no
  track with altitudes above sea level, none with a determinable year, or none
  that moves), a relative `--site-url`, or an output directory it refuses (see
  `--output-dir`). `--list` exits with it after the table when the build would
  stop on one of these inputs.
- `1` - The build failed on the way: a missing JavaScript bundle, a required
  airport database or elevation tile that is unavailable, an unwritable output
  directory or a full disk, an input file `--obfuscate-inputs` could not scrub.
- `130` - The run was interrupted (Ctrl+C); the previous site is left as it was.
- `143` - The run was terminated (`SIGTERM`), with the same effect.
