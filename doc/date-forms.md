# Forms of dates

What counts as a date, a time of day, a weekday or a holiday in a name or a
text, by example. The build takes all of it out of the names it publishes, and
the obfuscation check refuses it in the KML files a public repository holds (see
[Privacy](privacy.md)). Both go by the same rules (`flown/date_tokens.py`), so
one catalogue covers both. A test runs the examples of every paragraph that
starts with "Found", "Left alone" or "Possible" through those rules.

Where a name could hold a date, the date goes. The differences between the two:

- The check lets January 1st pass, and the two days after it, which a flight
  past midnight runs into: an obfuscated flight starts there. With it pass
  January with its year (`January 2026`, `01-2026`) and the first week (`KW01`),
  which the check cannot tell from that date. The build takes these out as well.
- The check prints what [may be a date](#possible-dates) for a person to look
  at. The build leaves it, and warns of an airport name that holds one.
- The check reads the numbers and the texts of a whole file, not only names (see
  [What the check looks for](privacy.md#what-the-check-looks-for)).

## Full dates

Found, in numbers: `16.08.2026`, `2026/8/16`, `16 08 2026`, `2026 08 16`,
`16082026`, `16. 8. 26` (with a space after the dots, as DIN 5008 writes them),
`08/16/'26`, with the month and the day in one (`2026-0816`, `1608 2026`,
`1608-2026`; after the nationality mark of a glider only a
[possible date](#possible-dates)), with any other mark between the parts
(`16,08,2026`, `16|08|2026`, `2026:08:16`, `16–08–2026`), in Chinese, Japanese
or Korean (`2026年8月16日`, `2026년 8월 16일`), as the day of the year
(`2026.228`, `2026/228`, `2026228`).

Found, with a month name: `16 Aug 2026`, `the 16th of August 2026`,
`16/Aug/2026`, `16AUG26`, `16-AUG-26`, `Aug '26`, `16 Aug. '26`, `Aug2026`, with
the year first (`2026 August`, `2026 Jul/Aug`, `2026 Aug 16-18`), with an ending
(`16ter August 2026`, `16-го августа 2026`, `16-go sierpnia 2026`) and in one
with the time (`161430ZAUG26`).

Found, with the month in Roman numerals, as Poland, Czechia or Hungary write it:
`16.VII.2026`, `16. VII. 2026`, `2026. VII. 16.`, `16.VII.`, `VII/2026`.

Found, several days or months in one: `Jul/Aug 2026`, `16-18 Aug 2026`,
`16.-18.08.2026`, `16./17.08.2026`, `16. - 18. 8. 2026`, `16. u. 17. 8.`.

Left alone: `Section 2. IV`, `Part 2 II`, `Gate 12 VI`, `16 VIII`, `16. V.`,
`I/2026` and `v.2024`. A Roman numeral without the day or the year only counts
in capitals, with two letters or more, with a space after the dot only when a
dot follows the numeral, and never with a space alone.

Two years that go up (`2010-2012`) are a range of years, although `2008-2026`
could be August 20th.

## Month names

The month names of English, German, French, Spanish, Portuguese, Italian, Dutch,
Czech, Slovak, Polish, Slovenian, Hungarian, Swedish, Danish, Norwegian, Finnish
and Russian are known, with their abbreviations and their cases.

Found, with the day first: `16. Mai 2026`, `16. März`, `16MAI26`,
`16ter August`, `16 août 2026`, `16 de agosto`, `16. srpna 2026`, `16 sierpnia`,
`16 ago 2026`, `16 ago`, `16 lug`, `16 kwi 2026`, `16 sie`, `16 augusti 2026`,
`16 augusti`, `16. elokuuta`, `16 августа 2026 г.`, `16 авг 2026`,
`16-го августа`, `16-go sierpnia`, `16 sierpnia 2026 r.`.

Found, with the month or the year first: `August the 16th`, `augusztus 16.`,
`augusztus 16-án`, `agosto 16`, `agosto 16, 2026`, `Okt 3`, `März 3`,
`2026. augusztus 16.`, `2026. augusztus`, `2026 Mai`, `2026 augusztusában`,
`2026 augusztusi`, `2026 r. sierpień`, `2026 года август`.

Found, with a year alone: `Mai 2026`, `elokuussa 2026`, `в августе 2026`,
`w sierpniu 2026`, `v srpnu 2026`, `v srpnu roku 2026`.

Found, where the abbreviation is a word of English or German as well, only with
a day and a year of four digits: `16 out 2026`, `16 set 2026`.

Left alone: `3 out of 5`, a month name alone (`Flugplatz Juli`), and with the
month first and no year all but the month names of five letters or more and the
German ones that are no name (`Mars 2`, `Juli 5`, `Mai 16`).

A place named after a date loses it: `28 de Noviembre Airport` keeps only
`Airport`, and `Zemun Polje 13 May Airfield` loses `13 May`.

## Parts of a date

The year of a flight is known, so a day and a month without it are a date.

Found: `16 Aug`, `16/08`, `16-08`, `16_08`, `26.08`, `16.8`, `16.08.`, `16. 8.`,
`16-8`, `25_7`, `16 8 26`, `8月16日`, a bare `26/08` (August 26th) and the end
of `EDDS 07/25` (July 25th, or July 2025).

Found, six digits that are a date: `260816`, `081626`, `log_260816`, `260816_2`.

Found, a month and its year: `03/2026`, `08-2026`, `2026_08`, `2026.08`,
`2026年8月`.

Found, with a word or a time joined to it: `16-08-EDDS`, `KW33_EDDS`,
`EDDS-08-2026`, `260816_14-30`, `260816-1430`.

Found, four digits after an aircraft type that are a day and a month:
`DA20-2608`, `DA20-16-08`.

Left alone: a runway designator in a name that speaks of a runway (`RWY 08/26`,
`07L/25R`), and a version after a word or an app that says so (`firmware 12.10`,
`ForeFlight 2026.03`).

Of `PA-28-16 Aug 2026`, `PA-28` stays: a range of days only counts when they go
up.

## Weeks, quarters and seasons

Found, weeks: `KW33`, `KW33 2026`, `KW33/26`, `KW-33`, `KW 33-34`, `CW33`,
`Week 33`, `Wk 33`, `33. KW`, `Woche 33`, `semaine 33`, `semana 33`,
`33. týden`, `33. hét`, `hét 33`, `vecka 33`, `v. 33 2026`, `uge 33`, `33. uge`,
`viikko 33`, `2026W33`, `2026/W33`.

Found, quarters and halves: `Q3 2026`, `Q3/26`, `Q3-26`, `3Q26`, `H2 2026`,
`H2/26`, `1H 2026`, `3rd quarter 2026`.

Found, seasons with a year: `Summer 2026`, `Summer '26`, `summer2026`,
`2026 Summer`, `Sommer 2026`, `Sommer26`, `2026 Sommer`, `Spätsommer 2026`,
`été 2026`, `verano 2026`, `zomer 2026`, `lato 2026`, `latem 2026`,
`sommar 2026`, `kesällä 2026`, `v létě 2026`, `poleti 2026`, `лето 2026`,
`2026. nyár`, `2026 nyarán`.

Found, a month in one word with a flight (`Augusttour`, `Septemberflug`), and a
season with such a word and a year (`Sommertour 2026`, the `Summer` of
`Summer tour 2026`).

Left alone: a season without its year (`Summer camp`), or with two digits after
it that are something else (`Summer 26 kt`), `H125`, the durations `2H26` and
`1H30`, and a decade (`Dec '80s`).

`May '68` goes, as `Aug '98` could be a flight.

`W33` alone is the code of an airport in the US as often, and stays. Some of the
weeks with `KW` are such codes as well (`KW01`, `KW03`, `KW05`, `KW11`, `KW19`,
`KW22`, `KW28`, `KW31`, `KW35`, `KW38`, `KW40`, `KW41`, `KW43`, `KW45`), which
go unless the name shows that an airport is meant.

Left alone, those codes at a side of a route with a code on the other, or at the
start of a name that says it is an airport: `KW05 - EDDF`, `EDDF/KW05`,
`KW05 Gettysburg Regional Airport`.

Found, any other week there: `Trip - KW33`, `EDDS-KW33`, `KW05 - Sylt`.

## Times of day

Found: `14:30`, `15:13`, `1430Z`, `0930Z`, `0930z`, `0930UTC`, `1430 UTC`,
`1430L`, `1513h`, `1513H`, `1430hrs`, `15h13`, `15H13`, `14h30`, `14H30`,
`9h30`, `14h30m`, `14h30m00s`, `14h`, `14 h`, `14Z`, `14 UTC`, `14 Uhr 30`,
`3pm`, `930am`, `0930a`, `10 AM`.

Found, with the zone, the fraction of a second or the offset after it:
`1430 GMT`, `1430 Zulu`, `14:30 EST`, `09:30 EDT`, `14:30 AEST`, `1430 local`,
`0930 hours`, `14:30:00.5Z`, `14:30 +02:00`, `1430+0200`. The common zones are
known, not every one there is.

Found, from one time to another: `0930Z-1045Z`, `14.30-15.45 Uhr`,
`14.30 bis 15.45 Uhr`, `14.30 to 15.45Z`.

Found, after a date: `2026-08-16T14Z`, `2026-08-16_1430`, `2026-08-16-14-30`,
`2026-08-16 14-30`, `2026-08-16 14-30h`, `2026-08-16 14-30 h`,
`2026-08-16T14-30-00Z`, `202608161430`. A range with a unit or a runway after
the date stays (`2026-08-16 14-30 min`, `2026-08-16 18-75 m`,
`2026-08-16 07-25 RWY`), while hours and minutes of the clock with a bare `h`,
`m` or `s` are a time.

Found, four digits after a word of a flight: `Takeoff 1430`, `T/O 1430`,
`ETD 1430`, `Landung 1545`. In the forecast of an aerodrome the hours go as well
(`FM161400`, and the `1612/1718` of a TAF).

Found, a time with a dot where something says that it is one, a zone, the local
time, the hours, `Uhr`, or a word of the clock in Swedish, Danish, Norwegian,
Finnish or German before it: `14.30Z`, `14.30 UTC`, `14.30L`, `14.30 hrs`,
`15.13h`, `14.30 Uhr`, `kl. 14.30`, `kl. 1430`, `kl 1430`, `klo 14.30`,
`um 14.30`, `um 1430`, and so the year in `um 1930`.

Left alone: a dot and nothing else, which cannot be told from a decimal
(`Aunt farm 14.30`, `Fuel 14.30`), an amount (`um 14.30 Euro`, `um 1430 ft`), a
height or a year after a word of a flight (`Landing 1450 ft`,
`Landing 1500 AMSL`, `Landing 2026`), a duration (`1h30`: an hour of one digit
with its minutes is a time from 4 on), `3 am`, and a registration that looks
like a time (`N1513H`, `RA-1430L`).

After a word of a flight a year is one from 1950 to 1959 or from 2000 to 2039.
Four digits before `hours` go even where they count the hours of an engine
(`Engine 1500 hours`), and an `AM` in capitals after a number is a time even
where it is German written in capitals (`2 AM RHEIN`).

Found, a Unix time of a past flight, 10, 13, 16 or 19 digits that read as a time
between 2000 and today: `Kaffee 1755350000`.

## Weekdays

Found, named in full in any of those languages, wherever they stand: `Saturday`,
`Sundays`, `Samstag`, `sonntags`, `Sonntagsflug`, `Samstagnachmittag`, `samedi`,
`sobota`, `lördag`, `lördagen`, `lördagens`, `lördagsflyg`, `lördagkväll`,
`lauantai`, `lauantaina`, `lauantailento`, `суббота`, `субботу`, `к субботе`,
`субботний`, `по субботам`. A family name such as `Freitag` goes with them.

Found, abbreviated, right next to a date, a day of the month or a time:
`Sat 16 Aug 2026`, `Sa., 16.08.2026`, `16.08.2026 (Sa)`, `Sat16Aug`, `Sa 16`,
`Sat. 16th`, `Fri 13th`, `Sat 14:30 16 Aug 2026`, `Sat 14:30`.

Found, in French, Spanish, Italian, Portuguese, Dutch, Czech, Polish and
Hungarian as well, though not stuck to the day: `lun. 16 août 2026`,
`sáb 16 ago`, `16.08.2026 (sam.)`, `za 16 aug`, `po 16. 8.`, `sob. 16.08.`.

Found, those that are words or aircraft types as well, with a day alone only
where a dot or a comma follows them or an ending the day: `Do., 16.`, `So 16th`,
`dom. 16`, `po 16.`.

Left alone: `Do 27` (a Dornier), `Mi 8`, `So 16 of us`, `Sun`, `Sat`, `SAT` and
`THU` on their own, and the part of a registration (`D-EFRI`, `OE-SAT`). The
Hungarian ones of a single letter (`H`, `K`, `P`, `V`) never count, nor do those
of the other languages in capitals, which are codes of airports, states and
countries as often (the `VIE` of `SZG - VIE 16.08.2026`, `Bedford MA`).

`SAT` right before a time goes as a weekday, though it may be San Antonio:
`KAUS to SAT 14:30` becomes `KAUS to`.

Left alone, the places named after a weekday: `Friday Harbor`,
`Thursday Island`, `Sunday Creek`, `Murska Sobota`, `Santo Domingo`,
`Dunajská Streda`.

## Holidays

Found, in English or German and a few of the other languages: `Christmas Eve`,
`Easter Monday`, `Thanksgiving`, `Columbus Day`, `May Day`, `July Fourth`,
`Groundhog Day`, `Bastille Day`, `Heiligabend`, `Heiligabend bei Oma`,
`Ostermontag`, `Pfingsten`, `Pfingstsamstag`, `Nikolaustag`, `Walpurgisnacht`,
`3. Advent`, `Tag der Einheit`, `Tag der Deutschen Einheit`, `Nationalfeiertag`,
`Ferragosto`, `Wigilia`, `Osterfliegen`, `Christmasflight`. The Scottish
`Easter` (eastern) of `Easter Nether Cabra` and the first name `Silvester` go
with them.

Left alone, the places named after one: `Christmas Island`, `Easter Island`,
`Pentecost Airport`, `Whitsunday Coast`, `Whitsunday Islands`,
`Weihnachtsinsel`.

## What is never touched

Left alone: aircraft types (`C172`, `PA28`, `DA20`, `SR22`), ICAO codes
(`EDMO`), and the words of a log that stand between a number and a year as often
(`1 flight 2026`, `2 Platzrunden 2026`), an airport code (`3 EDNY 2025`) or a
height (`1950 ft`) there.

## Possible dates

The check prints these for a person to look at, without failing, as each is a
name, a place or a count as often. The rewrite leaves them, so one that is a
date has to go by hand.

Possible, a day, a word and a year in a language the check does not know:
`16 setyembre 2026`, `16-kolovoza-2026`, but also `Day 2 Stuttgart 2026`.

Possible, a month name of Croatian, Serbian, Romanian, Turkish, Greek,
Ukrainian, Lithuanian, Latvian or Estonian with only a day or only a year next
to it: `16. kolovoza`, `Ağustos 2026`, `серпень 2026`. In any language beyond
those, a day and a month or a month and a year pass without a word.

Possible, a month or a season with up to three words between it and a year, or a
month before a word for a flight: `August tour 2026`, `Juli Rundflug 2026`,
`2026 trip in September`, `Summer in Italy 2026`, `October trip`, but also
`April Smith 2026` and `Winter Haven 2026`.

Possible, a day and a year after the nationality mark of a glider: `D-1012 2026`
and `OE-1608-2026`, which may be Austria on August 16th as well as the glider
OE-1608.

A number that only its name makes a part of a date is printed as well, in
English or German: a Data, SimpleData or `gx:SimpleArrayData` (the values of a
track's points) called `Day`, `Month`, `Hour`, `Minute`, `Date`, `UTC` or
`DepartureTime`, and two of them together in a link or a table
(`?y=2026&m=08&d=16`, `Day 16 Month 8`). So is a name like those a glider's
flight recorder gives its files (`68GV0FS1`, August 16th 2026).
