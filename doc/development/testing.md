# Testing

How the code is tested: the Vitest unit and contract tests, the pytest suite,
the Playwright end-to-end tests with the sites they run against, and what CI
runs before it publishes the site. The commands are listed in
[DEVELOPMENT.md](../../DEVELOPMENT.md#commands), and the visual snapshots, which
run in the Playwright image only, in [Visual snapshots](visual-snapshots.md).

## Layout

- Unit tests: `tests/frontend/unit/` (Vitest)
- Contract tests of the exported data files: `tests/frontend/contract/` (Vitest)
- E2E tests: `tests/e2e/` (Playwright)
- Python tests: `tests/` (pytest)

## Contract tests

`tests/frontend/contract/exportContract.test.ts` checks the data files the
generator writes against the types the frontend reads them with: its own
fixtures, and the `data/` of a site built from this checkout in `docs/`. A local
`npm test` skips that second half when `docs/` is missing or was built from
other sources (Vitest counts its tests as skipped, and gives the reason for a
stale site). `make test` builds the site first, as the CI unit job does; to run
it with `npm test`, build it yourself:

```bash
npm run build && python -m flown data --output-dir docs
```

In CI the unit job builds it first, and a missing build fails there.

## Python tests

pytest no longer forces coverage or parallel execution, so a plain `pytest` run
is fast and readable. The tests that build a whole site (the pipeline tests and
the golden ones among them) need the frontend bundles, so run `npm run build`
first; `make test` does, and a run that fails without them says so above its
summary. The flags used by CI and `make test` are:

```bash
pytest                                          # Run all tests
pytest tests/test_parser.py                     # Run specific test file
pytest -x                                       # Stop on first failure
pytest -n auto --cov --cov-report=xml:coverage/coverage.xml --cov-report=term
pytest --cov --cov-report=html                  # HTML coverage report (htmlcov/)
```

A bare `--cov` measures what `[tool.coverage.run]` in `pyproject.toml` names:
the package and `scripts/`, whose pre-push hook and pin check are gates of their
own. A run with `--cov` fails below the `fail_under` floor there, which is kept
one to three points below what the suite reaches. Property-based tests use
[Hypothesis](https://hypothesis.readthedocs.io/). A local run draws new examples
every time; CI replays the same ones on every run, so an example found by chance
cannot fail an unrelated pull request, and the weekly `properties` job draws new
ones, more of them (`FLOWN_HYPOTHESIS_EXPLORE=1`, see `tests/conftest.py`). A
failure there prints the blob that reproduces it; pin the example with
`@example` in the test. The property tests of the frontend use
[fast-check](https://fast-check.dev/) the same way: CI runs them from a fixed
seed, and the `properties` job draws new examples for them as well (see
`tests/frontend/setup.ts`); a failure prints the seed and path that replay it.

The tests run in another order every time (pytest-randomly), so a test that only
passes after another one fails sooner or later rather than never. The header of
a run names its seed; `pytest --randomly-seed=<seed>` repeats that order, and
`-p no:randomly` turns the shuffling off. CI runs the Vitest suite shuffled as
well (`--sequence.shuffle`; repeat an order with `--sequence.seed=<seed>`). Each
file has a window of its own, so a test that fails in one order only was left
something by another test of its file: run that file alone with the seed.

Some tests are written against the flights of this repository: the golden
pipeline test (`GOLDEN_FILES` in `tests/test_pipeline_golden.py`), the landing
and segment tests that read named files of `data/`, and the e2e specs, which
drive a site built from `data/` and expect a few of this repository's flights in
its latest year. The Python ones are marked `repo_data`, and
`FLOWN_OWN_FLIGHTS=1` skips them, for a copy of the repository whose `data/`
holds flights of its own, as before `FLOWN_INPUT_DIR` (see
[Upgrading](../../UPGRADING.md#your-flights-in-data)).

No test touches the network: `tests/conftest.py` fails any download of a tile
loudly, the pipeline tests pass a tile source of their own
(`build_site(..., terrain=...)`, see `TileSource`), such as the flat model of
`FlatTiles` in `tests/conftest.py`. A decoding pool that dies or cannot start
makes the build decode the remaining tiles in its own process, with one warning;
only a `MemoryError` there leaves the ground out, and that does not fail the
build either.

## End-to-end tests

End-to-end tests use [Playwright](https://playwright.dev/). They verify the full
map rendering pipeline including map initialization, layer toggles, filters,
statistics panel, flight list, wrapped modal, airport markers and replay. Tests
are located in `tests/e2e/` and configured via `playwright.config.ts`.

### Projects

The `desktop` project runs every spec but `mobile.spec.ts` and `visual.spec.ts`
in Chromium. The `mobile` project runs `mobile.spec.ts` and the specs that are
not tied to a viewport (`core`, `layers`, `local-flights`, `state`) on a phone
viewport. The `webkit` project runs `core`, `layers`, `mobile`, `search` and
`state` on an emulated iPhone (not `local-flights`, whose stub of the worker
WebKit does not route), and `webkit-desktop` runs `3d-relief`, `error-free`,
`orientation`, `preload` and `replay`, which drive the desktop controls or look
at what the page asks for, in a desktop Safari viewport. The `visual` project
compares screenshots of a fixture site in Chromium, and `visual-phone` those of
the bottom bar and its sheet on the phone of the `mobile` project. Both only
exist inside the Playwright image (or with `VISUAL_SNAPSHOTS=1`), so a plain run
leaves them out (see [Visual snapshots](visual-snapshots.md)).

The specs scan the page with axe for WCAG A and AA violations
(`expectNoA11yViolations` in `tests/e2e/helpers.ts`) in the states a visitor
sees most: the first load and a load without flights, the panels, sheets and
dialogs, the search with its results, Your flights, an airport popup, a toast
with buttons, the replays and the hotspot tour. A state without a scan is not
checked, so a new panel or dialog gets one in its spec.

### No network

The suite does not reach the network: the page carries its own JavaScript and
CSS, CARTO's base style is answered with a stub that draws a background and asks
for no glyphs or sprite, every map tile with a transparent pixel, and any other
cross-origin request fails the test that made it (see `tests/e2e/fixtures.ts`,
which every spec imports `test` and `expect` from). So does an uncaught error of
the page, an exception or a rejected promise nothing handled (`pageErrors` in
the same file), so no spec checks for those itself. Console errors are checked
by the specs that collect them (`attachErrorCollectors` in
`tests/e2e/helpers.ts`), since the page logs the failures it handles, which many
specs provoke. What the specs know about the map library is in
`tests/e2e/map.ts`: a spec asks it for the map's locators, zoom, layers and
popups instead of naming a `.maplibregl-*` class or reaching into
`window.mapApp.map`. Its zoom levels are the ones of shared links, one higher
than MapLibre's own (see `ZOOM_OFFSET` in `utils/constants.ts`).

### In CI

A few specs depend on whether the site was built with `CARTO_API_KEY` (any value
works) and skip otherwise; CI tests a site with a dummy key and, for the tests
about the base map requests (tagged `@keys` at the end of their titles; tag a
new one that depends on the key the same way) on the desktop, one without. It
builds both once, in the `e2e-sites` job, and runs every e2e job in the
Playwright image the visual job uses (pulled by a step with a time limit and run
with `docker run`), with a browser per core of the runner. The `desktop` project
is split into three shards (`--shard`) and the `mobile` and `webkit` projects
into two each; Playwright splits by the number of tests, not their time, so the
shards are weighted (`PWTEST_SHARD_WEIGHTS` in the workflow), since the slow
specs sort last. The tests without a key run after the others in the
`webkit-heavy` job, the shortest. The tests tagged `@heavy` (`HEAVY` in
`tests/e2e/fixtures.ts`: the 3D view with its relief, heat cloud or chase view,
and the globe turned with the flights loaded) of the `desktop` and
`webkit-desktop` projects run in jobs of their own with two browsers
(`--grep @heavy --workers=2`), since software WebGL takes seconds per frame of
them; the other jobs of those projects leave them out (`--grep-invert @heavy`).
Tag a new spec that waits on frames of either, a describe with `HEAVY` and a
single test with `@heavy` at the end of its title. The relief tests run one
after the other in one browser and take the longest, so they are in
`3d-relief.spec.ts`, which sorts first and starts them at once, and in the
`desktop` project the last two of them (`HEAVY_SECOND`, tagged `@heavy-2`) run
in a second heavy job. The real build of Your flights with Pyodide
(`local-flights-pyodide.spec.ts`, `FLOWN_E2E_PYODIDE=1`) runs in the `pyodide`
job: weekly, in a manual run, and in a pull request or a push to main that
changes any of its inputs (a push of more than one commit at once runs it
regardless): the Python of the package, the template, the worker and what it
imports, the panel of Your flights, the build of the bundles, the dependencies,
the workflow and its actions, `playwright.config.ts` or the spec, the modules of
`tests/e2e` it imports and the flights it drops. It needs Pyodide's CDN, so it
gates nothing. In CI a failed test of the `desktop` project is retried once,
which only tells a flaky failure from a steady one: `failOnFlakyTests` fails the
run either way. The `mobile`, `visual`, `visual-phone`, `webkit` and
`webkit-desktop` projects do not retry, and neither do the heavy tests, where
one attempt takes minutes.

### The site under test

The tests run against `docs/` (the `visual` project against `visual-site/`, with
the same checks), which must be built from the current sources first. A fixture
every spec gets (`tests/e2e/site-check.ts`) compares the build hash in
`docs/mapApp.bundle.js` with the checkout (the frontend sources, the
stylesheets, the build configuration and the pinned versions of esbuild, Lucide
and the vendored maplibre-gl, html-to-image, flag-icons and the fonts
(`@fontsource-variable/inter` and `@fontsource/ibm-plex-mono`), see
[`scripts/README.md`](../../scripts/README.md#source-hashjs)) and fails the
tests with a hint when they differ. It also fails them when the hash of the
generator in `docs/map_config.js` (`generator`: the Python package, its
templates and the static files besides the bundles) differs from the checkout's,
when the hash of the fixture in `visual-site/fixture.sha1` does, and when
`E2E_API_KEYS` (`dummy` or `none`, set by CI) does not match whether
`docs/map_config.js` carries a key. Hashes, not modification times: the build
dates its files to the day, or to 2025 for the fixture site, so their times
cannot tell an old site from a new one.

### Running them locally

```bash
# Install Playwright browsers (first time only)
npx playwright install --with-deps chromium webkit

# Build the site from the current sources
npm run build && python -m flown data --output-dir docs

# Run E2E tests
npm run test:e2e
npm run test:e2e:mobile

# On NixOS, use the system Chromium; Playwright's WebKit build does not run
# there, but the Playwright container image carries it
nix-shell -p chromium python3 --run 'CHROMIUM_PATH=$(which chromium) npm run test:e2e -- --project=desktop --project=mobile'
make e2e E2E_ARGS="--project=webkit --project=webkit-desktop"
```

`make e2e` builds the site and runs every project but the visual ones in the
image the e2e jobs of CI run (podman or docker); `E2E_ARGS` takes any options of
`playwright test` in their place.

### Test server and reports

The test server (`tests/e2e/serve-site.ts`) serves `docs/` on port 8000, or on
`E2E_PORT` when that is set, and the fixture site of the visual project on the
port after it: two checkouts tested at the same time (git worktrees, for one)
need a port each, or the second would reuse the first one's server and test the
wrong site. `make e2e` and `make visual` need none: their container has a
network of its own. Failed tests keep their traces in `test-results/`, and every
run writes an HTML report to `playwright-report/`
(`npx playwright show-report`).

In CI every e2e job also uploads the duration of each test, as the
`e2e-timings-<job>` artifact of every run and not only of a failed one: a test
that creeps up on its timeout shows there before it times out. The summary of
the run lists the slowest tests of each job, and the job warns of a test that
took more than 70 % of its timeout. `node scripts/e2e_durations.js <file>` lists
the 20 slowest attempts with the share of their timeout they took (see
[`scripts/README.md`](../../scripts/README.md#e2e_durationsjs)).

## CI and deployment

The published site is built on every push to `main` by the `site` job of the
`test` workflow, alongside the tests, and published to GitHub Pages by the
`deploy` job, which waits for every test job but `security`, `pyodide` and
`coverage` to pass (a new advisory for a test dependency or an outage of
Pyodide's CDN must not hold back new flights, and the weekly run reports either
anyway; `coverage` only sends the reports of the `unit` job to Codecov) and
skips a commit that is no longer the head of `main`; a re-run of that job alone
fails on one. The `site` job runs the same steps as `make build`: the frontend
bundle, then `python -m flown "$FLOWN_INPUT_DIR"` (`data/` unless the repository
variable names another directory), with the airport database and the ground of
every flight required (`FLOWN_REQUIRE_AIRPORT_DB`, `FLOWN_REQUIRE_TERRAIN`),
stable modification times (`FLOWN_STABLE_MTIMES`), the site's address for the
link previews (`FLOWN_SITE_URL`) and the options of the repository variable
`FLOWN_ARGS`, none unless a copy sets it (see
[Hosting](../hosting.md#keeping-it-out-of-search-engines)). The `checks` job is
the one status a merge needs (the ruleset on `main` requires it, see
[Repository](repository.md#settings-made-by-hand)), because it needs every job a
pull request runs but these three and fails when any of them failed, was
cancelled or was skipped where its own condition does not skip it.

### On a push to main

A pull request is up to date with `main` when it merges, so its last run has
tested the files `main` then holds, and the push need not test them again. The
`tested` job looks for that run. It skips the `unit`, `packaging`, `e2e-sites`,
`e2e` and `visual` jobs only when

- the commit is the merge of a pull request,
- the newest `checks` of its head passed, and each of the five jobs ran and
  passed in that run, none of them skipped, and
- that run tested the very same files: its coverage reports are still there (two
  weeks) under the name of this tree (`git rev-parse HEAD^{tree}`), and the
  `coverage` job sends them to Codecov for the commit on `main`.

In every other case, an answer GitHub does not give among them, the push tests
everything: a commit pushed past the ruleset, a pull request an admin merged
behind `main` or with a job skipped, a copy with `FLOWN_OWN_FLIGHTS`. A run
started by hand (Actions > test > Run workflow) always does. The `lint`,
`secrets`, `security` and `site` jobs run on every push.

## Test data generation

`scripts/generate_test_data.py` generates realistic test KML files for
performance testing: curved flight paths using Bezier curves, realistic altitude
profiles and random deviations across Germany, up to 100k+ flights. Build a site
from them as from `data/`:

```bash
python scripts/generate_test_data.py 10000
make build INPUT_DIR=kml_test_10000
```

See [`scripts/README.md`](../../scripts/README.md#generate_test_datapy) for its
options and the measured processing times.
