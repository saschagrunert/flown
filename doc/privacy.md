# Privacy

What the generated site holds and what it leaves out, what the page and the
build ask other servers for, and how to scrub the KML files themselves.

## What the site carries

**The generated site carries no flight date finer than the year.** Flight paths
keep only relative seconds since the start of each flight, which is enough for
the replay and the speed colours; a flight keeps its year, and nothing else.
That holds whatever the input files contain, so nothing has to be done to them
before generating a site. The site shows where you have been and how much you
have flown, but not when.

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

## Your input files

**Your input files are read and left alone** unless you pass
`--obfuscate-inputs`, which cannot be undone.

## Requests to other servers

Every server the page asks (below) sees the visitor's address and which site
asks: the browser names the origin of the page (`https://<user>.github.io`,
without its path) in every request the page makes to another site, so a tile
server knows whose map a visitor looks at.

**The page asks CARTO for the base map on every view**: the map tiles of the
area in view and the fonts of their labels (`*.basemaps.cartocdn.com`), at every
zoom and pan. CARTO sees the visitor's address and which tiles, so roughly where
on the map they look, and the key of the site (see the end of this page). It is
the one server outside the site that every view of the page contacts.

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
**Without the ground under the flights**, a choice of the panel, asks AWS for
none, and stops a build on its way that would. It is about the build alone: a
story of Wrapped and its videos ask for the ground of the visitor's own flights
as of any others (above), once they are pressed. Once they are shown, the map
moves to them, so the servers of the map in view (CARTO, and AWS, EOX and open
flightmaps while their layers are on) learn roughly where the visitor's own
flights are, as they learn where any visitor looks. On a site at
`<user>.github.io`, every Pages site of that account can read the storage the
files are kept in (see [Hosting](hosting.md#your-flights-and-the-origin)).

**An airport's popup links its coordinates to Google Maps**: nothing is sent
unless the visitor follows the link, which opens Google Maps at the airport in a
new tab, without the address of the page.

## Obfuscating the KML files themselves

That is a separate need: this repository commits the files in `data/`, and they
must not carry real dates. `--obfuscate-inputs`, or
`python -m flown.obfuscate <dir>` on its own, rewrites them in place
(atomically, after validation). The timestamps of a flight are shifted by one
offset of whole seconds so that it starts at 00:00:00 UTC on January 1st of its
year: the intervals between its points, the gaps between its tracks and so its
durations, speeds, landings and flight time stay exactly as they were, while
neither its date nor its time of day is left. The flight starts with its first
gx:Track (without one, with the first path that has a time of its own); a time
of a saved view, a point marker or a `<TimeSpan>` around the track that is in
none of the tracks of the flight moves to the end of the one before it, or to
the start of the flight, since the `00:00:00` of the day of the flight, or the
midnight between an evening and a morning, would say how long after or before
midnight it was. A time during a track keeps its place, so take out by hand one
that a reader can tell, such as the midnight that a track crosses. Flights of
several days land on one day, so this holds for a view or markers of a day
without a track as well: a pair of markers two hours apart next to a flight of
40 minutes ends up within it. Where ten points or more, over two minutes or
more, time the flight, as in the export of a flight tracker, and a line next to
them has a time of its own that does not cover them, their times would become
one: such a file is not rewritten, and the error says what to change in it. A
`<TimeSpan>` of a Folder or a Document keeps its length when a LineString inside
has no time of its own, since it is all that says how long that flight took,
unless it covers a whole day or more. The same goes for the `00:00:00` a logger
writes at the start of a track until its clock is set, for the clock that ticks
from there, for a midnight in the middle of a track where the logger lost its
fix, and for the `23:59:59` or `00:00:00` at the end of a track that ends the
day and not the flight: every time out of order that is before the start of its
track or after its end moves to the time before it, or to the start, and so do
those midnights, which the long gap next to them tells (see
[Troubleshooting](usage.md#a-flight-is-missing)); the site leaves them out. In a
file on January 1st already such a gap may be one of the recording, so the check
only warns of one of more than two hours. A flight timed by a `Point` for every
position (Flightradar24, GPSBabel) keeps such a midnight or end of the day, and
with it its time of day: the check only warns of the gap next to it, before the
rewrite and after it, and the points beyond it have to go by hand. A
`<TimeSpan>` of a LineString that starts or ends at midnight may be one of a
flight that did, so it keeps its length; the check and the rewrite warn of it,
and only before the rewrite can you see it. A flight across midnight stays in
one piece and in the year it started in. A file holding flights on several dates
moves each of them to midnight on January 1st of its own year. A date in a name
that the parser reads a year from (`EDDS to EDDP - 16 Aug 2026`,
`EDDS 2026-08-16`, or without one of these forms the first date that writes its
year out, `EDDS 16.08.2026`, which becomes `EDDS 01.01.2026`) moves to January
1st of its year, and every other date, part of a date, time of day, weekday,
holiday and Unix time the check would report in a name, a description or another
element of free text (a `<Snippet>`, an `<address>`, the `<value>` of a Data, a
`<SimpleData>`) goes (`EDDS-EDDP 16 Aug` becomes `EDDS-EDDP`), as often as it
takes until none is left (`Sat Sat 16 Aug` loses both), up to 16 times: a file
whose text still changes then (one built to show a date again whenever one goes,
`Aug2Aug2Aug2...`) stays as it was, for the check to list; a Charterware
description keeps its date, moved to January 1st with `12:00AM` as its time.
Descriptions follow the same rule as names, so where a number could be a date it
goes with the dates: `Fuel 26.08 gal` loses `26.08` and `LOWI 08-26` loses
`08-26`. Only what stands right next to a removed date changes, so the rest of a
description (its links, line breaks and HTML) stays as written. Charterware file
names move to January 1st, other file names lose their dates, times, weekdays
and holidays the same way (`1_DEHYL_DA40_16Aug.kml` becomes `1_DEHYL_DA40.kml`
and `EDDS Sat 14:30 16 Aug 2026.kml` becomes `EDDS.kml`, unless that name is
taken or nothing or a date is left), and every creator field is replaced.
Read-only files and symlinks are reported instead of rewritten. Obfuscated KML
files still contain:

- The year of each flight
- The durations between points, counted from midnight
- Full precision coordinates and altitudes
- The order of the flights (from the file numbering)
- Names and other text without a date: a pilot's name, a registration or notes
  an app wrote into the file, and the names and descriptions of places. The site
  publishes none of the fields of `<ExtendedData>`, but the file does

`python -m flown.obfuscate <dir> --check` verifies a directory: every flight
must start at 00:00:00 on January 1st (a fraction of a second may follow), with
no time of a view, a marker or a `<TimeSpan>` outside its tracks and none of a
track before its start or after its end, and no other date may appear anywhere
in a file or its name (numeric, also with the year first and spaces such as
`2026 08 16`, next to the month and day in one such as `2026-0816` or
`1608-2026` (but not after the nationality mark of a register that numbers its
gliders, `D-1012 2026`, see below), with en dashes or with any other mark
between its parts such as `16,08,2026`, `16|08|2026` or `2026:08:16`, in
Chinese, Japanese or Korean such as `2026年8月16日` or `2026년 8월 16일`, with a
month name in English, German, French, Spanish, Portuguese, Italian, Dutch,
Czech, Slovak, Polish, Slovenian, Hungarian, Swedish, Danish, Norwegian, Finnish
or Russian such as `16 Aug 2026`, `16. Mai 2026`, `16 août 2026`,
`16. srpna 2026`, `2026. augusztus 16.`, `16 augusti 2026` or `16 августа 2026`,
with the year first such as `2026 August`, `2026 Jul/Aug`, `2026 Aug 16-18` or
`2026. augusztus`, stuck to the year as in `Aug2026`, with the ending of an
ordinal such as `16ter August 2026`, `16-го августа 2026` or
`16-go sierpnia 2026`, and their abbreviations such as `16 ago 2026`,
`16 kwi 2026` or `16 авг 2026` (those that are words of English or German as
well, `16 out 2026` or `16 set 2026`, only with a day and a year of four digits,
so `3 out of 5` stays), with a space after the dots as DIN 5008 writes them
(`16. 8. 26`), in one with the time (`161430ZAUG26`), or with the month in Roman
numerals such as `16.VII.2026` or `2026. VII. 16.`), except the two days after
January 1st that a flight past midnight runs into. The text of an element, a
comment, the name of a field (a Data, say) and the name of the file hold no part
of a date either, which the year of the flight completes (`16 Aug`, `16.08.`,
`16. 8.`, `16 lug`, `augusztus 16.`, `agosto 16`, `Okt 3`, `16/08`, `16-8`,
`16 8 26`, `8月16日`, `2026年8月`, `16.VII.`, `KW33`, `KW-33`, `KW33/26`,
`KW 33-34`, `CW33`, `33. KW`, `Woche 33`, `semaine 33`, `33. týden`, `33. hét`,
`vecka 33`, `33. uge`, `260816`, `081626`, `log_260816`, `260816_2`, `03/2026`,
`08-2026`, `2026.08`, `2026.228`, `2026/228`, `2026228`, `VII/2026`,
`Summer 2026`, `Summer '26`, `Sommer26`, `Spätsommer 2026`, `été 2026`,
`2026 Sommer`, `sommar 2026`, `2026 nyarán`, `лето 2026`, `Q3 2026`, `Q3/26`,
`3Q26`, `H2/26`, `3rd quarter 2026`, a month in one word with a flight
(`Augusttour`, `Septemberflug`), a season with such a word and a year
(`Sommertour 2026`, the `Summer` of `Summer tour 2026`), four digits after an
aircraft type that are a day and a month as in `DA20-2608` or `DA20-16-08`,
`Sat` with a day of the month (`Sa 16`, `Sat. 16th`) and next to a date, also
stuck to it as in `Sat16Aug`, or `sáb`, `lun.` or `za` of the other languages
next to one), also with a time or a word joined to it (`260816_14-30`,
`16-08-EDDS`, `KW33_EDDS`, `EDDS-08-2026`). January alone passes with its year
(`January 2026`, `01-2026`), as the check cannot tell it from the date of a
flight that was moved there, and so does the first week (`KW01`). A number alone
outside a name or a description is a number (`<value>16.8</value>`, the
`<heading>` of a view), and the rewrite only takes a part of a date out of the
elements of free text, so one anywhere else has to go by hand. Nor may a weekday
named in full, in those languages (`Saturday`, `Samstag`, `sonntags`, `samedi`,
`sobota`, `lördag`, `lördagen`, `lauantaina`, `суббота`): the timestamps no
longer fall on it; the places named after one keep it (`Friday Harbor`,
`Murska Sobota`, `Santo Domingo`, `Dunajská Streda`). Nor may a holiday, in
English or German and a few of the other languages (`Christmas Eve`,
`Easter Monday`, `Thanksgiving`, `Columbus Day`, `May Day`, `July Fourth`,
`Groundhog Day`, `Bastille Day`, `Heiligabend`, `Ostermontag`, `Pfingsten`,
`Pfingstsamstag`, `Nikolaustag`, `Walpurgisnacht`, `3. Advent`,
`Tag der Deutschen Einheit`, `Nationalfeiertag`, `Ferragosto`, `Wigilia`,
`Osterfliegen`, `Christmasflight`), which names the day as well; the places
named after one keep it (`Christmas Island`, `Easter Island`,
`Pentecost Airport`, `Whitsunday Coast`). A day, a word and a year in a language
the check does not know (`16 setyembre 2026`, `16-kolovoza-2026`) is printed as
a possible date for a person to look at, without failing the check or a hook, as
it is as often a count and a place (`Day 2 Stuttgart 2026`). So is a month name
of Croatian, Serbian, Romanian, Turkish, Greek, Ukrainian, Lithuanian, Latvian
or Estonian with only a day or only a year next to it (`16. kolovoza`,
`Ağustos 2026`, `серпень 2026`); in any language beyond those, a day and a month
or a month and a year pass without a word. And so is a month or a season with up
to three words between it and a year, or a month before a word for a flight
(`August tour 2026`, `Juli Rundflug 2026`, `2026 trip in September`,
`Summer in Italy 2026`, `October trip`), which is as often a name or a place
(`April Smith 2026`, `Winter Haven 2026`). And so are a day and a year after the
nationality mark of a glider: `OE-1608-2026` may be Austria on August 16th as
well as the glider OE-1608, so every `D-1012 2026` is printed. The rewrite
leaves a possible date as it is, so one that is a date has to go by hand, and
the build names the airport names it publishes that hold one. A number that only
its name makes a part of a date is printed as well, in English or German: a
Data, SimpleData or `gx:SimpleArrayData` (the values of a track's points) called
`Day`, `Month`, `Hour`, `Minute`, `Date`, `UTC` or `DepartureTime`, and two of
them together in a link or a table (`?y=2026&m=08&d=16`, `Day 16 Month 8`). The
words of a log that stand there as often (`1 flight 2026`,
`2 Platzrunden 2026`), an airport code (`3 EDNY 2025`) and a height (`1950 ft`)
are not even printed. A name like those a glider's flight recorder gives its
files (`68GV0FS1`, August 16th 2026) is printed as well. The name of a file
carries no time of day either (`1513h`, `1513H`, `15h13`, `15H13`, `9h30`,
`14h30m`, `14h`, `14 h`, `14Z`, `14 UTC`, `0930Z`, `0930z`, `0930UTC`, `15:13`,
`3pm`, `930am`, `0930a`, `10 AM`, `1430 GMT`, `1430 Zulu`, `14:30 EST`,
`1430 local`, `0930 hours`, `14.30Z`, `0930Z-1045Z`, `14.30-15.45 Uhr`,
`14.30 bis 15.45 Uhr`, `kl. 1430`, `um 14.30`, `14:30 +02:00`, `1430+0200`,
`14h30m00s`, `14 Uhr 30`, the `1612/1718` and `FM161400` of a TAF, and four
digits after a word of a flight, `Takeoff 1430`, `T/O 1430`, `ETD 1430`,
`Landung 1545`, but not `Landing 1450 ft` or `Landing 1500 AMSL`, nor a year
from 1950 to 1959 or from 2000 to 2039 after such a word, `Landing 2026`),
except for the sequence number in the time slot of an obfuscated Charterware
name, and neither do its names and descriptions, nor a Unix time of a past day
in the text of an element (see
[Troubleshooting](usage.md#make-check-obfuscation-or-the-commit-hook-fails)). An
`AM` in capitals after a number is a time, even where it is German written in
capitals (`2 AM RHEIN`), which cannot be told from one; `3 am` stays. A comment,
a processing instruction or a CDATA section inside a text hides nothing from the
check (`16<!-- -->.08.2026`, `16.<![CDATA[08]]>.2026`), nor does the HTML of a
description (`16&nbsp;Aug`, `<b>16</b>.<b>08</b>.2026`, or a full date or one
with a month name in the cells of a table) or the percent codes of a link
(`2026%2D08%2D16`), which the rewrite leaves to be fixed by hand. Two kinds of
number are not taken for a part of a date or a time, as the rewrite cannot reach
them: a half of the coordinates of a map link with a comma in percent codes
(`?q=48.12%2C11.10`), when the other half can be neither, and four digits after
the word of a flight in the id of a style or a schema (`landing_1200`) or in the
`styleUrl` or `schemaUrl` that names it. With anything else of a clock there
(`landing_12:00`, `landing_1200Z`), in the id of a Placemark or in the name of a
Data, they are. Nor does the check pass over a directory it cannot list: the
check fails on it. The name of a directory below `<dir>` holds no date either,
on its own or with those above it (`2026-08-16/`, `2026/08/16/`; a year alone
passes), since a repository publishes the path of a file, and what may be a date
in it (`August tour 2026/`) is printed as for a file. The rewrite lists such a
directory rather than renaming it. The name of `<dir>` itself is not checked,
and `--obfuscate-inputs` checks no directory; the hooks read the path below the
root of the repository. The timestamps of one track (a gx:Track, the tracks of a
gx:MultiTrack, or a Placemark without either that is no point marker) count as
one flight and are never split, and so do tracks no more than 12 hours apart in
one year; the TimeStamp of a point marker joins the flight before it within two
hours, across New Year too. A track that starts after New Year keeps its year,
as the site does, even right after a flight that ended the night before, unless
it overlaps that flight in time or its Placemark has a TimeSpan that begins
before New Year: then it moves into the year that flight or that TimeSpan starts
in. A recording that runs longer than those days fails the check rather than
being cut in two, and so do legs of a trip on several days less than 12 hours
apart in one file: the check says to split the file into one per day of flying.
When a date cannot be removed (in an element the tool does not rewrite, say, or
a file name that is taken without it), the rewrite lists it and stops rather
than leaving a file half scrubbed.

The pre-commit hook runs the check on every KML file a commit stages, wherever
it is, and the pre-push hook (`make hooks`) on every one the commits being
pushed add or change. The pre-push hook also refuses a commit message that names
a date, a time of day, a weekday or a holiday when its commit adds or changes a
KML file (`Add flight 16 Aug 2026`, `Add flight EDDS-EDDF 1430Z`), and the
message of a tag at such commits: the history of the repository is as public as
the files. What it refuses there is what the name of a file may not hold, a Unix
time included, and a possible date (`August tour 2026`) is printed there too.
Midnight passes (`00:00:00 UTC`, `12:00AM`), the time every obfuscated flight
starts at.

## What reaches the site

Kept in the site:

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
  [What the site carries](#what-the-site-carries))
- The same again in the link preview pages of each year and flight (their year,
  airports and aircraft), and images of the tracks
- The number of flights and the years they span, in the description of the page
- The title you give the site, if any (`--site-title`): the site does not say
  whose flights it shows, unless that does. A name in it ties every flight, with
  its aircraft and airports, to a person, in each link preview and in search
  engines too

Removed from the site:

- Individual flight dates and times
- Any other placemark name: free text such as `Flight with Anna` or
  `Untitled Path` is no airport name and names no marker. The airports of such a
  flight are the fields it took off from and landed at, where the landings found
  them, which the touchdowns of its path info name anyway
- Dates and times of day in placemark and file names (`16 Aug 2026`,
  `the 16th of August 2026`, `16/Aug/2026`, `16/08`, `16-08`, `16_08`, `26.08`,
  `16.8`, `16 08 2026`, `16082026`, `16AUG26`, `16-AUG-26`, `260816`, `081626`,
  `log_260816`, `260816_2`, `260816-1430`, `03/2026`, `2026/8/16`, `KW33 2026`,
  `KW33`, `CW33`, `Week 33`, `Wk 33`, `33. KW`, `Woche 33`, `semana 33`,
  `KW-33`, `KW33/26`, `KW 33-34`, `33. týden`, `hét 33`, `vecka 33`,
  `v. 33 2026`, `uge 33`, `viikko 33`, `2026W33`, `2026/W33`, `2026.228`,
  `2026/228`, `2026228`, `08-2026`, `2026_08`, `2026.08`, `2026-0816`,
  `1608 2026`, `Aug '26`, `16 Aug. '26`, `08/16/'26`, `August the 16th`,
  `Jul/Aug 2026`, `16-18 Aug 2026`, `16.-18.08.2026`, `16./17.08.2026`,
  `16. - 18. 8. 2026`, `16. u. 17. 8.`, `16,08,2026`, `16|08|2026`,
  `2026:08:16`, `16-8`, `25_7`, `16 8 26`, `2026年8月16日`, `8月16日`,
  `2026년 8월 16일`, `DA20-2608`, `DA20-16-08`, `Summer 2026`, `Summer '26`,
  `summer2026`, `Sommer 2026`, `Spätsommer 2026`, `été 2026`, `verano 2026`,
  `zomer 2026`, `lato 2026`, `sommar 2026`, `kesällä 2026`, `latem 2026`,
  `v létě 2026`, `poleti 2026`, `лето 2026`, `2026 Summer`, `2026. nyár`,
  `2026 nyarán`, `Q3 2026`, `Q3-26`, `3Q26`, `H2 2026`, `H2/26`, `1H 2026`,
  `3rd quarter 2026`, `Augusttour`, `Sommertour 2026`, `2026-08-16T14Z`,
  `14:30`, `1430Z`, `0930z`, `1430 UTC`, `1430L`, `1513h`, `1513H`, `1430hrs`,
  `14h30`, `14H30`, `9h30`, `14h30m`, `14h`, `14Z`, `15.13h`, `14.30 Uhr`,
  `3pm`, `930am`, `0930a`, `10 AM`, `0930Z-1045Z`, `2026-08-16_1430`,
  `2026-08-16-14-30`, `2026-08-16 14-30`, `2026-08-16 14-30h`,
  `2026-08-16 14-30 h`, `2026-08-16T14-30-00Z`, `14.30-15.45 Uhr`,
  `14.30 to 15.45Z`, `202608161430`, `161430ZAUG26`, `FM161400`, the `1430` of
  `Takeoff 1430` and `ETD 1430`; a range with a unit or a runway after the date
  stays, `2026-08-16 14-30 min`, `2026-08-16 18-75 m`, `2026-08-16 07-25 RWY`,
  while hours and minutes of the clock with a bare `h`, `m` or `s` are a time),
  with the zone, the fraction of a second or the offset that follows a time
  (`1430 GMT`, `1430 Zulu`, `09:30 EDT`, `14:30 AEST`, `1430 local`,
  `0930 hours`, `14:30:00.5Z`, `14:30 +02:00`, `1430+0200`; the common zones,
  not every one there is), also with German month names written day first
  (`16. Mai 2026`, `16. März`, `16MAI26`, `Mai 2026`, `2026 Mai`,
  `16ter August`) and those of the other languages the check knows
  (`16 août 2026`, `16 de agosto`, `16. srpna 2026`, `16 sierpnia`, `16 ago`,
  `16 sie`, `16 augusti`, `16. elokuuta`, `16 августа 2026 г.`, `16-го августа`,
  `16-go sierpnia`, `2026. augusztus`, `2026 augusztusában`, `elokuussa 2026`,
  `в августе 2026`, `w sierpniu 2026`, `v srpnu 2026`, `2026 augusztusi`,
  `Aug2026`, `2026 Jul/Aug`, and with the word for the year, `2026 r. sierpień`,
  `2026 года август`, `16 sierpnia 2026 r.`, `v srpnu roku 2026`), also with the
  month first (`augusztus 16.`, `augusztus 16-án`, `agosto 16, 2026`; without
  the year only a month name of five letters or more and the German ones that
  are no name, `Okt 3` and `März 3`, so `Mars 2`, `Juli 5` and `Mai 16` stay),
  and with a space after the dots (`16. 8. 26`, `16. 8.`); a month name alone
  (`Flugplatz Juli`) stays, and so does one with other words before its year
  (`August tour 2026`), which the build warns of, and so do runway designators
  in a name that speaks of a runway (`RWY 08/26`, `07L/25R`) and a version after
  a word or an app that says so (`firmware 12.10`, `ForeFlight 2026.03`), and a
  season, a quarter or a half without its year (`Summer camp`), or with two
  digits after it that are something else (`Summer 26 kt`, `H125`, and `2H26`
  and `1H30`, which are durations as often), a decade (`Dec '80s`; `May '68`
  goes, as `Aug '98` could be a flight), and the number of a type before a date
  (`PA-28-16 Aug 2026` keeps `PA-28`: a range only counts with days that go up),
  while a bare `26/08` is August 26th and `EDDS 07/25` July 25th (or July 2025):
  where a name could hold a date, the date goes, also from a place named after
  one (`28 de Noviembre Airport` keeps only `Airport`, as
  `Zemun Polje 13 May Airfield` loses `13 May`). A registration that looks like
  a time keeps it (`N1513H`, `RA-1430L`), and `W33` alone is the code of an
  airport in the US as often. So are some of the weeks with `KW` (`KW01`,
  `KW03`, `KW05`, `KW11`, `KW19`, `KW22`, `KW28`, `KW31`, `KW35`, `KW38`,
  `KW40`, `KW41`, `KW43`, `KW45`), which stay at a side of a route with a code
  on the other (`KW05 - EDDF`, `EDDF/KW05`) or at the start of a name that says
  it is an airport (`KW05 Gettysburg Regional Airport`); any other week goes
  there as well (`Trip - KW33`, `EDDS-KW33`, `KW05 - Sylt`). An hour of one
  digit with its minutes is a time from 4 on (`9h30`), and a duration below
  (`1h30`). A time written with a dot and nothing else (`Aunt farm 14.30`)
  stays, since it cannot be told from a decimal (`Fuel 14.30`); with a zone, the
  local time, the hours or `Uhr` it goes (`14.30Z`, `14.30 UTC`, `14.30L`,
  `14.30 hrs`, `15.13h`, `14.30 Uhr`), and after a word of the clock in Swedish,
  Danish, Norwegian, Finnish or German (`kl. 14.30`, `kl 1430`, `klo 14.30`,
  `um 14.30`, `um 1430`, so the year in `um 1930` too), but not where it is an
  amount (`um 14.30 Euro`, `um 1430 ft`). Two years that go up (`2010-2012`) are
  a range of years, although `2008-2026` could be August 20th. Four digits
  before `hours` go even where they count the hours of an engine
  (`Engine 1500 hours`)
- Weekdays in placemark and file names: named in full in English, German or the
  other languages the check knows wherever they stand (`Saturday`, `Sundays`,
  `Samstag`, `sonntags`, `Sonntagsflug`, `Samstagnachmittag`, `samedi`,
  `sobota`, `lördag`, `lördagen`, `lördagsflyg`, `lauantai`, `lauantaina`,
  `lauantailento`, `lördagens`, `lördagkväll`, `субботу`, `к субботе`,
  `субботний`, `по субботам`), and abbreviated only right next to a date, a day
  of the month or a time (`Sat 16 Aug 2026`, `Sa., 16.08.2026`,
  `16.08.2026 (Sa)`, `Sat16Aug`, `Sa 16`, `Sat. 16th`, `Fri 13th`,
  `Sat 14:30 16 Aug 2026`, `Sat 14:30`; with a day alone those that are words or
  types as well only with a dot or a comma after them or an ending after the
  day, `Do., 16.`, `So 16th`, `dom. 16`, `po 16.`, so `Do 27`, `Mi 8` and
  `So 16 of us` stay), and in French, Spanish, Italian, Portuguese, Dutch,
  Czech, Polish and Hungarian as well (`lun. 16 août 2026`, `sáb 16 ago`,
  `16.08.2026 (sam.)`, `za 16 aug`, `po 16. 8.`, `sob. 16.08.`), though not
  stuck to the day, not the letters of Hungarian that stand alone (`H`, `K`,
  `P`, `V`) and not in capitals, which are the codes of airports, states and
  countries as often (`SZG - VIE 16.08.2026`, `Bedford MA`). An abbreviation on
  its own stays, since it is as often something else: `Sun` and `Sat` are words,
  `SAT` and `THU` airport codes (though `SAT` right before a time goes as a
  weekday: `KAUS to SAT 14:30` becomes `KAUS to`), `Do 27` a Dornier, and a
  letter or a hyphen before it makes it a part of a registration (`D-EFRI`,
  `OE-SAT`). Aircraft types (`C172`, `PA28`, `DA20`, `SR22`) and ICAO codes
  (`EDMO`) are never touched. The places named after a weekday keep it
  (`Friday Harbor`, `Thursday Island`, `Sunday Creek`); a family name such as
  `Freitag` does not
- Holidays in placemark and file names, as the check knows them
  (`Christmas Eve`, `Heiligabend bei Oma`, `Tag der Einheit`), and Unix times of
  past flights (`Kaffee 1755350000`); a place named after a holiday keeps it
  (`Whitsunday Islands`, `Weihnachtsinsel`), but the Scottish `Easter` (eastern)
  of `Easter Nether Cabra` and the first name `Silvester` go as well
- Dates with the month in Roman numerals (`16.VII.2026`, `16. VII. 2026`,
  `2026. VII. 16.`, `16.VII.`, `VII/2026`), as Poland, Czechia or Hungary write
  them. Without the day or the year only a numeral in capitals of two letters or
  more counts, with a space after the dot only with a dot after the numeral, and
  never with a space alone: `Section 2. IV`, `Part 2 II`, `Gate 12 VI`,
  `16 VIII`, `16. V.`, `I/2026` and `v.2024` stay
- A registration that holds a date, a time of day or a weekday
  (`1_16AUG26_DA40.kml`, `1_MONDAY_DA40.kml`), or starts with no nationality
  mark (`1_ANNA_DA40.kml`), with a warning
- A placemark name, a side of a route or the type of a file name that still
  holds a date after 16 passes of the stripping, each taking out what the one
  before uncovered: all of it goes, not only its dates

The CARTO key is a public client-side tile key. It is embedded in the generated
`map_config.js` and in the base map style URL `index.html` preloads, and
published with the site by design, because the browser needs it to load the base
map. The generated site is not committed; the key lives in the repository
secrets and in the deployed site only.
