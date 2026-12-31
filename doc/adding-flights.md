# Adding flights

This is the workflow for this repository, whose flights live in `data/` and
whose site is published from it. A fork keeps its flights in a directory of its
own, `flights/` (see [Hosting](hosting.md#your-own-site-on-github-pages)), and
so does a clone that only builds a site locally: every `data/` below means that
directory then. The `make` targets work on `data/` unless told otherwise, so
name yours once in every new shell, before the first of them:

```bash
export INPUT_DIR=flights
```

or add `INPUT_DIR=flights` to each command (`make obfuscate INPUT_DIR=flights`).
Without it `make check-obfuscation` passes without having looked at your files.
The commands below that do not go through `make` name the directory themselves,
with the form for `flights/` next to them.

## 1. Export the flight

- **SkyDemon**: export the flight's track log as a KML file (the Google Earth
  format). SkyDemon writes the track as a `gx:Track` with a time for every
  point, so the speed layer, the flight time and the replay work. Not the route:
  SkyDemon saves that as KML too, and a plan without times is no flight.
- **ForeFlight**: export the track log as a KML file, and rename it: its name
  holds no registration.
- **Charterware**: download the flight's KML file and keep the name it comes
  with (`YYYY-MM-DD_HHMMh_REGISTRATION_ROUTE.kml`). Charterware tracks carry no
  time per point, so the speed layer, the flight time and the replay are not
  available for them (see
  [KML file naming convention](usage.md#kml-file-naming-convention)).
- **Flightradar24, GPSBabel**: their KML files hold the track as a line without
  times and a timed `Point` for every position of it. The line takes the times
  of the points, so the speed layer, the flight time and the replay work. It
  stays without when more than one position in twenty has no such point, or when
  a long gap (more than ten minutes, and more than twenty of the usual
  intervals) sets apart a quarter of an hour or less of the times at the start
  or at the end: that may be a clock that was not set yet, or the end of the
  day, and would give the time of the flight away.

Other apps work as long as the file holds the track as a `LineString` or a
`gx:Track` and a date somewhere the parser finds it (see
[Troubleshooting](usage.md#troubleshooting)).

GPX and IGC files are not read. Where the app has no KML export,
[GPSBabel](https://www.gpsbabel.org) turns them into one with the times and the
heights (`-i igc` for an IGC file, whose second track, of the other altitude, is
left out with a warning):

```bash
gpsbabel -t -i gpx -f track.gpx \
  -o kml,track=1,floating=1,lines=0,points=0 -F 1_DEHYL_DA40.kml
```

## 2. Name the file and put it into `data/`

Rename a SkyDemon export to `N_REGISTRATION_TYPE.kml` and copy it into `data/`:

- `N` is the next free flight number: one more than the highest number already
  in `data/` and its subdirectories
  (`ls -R data | grep -E '^[0-9]+_' | sort -n | tail -n 1`, with `ls -R flights`
  for your own; the `grep` leaves out Charterware files, whose names start with
  a year), or 1 for the first flight. The numbers keep the flights in
  chronological order, and the files are processed in that order.
- `REGISTRATION` is the registration without its hyphen (`DEHYL` for `D-EHYL`).
  It must start with an ICAO nationality mark (`D`, `OE`, `N`); anything else
  there (`ANNA`) is dropped with a warning.
- `TYPE` is the aircraft type designator (`DA40`, `C172`). It must hold a digit
  (`GLID` and the other ICAO designators without one aside); any other text
  there is dropped with a warning (see
  [the rule](usage.md#kml-file-naming-convention)).

For example, when the highest number is 103 (`103_DESST_C172.kml`), the next
flight, in D-EHYL, is `104_DEHYL_DA40.kml`. A Charterware file keeps its own
name. The full rules are in
[KML file naming convention](usage.md#kml-file-naming-convention).

## 3. Add the aircraft if it is new

The registration in the file name decides which aircraft a flight belongs to.
For a registration that has not flown before, add it with its full model name to
`data/aircraft.json` (`flights/aircraft.json` for your own flights, a new file
at first), written with the hyphen:

```json
{
  "D-EHYL": "Diamond DA-40TDI Diamond Star",
  "D-EXYZ": "Piper PA-28-181 Archer III"
}
```

Without an entry the flight still counts for the aircraft, which then shows the
type from the file name instead of a model name (see
[Aircraft model data](usage.md#aircraft-model-data)).

## 4. Obfuscate the new files

```bash
make obfuscate          # rewrites the files in INPUT_DIR (data/ when unset)
make check-obfuscation  # every file in INPUT_DIR passes
```

`make check-obfuscation` looks at `INPUT_DIR` and the fixture flights of the
visual snapshots, and at no other directory: the count it prints for yours has
to match the files you have there.

The published site never carries a date finer than the year, whatever the KML
files hold. The files in `data/` are committed to a public repository, though,
so they must not carry real dates or times either. `make obfuscate` rewrites
them in place, irreversibly: every flight moves to start at midnight (UTC) on
January 1st of its year (the intervals between its points stay, its time of day
does not), a date in a placemark name that gives the flight its year moves to
January 1st, every other date, time of day and weekday in names, descriptions
and other free text such as a `<Snippet>` goes, the creator field is replaced, a
Charterware file is renamed to `YYYY-01-01_NNNNh_...` with a sequence number in
place of the time, and any other file name loses its dates
(`1_DEHYL_DA40_16Aug.kml` becomes `1_DEHYL_DA40.kml`). Files that are already
obfuscated are left as they are; files obfuscated by an earlier version, which
kept the time of day, fail the check until `make obfuscate` has moved them to
midnight. Keep a copy of the original export if you want the real dates. It runs
on the host when `python` is Python 3.14 or newer, which is all it needs beyond
its standard library, and otherwise in the container image; `--obfuscate-inputs`
does the same as part of a build. See [Privacy](privacy.md) for what is kept.

## 5. Build and preview the site

```bash
make build        # builds the container image and generates docs/ from INPUT_DIR
make serve        # http://127.0.0.1:8000/
```

Without podman or docker, build from the checkout instead, with Python 3.14 and
[uv](https://docs.astral.sh/uv/) as [Setup](../CONTRIBUTING.md#setup) describes:

```bash
uv sync --locked && source .venv/bin/activate   # the Python dependencies, once
npm ci && npm run build
python -m flown data --output-dir docs          # your own: flights in place of data
python -m http.server 8000 --bind 127.0.0.1 -d docs
```

`uv sync --locked` installs the runtime dependencies `uv.lock` pins into `.venv`
(the setup there adds the test and development tools). If it finds no
interpreter for the Python release of `.python-version`, update uv or run
`uv sync --locked --python 3.14`. Without uv, `pip install .` in a virtual
environment of your own installs them from the ranges of `pyproject.toml` (see
[Python usage](usage.md#python-usage)).

A local build has no tile API key unless you pass one (see
[With an API key](usage.md#with-an-api-key-optional)). The base map loads
without one today, and the flights do not depend on it.

## 6. Check the result

`python -m flown --list data` (`python -m flown --list flights` for your own) is
the quick way to see that a flight is in: it prints a line for every flight with
its year, aircraft and airports, and says why the site would leave any of them
out, without building anything.

In the build output (on a terminal; where the output goes to a file or a pipe,
as with `make build` and in CI, `✓` is written `[ok]` and `⚠` is written `[!]`):

- `✓ Loaded N points from <file>` (or `[ok] Loaded N points from <file>`) for
  the new file, and no warning about it (see
  [Troubleshooting](usage.md#troubleshooting) for the warnings that matter)
- A `✓` (`[ok]`) line with the registration and its model in the aircraft list;
  a `⚠` (`[!]`) line there means `aircraft.json` has no model for it

On the map:

- The year of the flight is in the year filter, and with that year selected the
  flight count in the statistics went up by one
- The track is drawn where you flew, and with Altitude or Groundspeed on,
  clicking it selects it
- The departure and arrival airports have markers with their ICAO codes
- The aircraft appears in the aircraft filter with its model name
- For a SkyDemon flight: the speed layer colours the track and Replay plays it
  with the flight selected

## 7. Commit and publish

Collect the flights of several outings first, and commit and push them together
some time after the last one, once a quarter, say. A public repository shows
when each push came in, whatever the files hold: a flight pushed on the evening
it was flown is dated by that (see [Privacy](privacy.md#what-the-site-carries)).
Until then leave the new files uncommitted; step 5 shows them on your own
machine.

```bash
git add data/        # your own: git add flights/
git commit -s -m "chore: add flights"
```

`git add data/` picks up renamed files and `aircraft.json` as well, and the
originals the renames removed. Write the commit message, the name of a branch
you push it to and the message of a tag without a date, a time of day or a
weekday: the pre-push hook refuses one that dates the flights it adds (a branch
name or a tag only when the commits pushed with it add flights), and warns when
a push adds the flights of one trip, which it dates (see
[Privacy](privacy.md#what-the-site-carries)). Install the hooks once: with the
pre-commit hooks (see [CONTRIBUTING.md](../CONTRIBUTING.md)) the commit fails
while a KML file it stages is not obfuscated, in `data/` or anywhere else, and
the pre-push hook refuses to push a commit that carries one. `make hooks`
installs both, the pre-commit hooks only where their tools are found: they need
pre-commit, `uv sync --locked --extra test --extra dev` (step 5 installs the
runtime dependencies alone) and `npm ci`. The pre-push hook needs nothing but
Python 3.14 or newer: it runs with the first of the worktree's `.venv`,
`python3.14`, `python3` and `python` that is new enough, so it works from a Git
GUI as well, and refuses the push where there is none (macOS ships an older
`python3`). The CI lint job catches the same mistake only after the push, when
the real dates are already public.

Open a pull request or push to `main`. On `main`, the `test` workflow runs every
test job against the new data, including the obfuscation check; once they pass,
its `site` job builds the site from `data/`, or on a fork from the directory the
repository variable `FLOWN_INPUT_DIR` names, with the tile API key from the
repository secrets and its `deploy` job publishes it to GitHub Pages. Nothing
generated is committed: the local `docs/` stays out of git. A pull request runs
the same tests but publishes nothing. To publish the site anywhere else, see
[Hosting](hosting.md).
