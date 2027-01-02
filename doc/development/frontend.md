# Frontend

The interactive map interface is built with TypeScript and has comprehensive
test coverage. This page describes its modules, the bundles the build makes of
them and what they load, the stylesheets and the build output. How the map draws
the flights is in [Rendering](rendering.md) and [Heat](heat.md), the tests in
[Testing](testing.md) and the size budgets in [Size budgets](budgets.md).

## Architecture

- **TypeScript modules** in `flown/frontend/`
  - `mapApp.ts` - The app of the first visit, built as `mapApp.bundle.js` from
    `appEntry.ts`, which only imports it (so the bundle re-exports nothing): it
    owns the map and its life, runs the first load, dispatches clicks on the map
    and fetches the lazy bundles. What needs none of its private state lives
    beside it: the base style, its fallback and its retries (`baseStyle.ts`,
    `baseStyleLoader.ts`), the saved state put back at start
    (`ui/stateRestore.ts`), the flights of a link brought into view
    (`ui/linkedFlights.ts`), the start view and Reset view (`ui/startView.ts`),
    whether the selection can be replayed (`ui/replayButton.ts`), the controls
    that follow the store (`ui/appChrome.ts`) and what the app says when a lazy
    bundle cannot be fetched (`ui/lazyBundles.ts`), with the parts of the lazy
    features each app keeps once made (`featurePart`). `features.ts`,
    `wrapped.ts`, `story.ts`, `search.ts`, `phone.ts`, `extras.ts` and
    `local.ts` are the entry points of the lazy bundles
  - `calculations/` - Statistics and data processing
  - `features/` - Airports, layers, replay, wrapped and its story
  - `services/` - Data loading and caching
  - `state/` - The store, the table of toggles (`toggles.ts`, from which the
    saved state, the link, the buttons, the actions and the phone's sheet rows
    are derived), the URL encoding and the site data (`airports.json`,
    `metadata.json`) once loaded
  - `ui/` - UI managers for controls and interactions. The colour layers of the
    altitude and speed modes are `ui/layerManager.ts`, which decides what is
    written when, with the modes and the cut into runs in `ui/pathRuns.ts`, the
    look of a selection, the colour ranges and the legends in `ui/pathLook.ts`,
    the cut of the ribbons of the 3D view in `ui/pathRibbons.ts`, which comes
    with the feature bundle, and what is under the pointer in `ui/pathHover.ts`,
    for the ribbons by where they are drawn (`ui/ribbonPick.ts`)
  - `utils/` - Formatters, colour scales, geometry helpers and the icon set.
    Every mark in the interface is an inline SVG: an icon font is out (the
    page's CSP allows no external font), and emoji render at a different weight,
    colour and baseline on every platform. The shapes come from Lucide, imported
    by name so the bundler keeps only the ones the page draws, and the build
    writes each icon's plain paths as one (`lucidePathsPlugin` in `build.js`);
    the GitHub mark and the top-down aircraft are drawn in `utils/icons.ts`
    because Lucide carries neither

  `calculations/`, `utils/`, `state/` and `services/` do not import `ui/` or
  `mapApp.ts`, not even a type, which ESLint checks; a type both sides need goes
  into `types.ts`

- **Stylesheets** in `flown/static/` (`styles.css`, `features.css`,
  `wrapped.css`, `search.css`, `local.css`, `phone.css` and `extras.css`, see
  [Stylesheets](#stylesheets))
- **`start.js`** in `flown/static/`, a classic script published as it is, which
  says that a page opened as a file does not start and that the app could not be
  loaded or did not run: it runs where the app's module does not. Should it not
  arrive itself, `styles.css` shows `#stall-hint` after half a minute without a
  map
- **`forward.js`** in `flown/templates/`, a classic script as well, which
  `flown/previews.py` writes into the link preview pages and `404.html` without
  its comments, to go to the map (see
  [Link previews](../output.md#link-previews)). It is no file of the site
- **Build output** in `flown/static/` (`mapApp.bundle.js`, `features.bundle.js`,
  `wrapped.bundle.js`, `search.bundle.js`, `phone.bundle.js`,
  `extras.bundle.js`, `local.bundle.js`, `story.bundle.js`, `shared.bundle.js`,
  `yearWorker.bundle.js`, `localWorker.bundle.js`, `yearPreload.bundle.js`,
  their source maps, the minified stylesheets in `css/`, `vendor/` and `flags/`)
- **Build scripts** `build.js` and `scripts/*.js`, plain JavaScript with JSDoc
  types that `tsconfig.node.json` checks (`npm run typecheck`). The type checks
  run TypeScript 7 (the `typescript7` alias of `package.json`, called by path
  because both TypeScript packages ship a `tsc`). `typescript` 6.x stays only
  for typescript-eslint, which does not support 7 yet; it goes once it does.
  Until then `node_modules/.bin/tsc`, an editor's workspace TypeScript and the
  type-aware ESLint rules run 6.x, so check types with `npm run typecheck`, not
  a bare `tsc`. Dependabot skips npm aliases, so `typescript7` is bumped by hand
  (`npm install -D --save-exact typescript7@npm:typescript@<version>`), and the
  weekly run fails once it is a month behind. `scripts/build-helpers.js` finds
  the shaders and the popup markup it tightens with `@babel/parser` and
  `@babel/types`, as TypeScript 7 only exports its compiler API as an unstable
  preview
- **Tests** in `tests/frontend/` and `tests/e2e/` (see [Testing](testing.md))

## State and links

The store in `state/` holds what the page shows, and the table of toggles
(`state/toggles.ts`) is where every switch gets its key in the saved state, its
slot or parameter in the link, its button and its row in the phone's sheets. The
parameters a link carries, and how older links are read, are listed under
[Shareable URLs](../features.md#shareable-urls). A link's zoom levels are one
higher than MapLibre's own (see `ZOOM_OFFSET` in `utils/constants.ts`). What a
link and the saved state carry is checked as it is read (`state/urlState.ts`,
`sanitizeSavedState` in `ui/stateManager.ts`), in the first visit's code, so the
store never holds what the page cannot show, such as a line of the cross-section
that is not two places (`isSectionLine`; the store's `crossSectionLine`, which
the tool writes and opens on as the page does).

## Bundles

`npm run build` produces the bundles `BUNDLE_FILES` in `flown/site_assets.py`
lists. `mapApp.bundle.js` starts the map, `features.bundle.js` holds Replay, the
relief, the heat cloud and the ribbons of the 3D view (of every flight and of a
selection: the 3D view cuts the flights once it has arrived, and draws them flat
when it cannot be loaded), the satellite imagery, the profile of the selected
flights, the cross-section (`ui/crossSection.ts`, with its corridor, chart,
words and elements in the `ui/crossSection*.ts` modules beside it; the first
visit carries only its control in the View group and its row in the phone's More
sheet) and the hotspot tour (`ui/hotspotTour.ts`, with its places found in
`calculations/hotspots.ts`, carried the same way), and `wrapped.bundle.js` holds
Wrapped, the content of the statistics panel and the flight list of its Flights
tab (the rail itself is part of the app, and says it is loading until the bundle
is in; see `ui/statsPanel.ts`); the page imports each of the last two the first
time one of its features is opened, and Wrapped's as soon as its button is
pointed at or focused. `search.bundle.js` holds the search of airports and
places (`ui/locationSearch.ts`, with the matching of the site's airports in
`calculations/airportSearch.ts` and the client of Photon in
`services/photon.ts`); the first visit carries only its button, its row in the
phone's More sheet and the `/` key (`followSearchKey` in `ui/lazyBundles.ts`),
and the page imports it the first time the search opens. `phone.bundle.js` holds
the phone's bar and its sheet (`ui/mobileBar.ts`, `ui/mobileSheet.ts`), which a
phone asks for as its page starts and mounts once the managers are there
(`MapApp.followMobileBar`), the columns hidden in the phone layout meanwhile; a
desktop fetches it only when its window turns into the phone layout.
`extras.bundle.js` holds what no first visit needs: the short links and tokens
of shared links for Copy link (`ui/shareLink.ts`, `state/shareTokenPack.ts`),
which every page fetches once it has a moment and pointing at a share control
fetches ahead (a press before it hands the clipboard a promise of the link with
its token); the export of the map as an image (`ui/mapExport.ts`), which the
first export fetches, the Export control's busy state staying in the app; and
the list of flights of an airport's popup (`ui/airportFlights.ts`), with what a
click on a flight says over the heat alone (`ui/pickingHint.ts`). The feature
bundle is fetched ahead of a press as well, once a pointer has rested for 300 ms
on a control that needs it (Replay, the tour, the cross-section, 3D, Satellite,
in the columns or the phone's sheet) or on a row that picks a flight, or the
keyboard focuses one, and once a pointer rests on a flight on the map or a tap
shows one's values (`prepareOnIntent` in `ui/lazyBundles.ts`,
`HoverPaths.prepare`), rather than ahead of every visit. A touch on a control
fetches nothing ahead, as its tap follows, and neither does a control that
cannot act (`aria-disabled`); the same rules hold for Wrapped's button and the
share controls. The reading of a token (`state/shareToken.ts`) is the first
visit's: a link with one is read before anything else reads it.
`local.bundle.js` holds Your flights (`ui/localFlights.ts`, what it says in
`ui/localMessages.ts`): the panel that takes the KML files a visitor drops on
the page, the reading of a drop with the folders in it (`ui/localDrop.ts`), the
store of those files and of what is built from them in the browser
(`services/localStore.ts`), the page's side of the build
(`services/localBuild.ts`), the sheet over the map while files are dragged
across it (`ui/fileDrop.ts`), what says over the map whose flights they are
(`ui/localCue.ts`) and the start of a page that shows those flights
(`ui/localStart.ts`), which has what it asks about the dataset kept in common
with the panel (`ui/localDataset.ts`); the app carries the button, its row in
the More sheet, the watch for a drag of files (`ui/fileDropWatch.ts`), the start
that asks for that configuration (`startApp` in `mapApp.ts`) and the flags both
share (`state/localFlags.ts`). `story.bundle.js` holds the story of Wrapped,
which its dialog fetches when Story is pressed: what the slides say
(`features/story.ts`), their drawing on a 2D canvas of 1080 by 1920 pixels
(`ui/storyArt.ts`, with the land of its globe in `features/land.ts`), the view
that shows and shares them (`ui/storyViewer.ts`) and the ZIP archive a desktop
saves them in (`utils/zip.ts`), and its two videos (see
[The videos of the story](rendering.md#the-videos-of-the-story)). It has no
stylesheet of its own: its view is part of the Wrapped dialog and styled by
`wrapped.css`. The cover's ground is the Satellite switch's imagery and the 3D
view's elevation, whose tile addresses the bundle repeats rather than imports: a
module that two lazy bundles share and the app does not would become a chunk of
its own, which the build refuses, and a unit test holds the copies to the
originals. `shared.bundle.js` is the app itself and everything the lazy bundles
use of it. `yearWorker.bundle.js` is a build of its own, which decodes the year
files and writes the heat sources off the main thread (see
[The year worker](data.md#the-year-worker)). `localWorker.bundle.js` is another,
the worker that builds the visitor's flights: it imports Pyodide from its CDN,
loads lxml and the package's own Python from `flown-src.zip` next to the page
(`site_assets.py` writes it, without the modules of the command line,
`NOT_IN_THE_PAGE`), and runs `flown.browser.build` on the files, with the
airport database it fetches kept in a directory mounted on IndexedDB. The
elevation tiles the build needs it does not fetch itself: it names those its
cache has not, the worker fetches them eight at a time and decodes them with the
browser's canvas (`services/localTiles.ts`), and the build runs again with them,
checking them as it checks a download of its own. The page's Content Security
Policy does not reach a worker started from a file of the site, which gets the
policy of that file's response; a host that sends one would have to allow the
CDN in it.

`yearPreload.bundle.js` (`yearPreload.ts`) is a build of its own as well, and
the one classic script among them: the page runs it right after `map_config.js`,
ahead of the modules, and it requests the two index files and the file of the
year the page opens on, which the app would only ask for once MapLibre and its
own code have loaded. The requests are left on the window (`earlyFiles`) for the
loader to take: WebKit does not hand a `<link rel="preload">` that is still
arriving to a later `fetch`, and downloaded them twice on a slow line. It reads
the year as the app will (`StateManager.loadState`), from a shared link's token,
the link, or the saved state, and takes a few lines of `state/shareToken.ts`
along for it. Every visit waits for it, so nothing else belongs in there.

### Pyodide

The worker loads a pinned release of Pyodide (`PYODIDE_VERSION` in
`services/localWorker.ts`), whose files it checks against the SHA-384 each had
when the release was pinned (`PYODIDE_INTEGRITY`). The npm package `pyodide` of
the same release is a development dependency for one reason: Dependabot bumps
it, and `tests/frontend/unit/services/pyodideRelease.test.ts` then fails until
the worker names that release and the hashes of its files. Take the release on
the branch of that bump:

1. Take a release for the minor version of Python that `.python-version` names
   (3.14; the patch release may differ): Pyodide names its releases after it
   since 314 (`314.0.8` runs Python 3.14), and its lock file has to carry lxml.
2. Set `PYODIDE_VERSION`, and the five hashes, which the failing test prints.
   The package holds the files of the CDN byte for byte, which this checks:

   ```bash
   for file in pyodide.mjs pyodide.asm.mjs pyodide.asm.wasm python_stdlib.zip pyodide-lock.json; do
     printf '%s sha384-%s\n' "$file" "$(curl -sfL "https://cdn.jsdelivr.net/pyodide/v<version>/full/$file" |
       openssl dgst -sha384 -binary | openssl base64 -A)"
   done
   ```

3. Run the real build: the `pyodide` job of `test.yml` runs in a pull request
   that changes the worker, or locally in the Playwright image with
   `FLOWN_E2E_PYODIDE=1 npx playwright test --project=desktop local-flights-pyodide`
   (see [Testing](testing.md)). The hermetic e2e suite stubs the worker and says
   nothing about the release.

### Shared chunk

The bundler moves the modules the entry points share into a chunk that each of
them imports, because several of them hold state that has to be a single
instance. It makes one chunk for every set of entry points that reach a module,
so every lazy entry point imports `mapApp.ts`: everything the app reaches is
then reached by all of them and lands in the one chunk, which has a fixed name
that the site publishes and the page preloads. A module two lazy bundles share
without the app would still get a chunk of its own, and the build fails if it
ever writes another file (`assertExpectedOutputs` in `build.js`); such a module
belongs where the app reaches it (`segmentBounds` in `utils/geometry.ts` is one,
`countryDisplayName` in `utils/formatters.ts`, for Wrapped and the search,
another).

### Vendored libraries

The build copies the Latin WOFF2 files for Inter and IBM Plex Mono and their
licenses from Fontsource into `flown/static/vendor/`. The page loads both fonts
from its own origin. Lucide's license goes there as well (`lucide-license.txt`):
the bundles carry its icons, and the build leaves out the license comments
esbuild would otherwise append (`legalComments`). So do the licenses of MapLibre
GL JS, html-to-image and `flag-icons`, whose files name them at most.

The same command takes MapLibre GL JS and html-to-image out of `node_modules`
into `flown/static/vendor/`, which is what the published page loads them from
(html-to-image with `import()`, on the first export, as one module that
`scripts/vendor.js` bundles from the package's own), and the country flags of
`flag-icons` into `flown/static/flags/` (`scripts/vendor.js`). All of it is
gitignored, and `make clean` removes it. MapLibre is copied with six fixes made
to its minified code (`VENDOR_PATCHES`): two for bugs since 6.10, where tiles
under a camera that looks at a point above the relief (the chase view) were
culled and a GeoJSON tile that loads empty kept the raw data of before, one for
the worker, which cut and kept the tiles of a GeoJSON source that was just
hidden, one for WebKit on Linux (WebKitGTK and WPE, the WebKit of the e2e
tests), whose page process crashed or hung as MapLibre's worker took apart an
elevation tile it was sent as an ImageBitmap: there the tile is read into plain
pixels on the main thread first, as MapLibre does where OffscreenCanvas is
missing (every other browser keeps the bitmap), and two that let MapLibre's
worker read a GeoJSON source from a `blob:` URL without the main thread (see
[The heat sources and the year worker](heat.md#the-heat-sources-and-the-year-worker)).
Each fix has to find its code exactly once, or the build fails: after a bump of
MapLibre, drop the fix it has made unnecessary, or match its code again. Its
stylesheet loses the rules of the controls the app never adds (navigation,
fullscreen, globe, terrain, geolocate, logo and scale; `VENDOR_CSS_STRIPS`),
three quarters of it their icons as `data:` URIs, and the build fails unless
exactly the expected number of rules goes.

### Country flags

The flags are the one asset the wheel leaves out: together they are two
megabytes, and any one export visits a handful, so `site_assets.py` publishes
only the countries the flights touched and lists them in `metadata.json`. A site
generated from a `pip install`, which has no `static/flags/`, publishes none and
the statistics rail falls back to the ISO country code.

## Words on the page

One name for one thing, so nobody has to work out whether two are the same:

- A **flight**, never a trip or a journey.
- The **home base**, the airport most flights of the filter start or end at. A
  badge or a tag beside an airport's name says Home alone.
- A length of time is "48 min", "1 h 05 min" or, from ten hours in a caption,
  "51 h" (`formatFlightTime` in `utils/statsFormat.ts` for the time flown,
  `formatDuration` in `utils/duration.ts` for a part of it). The flight list has
  room for "1h 05m" alone (`ui/flightList.ts`). Only what runs as a clock, such
  as a replay or the axis of a chart, reads "1:05" (`formatTime`).
- Heights are **above sea level** or **above ground**. MSL and AGL are for where
  there is no room, such as the altitude profile and the cross-section.

## Stylesheets

The styles are split the same way as the bundles and travel with them:
`flown/static/styles.css` is linked in the page, `features.css`, `wrapped.css`,
`search.css`, `local.css`, `phone.css` and `extras.css` are fetched alongside
their bundles (see `services/featureLoader.ts`), and each has its own budget in
`tests/test_asset_budget.py` (see [Size budgets](budgets.md#stylesheets)). A
site gets them as `npm run build` minified them into `flown/static/css/`, so a
change to one needs a build before the site is generated again. A rule belongs
in `features.css` when its selector names replay, in `wrapped.css` when it names
Wrapped or what the statistics rail renders, its tabs and the flight list
included, in `search.css` when it names the search panel or its pulse on the
map, in `local.css` when it names the panel of Your flights or the sheet over
the map while files are dragged, in `phone.css` when it names the phone's sheet
or the tabs of its bar (`.mobile-sheet`, `.sheet-*`, `.mobile-tab*`, the sheet's
`.gradient-chip`), and in `extras.css` when it names an airport popup's list of
flights (`.popup-flight*`, `.popup-runways`); the file headers spell out the
rest, including the one-way dependency on `styles.css`.

A surface across the whole width of the map on a phone (the tab bar, its sheet)
takes `--color-bg-edge`, the secondary surface at an alpha of 0.99: Chrome
leaves out the part of the map's canvas an opaque one covers and the same strip
at the opposite edge, and the top of the map showed the page background as high
as the bar (`tests/frontend/unit/edgeSurfaces.test.ts`). The statistics sheet is
opaque, since the labels of the map showed through it at 0.99, and its rounded
top corners keep Chrome from taking it for such an edge.

Whatever has the keyboard's focus is ringed with `--focus-ring`, a token of
`styles.css` that the other stylesheets use as well. On the map's markers it
stands on a dark band, as the heat below them is of the ring's own light blue.

## Build output

- **Format**: ES modules with code splitting; the page has to be served over
  HTTP (`make serve`), it does not work when opened from disk, and the map needs
  WebGL 2
- **Production**: Minified bundles for optimal performance, with the GLSL of the
  custom layers (`ui/*Layer.ts` and `ui/*Shaders.ts`) written without comments,
  indentation and the spaces around most punctuation, line for line
  (`shaderPlugin` in `build.js`); the build fails when a bundle exceeds its size
  budget (see [Size budgets](budgets.md))
- **Development**: Unminified for debugging
- Both write a source map next to the bundle; it holds the mappings and file
  names only, not the TypeScript sources
