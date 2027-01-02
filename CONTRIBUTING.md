# Contributing

Thanks for taking the time to contribute. This document describes the local
setup, the checks that run in CI and the conventions used in this repository.
How the code works is in [DEVELOPMENT.md](DEVELOPMENT.md).

## In short

```bash
git clone https://github.com/saschagrunert/flown.git && cd flown
uv sync --locked --extra test --extra dev && source .venv/bin/activate
npm ci
npm run build                 # frontend bundles (gitignored)
uv tool install pre-commit
make hooks                    # the pre-commit hooks and the pre-push check for real flight dates

make format                   # before a commit
make lint && make test        # before a pull request
git commit -s                 # signed off, one commit per branch
```

## Setup

- Python 3.14 and Node.js 26 or newer. Python 3.14 is required, not merely
  recommended: the code uses its syntax. CI runs the exact releases that
  `.python-version` and `.nvmrc` name; `uv python install` or `pyenv install` in
  the checkout installs that Python.
- [uv](https://docs.astral.sh/uv/getting-started/installation/), the release CI
  runs (`version` of the setup-uv step in
  `.github/actions/setup-toolchain/action.yml`), for example with
  `curl -LsSf https://astral.sh/uv/<release>/install.sh | sh` or
  `pipx install uv==<release>`. It creates the virtual environment from
  `uv.lock` and regenerates the lock.
- podman or docker for `make build` and `make serve` (optional)
- `.editorconfig` tells editors the indentation, line endings and final newline
  that Prettier and ruff write.

`uv.lock` is what CI installs, and `uv sync` makes `.venv` hold exactly those
versions, removing whatever else is in it (install other tools with
`uv tool install`, as pre-commit above). It does not install the package itself
(`[tool.uv] package = false` in `pyproject.toml`): run it from the checkout as
`python -m flown`. `pip install -e '.[test,dev]'` would resolve the ranges in
`pyproject.toml` anew and can pick newer releases than CI tests with.

The pre-commit hooks run ruff (check and format), prettier, typos, gitleaks, the
whitespace fixers and the checks for merge conflict markers and for valid TOML
and YAML on every commit. They also check every KML or KMZ file a commit stages,
wherever it is, for real dates. Apart from gitleaks, the hooks run the tools
from your own environment rather than from a pinned mirror, so no hook revision
can drift on its own. ruff, typos, the file checks of `pre-commit-hooks` (from
the dev extra) and the obfuscation check are resolved off `$PATH` and prettier
out of `node_modules`, so commit with the virtual environment active and after
`npm ci` to get the versions CI installs. The CI lint job runs the same file
checks over every tracked file.

### First build

A site built from the fixture flights of the visual snapshots finishes offline
in under a minute and shows that the setup works:

```bash
npm run build && python -m flown --no-terrain tests/fixtures/visual --output-dir out
python -m http.server 8000 --bind 127.0.0.1 -d out   # then open http://127.0.0.1:8000/
```

`out/` is gitignored. `--no-terrain` skips the elevation tiles, and offline the
airport database cannot be downloaded, so the log warns and the airports keep
the names the files spell.

### Windows

The Makefile, the hooks and the scripts are POSIX (`sh`, `make`, `id`). On
Windows use WSL, where the setup above works as on Linux. The container commands
in [Docker usage](doc/usage.md#docker-usage) are written for a POSIX shell as
well (`$(id -u)`, `~/.cache`), so they do not run as they are in PowerShell or
cmd.

## Checks

Run the same checks as CI before opening a pull request. They use the tools from
your virtual environment and `node_modules`, the same way CI does, so no
container is involved:

```bash
make lint            # uv.lock and the version pins, ruff (check and format), mypy, zizmor, TypeScript 7 (npm run typecheck and typecheck:tests), eslint, knip, prettier, the file checks of the pre-commit hooks, the obfuscation of data/, INPUT_DIR and the visual fixtures, each commit since origin/main (LINT_BASE) with its message, typos; every one even when another fails, and one alone with make lint-mypy and the like (LINT_CHECKS in the Makefile)
make format          # ruff format, prettier
make test            # npm run build and the site in docs/, then vitest (shuffled) and pytest with coverage; pytest flags are in doc/development/testing.md
npm run test:e2e     # Playwright: desktop, mobile and WebKit (see doc/development/testing.md)
make e2e             # the same in the Playwright image, for a system its browsers do not run on (needs podman or docker)
make visual          # the visual snapshots, which run in that image only
make obfuscate       # after adding flights to data/ (see doc/adding-flights.md); rewrites them in place, irreversibly
make check-obfuscation
make lock            # regenerates uv.lock, every package at its newest release; `uv lock` alone after changing pyproject.toml
```

`make help` lists all targets and the current variable values.

The type checks run TypeScript 7 through `npm run typecheck`. A bare `tsc`
(`node_modules/.bin/tsc`), an editor's workspace TypeScript and the type-aware
ESLint rules still run TypeScript 6 until typescript-eslint supports 7 (see
[Frontend](doc/development/frontend.md)).

Because the project targets Python 3.14, `ruff format` writes multi-exception
handlers in the PEP 758 style without parentheses
(`except ValueError, TypeError:`). That is the formatter's canonical output
here, not an oversight: adding the parentheses back is undone on the next
`make format`.

## Repository rules

- **Never commit un-obfuscated KML files.** Generating a site no longer rewrites
  them: run `make obfuscate` after adding flights to `data/` (or pass
  `--obfuscate-inputs`). The pre-commit hook, `make check-obfuscation` and the
  CI lint job verify that every committed file is obfuscated, but only the hooks
  run before the dates would be public. The pre-push hook (install it with
  `make hooks`) checks every commit being pushed, needs nothing beyond Python
  3.14 and refuses the push when it cannot check. The published site carries no
  flight date finer than the year either way; this is about the KML files this
  repository commits.
- **The generated site is not tracked.** `docs/` is only the default output
  directory of a local `make build`; CI builds and publishes the site on every
  push to `main` (see [Publishing](doc/development/repository.md#publishing)).
- **Nor is the frontend build output** in `flown/static/`: the bundles with
  their `.map` files (listed in
  [Frontend](doc/development/frontend.md#architecture)), `css/` (the minified
  stylesheets), `vendor/` (the third-party code copied out of `node_modules`)
  and `flags/` (the country flags of `flag-icons`). It is built by
  `npm run build` and, for the image, inside the Dockerfile; `make clean`
  removes it.
- **Python dependencies are declared in `pyproject.toml`.** Edit it, then run
  `uv lock`: the CI lint job fails while `uv.lock` does not match.
- **An npm dependency with an install script** has to be listed in
  `allowScripts` of `package.json`, or `npm ci` refuses it (see
  [Dependencies](doc/development/repository.md#dependencies)).
- AI assistant files (`AGENTS.md`, `.claude/`) are ignored by git and the
  container build context; keep them local. Only `.claude/settings.json`, with
  the settings of the project, is tracked.

The settings of the repository on GitHub, and how the pinned releases are moved,
are in [Repository](doc/development/repository.md).

## Commits and pull requests

- Use conventional prefixes as seen in the history: `fix:`, `feat:`, `perf:`,
  `refactor:`, `build:`, `ui:`, `test:`, `docs:`, `chore:`, `ci:` (Dependabot
  uses `npm`, `uv`, `docker` and `ci`).
- Sign off every commit: `git commit -s`. The Developer Certificate of Origin
  applies.
- Keep one commit per branch. Amend it when addressing review feedback and keep
  the message in sync with the final state of the change.
- Keep messages concise and describe what changed and why. Do not reference
  issue or pull request numbers in the commit message; GitHub links them in the
  pull request.
- Write in a plain, direct style. Do not use em dashes or en dashes.

## Visual snapshots

A change to the look of the page fails the `visual` job until its screenshots
are rewritten with `make visual-update` and committed:
[Visual snapshots](doc/development/visual-snapshots.md).
