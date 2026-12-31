# Data

The Python side and the data it writes: the package and its locked dependencies,
how the parser joins split tracks and drops second recordings of a flight, how
the groundspeed of a row is averaged, the format of the year files, the
elevation tiles the build samples, and the year worker that decodes the files in
the page. What the files hold is described for users in
[Output and technical details](../output.md).

## Python package and dependencies

The dependencies are declared once, in `pyproject.toml`: the runtime
dependencies plus the `test` and `dev` extras, and the `build` dependency group
with the setuptools that builds the package. CI and the setup in
[CONTRIBUTING.md](../../CONTRIBUTING.md#setup) install what `uv.lock` pins with
`uv sync --locked`, and the container image exports the same pins with
`uv export` and installs them with `uv pip install --require-hashes`, so every
one of them installs with the hashes the lock records and nothing is resolved
from the ranges. None of them installs the package into that environment: the
tests and the site builds run it from the checkout, the container image copies
the sources and runs them from `PYTHONPATH`, and the packaging job of CI builds
the wheel from the `build` group without build isolation and installs it on its
own. Run `uv lock` after changing the dependencies, or `make lock` to move every
package to its newest release.

### Runtime dependencies

- `lxml` - Fast XML parsing for KML files
- `rcssmin`, `minify-html` - Output minification (HTML/CSS)

## Split tracks and recordings of one flight

`join_split_lines` in `flown/parser_standard.py` joins the `LineString`s of a
file that are one flight in pieces. A line continues the one before it
(`_continues`) when both have the same name, the one before has not landed
(`_ends_on_ground`: it came back down to within 30 m of its lowest altitude
after climbing 150 m above that, or it has flown and its last three points stand
within 15 m of each other), and the line starts within 50 m of where the one
before ended, with the same time span or within 30 minutes of its end. Without
times, or without a name, only the point of the split written twice (the same
longitude, latitude and altitude) joins them. A line has flown once its
altitudes span 50 m or it is more than 5 km long: before the takeoff every line
of a track written fix by fix stands or taxis, and so does one that pauses at
the holding point. Such a track is also down to 30 m above its lowest point
before it lands, so `_join_landings` then gives a flight the lines after that
back: one that never climbs 50 m, starts at the very point where the flight
ended and follows it by the same rule of names and times is the rest of its
landing and the taxi, no flight of its own. A document `TimeSpan` over a flight
out and one back, or two untimed flights of a placemark named after the
aircraft, stay two flights. The `gx:Track`s of a file's placemarks go through it
as well, with `timed`: a track continues the one before only when its times
begin when the one before ended or later, so the times of the joined flight stay
in order, and it may start further than 50 m away by what
`MAX_GROUNDSPEED_KNOTS` covers in the gap between them, unless it starts on the
ground: that is the next flight, after one whose recording stopped on final. A
flight that climbs from 8,000 ft, or comes back down there, looks by its
altitudes as if it were on the ground, so neither track is where the aircraft
flew on (`_flies_on`): at 45 kt or more over the last ten seconds of the one,
the first ten of the other and all the time between them, for up to two minutes.

tar1090, the map of ADS-B Exchange and of many private receivers, starts a new
`gx:Track` whenever the aircraft takes off or lands. Those on the ground hold 0
for every altitude and no `altitudeMode`, next to tracks that say `absolute`.
`_with_ground` in `flown/parser_gx_track.py` gives each to the flight it follows
within a minute, or else to the one after it, at the altitude the flight has
there. One between two flights is parted at its longest stop, of five minutes or
more; without such a stop it is a touch-and-go, and all is one flight. One next
to no flight is left out with a warning, unless it gets more than 10 km from its
first point (`_with_flights_without_altitudes`): that is a flight of a logger
that writes 0 for the altitude it does not know, merged into one folder with
another app's.

After `drop_duplicate_paths` in `flown/path_content.py` has dropped the exact
copies, `drop_overlapping_paths` in `flown/duplicates.py` drops a recording of a
flight another one of the same year records as well (and of the year before or
after, for the recordings within 15 hours of New Year, `_around_new_year`): two
timed recordings are one flight when they overlap in time by more than half of
the shorter one and are within 300 m of each other at 20 moments spread over the
time they share (two of them may be further apart). That holds for recordings on
the real clock, the files of a user who does not obfuscate them. Obfuscated
files, though, start every flight at midnight on January 1st, so two recordings
of one flight line up only if they were started in the same second, and every
flight of a year overlaps every other.

Two real clocks may be off, though: a phone on its own clock, a logger that
writes GPS time (18 s ahead of UTC), or one that writes the local time as UTC.
Two recordings on real clocks that the comparison as they are tells apart are
therefore lined up as below as well, but only by a shift two real clocks are off
by (`_real_clock_shift`): up to a minute, or within 25 s of a whole number of
half hours up to 15 hours. Two that neither moved at about one time nor took off
about a whole number of half hours apart are not lined up at all
(`_clocks_may_line_up`), which spares finding the shifts of most pairs of
flights of one day. Two flights of one day the same way at the same pace would
line up at some shift; the rule keeps them apart unless they flew that close to
a whole number of half hours apart, took off and landed together within 15 % of
the shorter one's time in the air (30 s at least), and stayed within 150 m all
the way. A shift of half hours lines up recordings of two files only: one file
was written by one clock, so the circuits of a session in it never line up with
each other, nor in an obfuscated file, where one ends before the next begins.
Two files are two by their paths, folders and all (`source`, set by the run):
two folders may hold files of one name. No shift lines up two recordings that
name two registrations (`_two_aircraft`), nor does any comparison: two aircraft
flying in formation are as close as one flight on two loggers, and two flying
one circuit an hour apart line up as well as one flight on two clocks. Two
circuit flights of one aircraft, or of files that name none, flown an hour apart
to within 25 s with as many laps at the same pace, would still count once. Only
Nepal and the Chatham Islands keep a time zone off by a quarter hour; a logger
there writing the local time as UTC counts its flight twice. Recordings on real
clocks more than 15 hours apart are never compared: the earlier ones are gone
through in the order they started, and one that ended that long before a
recording started is passed over for it and every later one
(`_MAX_CLOCK_OFFSET_S`). That took a year of 8,000 flights from one field from
17.8 s to 1.5 s, where every recording was compared with every other before.

Where one of two recordings starts in the first three days of its year
(`_clock_known`), only the time from its takeoff run to its last landing counts
(`_Timed.moving`, faster than 20 m/s over 10 s), since two flights from one
field stand and taxi in the same places. At 20 moments of the shorter one,
`_clock_shifts` looks up (in a grid of 300 m cells, which also holds the lines
between fixes far apart) when the other passed closest to where it was, and a
shift of the clock that at least three of them agree on to within 5 s is checked
as above, but within 150 m: with the time free, circuits flown at one field on
different days come within 300 m often enough. Every two recordings of a year
are compared, which most flights from one field pass the first look at (their
areas overlap), so the 20 moments of each recording are worked out once, and a
set of the cells the other comes near (`_Timed.reach`) leaves out the moments it
cannot be found near before a line of it is looked at: two flights that are near
each other at fewer than three of them are none. That halved the time of a year
of 1,000 flights made of the flights of `data/`, each copied a few hundred
metres off, from 23 s to 11 s.

The flights of `data/` all start at the same moment, and the two of them that
come closest to one flight (two flights of D-EAGJ at EDAQ) are still apart at 11
of the 20 moments. A copy of each of them with 11 m of noise and a clock of its
own is found for all 103, and for 98 of them when it keeps every tenth fix only.
Recordings without times are not compared.

Of the recordings of one flight, `_pair_recordings` leaves out, from the one
that says least on, every one the others hold at least nine tenths of
(`_MAX_LOST`), measured by the time it was in motion (`_Timed.in_motion`), not
by how long the logger ran. The stretches faster than taxiing before the first
that climbs or sinks 300 ft within three minutes (`gains_quickly` in
`flown/geometry.py`, once the altitude glitches are smoothed over), and those
after the last, are left out of it: a drive to the field or home from it on a
phone log left on. Where none does, all count. A recording that names the
aircraft says more than one that does not, its registration first and then its
type, and of two that name as much the one with more points does. So a dense or
named log of the last quarter of a flight does not replace the whole one, and a
phone log over two flights gives way only when both have files of their own.
Where two recordings of one flight each hold a part the other lacks, the one
that was in motion longer stays. A recording that stays without naming the
aircraft takes the name from the one it replaces (`_name_aircraft`), unless
those name two aircraft. The warning names the files, and the order of the input
plays no part.

Both drops run in `select_exported_paths` in `flown/data_exporter.py`, before
`_export_site` in `flown/pipeline.py` takes the map extent and the airports from
the paths that are left: a dropped copy or recording neither widens the map nor
adds an airport.

The parser drops XML comments and processing instructions while it reads a file
(`remove_comments` in `_parse_kml_tree`), so a comment inside a `<coordinates>`,
a `<gx:coord>`, a `<when>` or a `<name>` no longer ends its text there; the
obfuscator reads a `<when>` past a comment the same way.

## Flight time

Each segment row carries its start time. The optional `end_time` in `path_info`
gives the end of the last moving row on the same relative clock. The decoder
attaches it to that row only, provided the whole path decoded. Older exports
omit it, so statistics end at the last known start and replay estimates the
final segment from its speed.

## Groundspeed

The groundspeed of a row is the average over the segments that start within a
minute of it (`SpeedWindow` in `flown/segment_calculator.py`,
`SPEED_WINDOW_SECONDS` wide), standing still included. A segment longer than the
window (`outlasts_the_window`: a paused logger, a lost fix) stays out of it,
since it would enter with all of its time and take the minute before it down to
a few knots. Its own row takes the window around its start, or its own speed
where that window is empty, as with a logger that writes a fix every few
minutes. A row without times gets the path's average speed, which with
`--trim-ends` stays that of the whole flight.

A logger that loses its fix in flight repeats its last position for up to a
minute or two and then writes the kilometres it missed in no time, as one jump
or a burst of short ones. The jump is faster than any aircraft and no
measurement, so the window held the time of the stall without its distance, and
a steady cruise read a third too slow for two minutes. `_hand_back_catch_ups`
gives the distance of such a run back to the segments the logger stalled in, so
that they come to one groundspeed; one that is faster on its own already gets
none of it.

Two more cases go the same way. A logger may write what it missed in one segment
of up to half a minute, slow enough to be a measurement: one of 0.5 km or more
that is over the limit below is taken for a catch-up as well, and stays a
measurement when no slower stretch before it takes it. And where the receiver
jumps back and forth, a catch-up of that length may come out faster than the
flight was measured at, because the receiver was still behind after the one
before. The segments between the two then share one groundspeed with it, if that
brings it down to what was measured within the two minutes of the window.

It leaves a run out, as before, where it is a position error rather than a
catch-up. After a catch-up the track goes on from where it leads, while an error
is taken back: by the same run (a single fix that is off), within 30 seconds by
segments slow enough to be measured, or by another run of 0.3 km or more within
five minutes whose jump cancels it out. Shorter ones that cancel out are what a
logger caught up on along the opposite legs of a circuit. A run from before the
aircraft was measured to move is the receiver finding its first position, and
one that would make the flight more than a fifth faster than it was measured
anywhere else (`CATCH_UP_SPEED_MARGIN`) is not the way of this aircraft. An
error that is taken back later than that, or never, and is slow enough for the
limit still reads as a catch-up.

On `data/` it raised 12,834 of 145,398 rows and lowered none, 2,186 of them by 5
kt or more; the rows above 1,000 ft that read more than 20 % below the distance
over the time of the same two minutes went from 805 to 261, most of the rest in
three flights with a disturbed receiver. Each raised row but 11 reads no more
than a twentieth and a knot above the straight line between the positions up to
a minute and a half either side of it, or above what the flight read elsewhere
within five minutes. Those 11 are up to 14 kt faster, in three flights whose
logger lost its fix again and again. The two cases added to it later changed 319
rows of six flights, five of them with a disturbed receiver, and took the top
speed of three down from 152 to 142, 158 to 148 and 165 to 153 kt.

## Year file format

The year files are data format 8 (`FORMAT_VERSION` in `flown/segment_codec.py`,
`DATA_FORMAT_VERSION` in `services/yearDecode.ts`; bump both together, the page
refuses any other).

Format 8 lays the segments out column by column across all flights of the year
instead of flight by flight: `start`, each of the five `columns` and `ground`
are arrays of one entry per flight, in the order of `path_info`, which carries
the ids (`null` for a flight without times or ground). Written flight by flight,
the five columns and the ground alternated every few hundred values, and gzip's
32 KB window kept switching between unrelated number streams. On `data/` the
2026 file went from 203,957 to 189,722 bytes gzipped at level 6 (-7.0 %, what
GitHub Pages serves) and 2025 from 387,354 to 355,840 (-8.1 %); raw they barely
changed. One flat array per column with row counts came out within 0.1 % of
that, so each flight keeps an array of its own, which lets the page check and
cut one flight short without losing the rest. The exporter streams every array
into a fragment of its own per chunk (`_PARTS` in `flown/data_exporter.py`) and
joins them like before; `split_segments` in `tests/codec.py` turns a file back
into one entry per flight for the tests.

Format 7 writes the latitude and longitude columns as second differences: each
value is how much the step from the row before changed, the step before the
first row counting as zero. An aircraft holds its course and speed for many
rows, so the latest year on `data/` shrank by 8.5 % raw and 7.3 % gzipped. The
other columns stay first differences, which their second differences made
larger. Rounding the times to whole seconds would have saved another third of
the time column, but a segment shorter than the rounding then took no time, and
the heat of the map moved with it.

Format 6 wrote the groundspeeds in whole knots instead of tenths of a knot. The
exporter rounds them to whole knots already (`exported_knots` in
`flown/export_pipeline.py`), so the tenths only added a trailing zero to every
speed difference: 2.3 % of the year files on `data/`, 0.9 % gzipped. The encoder
refuses a speed that is not a whole number of knots. Times stay at a tenth of a
second, which the replay needs for fixes less than a second apart.

Format 5 wrote the altitudes in steps of 20 ft instead of 100 ft, which cost
about 4 % more gzipped year files on `data/`, and added the landings of every
flight with timestamps to its `path_info`: `landings`, `touch_and_goes`,
`go_arounds` and the `touchdowns` as `[airport, runway]`. `flown/landings.py`
reads them with the parse of each file (in the parse workers) from the
full-precision track, with the fields and the runways of the OurAirports
database (`load_runway_database` caches `runways.csv` next to `airports.csv`),
and the parse cache keeps them with the paths; its key covers both databases.
The page only adds them up.

Format 4 added a `ground` column per path: the ground under every row in steps
of 10 ft, as differences like the other columns, left out for a path whose
ground is not known. `flown/terrain.py` computes it at build time from the
Terrarium elevation tiles of AWS, shifted to meet the altitudes the flight
recorded taxiing at both ends, so the correction lives in one place and the page
only reads the result (`groundProfileFt` in `calculations/groundProfile.ts`
falls back to the line between the fields without it). The statistics panel
takes for the cruise what is more than 1,000 ft above that ground as well, and
says "above the field" instead of "above ground" when a flight had none and was
measured above its own lowest altitude.

### airports.json

`airports.json` is not versioned: the site is always built with its data, and
the page reads it as it is. Its `code` field (the ICAO code in the name,
`airport_icao_code` in `flown/airport_lookup.py`, which also merges the
airports) came with format 4 of the year files as an addition: the page shows
the code the export found rather than reading the name again, and an airport
without a code shows none.

## Elevation tiles at build time

The tiles (zoom 10, about 100 KB each) are cached as PNGs in `terrain/` of the
[cache directory](../output.md#cache-directory) and decoded by a small
pure-Python PNG reader in a process pool; `data/` needs a few hundred. The
decoded pixels of a tile are kept next to its PNG (`<tile>.pixels`, compressed
with zstd, checked against its CRC), so a later build reads them in a fraction
of a millisecond instead of decoding the PNG again. A tile is only cached once
its every chunk checks out, so a download cut short is fetched again rather than
kept. A failed request or a server error is tried again three times, with pauses
of 1, 2 and 4 s (by the build in the page once, without a pause: offline, the
pauses would hold up every build there). When the last attempt could not reach
the host at all, the host is given up for the run. A server error only costs
that tile, unless three tiles in a row (across the fetch threads, without a tile
that got through between them) used up their attempts on server errors: then the
host is given up as well, rather than every tile of the run spending its
attempts and pauses. Each fetch thread keeps one connection to the host, through
the proxy that `HTTPS_PROXY` names unless `NO_PROXY` exempts the host, and a
redirect away from the host or from https is refused. Offline, or for a tile
that cannot be fetched, the build goes on and the flights under it get no
ground; one warning says how many. `FLOWN_REQUIRE_TERRAIN=1` fails it instead,
which the `site` job of CI sets. The ground is sampled once in the main process
and kept as one array of elevations per path, aligned with its points
(`sample_path_elevations`), which is what the export chunks are handed: a
million points take tens of megabytes this way, where a mapping of coordinates
took more than a gigabyte. `--no-terrain` skips the tiles altogether, which
`scripts/build_visual_site.py` does: its snapshots show no 3D view. The CI jobs
that build from `data/` restore the tile cache with `actions/cache`.

## The year worker

`yearWorker.bundle.js` is a build of its own and shares nothing with the others:
it is everything that works on the year files, and on the heat sources made of
them. The page head preloads it (a `modulepreload` beside the shared chunk), so
its download overlaps the app's; the loader imports it with the first year file
(`services/dataLoader.ts`), and the file then starts itself a second time as a
module worker, which parses and decodes the year files off the main thread and
hands the columns back as typed arrays; the page builds its dataset from them a
few milliseconds at a time (`services/yearDecoder.ts`,
`services/yearDataset.ts`). The worker also draws the heatmap's heat and writes
the GeoJSON of the heat sources and of the lines along the flights (the heat
lines and the colour layers' lines, `services/flightLines.ts`), which MapLibre's
worker reads from Blob URLs (see
[The heat sources and the year worker](heat.md#the-heat-sources-and-the-year-worker)).
Where the worker cannot be used, the same code runs on the main thread.
