# Troubleshooting

What the generator says when a flight does not come out as expected, and what to
do about it.

The build log names the file in every warning. `--debug` (or
`python -m flown --debug <file>` on a single file) shows what the parser found.

## A flight is missing

Look for these lines:

- `Excluding path without a determinable year: <file> (<name>)`: the parser
  found no date. It takes the year from the track's own times (the first
  `<when>` of a `gx:Track` that belongs to a point of the path, so a flight
  across New Year stays in the year it started in, or a `<TimeStamp>`), then
  from a `<TimeSpan>`, then from a date in the track's placemark name
  (`EDDS to EDDP - 16 Aug 2026`), then from a Charterware `<description>`, then
  from a `<TimeStamp>` or `<TimeSpan>` of the enclosing `<Folder>` or
  `<Document>`, and finally from the `Point` placemarks of the file
  (Flightradar24 puts the times of a flight on a trail of points next to its
  line, SkyDemon a `Log Start: 04 Feb 2025 10:35 Z` marker) when the times or
  dates they have all fall into one year, or their times lie within seven days
  of each other (a flight across New Year takes the year of the earliest). When
  none of these gives a year, the first other date in the placemark name that
  writes the year out does (`16 August 2026`, `16.08.2026`, `Aug 16, 2026`, but
  neither `16.08.26` nor `20260816`), or else the year after the number of a
  glider that could be a day and a month (`OE-1608 2026`); never the file name.
  A time that cannot be read (neither ISO 8601, `YYYY-MM-DD HH:MM:SSZ` nor a
  date without a time of day such as `2026-08-16`, `2026-08` or `2026`) does not
  count. Export the flight again with its times. This only leaves out a track of
  a file that has another one to export; a file none of whose tracks has a year
  stops the run (see below).
- A `gx:Track` time more than seven days from the track's median, or out of
  order with its neighbours, is a logger glitch: that point loses its time (and
  so its groundspeed), the rest of the track keeps theirs. So is a midnight
  (`00:00:00` UTC or in the zone of the times, on any day but January 1st) at
  the start of a track that a gap of more than ten minutes follows, more than
  twenty of the usual intervals of the track: a logger that knows the date
  before the time writes it until its clock is set. Its clock may tick there for
  up to a quarter of an hour, from a first time within the first minute of the
  day. The same goes for the end of the day (`23:59:59` or `00:00:00`) after
  such a gap at the end of a track. A position of exactly 0,0 is dropped as a
  missing fix.
- Part of a flight is missing: a fix the aircraft cannot have flown to from the
  one before (one coordinate zeroed, a sign flipped) is dropped as a position
  spike, and so is a short stretch of them (up to ten fixes, or a fiftieth of a
  long track). At either end that includes the stale fixes a logger writes
  before its receiver has a position of its own, which can cut the first or last
  minutes of a recording. `--debug` names them:
  `Dropped <n> position spike(s) in <file>`.
- The file is not picked up at all: only files ending in `.kml` or `.kmz` (in
  any case) are read. A `.kmz` archive is read without unpacking it: its
  `doc.kml` at the root, or else its first `.kml` file, is the flight, up to the
  100 MB of a KML file (the files macOS adds to a zip, `__MACOSX/` and `._`
  names, are skipped). An archive with another archive in it, none with a `.kml`
  in it, or one that is encrypted or uses a compression Python cannot read (such
  as Deflate64) stops the run. The obfuscator cannot rewrite inside an archive,
  so `make check-obfuscation` and the hooks fail on one; unzip a `.kmz` before
  committing it.

## The run stops

One broken file stops the whole run, so a site never silently misses a flight:

- `Error processing <file>`, followed by `<n> of <m> file(s) failed to parse`:
  the file is not valid KML (not XML at all, or cut off before its first track).
  A file cut off later, as a logger whose battery ran out leaves it, is read up
  to where it ends, with a warning that gives the parser's message with the line
  (`<file>: damaged, the points after it may be missing (...)`); white space
  before the XML declaration, a UTF-8 file that says it is UTF-16 and `gx:`
  elements without the declaration of their namespace are read as if they were
  right, and a longitude past 180 (a track counted on across the date line, or
  one written from 0 to 360) as the same place within KML's range. Flights can
  use `LineString`, `gx:Track` or KML 2.3 `Track` geometry, even in the same
  file or inside a `MultiGeometry`. Polygons are skipped with a warning. So is a
  track whose `altitudeMode` is `clampToGround` or `relativeToGround`, because
  its altitudes are not above sea level. A track without `altitudeMode` is read
  as absolute, which is what flight logs write. Only the tracks that an ADS-B
  Exchange (tar1090) export holds for the time on the ground, with an altitude
  of 0 throughout, become part of the flight next to them at its altitude, or
  are left out when there is none and they stay on the airfield.
- `Error processing <file>: not a KML file: its root element is <gpx>`: a file
  of another format with the extension of a KML file; see
  [Adding flights](adding-flights.md#1-export-the-flight) for a GPX or IGC file.
- `<file>: <n> line(s) without times next to a timed track ignored`: the file
  holds a recording with times and, in another placemark, a `LineString` without
  any (the planned route some apps add). Such a line is no flight. A line whose
  placemark has a `TimeStamp` or `TimeSpan` stays, but one of a folder that
  holds the recording as well is none of the line.
- `<file>: <n> of <m> points left out`: more than a tenth of the points of the
  flight are damaged (`8.5;50.0` in place of `8.5,50.0`, say) or have no usable
  position or altitude. The flight is shown without them; export the file again
  if it was not meant to be so.
- `<file>: <reason>`, followed by `<n> of <m> file(s) hold no flight to export`:
  the file parsed, but nothing of it would reach the site. A file whose flight
  is only skipped as a copy of one in another file (see below) does not stop the
  run. The reason says why:
  - `no valid coordinates`: a well-formed document without a single point the
    parser reads (it warned `<file>: No valid coordinates found` before), such
    as one without any `LineString`, `gx:Track` or `Point`
  - `no track of two or more valid points (waypoints are none)`: a waypoint file
    or one that marks places on the map, which holds no flight, or a line of
    which only one point is valid
  - `no track of two or more points with altitudes above sea level`: it holds
    lines without altitudes (a route plan), or tracks clamped to or relative to
    the ground
  - `no track with a determinable year`: see above for where the year comes
    from; a planned route has none, so export the track log instead
  - `every track with a year stays on one spot`: a recording that never moved
- `<file>: no track is left once --trim-ends takes out its ends`, followed by
  `<n> file(s) hold no flight once --trim-ends takes out their ends`: every
  flight of the file stays within `--trim-ends` of where it starts and ends, a
  recording of taxiing, say. Lower `--trim-ends` or remove the file.
- `<n> of <m> input file(s) are not valid KML files`: a file is empty, a symlink
  or larger than 100 MB.

Fix or remove the file and build again.

## A flight has no speed and no replay

Its file holds no time for its points. Charterware tracks never do. The track of
a Flightradar24 or GPSBabel file is a line, which takes its times from the timed
`Point`s next to it, and stays without when

- more than one position in twenty has no such point, or
- a long gap (more than ten minutes, and more than twenty of the usual
  intervals) sets apart a quarter of an hour or less of the times at the start
  or at the end: that may be a clock that was not set yet, or the end of the
  day, and would give the time of the flight away.

## The flight shows the wrong aircraft, or none

The registration comes only from the file name. Check the name against the
pattern: `N_REGISTRATION_TYPE.kml`, where a fourth part and any after it are
dropped with a warning, or the Charterware pattern with a valid date and time.
The registration part has to look like one: capitals and digits with at least
one letter, `DEHYL` or `D-EHYL`. A name that does not (`2025_summer_trip.kml`)
names no aircraft, and neither does a four-letter ICAO code after a date
(`20250601_EDDS_EDDP.kml`). The hyphen is only restored for the nationality
prefixes the tool knows (see [the list](usage.md#kml-file-naming-convention));
any other registration is used as written, so write it with its hyphen the way
it should appear. A model name that is missing or wrong comes from
`data/aircraft.json`; its keys may be written with or without the hyphen and in
any case. With several input directories, the nearest `aircraft.json` wins (see
[Aircraft model data](usage.md#aircraft-model-data)).

## An airport is not recognized

The airport names come from the track's placemark name (SkyDemon names it after
the route, such as `EDCM Kamenz - EDAC Leipzig-Altenburg Airport`) or from the
route in a Charterware file name (`LOAV-LOAV`), and the ICAO codes in them are
looked up in the [OurAirports](https://ourairports.com/) database:

- `Airport database unavailable`: the database could not be downloaded, so the
  names stay as the KML file spells them and have no country. Run the build
  again with network access; CI refuses to publish without it. A download that
  failed is not tried again for an hour: to force one, pass
  `--refresh-airports`, or delete `airports.csv`, `runways.csv` and the
  `.download-failed` markers from the
  [cache directory](output.md#cache-directory).
- A route name is split where a hyphen or the word `to` stands between spaces
  and an ICAO code follows (`EDDS Stuttgart - EDDP Leipzig`); in a name without
  such a place, where an en or em dash, `>`, `->`, `→` or `to` in any case does
  (`EDDF > EDDM`); and in a name without either, where a hyphen, a dash, `>`,
  `->`, `→` or `/` stands between two codes without spaces (`EDDF-EDDM`). So
  `EDDF - EDFE > EDDS` goes from `EDDF` to `EDFE > EDDS`. Airport names may hold
  a hyphen between spaces themselves (`LFBN Niort - Marais Poitevin`), so only a
  place followed by a code counts. A name with more than one such place that
  starts with a code is a route of several legs and goes from the first stop to
  the last (`EDAQ - EDAU - EDDC` from `EDAQ` to `EDDC`, shown as
  `EDAQ … - EDDC …`; the stops in between get no marker). Any other name with
  more than one is no route: it is shown as written, and the flight gets no
  arrival from the name. A name that is no route but holds the codes of the
  fields the flight took off from and landed at (`Lesson 5 - EDAQ to EDAC`) gets
  those two as its airports, where the landings found them.
- A code OurAirports does not know keeps the name from the file. Outside a route
  such a code names an airport only as the whole name (`EDXX`): a word in the
  shape of a code among others (`SOLO flight`, `EDXX Home strip`) is free text.
  Without OurAirports every such word counts as a code. A name without an ICAO
  code is shown as an airport only as an end of a route
  (`Home strip - Aunt farm`), and not as a single word (`Home`). Any other
  placemark name without a code (`Flight with Anna`) is free text: the flight's
  airports are then the field of its first takeoff and that of its last
  full-stop landing, where the landings found them (see
  [Airport database](output.md#airport-database)), and it has none where they
  did not (a first takeoff from a field the database lacks, or a takeoff after
  the last full stop): a route end counts only where it has a marker. Codes in
  lower case count in a route whose departure and arrival both start with a code
  the database knows (`edaq - eddp`, `edaq - eddp 16 aug`), not as a single
  word: `farm` is an airport in South Africa.
- A recording that starts in the air (more than 400 m above the airport and
  level) gets no departure marker, and the arrival only gets one when the flight
  has an arrival airport (the name is a route, or its landings found the field)
  and the track ends in a landing. A level cruise high above the field does not
  count as a landing. When the database has no elevation for the field, a level
  start or finish at taxi speed counts as on the ground. The check applies to
  each flight, even if another flight used the same field. A name that is a
  single airport (`EDDS` for a local flight) gets its marker at the start, and
  the flight counts for it.
- An airport OurAirports knows only counts when the flight started or ended
  within 10 km of it (and the metres of `--trim-ends`): over low ground a
  recording cut short in the cruise is as low as a landing, and a wrong name
  would put a marker on a field the flight never saw. The run warns with
  `no arrival at` or `no departure from`, the file and the distance. A logger
  left on during the drive home keeps the airport: where the landings, as the
  build counts them, put the first takeoff or the last full stop at it, the ends
  of the recording do not matter. Where they do not have it, the takeoff and the
  landing roll count rather than those ends, if the times show them.
- The small fields of the USA and Canada have codes with digits (`KL08`,
  `CNC4`), which count where OurAirports knows an airfield of that code; types
  of aircraft (`C172`) and weeks (`KW28`) are none
- Markers with the same ICAO code are merged into one; of a name with a code
  OurAirports knows that code counts, not a word in the shape of one
  (`SOLO flight EDDC` is merged with `EDDC`). A name without a code is merged
  with the marker of the same name, wherever that is, or else with a marker
  closer than 1.5 km. Two different ICAO codes are never merged, however close
  the airports are. Flights that share a marker use its name in the list and on
  the map.

## A flight appears twice

The same file named twice on the command line (directly and through its
directory) is read once, with `Ignoring duplicate input`. The same flight in two
files, such as one export copied under two numbers, is kept once and the copy is
skipped with a warning. So is the same flight recorded twice, by a phone and the
panel GPS or exported by two tools: two recordings with times that overlap by
more than half of the shorter one, and are in the same place at the times they
share, are one flight. The clocks of obfuscated files need not agree, since each
starts at midnight: such recordings are lined up by where they flew, and then
have to be within 150 m of each other. So are two on real clocks that are off by
a few seconds (GPS time runs 18 s ahead of UTC), or two files whose clocks are
off by whole half hours (a device that writes the local time as UTC) and whose
takeoffs and landings agree once lined up. A flight that took off around
midnight on New Year may start in two years on two such clocks: the recordings
around it are compared across the years as well. Two recordings that name two
registrations are never one flight: two aircraft flying in formation are as
close as one flight on two loggers, and two flying one circuit an hour apart
would line up as well. Nor are two flights of one file, of which one ends before
the other begins. Circuits flown alike and saved in a file each can still be
taken for copies once obfuscated, as every file starts at midnight then: keep
the circuits of a session in one file.

The recording that holds more of the flight stays, so a log of a part of it, or
of one of two flights a phone recorded in one go, does not replace the whole.
Where they hold the same to within a tenth of the time in motion, the one whose
file name gives the aircraft stays, otherwise the one with more points. A drive
to the field or home from it on a phone log left running does not count as time
in motion, unless the road climbs or drops 300 ft within three minutes. The
warning names both files. The skipped one adds no airport and does not widen the
map. Delete it from `data/`, unless only its file name gives the aircraft: the
one that stays takes the aircraft from it, so rename that one first.

## One flight shows as several, or two as one

A logger that writes a long track as several `LineString`s, each starting where
the one before ended, splits one flight into pieces, and the parser joins them
again: a line continues the one before it when both have the same placemark
name, the one before did not end on the ground after a flight, and the line
starts within 50 m of its end, at the same `<TimeSpan>` or within 30 minutes of
its end. The lines of a taxi before the takeoff belong to the flight, and so do
those of the taxi after the landing when each starts at the very point where the
one before ended. Without times, only the point of the split written twice joins
them. Lines that remain separate and inherit one `<TimeSpan>` share its duration
in proportion to their distances. Separate spans with identical times also share
their duration, except when they begin on January 1st UTC, when obfuscation can
give independent flights identical times.

The `gx:Track`s of placemarks are joined the same way, when the times of the one
after begin no earlier than those of the one before end, and also further than
50 m away when the aircraft could have flown there in the time between them at
600 kt (a logger that lost its fix for a while); the tracks of one
`gx:MultiTrack` are one flight anyway, and the build warns of those that are
more than 12 hours apart, such as the days of a logger. Give the pieces of a
flight one name, and flights of their own different names or times.

## The flights show but the map behind them is black

The flights, the airports and the heat are in the site itself; the map under
them is streamed from CARTO (`basemaps.cartocdn.com` for the style,
`*.basemaps.cartocdn.com` for its tiles, glyphs and sprite; see
[With an API key](usage.md#with-an-api-key-optional)). Flights over a black map
mean those requests fail: a proxy, a firewall or an ad blocker blocks the host,
or, on a site built with a key, the key is wrong, expired or restricted to
another referrer. When the style itself cannot be loaded the page says so and
offers Retry; blocked tiles, glyphs or sprites only leave holes and a line in
the browser's console. To tell the two apart, open the browser's developer tools
on the Network tab, reload and filter for `cartocdn`: a request shown as
blocked, cancelled or failed without a status points at the network or an
extension, so try another network or switch the blocker off for the site; a
`401` or `403` on the style request points at the key, so check it and its
referrer restriction in the CARTO dashboard, or build without one, since the
base map loads without a key today. Nothing of the site is lost either way: the
flights, the statistics and Replay work over the black map.

## `make check-obfuscation` or the commit hook fails

Run `make obfuscate`, then check again. It takes the dates, parts of dates,
times of day, weekdays and holidays out of names, descriptions and file names
(`1_DEHYL_DA40_16Aug.kml` becomes `1_DEHYL_DA40.kml`). When a date cannot be
removed (in an element the tool does not rewrite, or from a file name that is
taken without it or has nothing left), the rewrite names the file and the date
and stops rather than leaving it half scrubbed; remove the date by hand. The
same goes for a weekday, a holiday or a time of day anywhere else in a file
besides its timestamps, and for a date split by a CDATA section
(`16.<![CDATA[08]]>.2026`), by the tags of an HTML description
(`<td>16</td><td>Aug</td>`) or by a character reference (`16&nbsp;Aug`). A
directory the check cannot list fails it too: fix its permissions. So does one
named after a day or a month (`2026-08-16/`, `2026/08/`): rename it by hand. A
trip whose legs on several days are less than 12 hours apart is one flight that
runs past the days after January 1st: split the file into one per day of flying,
as the check says. A file with a marker, a view or a `<TimeSpan>` before the
start of its tracks, after their end or between two of them fails as well when
an earlier version rewrote it, until `make obfuscate` has moved those times.

`Track starts at midnight, long before its next time` is a warning and fails
nothing: the recording has a gap of more than two hours right after its first
fix, or an earlier version rewrote the file of a logger whose clock was not set
at first, and the gap is the time of day of the flight. Only you can tell. For
the second, remove the first `<when>` of the track and its `<gx:coord>` (all of
them before the gap), then run `make obfuscate`; a file rewritten now has its
first times moved to the start of the flight.
`Track ends long after the time before` is the same for the end of the day at
the end of a track, and `TimeSpan starts or ends at midnight` for that of a
LineString, which the rewrite cannot tell from a flight that long: correct the
`<begin>` or the `<end>` in the original, as the rewritten file shows it no
more. `Times of Points start long before the next one` and
`Times of Points end long after the one before` say so of a flight timed by a
`Point` for every position, whose times the rewrite does not correct: unless the
gap is a stop, remove the Placemarks beyond it, then run `make obfuscate`.
`Time out of order, before the start of its track or after its end` fails the
check: an earlier version left it, and `make obfuscate` moves it.

The pre-push hook also refuses a commit message that dates a flight it adds or
changes (`Add flight 16 Aug 2026`), or gives its time of day
(`Add flight 1430Z`): reword it with `git commit --amend` or a rebase. Midnight
passes there (`moved to 00:00:00 UTC`, `12:00AM`), as the time every obfuscated
flight starts at. Four digits that are a year and a time at once, such as
`2026 local` (20:26), count as a time. A duration written like a time of day
(`Flight time 1:25`) cannot be told from one and has to go as well. A place
named after a weekday other than `Friday Harbor`, `Thursday Island` and
`Sunday Creek`, or after a holiday other than `Christmas Island`,
`Christmas Creek`, `Easter Island`, `Pentecost Island`, `Weihnachtsinsel`,
`Christmas Flying Service` and the others followed by `Harbour`, `Island`,
`Creek`, `Valley`, `Coast`, `Hill`, `Township`, `Province`, `Field`, `Airfield`,
`Airport` or `Airstrip` (or their plurals), needs another name as well. That
takes the Scottish `Easter` (eastern) of `Easter Nether Cabra Farm Airstrip` and
the first name `Silvester` (`Silvester Meier`) along, and `SAT` (San Antonio)
right before a time goes as a weekday (`KAUS to SAT 14:30` becomes `KAUS to`). A
code of the US of two digits and a `Z` up to 23 goes as an hour in UTC (`15Z`,
McCarthy in Alaska).

A number of 10, 13, 16 or 19 digits in the text of an element (not in an
attribute, and not the id after the `#` of a reference such as
`<styleUrl>#1712345678901</styleUrl>`) that reads as a Unix time between 2000
and today, in seconds, milliseconds, microseconds or nanoseconds, fails the
check unless it is midnight on January 1st:
`Unix time not at midnight on Jan 1, remove it: 1710406320`. The rewrite takes
it out of names and descriptions, and out of the other elements of free text (a
`<Snippet>`, the `<value>` of a Data) where other text stands with it; alone in
a value, or anywhere else, it cannot tell whether it is a time or some other
number, so it leaves it alone: remove or change it by hand. Numbers that would
be a time after today, such as most phone numbers, pass, and so do the distances
and angles of a view (`<range>`, `<altitude>`, `<heading>`).
