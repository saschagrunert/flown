# Repository

What whoever maintains this repository has to know: the settings made by hand,
how the site is published, and how the pinned releases and the dependencies are
moved. What a contributor has to keep to is in
[CONTRIBUTING.md](../../CONTRIBUTING.md#repository-rules).

## Settings made by hand

- **Pages.** The Pages source has to be "GitHub Actions" (Settings > Pages). The
  workflow token is not allowed to change it.
- **The ruleset on `main`** (Settings > Rules) requires a pull request, merged
  by rebase (the only merge method the repository allows), and the `checks`
  status, the last job of the `test` workflow, which passes only when every test
  job a pull request runs did, but `security`, `pyodide` and `coverage`, which
  gate nothing (see [Testing](testing.md#ci-and-deployment)). It blocks force
  pushes and deleting `main`, and it requires a branch to be up to date with
  `main` before it merges (strict status checks; the merge queue is not
  available to a repository a user owns), so `checks` passed on what `main`
  becomes. "Update branch" on the pull request merges `main` into it, and the
  run of that push is the one that counts. Admins may bypass the ruleset.
- **Actions.** Settings > Actions > General requires every action to be pinned
  to a full commit SHA and allows only the actions of GitHub and two more by
  name: `codecov/codecov-action` and `astral-sh/setup-uv`. A workflow that uses
  any other action fails until it is allowed there.

## Publishing

On every push to `main` the `test` workflow builds the site from the sources and
`data/` and publishes it to GitHub Pages, in its `site` and `deploy` jobs. The
site is built alongside the tests, and `deploy` publishes it only once every
test job has passed, or was skipped because the pull request's own run had
tested the very same sources (see
[On a push to main](testing.md#on-a-push-to-main)), and only while the commit is
still the head of `main` (a re-run of an older run does not publish; one of its
`deploy` job alone fails). The `unit` job builds its own copy, and the
`e2e-sites` job the two the e2e jobs test: one with a dummy tile API key and,
for the specs that depend on it, one without.

There are no releases. The version is declared once, in `flown/__init__.py`;
`package.json` and `package-lock.json` repeat it and `scripts/check_pins.py`
fails the lint job when the three disagree.

## Python, Node.js and uv

CI and the container image use the exact releases that `.python-version` and
`.nvmrc` name, the only ones the tests run on. They are exact so that a new one
cannot turn `main` red without a change: a Python patch release has broken a
test before, and the gzipped size budgets of `build.js` depend on the zlib
Node.js bundles. A new release, security fixes of Python included, is taken by
hand:

1. Write it into the file, and into the FROM lines of its image in the
   `Dockerfile` with the digest of the new tag. `scripts/check_pins.py` fails
   the lint job until both agree.
2. Check that the pinned uv knows a new Python release, or the setup of
   CONTRIBUTING.md fails: where `uv python list --only-downloads <release>`
   prints nothing, move uv along.

uv itself is pinned in the setup-toolchain action and in the `Dockerfile`, and
Dependabot moves neither to another release: move both by hand, the image with
its digest. The security job audits that release, so the weekly run reports an
advisory for it.

The weekly run fails once a release has been out for a while and is not taken: a
week for a patch release of that Python and for a security release of that major
version of Node.js, 30 days for uv and for TypeScript 7 (the `typescript7` alias
of `package.json`, which Dependabot skips).

## Dependencies

The Python dependencies are declared once, in `pyproject.toml` (runtime
dependencies plus the `test` and `dev` extras and the `build` and `codecov`
dependency groups), and `uv.lock` pins all of them with their hashes. The CI
lint job (`uv lock --check`) and every other job that installs from the lock
(`uv sync --locked`) fail while it no longer matches `pyproject.toml`.
Dependabot's `uv` pull requests raise a range and its pin in `uv.lock` together,
so they test the new release as they come. `make lock` moves every package to
its newest release at once.

Neither takes a release younger than seven days (`exclude-newer` in
`pyproject.toml`; Dependabot waits a day more). A release that is younger, a
security fix say, needs an entry in `exclude-newer-package` for its package.
Remove the entry once that release is a week old: `scripts/check_pins.py` warns
about it from then on, and the weekly run fails until it is gone.

npm refuses to install a dependency whose install script `allowScripts` in
`package.json` does not list, before any script ran: `strict-allow-scripts` in
`.npmrc` asks for that, since npm 11 on its own only warns about such a script
and runs it (npm 10 knows neither setting and runs them all). esbuild's is
allowed, so `npm ci` runs it. The only other one is that of fsevents, an
optional dependency of vite that npm installs on macOS alone: it compiles the
native module anew (`node-gyp rebuild`), which needs a compiler, and the package
ships that module prebuilt, so it is listed as `false` and npm skips it. A new
dependency with an install script has to be listed on purpose, by its name, with
`true` to run the script or `false` to skip it.

The published page carries its fonts (Inter and IBM Plex Mono, from Fontsource),
MapLibre GL JS and html-to-image itself: `scripts/vendor.js` takes them out of
`node_modules` at build time, so `package-lock.json` is the only place their
versions are pinned and Dependabot can bump them like anything else. The page
itself loads no code from a CDN; only the worker of Your flights does
([SECURITY.md](../../SECURITY.md#your-flights)), and moving its Pyodide is
described in [Frontend](frontend.md#pyodide). The e2e fixture fails any test
whose page reaches a third-party origin.

## Container images of CI

The Playwright image is pinned by tag and digest in the FROM line of
`.github/images/playwright/Dockerfile`, which nothing builds: the `e2e`,
`visual` and `pyodide` jobs of `.github/workflows/test.yml` and the `e2e`,
`visual` and `visual-update` targets of the Makefile all read the image from
there. The tag has to match the `@playwright/test` version in
`package-lock.json`, and the digest has to be the one of that tag's multi-arch
index: `scripts/check_pins.py` fails the lint job when either drifts (it asks
the registry for the digest). Dependabot opens the `@playwright/test` bump as a
pull request of its own and does not touch the image: on that branch, run

```bash
python scripts/check_pins.py --fix
```

which writes the new tag with its digest into that file, and commit it. Until
you push that, the jobs that run in the image (and the unit, packaging and
e2e-sites jobs, which the bump changes nothing for) skip Dependabot's own pushes
to the branch rather than fail against the old image, and the lint job is the
one that fails. A new image may render differently;
[regenerate the snapshots](visual-snapshots.md#changing-them) on that branch if
the visual job says so.

The gitleaks image of the secrets job (`.github/images/gitleaks/Dockerfile`) is
bumped by Dependabot itself, in the same pull request as the gitleaks hook of
`.pre-commit-config.yaml`; `--fix` writes it too, should the two have drifted
apart.
