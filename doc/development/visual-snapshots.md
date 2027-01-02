# Visual snapshots

`tests/e2e/visual.spec.ts` compares the page's chrome, the flat map and the heat
cloud of the 3D view against committed screenshots, in a desktop browser (the
`visual` project) and, for the bottom bar and its sheet, on a phone
(`visual-phone`):

```bash
make visual
```

It needs podman or docker besides the [setup](../../CONTRIBUTING.md#setup).
Pixel comparisons only mean anything where the rendering is fixed, so they run
inside the Playwright image rather than against whatever browser is on the
machine, in CI and locally alike. The two projects only exist there (or with
`VISUAL_SNAPSHOTS=1`, for an equivalent setup), so a plain `npm run test:e2e`
leaves them out instead of failing on font rendering that was never going to
match.

## Changing them

When a change is meant to alter the look, or the fixture changes, rewrite the
screenshots and commit them:

```bash
make visual-update
```

It passes `--update-snapshots=all`, which rewrites every snapshot that is not
identical; the plain `--update-snapshots` only rewrites one whose comparison
fails. The diff of a failing CI run is in its `visual-diff` artifact.

## The site they are taken of

The snapshots are not taken of `docs/`. The statistics rail and the Wrapped
dialog print figures computed from the flights, and `data/` grows all the time,
so the project has a site of its own: `visual-site/`, built from the few flights
in `tests/fixtures/visual/` (obfuscated like the ones in `data/`, which the
hooks, `make check-obfuscation` and the CI lint job check too), with
`tests/fixtures/airports.csv` and `runways.csv` in place of the OurAirports
downloads and a fixed build time and commit. Both targets build it first,
outside the container, since the image has no Python the package runs on. By
hand:

```bash
npm run build && python scripts/build_visual_site.py
```

The run refuses a `visual-site/` built from other sources, another generator,
another fixture or another version of that script, and names this command: the
script leaves the hash of the fixture in `visual-site/fixture.sha1`, and
`map_config.js` carries the hash of the generator.

Nothing in that site changes on its own and the pinned image renders it the same
on every run once the page is painted anew (`repaint` in `tests/e2e/map.ts`,
which every snapshot needs), so every snapshot is compared exactly
(`maxDiffPixels: 0` and `threshold: 0`, so no pixel may change, not even in
colour). An earlier tolerance of 1% for the rail and the dialog let a missing
control row and three stale snapshots pass. `PINNED_YEAR` in the spec picks the
earlier of the fixture's two years through the URL.
