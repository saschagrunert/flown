# Privacy

What the generated site holds and what it leaves out, what can still date a
flight, what the page and the build ask other servers for, and how to scrub the
KML files themselves.

## What the site carries

**The generated site carries no flight date finer than the year.** Flight paths
keep only relative seconds since the start of each flight, which is enough for
the replay and the speed colours; a flight keeps its year, and nothing else.
That holds whatever the input files contain, so nothing has to be done to them
before generating a site. The site shows where you have been and how much you
have flown, but not when.

### Kept

- Coordinates, altitudes, distances, groundspeeds, to five decimals (about a
  metre), from the start of a recording to its end: the taxiing as well, so the
  spot the flights from a home field start and end at, where the aircraft is
  parked, can be read off to within a few metres, unless the build is told to
  leave the ends out with `--trim-ends METRES`: every flight then loses what
  comes before its takeoff roll and after its landing roll where the times show
  them (a stale first fix or a drive home with it), and then its points within
  that distance of where the rest starts and ends, the taxiing and the parking
  spot with them (300 covers the apron and the taxiway of most fields; a
  recording that never leaves that distance is left out). A drive goes only from
  a home at the height of the field or up to 300 ft above it, as the takeoff
  counts only from a wait no higher than the lowest the recording was before it:
  a recording that starts or ends on the move, or at a home 30 m or more below
  the field or 300 ft or more above it, publishes the drive but for that
  distance around its first or last fix, so switch the logger on and off at the
  field. The extent of the map and the airports are worked out from what is
  left, and the landings counted before, so they stay as they were. That hides
  the ends only while the KML files stay private: the files in `data/` of a
  repository on GitHub are as public as the site (see
  [Hosting](hosting.md#your-own-site-on-github-pages)), and an obfuscated file
  keeps every point of the taxiing at full precision, so the parking spot can be
  read off the repository whatever the site leaves out. The `site` job of the
  `test` workflow builds without it as well, unless the repository variable
  `FLOWN_ARGS` names it. To keep the ends private, build the site with it from
  files that are not committed
- Airport visit counts
- Per flight, the number of full-stop landings, touch-and-goes and go-arounds,
  and the field and runway of each touchdown, without a time
- Flight time per year and per aircraft
- Airport names: a placemark name that holds an ICAO code OurAirports knows
  (`EDDS`, `EDAQ Halle-Oppin`) or is nothing but a code, and both sides of a
  route name as written, with or without a code (`Home strip - Aunt farm`). A
  route name between two people (`Anna Mueller - Bob Smith`) therefore publishes
  their names as airports, unless a field with a code is next to them. The build
  warns with every name it publishes that is not the name the airport database
  gives its code (`EDDS Stuttgart`), so a name that only looks like one
  (`ANNA Mueller`) is named too, and so is one with codes the parser could not
  name it by (`Anna EDDS EDDF`); `--list` names them below its table. Without an
  airport database the build cannot tell them apart and says so once
- The aircraft registration and type of a file name (`1_DEHYL_DA40.kml`); the
  registration only when it starts with an ICAO nationality mark (`D-EHYL`,
  `DEHYL`, `OE-AKI`, `N12345`; a mark of one letter with as many characters
  after it as that state gives, four for `D`), so `ANNA` or `MIKE` is dropped
  with a warning, although a name that happens to have the shape of one
  (`DAVID`, D-AVID) is not; the type only when it is a type designator with a
  digit (`DA40`, `C172`, `PA-28-181`) or one of the ICAO designators without one
  (`GLID`), in capitals. Any other text there is dropped with a warning, a type
  of letters alone too (see [the rule](usage.md#kml-file-naming-convention)),
  and so is a type that names a day, a week, a part of the year or an hour
  (`SAT16`, `SAT-16`, `FRI13`, `LUN16`, `W33`, `W33-2`, `Q3`, `Q326`, `H2`,
  `AM10`; `DO27`, `MI8`, `W3`, `Q400` and `H125` stay)
- Model names from `aircraft.json` for the registrations in the export. Flown
  removes recognized dates and times, but other text in a model name is public
- The order of the flights: each year lists them in input order, which is the
  order of their dates for numbered and Charterware file names. Together with
  the speeds, tracks and runways of each flight, that order narrows down when
  each one was flown, for someone who compares them with weather archives or the
  flights of others; the registration with the track may find the flight itself
  in a public ADS-B archive, with its date (see
  [What can still date a flight](#what-can-still-date-a-flight))
- The same again in the link preview pages of each year and flight (their year,
  airports and aircraft), and images of the tracks
- The number of flights and the years they span, in the description of the page
- The title you give the site, if any (`--site-title`): the site does not say
  whose flights it shows, unless that does. A name in it ties every flight, with
  its aircraft and airports, to a person, in each link preview and in search
  engines too

### Removed

- Individual flight dates and times
- Any placemark name that is no airport name: free text such as
  `Flight with Anna` or `Untitled Path` names no marker. The airports of such a
  flight are the fields it took off from and landed at, where the landings found
  them, which the touchdowns of its path info name anyway
- Dates, parts of dates, times of day, weekdays, holidays and Unix times in
  placemark and file names, in all the forms and languages
  [Forms of dates](date-forms.md) lists. Where a name could hold a date, the
  date goes, also from a place named after one. Aircraft types and ICAO codes
  are never touched. What may be a date or a name (`August tour 2026`) stays,
  and the build warns of an airport name that holds one
- A registration that holds a date, a time of day or a weekday
  (`1_16AUG26_DA40.kml`, `1_MONDAY_DA40.kml`), or starts with no nationality
  mark (`1_ANNA_DA40.kml`), with a warning
- A placemark name, a side of a route or the type of a file name that still
  holds a date after 16 passes of the stripping, each taking out what the one
  before uncovered: all of it goes, not only its dates

## What can still date a flight

**Someone who compares it with other sources may still find out.** Public
archives of ADS-B and Mode S receptions can be searched by aircraft, and every
flight here is published with its year, its route, its exact track and the
registration its file name gives. If a receiver heard the transponder on that
flight, the archive has the same track with its date and time. Nothing in the
site or in the obfuscated files prevents that. A file name without the
registration (`1_Flight.kml`) leaves it out of the site, which makes the search
harder, not impossible, since such an archive can be searched by place as well.

The one full date it carries that depends on the flights is when it was built:
`map_config.js` holds the build date (the day in UTC, without the time) and the
short hash of the commit it was built from, and the statistics panel shows both.
It also holds a hash of the generator's own files (`generator`), which the tests
compare with the checkout and which holds no date. A site built right after a
flight therefore hints at the day of that flight, but not at its time. The files
carry the day as well, as their modification time, which a server sends as
`Last-Modified`: 00:00 UTC of the build day, and a second later for a file a
second build of the day changed. Every file the flights decide (the data, the
page, the flags and the previews) gets the build day on every build, changed or
not, so none of them keeps the day of the build that first published it, which
would date its flight; only a bundle, stylesheet or icon a build did not change
keeps its time. A time an older build or another tool left, which can hold the
time of day, is replaced by the build day. The directories a build writes in get
00:00 UTC of the build day as well, which a directory listing would show
otherwise. With `FLOWN_STABLE_MTIMES=1` the time is taken from the content
instead (see
[How the output directory is written](usage.md#how-the-output-directory-is-written)).
Set `SOURCE_DATE_EPOCH` to stamp a different day. The commit is `FLOWN_COMMIT`
(with its remote in `FLOWN_REPOSITORY`, which `make build` sets from your
checkout), else `GITHUB_SHA` on GitHub Actions (in the repository
`GITHUB_REPOSITORY` names, on the server `GITHUB_SERVER_URL` names, which is
`https://github.com` unless the workflow runs on GitHub Enterprise, so the link
is right on a fork as well), else `HEAD` of the checkout the tool runs from. The
hash links to the commit only when the repository is known.

That is the site. A repository the KML files are committed to keeps its own
dates: a public one dates every committed flight to the day of its commit, in
the commit itself, in the Actions run it started and in the Pages deployment
that followed, however well the files are obfuscated. Whoever publishes their
flights in a public repository should therefore push them in batches, some time
after the last of them, so that no push dates a flight. Coarse commit dates
(`GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE` set to the first of the month, say)
only hide the date inside the commit: when it was pushed is public whatever the
commit says, in the Actions run the push starts, in the events GitHub lists for
the repository and in the Pages deployment that follows. So are the title and
the description of a pull request, and the name of the branch it comes from. The
pre-push hook (`make hooks`) warns when a push adds the flights of one trip: up
to three flights, or legs that each start where the one before ended and come
back to the field of the first only at the end. It counts every KML file a push
adds outside `tests/`, in `data/` or in the directory a copy of the repository
keeps its own flights in (`FLOWN_INPUT_DIR`, see
[Hosting](hosting.md#your-own-site-on-github-pages)). It refuses a push to a
branch whose name holds a date, a time of day, a weekday or a holiday when the
commits pushed to that branch add or change a flight (`flights-2026-08-16`); a
branch of code pushed along with them passes. The same goes for a tag, and for
the message of an annotated one, which git publishes as it does those of the
commits. When the remote already has the flights it only warns, of a branch or
tag at a commit that adds or changes one. To a remote never fetched from it only
warns as well: it cannot tell new flights from those the remote already has.

## Requests to other servers

Every server the page asks (below) sees the visitor's address and which site
asks: the browser names the origin of the page (`https://<user>.github.io`,
without its path) in every request the page makes to another site, so a tile
server knows whose map a visitor looks at.

**The page asks CARTO for the base map on every view**: the map tiles of the
area in view and the fonts of their labels (`*.basemaps.cartocdn.com`), at every
zoom and pan. CARTO sees the visitor's address and which tiles, so roughly where
on the map they look, and the key of the site (see
[The key of the base map](#the-key-of-the-base-map)). It is the one server
outside the site that every view of the page contacts.

**The build asks AWS for the elevation tiles of the area you flew over** (see
[Elevation data](output.md#elevation-data)): tiles of about 25 km across at 50
degrees north, fetched once and cached, with nothing else in the request. Pass
`--no-terrain` to build without them.

**The build downloads the OurAirports database** (see
[Airport database](output.md#airport-database)): the airports and runways CSV
files from GitHub Pages (`davidmegginson.github.io`), on the first run and again
once the cached copy is 30 days old, with nothing about your flights in the
request.

**The page asks AWS for the elevation tiles of the area in view** while the 3D
view is on, at every zoom, to draw or shade the relief: AWS sees the visitor's
address and which tiles, so roughly where on the map they look, as CARTO does
for the base map. Otherwise only the story of Wrapped asks AWS (below).

**The page asks EOX for the satellite imagery of the area in view** while the
Satellite switch is on (see [Satellite imagery](output.md#satellite-imagery)):
EOX sees the visitor's address and which tiles, as AWS and CARTO do. Nothing is
fetched from EOX while it is off, and it is off unless the visitor, their saved
state or the link they followed turns it on; the one exception is the story of
Wrapped.

**The page asks EOX and AWS for the ground of the story's cover** when Story is
pressed in Wrapped (see [Wrapped](features.md#wrapped)), whatever the Satellite
switch and the 3D view say: at most 48 satellite tiles and as many elevation
tiles of the area the flights of the story cover, so both see the visitor's
address and roughly where those flights went. Nothing is asked of either before
the press, and the pictures themselves are drawn in the browser and go nowhere
unless the visitor shares them.

**A video of the story asks them for its ground as well**, and OpenFreeMap for
the map around the home base, when its Make video is pressed: at most 144
satellite tiles and 36 elevation tiles, for the replay as many as 192 more
satellite tiles of the whole world and closer and closer around the home base,
and for the one of the home base as many as 52 vector tiles of OpenFreeMap
(`tiles.openfreemap.org`), which then sees the visitor's address and where the
home base is. The video is made in the browser and goes nowhere either unless
the visitor shares it.

**The page asks Photon for the places a visitor searches for** (see
[Search](features.md#search)): once the visitor has typed three characters or
more into the search and paused or pressed Enter, the page sends what was typed,
in lower case, to Photon of komoot (`photon.komoot.io`), which looks it up in
OpenStreetMap. Photon sees that text, the visitor's address and which site asks
(the browser names the page's origin in a request to another site), but no
cookie, no address of the page and nothing about the flights or the map in view.
The site's own airports are matched on the page, and a text that is the code or
the whole name of one of them (`EDAQ`, `EDAQ Halle-Oppin`) is not sent; one that
only starts like one (`EDA`, `Halle`) or is its name without the code
(`Halle-Oppin`) is, as it may name a place as well. Nothing is sent while the
search is closed or holds fewer than three characters, and the page keeps the
answers to the last 50 texts for the visit, so it does not send one of them
again.

**The page asks open flightmaps for the aviation charts of the area in view**
while the Aviation switch is on and the map is zoomed in far enough to draw them
(see [Aviation](features.md#aviation)): its tile server
(`nwy-tiles-api.prod.newaydata.com`) sees the visitor's address and which tiles,
as EOX does. Nothing is fetched from it while the switch is off, which it is
unless the visitor, their saved state or the link they followed turns it on.

**The page asks the Pyodide CDN for the Python runtime** (`cdn.jsdelivr.net`)
the first time a visitor drops their own flights on it (see
[Your flights](features.md#your-flights)), and then AWS for the elevation tiles
and GitHub Pages for the OurAirports database as a build does (above), from a
worker in the browser. The files dropped and everything built from them stay in
the browser's storage; the requests carry nothing of them beyond which elevation
tiles the flights touch, as a build's do, so AWS learns roughly where they went.
**Leave out the ground heights**, a choice of the panel, asks AWS for none, and
stops a build on its way that would. It is about the build alone: a story of
Wrapped and its videos ask for the ground of the visitor's own flights as of any
others (above), once they are pressed. Once they are shown, the map moves to
them, so the servers of the map in view (CARTO, and AWS, EOX and open flightmaps
while their layers are on) learn roughly where the visitor's own flights are, as
they learn where any visitor looks. On a site at `<user>.github.io`, every Pages
site of that account can read the storage the files are kept in (see
[Hosting](hosting.md#your-flights-and-the-origin)).

**An airport's popup links its coordinates to Google Maps**: nothing is sent
unless the visitor follows the link, which opens Google Maps at the airport in a
new tab, without the address of the page.

## Obfuscating the KML files themselves

**Your input files are read and left alone** unless you pass
`--obfuscate-inputs`, which cannot be undone. Scrubbing them is a separate need:
this repository commits the files in `data/`, and they must not carry real
dates. `--obfuscate-inputs`, or `python -m flown.obfuscate <dir>` on its own,
rewrites them in place (atomically, after validation). Read-only files and
symlinks are reported instead of rewritten.

### What the rewrite changes

**The times.** The timestamps of a flight are shifted by one offset of whole
seconds so that it starts at 00:00:00 UTC on January 1st of its year: the
intervals between its points, the gaps between its tracks and so its durations,
speeds, landings and flight time stay exactly as they were, while neither its
date nor its time of day is left. A flight across midnight stays in one piece
and in the year it started in. A file holding flights on several dates moves
each of them to midnight on January 1st of its own year.

**Times outside the track.** The flight starts with its first gx:Track (without
one, with the first path that has a time of its own); a time of a saved view, a
point marker or a `<TimeSpan>` around the track that is in none of the tracks of
the flight moves to the end of the one before it, or to the start of the flight,
since the `00:00:00` of the day of the flight, or the midnight between an
evening and a morning, would say how long after or before midnight it was. A
time during a track keeps its place, so take out by hand one that a reader can
tell, such as the midnight that a track crosses. Flights of several days land on
one day, so this holds for a view or markers of a day without a track as well: a
pair of markers two hours apart next to a flight of 40 minutes ends up within
it. Where ten points or more, over two minutes or more, time the flight, as in
the export of a flight tracker, and a line next to them has a time of its own
that does not cover them, their times would become one: such a file is not
rewritten, and the error says what to change in it. A `<TimeSpan>` of a Folder
or a Document keeps its length when a LineString inside has no time of its own,
since it is all that says how long that flight took, unless it covers a whole
day or more.

**The times of a logger whose clock was not set.** The same goes for the
`00:00:00` a logger writes at the start of a track until its clock is set, for
the clock that ticks from there, for a midnight in the middle of a track where
the logger lost its fix, and for the `23:59:59` or `00:00:00` at the end of a
track that ends the day and not the flight: every time out of order that is
before the start of its track or after its end moves to the time before it, or
to the start, and so do those midnights, which the long gap next to them tells
(see [Troubleshooting](troubleshooting.md#a-flight-is-missing)); the site leaves
them out. Three cases are yours to look at:

- In a file on January 1st already such a gap may be one of the recording, so
  the check only warns of one of more than two hours.
- A flight timed by a `Point` for every position (Flightradar24, GPSBabel) keeps
  such a midnight or end of the day, and with it its time of day: the check only
  warns of the gap next to it, before the rewrite and after it, and the points
  beyond it have to go by hand.
- A `<TimeSpan>` of a LineString that starts or ends at midnight may be one of a
  flight that did, so it keeps its length; the check and the rewrite warn of it,
  and only before the rewrite can you see it.

**The texts.** A date in a name that the parser reads a year from
(`EDDS to EDDP - 16 Aug 2026`, `EDDS 2026-08-16`, or without one of these forms
the first date that writes its year out, `EDDS 16.08.2026`, which becomes
`EDDS 01.01.2026`) moves to January 1st of its year. Every other date, part of a
date, time of day, weekday, holiday and Unix time the check would report in a
name, a description or another element of free text (a `<Snippet>`, an
`<address>`, the `<value>` of a Data, a `<SimpleData>`) goes (`EDDS-EDDP 16 Aug`
becomes `EDDS-EDDP`), as often as it takes until none is left (`Sat Sat 16 Aug`
loses both), up to 16 times: a file whose text still changes then (one built to
show a date again whenever one goes, `Aug2Aug2Aug2...`) stays as it was, for the
check to list. A Charterware description keeps its date, moved to January 1st
with `12:00AM` as its time. Descriptions follow the same rule as names, so where
a number could be a date it goes with the dates: `Fuel 26.08 gal` loses `26.08`
and `LOWI 08-26` loses `08-26`. Only what stands right next to a removed date
changes, so the rest of a description (its links, line breaks and HTML) stays as
written.

**The file names and the creator.** Charterware file names move to January 1st,
other file names lose their dates, times, weekdays and holidays the same way
(`1_DEHYL_DA40_16Aug.kml` becomes `1_DEHYL_DA40.kml` and
`EDDS Sat 14:30 16 Aug 2026.kml` becomes `EDDS.kml`, unless that name is taken
or nothing or a date is left), and every creator field is replaced.

### What the rewrite leaves in the files

- The year of each flight
- The durations between points, counted from midnight
- Full precision coordinates and altitudes
- The order of the flights (from the file numbering)
- Names and other text without a date: a pilot's name, a registration or notes
  an app wrote into the file, and the names and descriptions of places. The site
  publishes none of the fields of `<ExtendedData>`, but the file does

When a date cannot be removed (in an element the tool does not rewrite, say, or
a file name that is taken without it), the rewrite lists it and stops rather
than leaving a file half scrubbed.

### What the check looks for

`python -m flown.obfuscate <dir> --check` verifies a directory. What counts as a
date, a time of day, a weekday or a holiday, and what is only printed as a
possible one, is in [Forms of dates](date-forms.md).

- **Timestamps**: every flight must start at 00:00:00 on January 1st (a fraction
  of a second may follow), with no time of a view, a marker or a `<TimeSpan>`
  outside its tracks and none of a track before its start or after its end. The
  timestamps of one track (a gx:Track, the tracks of a gx:MultiTrack, or a
  Placemark without either that is no point marker) count as one flight and are
  never split, and so do tracks no more than 12 hours apart in one year; the
  TimeStamp of a point marker joins the flight before it within two hours,
  across New Year too. A track that starts after New Year keeps its year, as the
  site does, even right after a flight that ended the night before, unless it
  overlaps that flight in time or its Placemark has a TimeSpan that begins
  before New Year: then it moves into the year that flight or that TimeSpan
  starts in. A recording that runs longer than the two days after January 1st
  that a flight past midnight runs into fails the check rather than being cut in
  two, and so do legs of a trip on several days less than 12 hours apart in one
  file: the check says to split the file into one per day of flying.
- **Full dates**: none may appear anywhere in a file or its name, except January
  1st and those two days.
- **Parts of dates**: the text of an element, a comment, the name of a field (a
  Data, say) and the name of the file hold none, as the year of the flight
  completes it. A number alone outside a name or a description is a number
  (`<value>16.8</value>`, the `<heading>` of a view), and the rewrite only takes
  a part of a date out of the elements of free text, so one anywhere else has to
  go by hand.
- **Weekdays and holidays**: none may be named anywhere, as they name the day as
  well: the timestamps no longer fall on it.
- **Times of day**: the name of the file carries none, except for the sequence
  number in the time slot of an obfuscated Charterware name, and neither do the
  names and descriptions in it, nor a Unix time of a past day in the text of an
  element (see
  [Troubleshooting](troubleshooting.md#make-check-obfuscation-or-the-commit-hook-fails)).
- **Directories**: the name of one below `<dir>` holds no date either, on its
  own or with those above it (`2026-08-16/`, `2026/08/16/`; a year alone
  passes), since a repository publishes the path of a file, and what may be a
  date in it (`August tour 2026/`) is printed as for a file. The rewrite lists
  such a directory rather than renaming it. The name of `<dir>` itself is not
  checked, and `--obfuscate-inputs` checks no directory; the hooks read the path
  below the root of the repository. Nor does the check pass over a directory it
  cannot list: it fails on it.

A comment, a processing instruction or a CDATA section inside a text hides
nothing from the check (`16<!-- -->.08.2026`, `16.<![CDATA[08]]>.2026`), nor
does the HTML of a description (`16&nbsp;Aug`, `<b>16</b>.<b>08</b>.2026`, or a
full date or one with a month name in the cells of a table) or the percent codes
of a link (`2026%2D08%2D16`), which the rewrite leaves to be fixed by hand.

Two kinds of number are not taken for a part of a date or a time, as the rewrite
cannot reach them: a half of the coordinates of a map link with a comma in
percent codes (`?q=48.12%2C11.10`), when the other half can be neither, and four
digits after the word of a flight in the id of a style or a schema
(`landing_1200`) or in the `styleUrl` or `schemaUrl` that names it. With
anything else of a clock there (`landing_12:00`, `landing_1200Z`), in the id of
a Placemark or in the name of a Data, they are.

### What the hooks check

The pre-commit hook runs the check on every KML file a commit stages, wherever
it is, and the pre-push hook (`make hooks`) on every one the commits being
pushed add or change. The pre-push hook also refuses a commit message that names
a date, a time of day, a weekday or a holiday when its commit adds or changes a
KML file (`Add flight 16 Aug 2026`, `Add flight EDDS-EDDF 1430Z`), and the
message of a tag at such commits: the history of the repository is as public as
the files. What it refuses there is what the name of a file may not hold, a Unix
time included, and a possible date (`August tour 2026`) is printed there too.
Midnight passes (`00:00:00 UTC`, `12:00AM`), the time every obfuscated flight
starts at. What it says of the names of branches and tags, and of a push that
adds the flights of one trip, is in
[What can still date a flight](#what-can-still-date-a-flight).

## The key of the base map

The CARTO key is a public client-side tile key. It is embedded in the generated
`map_config.js` and in the base map style URL `index.html` preloads, and
published with the site by design, because the browser needs it to load the base
map. The generated site is not committed; the key lives in the repository
secrets and in the deployed site only.
