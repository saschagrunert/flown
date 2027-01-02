# Upgrading

What the owner of a copy of this repository, or of a local clone, has to do by
hand when a change here asks for it. How to take the changes themselves is in
[Keeping it up to date](doc/hosting.md#keeping-it-up-to-date). There are no
releases, so the notes are named by what they are about.

## Your flights in data/

For a copy set up before the repository variable `FLOWN_INPUT_DIR`, with its
flights in `data/` in place of the ones of this repository. Its tests fail, as
some are written against the flights of this repository, and then nothing is
published. Move the flights to a directory of their own, and take `data/` back:

```bash
git fetch upstream              # this repository, as in "Keeping it up to date"
git mv data flights
git checkout upstream/main -- data
git commit -s -m "chore: keep the flights in flights/"
```

Before you push that, set the repository variable `FLOWN_INPUT_DIR` to
`flights`, or the flights of this repository are published in place of yours,
and remove `FLOWN_OWN_FLIGHTS` if it is set.

To leave the flights in `data/` for now, set the repository variable
`FLOWN_OWN_FLIGHTS` to `1`. It skips those tests: pytest leaves out the ones
marked `repo_data`, and the workflow skips its e2e jobs, which the `checks` job
then accepts as skipped. Set it in the environment for a local `make test` as
well.

## Files obfuscated by an earlier version

An earlier version kept the time of day of a flight. Such a file fails
`make check-obfuscation`, the hooks and the lint job until `make obfuscate` has
moved it to midnight (`make obfuscate INPUT_DIR=flights` for a directory of your
own). The same goes for a file with a marker, a view or a `<TimeSpan>` outside
its tracks (see
[Troubleshooting](doc/troubleshooting.md#make-check-obfuscation-or-the-commit-hook-fails)).

## From kml-heatmap

The tool was called kml-heatmap before, and its environment variables started
with `KML_HEATMAP_`: they are not read any more. Rename each to the `FLOWN_`
name (`KML_HEATMAP_REQUIRE_AIRPORT_DB` to `FLOWN_REQUIRE_AIRPORT_DB`, and so
on); a run that finds one of the old names says so. The old cache directory,
`~/.cache/kml-heatmap`, is not read either and holds the parsed flights with
their real dates: the run names it as well, and it can be removed.
