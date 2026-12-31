"""Dates written into free text: finding them and taking them out.

The obfuscator's check looks for dates that give a flight away
(``find_date_tokens`` with ``skip_near_jan_first``), and the export takes
every date out of the names it publishes (``strip_dates``): placemark names
and file names are free text, and "Sunday flight 16 Aug 2026" would publish
the day of the flight.

Numeric dates: 2024-03-14, 2024.03.14, 14.03.2024, 14/03/2024, 14-03-2024,
14_03_2024, 14 03 2024, 14 - 03 - 2024, 3/14/2024, 14.03.24, 2024/3/14,
2024-3-4, 14. 3. 24 and 14. 3.2024 with a space after a dot (DIN 5008),
14,03,2024, 14|03|2024 and 2024:03:14 with any other mark between the parts,
2024年3月14日 and 2024년 3월 14일 of Chinese, Japanese and
Korean, the compact 20240314 (with the time right after it as well,
202403141430) and 14032024 or 03142024 with the year last, the year and
month 2024-03,
the ISO week 2024-W11 and 2024W11 and 2024/W11, a calendar week with its
year (KW11 2024, CW11 2024, Week 11 2024, Wk 11 2024, W11 2024, Woche 11
2024, semaine 11 2024), the ordinal date 2024-074 and the year first with
spaces (2024 03 14), and the year next to the month and day in one
(2024-0314, 2024_1403, 1403 2024). An en dash, a minus sign or a Unicode
hyphen may stand for the hyphen, a Unicode slash for the slash, and the
fullwidth forms for the digits and the rest; a character that shows nothing
(a zero-width space) does not split a date. With a month name:
"14 Mar 2024", "14th March 2024", "the 14th of March 2024", "14-MAR-2024",
"14/Mar/2024", "March 14, 2024", "Mar/14/2024", "Mar14_2024",
"2024/Mar/14" and "March 2024", a range
of days or months ("14-16 Mar 2024", "Mar 14-16, 2024", "Feb/Mar 2024")
whole, with a two-digit year "14 Mar 24", "14-MAR-24", "14MAR24" and "Mar
'24", and in German, day first: "14. März 2024", "14.Mrz.2024", "14-Okt-2024" and "Mai
2024", and so in French, Spanish, Portuguese, Italian, Dutch, Czech,
Slovak, Polish, Slovenian, Hungarian, Swedish, Danish, Norwegian, Finnish
and Russian ("14 mars 2024", "14 de marzo de 2024", "14. března 2024", "14
marca 2024", "2024. március 14.", "14. maaliskuuta 2024", "14 марта 2024
года"), with the word for the year ("2024 r. marzec", "2024 года март",
"v březnu roku 2024") and their abbreviations ("14 ago 2024", "14 kwi 2024";
see date_words). With the month in Roman numerals: "14.III.2024", "14. III.
2024" and "2024. III. 14.". And the date of flight of an ICAO flight plan,
"DOF/240314", or of a date-time group, "141430ZMAR24". A weekday named in full
("Sunday", "Sonntag", "samedi", "sobota") gives the day away as well
(``find_weekday_tokens``), and so do a holiday ("Christmas Eve", "Ostermontag",
``find_holiday_tokens``) and a Unix time (``epoch_spans``). A day, a word and a
year in a language none of that knows may be a date, and so may a month name of
some more languages next to a day or a year ("16. kolovoza", "Ağustos 2026",
``find_possible_date_tokens``), as may a month or a season apart from its year
("August tour 2026") and a day and a year after the nationality mark of a glider
("OE-1608-2026"), which the check leaves to a person.

Names lose more than that (``strip_dates``): a day and month without the
year ("16 Aug", "16. Mai", "augusztus 16.", "16.08.", "16. 8.", "26.08",
"16.8", "16/08", "16-08", "16_08", "16-8", "16 8 26", "8月16日", "Okt 3",
"16.III.", "16-III") and a
calendar week without it ("KW33", "KW-33", "KW33/26", "KW 33-34", "CW33",
"Week 33", "Wk 33", "Woche 33", "vecka 33", "33. KW", "33. týden"), which the year of
the flight completes, six digits that are a date ("260816", "log_260816",
"260816-1430"), a month and year ("03/2026", "03.2026", "2026/03",
"08-2026", "2026_08", "2026.08", "VII/2026"), an ordinal date ("2026.228",
"2026228", "2026/228"), four digits after an aircraft type that are a day and a month
("DA20-2608"), a season, quarter or half of a year with it ("Summer 2026",
"Summer '26", "Sommer 2026", "été 2026", "Q3 2026", "Q3/26", "3Q26", "H2
2026", "3rd quarter 2026"), also in a word for a flight or before one ("Sommertour
2026", "Summer tour 2026"), a month in such a word with the year or without
("Augusttour"), a weekday abbreviated next to a date, a day of the month or a time
("Sat 16 Aug", "Sa., 16.08.2026", "Sat16Aug", "Sa 16", "Sat. 16th", "Sat
14:30", "sáb 16 ago") and a time of day ("14:30", "1430Z", "0930z",
"1430L", "1513h" as in a Charterware file name, "14h30", "14H30", "14h30m",
"9h30", "14h", "14Z", "14.30 Uhr", "3pm", "930am", "0930Z-1045Z",
the time after a date as in
20260816T1430, 20260816T14Z, 2026-08-16_1430, 2026-08-16-14-30,
2026-08-16T14-30-00Z or "2026-08-16 14-30" but not "2026-08-16 07-25 RWY"
or "2026-08-16 14-30 min", and a range such as "14.30-15.45 Uhr" or "14.30
bis 15.45 Uhr" whole), with the zone, the fraction or the offset after it
("1430 GMT", "1430 Zulu", "09:30 EDT", "1430 local", "0930 hours",
"14:30:00.5Z", "14:30 +02:00", "1430+0200"). The common zones count, not
every one there is. "14.30" alone stays: it is a
decimal as often ("fuel 14.30"), and only goes with a zone, the local time
or the hours ("14.30Z", "14.30L", "14.30 hrs"), or after a word of the clock
("kl. 14.30", "um 14.30", "kl 1430"), and four digits after a word of a flight
("Takeoff 1430", "T/O 1430", "ETD 1430", "Landung 1545"), which stays, but for
a height or an amount and, after a word, a year from 2000 to 2039. So do the
hours of a forecast ("TEMPO 1614/1618", "FM161400"). The obfuscator's check
reports the times of day, the weekdays and the holidays anywhere
(``find_time_tokens``, but see ``is_style_of_a_flight_word`` for the ids of
styles), and in the text of every element and in the file
names the parts of a date as well (``find_partial_date_tokens``): the year
of the flight completes them. The obfuscator takes all of it out of names,
descriptions and the other elements of free text (``stray_date_spans``).

Where a name could hold a date or something else, it loses the date: a
decimal such as "fuel 16.8" goes with the dates it looks like. Two numbers
18 apart are a runway ("RWY 07/25") only in a name that says it speaks of
runways: "EDDS 07/25" reads as July 25th and as July 2025 as well, and an
airport code or a place name before them says nothing about which it is.
Two numbers with a dot after a word that names a version ("firmware
12.10") are the version. Four digits before "hours" go even where they
count the hours of an engine ("Engine 1500 hours"): they are a time of day
as often.
"""

import functools
import html
import re
from bisect import bisect_left, bisect_right
from datetime import UTC, datetime, time, timedelta
from fractions import Fraction
from itertools import pairwise
from typing import TYPE_CHECKING
from urllib.parse import unquote

from .date_words import (
    GERMAN_MONTHS,
    HOLIDAYS_ENGLISH,
    HOLIDAYS_GERMAN,
    HOLIDAYS_OTHER,
    MONTHS_DAY_FIRST,
    MONTHS_LONG,
    MONTHS_SHORT,
    NO_MONTH_WORDS,
    POSSIBLE_MONTHS,
    POSSIBLE_MONTHS_WITH_A_YEAR,
    ROMAN_MONTHS,
    SEASONS,
    TRIP_WORDS,
    WEEKDAY_ABBREVIATIONS,
    WEEKDAY_ABBREVIATIONS_OTHER,
    WEEKDAYS_ENGLISH,
    WEEKDAYS_FINNISH,
    WEEKDAYS_GERMAN,
    WEEKDAYS_NORDIC,
    WEEKDAYS_OTHER,
    WITH_A_DAY_AND_YEAR_MONTHS,
    WITH_A_DAY_MONTHS,
)
from .helpers import CODE_SEPARATOR, DATE_PATTERN, ROUTE_SEPARATOR

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

__all__ = [
    "CHARTERWARE_DATE_PATTERN",
    "EPOCH_PATTERN",
    "MAX_DAYS_AFTER_JAN_1",
    "MOST_PASSES",
    "any_month_number",
    "charterware_datetime",
    "dated_name",
    "epoch_is_obfuscated",
    "epoch_spans",
    "field_may_be_date",
    "find_date_tokens",
    "find_day_tokens",
    "find_holiday_tokens",
    "find_named_date_parts",
    "find_partial_date_tokens",
    "find_possible_date_tokens",
    "find_recorder_names",
    "find_time_tokens",
    "find_times_after_jan_first",
    "find_weekday_tokens",
    "flight_log_date",
    "glider_year",
    "is_style_of_a_flight_word",
    "merged_spans",
    "month_number",
    "near_jan_first",
    "stray_date_spans",
    "strip_dates",
    "without_spans",
]

# The obfuscator moves a flight to midnight on January 1st, and a flight
# keeps its intervals, so after the shift its timestamps may run into the
# following days. Dates up to this many days after January 1st are no
# giveaway.
MAX_DAYS_AFTER_JAN_1 = 2

# How often ``strip_dates``, and the rewrite of the obfuscator, take the
# dates out of a text again, of what the last pass left. The names of
# flights and airports need one, the hardest of the tests four ("16 Aug 2026
# 14:30 2026 2026 2026"), and every pass reads all of the text: a text built
# to read as a date again whenever one is taken out ("Aug2Aug2Aug2", a date
# only at its end) took a pass for every date, quadratic time, 10 s for
# 4,000 characters.
MOST_PASSES = 16

_MONTH_NUMBERS = {name.lower(): i + 1 for i, name in enumerate(MONTHS_LONG)}
_MONTH_NUMBERS.update({name.lower(): i + 1 for i, name in enumerate(MONTHS_SHORT)})
# The four-letter abbreviation that is common in English as well
_MONTH_NUMBERS["sept"] = 9
# The names of the languages that write the day first, but those English
# shares, read only in the shapes these write a date in (see GERMAN_MONTHS)
_DAY_FIRST_MONTH_NUMBERS = dict(GERMAN_MONTHS)
_MONTHS_PER_LANGUAGE = 12
_DAY_FIRST_MONTH_NUMBERS.update(
    {
        name: index % _MONTHS_PER_LANGUAGE + 1
        for index, names in enumerate(MONTHS_DAY_FIRST)
        for name in names
        if name not in _MONTH_NUMBERS
    }
)
# Every month name a date with the day first may have, those that are words
# as well (WITH_A_DAY_MONTHS) included
_ANY_DAY_FIRST_MONTH_NUMBERS = (
    _DAY_FIRST_MONTH_NUMBERS | WITH_A_DAY_MONTHS | WITH_A_DAY_AND_YEAR_MONTHS
)

_DAYS_AFTER_JAN_1 = "|".join(f"{day:02d}" for day in range(1, MAX_DAYS_AFTER_JAN_1 + 2))

# The words a calendar week is written with: the German "KW33", "Woche 33"
# and "Kalenderwoche 33", the English "CW33", "Week 33" and "Wk 33" (Dutch
# as well), and the week of French, Spanish and Portuguese, Italian, Polish,
# Czech, Slovak and Slovenian ("semaine 33", "semana 33", "settimana 33",
# "tydzień 33", "týden 33", "týždeň 33", "teden 33"), and of Swedish,
# Danish, Norwegian and Finnish ("vecka 33", "uge 33", "uke 33", "viikko
# 33", "viikolla 33", "vko 33"). The last of them in lowercase, or with a
# capital as the first word: "VKO 06" is a runway of Moscow Vnukovo.
_WEEK_WORD = (
    r"(?:(?i:[KC]W)[\s_-]?|(?i:week|wk\.?|kalenderwoche|woche|semaine|semana|settimana"
    r"|tydzie[nń]|t[yý]den|t[yý][zž]de[nň]|teden|hét|veckan?|ugen?|uken?"
    r"|viikko|viikolla)\s*|[Vv]ko\.?\s*)"
)
# A day and a month of the numeric shapes, and a week of the year
_DAY = r"(?:0?[1-9]|[12]\d|3[01])"
_MONTH = r"(?:0?[1-9]|1[0-2])"
_WEEK = r"(?:0?[1-9]|[1-4]\d|5[0-3])"
# A day and a month of two digits each, as a compact date writes them
_DAY_2 = r"(?:0[1-9]|[12]\d|3[01])"
_MONTH_2 = r"(?:0[1-9]|1[0-2])"
# A time of day of four digits, or six with the seconds: 1430, 143015
_HHMM = r"(?:[01]\d|2[0-3])[0-5]\d(?:[0-5]\d)?"
# What the parts of a date that a name may hold have in common at their edges.
# A shape found alone has to be found next to a time or a word as well
# ("260816_14-30", "16-08-EDDS"), so take these for a new one rather than a
# guard of its own; test_a_part_of_a_date_next_to_a_time_or_a_word tries them.
# The time that may follow it after a hyphen, an underscore or a space ...
_CLOCK = r"(?:[01]\d|2[0-3])[:._hH-]?[0-5]\d(?:[:._-]?[0-5]\d)?(?!\d)"
# ... and what may not after a hyphen or a slash, as it makes the number one of
# a row, a range or a code: any other number ...
_MORE_DIGITS = rf"(?!{_CLOCK})\d"
# ... or one or two letters ("08/26-L")
_MORE = rf"(?:{_MORE_DIGITS}|[^\W\d_]{{1,2}}(?![^\W_]))"
# A hyphen or a slash before one only after a letter, as in a route or the name
# of a branch ("EDDS-08-2026", "refs/heads/flight-16-08", "flights/16-08"):
# after a digit it is the rest of a range, a heading or a type ("270-15",
# "PA-28-181")
_PART_START = r"(?:(?<![^\W_]|[./-])|(?<=[^\W\d_][/-]))"
# No unit after a number, which makes it an amount ("2026 0930 ft")
_UNIT_AFTER = r"(?![\s_]*(?i:ft|feet|m|hpa|mb|kg|lbs?|nm|km|kts?)(?![^\W\d_]))"
_NO_UNIT_AFTER = re.compile(_UNIT_AFTER)
# What stands between the day and the month of a date written with spaces
_SPACED = r"(?:\s+(?:[./_-]\s*)?|[./_-]\s+)"
# Any other mark a date may be written with: a comma, a semicolon, a colon, a
# bar, a middle dot, a bullet, a tilde, an apostrophe
_OTHER_MARK = r"[^\w\s./-]"
# The marks of the year, the month and the day of Chinese, Japanese and
# Korean: "2026年8月16日", "2026년 8월 16일", and "16号" in Chinese
_EAST_YEAR = r"\s?[年년]\s?"
_EAST_MONTH = r"\s?[月월]\s?"
_EAST_DAY = r"\s?[日일号號]"
# The first day of a range of days in German notation, which goes with the
# date after it: the "16.-" of "16.-18.08.2026", which left "16" behind, and
# the "16./" of "16./17.08.2026" and the "16. u. " of "16. u. 17. 8."
_DAYS_BEFORE_DOTTED = (
    r"(?:(?:0?[1-9]|[12]\d|3[01])\.\s?(?:[-/&+]|u\.|(?i:und|bis))\s?)?"
)
# The dashes a date is written with besides the hyphen: the hyphen and the
# non-breaking hyphen of Unicode, the figure dash, the en dash, the minus
# sign and the small and the fullwidth hyphen-minus. The patterns read them
# as the hyphen, the slashes of Unicode as the slash and the fullwidth forms
# of the ASCII characters (the digits and slashes of a date typed in East
# Asian text) as those; each is a single
# character, so the positions of what they find stay those of the text. The
# characters that show nothing are left out, where they would split a date
# ("16.\u200b08.2026"): the format characters of Unicode 16 (a zero-width
# space or joiner, a soft hyphen, the direction marks that Windows writes
# into the dates it formats, the tags) and the other default ignorable code
# points of Unicode 16 (DerivedCoreProperties.txt: the combining grapheme
# joiner, the variation selectors, the Hangul fillers); see _plain. A test
# checks the format characters against unicodedata, which does not know the
# property.
_INVISIBLE_RANGES = (
    (0x00AD, 0x00AD),
    (0x034F, 0x034F),
    (0x0600, 0x0605),
    (0x061C, 0x061C),
    (0x06DD, 0x06DD),
    (0x070F, 0x070F),
    (0x0890, 0x0891),
    (0x08E2, 0x08E2),
    (0x115F, 0x1160),
    (0x17B4, 0x17B5),
    (0x180B, 0x180F),
    (0x200B, 0x200F),
    (0x202A, 0x202E),
    (0x2060, 0x206F),
    (0x3164, 0x3164),
    (0xFE00, 0xFE0F),
    (0xFEFF, 0xFEFF),
    (0xFFA0, 0xFFA0),
    (0xFFF0, 0xFFFB),
    (0x110BD, 0x110BD),
    (0x110CD, 0x110CD),
    (0x13430, 0x1343F),
    (0x1BCA0, 0x1BCA3),
    (0x1D173, 0x1D17A),
    (0xE0000, 0xE0FFF),
)
_INVISIBLE = frozenset(
    chr(code) for first, last in _INVISIBLE_RANGES for code in range(first, last + 1)
)
_FOLDED: dict[int, int | str | None] = {
    **{ord(dash): "-" for dash in "\u2010\u2011\u2012\u2013\u2212\ufe63"},
    **{ord(slash): "/" for slash in "\u2044\u2215"},
    **{code: code - 0xFEE0 for code in range(0xFF01, 0xFF5F)},
    ord("\u3000"): " ",
    **{ord(invisible): None for invisible in _INVISIBLE},
}
_DASHES = str.maketrans(_FOLDED)


def _plain(text: str) -> tuple[str, list[int] | None]:
    """``text`` as the patterns read it (see _DASHES), and where its parts were.

    The second is None when the plain text has the positions of ``text``;
    otherwise it holds the position in ``text`` of each character of the
    plain text, and its length at the end.
    """
    plain = text.translate(_DASHES)
    if len(plain) == len(text):
        return plain, None
    return plain, [i for i, c in enumerate(text) if c not in _INVISIBLE] + [len(text)]


def _numeric_patterns(skip_near_jan_first: bool) -> tuple[re.Pattern[str], ...]:
    """The numeric date shapes, with or without the days after January 1st.

    The obfuscator's check leaves those days out in the patterns themselves:
    every timestamp holds such a date, and testing each one in Python
    doubled the time of the check. The shapes other than ISO only pass as
    01.01, since the tool never writes them and 02/01 is February 1st in the
    US.
    """

    def unless(lookahead: str) -> str:
        return f"(?!{lookahead})" if skip_near_jan_first else ""

    days = _DAYS_AFTER_JAN_1
    short_days = "|".join(str(day) for day in range(1, MAX_DAYS_AFTER_JAN_1 + 2))
    return (
        # 2024-03-14, and 2024_03_14 from a file name
        re.compile(
            r"(?<!\d)\d{4}(?P<sep>[-_])"
            + unless(rf"01(?P=sep)(?:{days})(?!\d)")
            + r"\d{2}(?P=sep)\d{2}(?!\d)"
        ),
        re.compile(
            r"(?<![\d.])\d{4}(?P<sep>[./])"
            + unless(r"01(?P=sep)01(?!\d)")
            + r"\d{2}(?P=sep)\d{2}(?!\d|\.\d)"
        ),
        # 2024/3/14 and 2024-3-4: a year first and a month or day of one
        # digit (two of each are the shapes above). Only a real month and
        # day of this or the last century, and not with dots: 2024.3.1 is a
        # version number as often as a date.
        re.compile(
            r"(?<![\d.])(?:19|20)\d{2}(?P<sep>[-_/])"
            + unless(rf"0?1(?P=sep)0?(?:{short_days})(?!\d)")
            + r"(?=\d(?!\d)|\d{2}(?P=sep)\d(?!\d))"
            + r"(?:0?[1-9]|1[0-2])(?P=sep)(?:0?[1-9]|[12]\d|3[01])(?!\d|\.\d)"
        ),
        # Day first or month first, with a four-digit year, and 16_08_2026
        # from a file name; the German range of days "16.-18.08.2026" whole
        re.compile(
            rf"(?<![\d.]){_DAYS_BEFORE_DOTTED}"
            + unless(r"0?1(?P<skip>[./_-])0?1(?P=skip)\d{4}(?!\d|\.\d)")
            + r"\d{1,2}(?P<sep>[./_-])\d{1,2}(?P=sep)\d{4}(?!\d|\.\d)"
        ),
        # The same with a two-digit year, not right after a letter: in
        # "DA40_16_08" or "DA40-16-08-2026" the type ends in 40; with an
        # apostrophe before the year as well ("08/16/'26")
        re.compile(
            rf"(?<![^\W_]|\.){_DAYS_BEFORE_DOTTED}"
            + unless(r"0?1(?P<skip>[./_-])0?1(?P=skip)['\u2019]?\d{2}(?!\d|\.\d)")
            + r"\d{1,2}(?P<sep>[./_-])\d{1,2}(?P=sep)['\u2019]?\d{2}(?!\d|\.\d)"
        ),
        # The same with any other mark between them, the same one twice, as
        # in 16,08,2026, 16;08;2026, 16:08:2026, 16|08|2026, 16·08·2026 and
        # 16~08~2026. Only a real day and month, not both of one digit, and
        # a year of this or the last century: 1,2,2000 is a list as often.
        re.compile(
            r"(?<![\d.])"
            + unless(rf"0?1(?P<skip>{_OTHER_MARK})0?1(?P=skip)(?:19|20)\d{{2}}(?!\d)")
            + rf"(?=(?:{_DAY}{_OTHER_MARK}{_MONTH}|{_MONTH}{_OTHER_MARK}{_DAY})(?!\d))"
            + rf"(?!\d{_OTHER_MARK}\d(?!\d))"
            + rf"\d{{1,2}}(?P<sep>{_OTHER_MARK})\d{{1,2}}(?P=sep)"
            + r"(?:19|20)\d{2}(?!\d|[.,]\d)"
        ),
        # ... and with the year first, "2026:08:16" as a camera writes it
        re.compile(
            rf"(?<![\d.])(?:19|20)\d{{2}}(?P<sep>{_OTHER_MARK})"
            + unless(rf"0?1(?P=sep)0?(?:{short_days})(?!\d)")
            + r"(?!\d(?P=sep)\d(?!\d))"
            + rf"{_MONTH}(?P=sep){_DAY}(?!\d|[.,]\d)"
        ),
        # The year, the month and the day of Chinese, Japanese and Korean
        re.compile(
            rf"(?<!\d)(?:19|20)\d{{2}}{_EAST_YEAR}"
            + unless(rf"0?1{_EAST_MONTH}0?(?:{short_days}){_EAST_DAY}")
            + rf"{_MONTH}{_EAST_MONTH}{_DAY}{_EAST_DAY}"
        ),
        # German with a space after a dot, as DIN 5008 writes it: "16. 8.
        # 26", "16. 8.2026" and "16.8. 2026" ("16. 8. 2026" is the spaced
        # shape below)
        re.compile(
            rf"(?<![^\W_]|\.){_DAYS_BEFORE_DOTTED}"
            + unless(r"0?1\.\s?0?1\.\s?(?:19|20)?\d{2}(?!\d|[.,]\d)")
            + rf"{_DAY}\.(?:\s{_MONTH}\.(?:\s?\d{{2}}|(?:19|20)\d{{2}})"
            + rf"|{_MONTH}\.\s(?:\d{{2}}|(?:19|20)\d{{2}}))(?!\d|[.,]\d)"
        ),
        # The same with spaces, "16 08 2026" and "16 - 08 - 2026": only a
        # real day and month, not both of one digit, and a year of this or
        # the last century, since numbers in a row are anything as often;
        # the first day of a range before it too ("16. - 18. 8. 2026")
        re.compile(
            rf"(?<![\w.]){_DAYS_BEFORE_DOTTED}"
            + unless(r"0?1\s*[./_-]?\s*0?1\s*[./_-]?\s*\d")
            + rf"(?=(?:{_DAY}{_SPACED}{_MONTH}|{_MONTH}{_SPACED}{_DAY})(?!\d))"
            + r"(?!\d\D+\d(?!\d))"
            + r"\d{1,2}(?P<sep>\s+(?:[./_-]\s*)?|[./_-]\s+)\d{1,2}(?P=sep)"
            + r"(?:19|20)\d{2}(?!\d|[.,]\d)"
        ),
        # The year first with spaces, "2026 08 16" and "2026 - 08 - 16": the
        # same shape the other way round
        re.compile(
            r"(?<![\w.])(?:19|20)\d{2}(?P<sep>\s+(?:[./_-]\s*)?|[./_-]\s+)"
            + unless(r"0?1\s*[./_-]?\s*0?(?:" + short_days + r")(?!\d)")
            + r"(?!\d(?P=sep)\d(?!\d))"
            + rf"{_MONTH}(?P=sep){_DAY}(?!\d|[.,]\d)"
        ),
        # 2024-03 (a year and month), 2024-W11 and 2024W11 (an ISO week) and
        # 2024-074 (an ordinal date); January, the first week and the first
        # days pass. Without the hyphen only a year of this or the last
        # century, and no letter before it.
        re.compile(
            r"(?<!\d)\d{4}-" + unless(r"01(?![\d-])") + r"(?:0[1-9]|1[0-2])(?![\d-])"
        ),
        re.compile(
            r"(?:(?<!\d)\d{4}[-/]|(?<![A-Za-z\d])(?:19|20)\d{2})W"
            + unless(r"01(?!\d)")
            + r"(?:0[1-9]|[1-4]\d|5[0-3])(?:-?[1-7])?(?!\d)"
        ),
        # A calendar week with its year, "KW33 2026", "KW 33/2026", "CW33
        # 2026", "Week 33 2026", "Wk 33 2026" and "W33 2026"
        re.compile(
            rf"(?:(?<![A-Za-z\d]){_WEEK_WORD}|(?<![A-Za-z\d-])W)"
            + unless(r"0?1(?!\d)")
            + rf"{_WEEK}[\s/._-]*(?:19|20)\d{{2}}(?!\d|[.,]\d)"
        ),
        # The "v. 33 2026" and "2026 v. 33" of Swedish: "v" is a version as
        # often, so only with its dot and next to a year, and before the
        # week only with its two digits
        re.compile(
            r"(?<![^\W_])[Vv]\.\s?"
            + unless(r"0?1(?!\d)")
            + rf"{_WEEK}[\s,/-]+(?:19|20)\d{{2}}(?!\d|[.,]\d)"
        ),
        re.compile(
            r"(?<![\d.])(?:19|20)\d{2}[\s,/-]+[Vv]\.\s?"
            + unless(r"01(?!\d)")
            + r"(?:0[1-9]|[1-4]\d|5[0-3])(?!\w|[.,]\d)"
        ),
        re.compile(
            r"(?<!\d)\d{4}-"
            + unless(rf"0(?:{days})(?!\d)")
            + r"(?:00[1-9]|0[1-9]\d|[12]\d\d|3[0-5]\d|36[0-6])(?![\d-])"
        ),
        # 20240314: only years of this and the last century, and a real month
        # and day, so that a serial number rarely passes as a date. A time of
        # day may follow right away (202403141430, 20240314143015), which
        # _TIME_AFTER_DATE takes along.
        re.compile(
            r"(?<!\d)(?:19|20)\d{2}"
            + unless(rf"01(?:{days})(?:{_HHMM})?(?!\d)")
            + r"(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])"
            + rf"(?=(?:{_HHMM})?(?!\d))"
        ),
        # The same with the year last, the day first or the month first
        # (14032024, 03142024), with the time after it as well. Not after the
        # dot of a decimal: the eight digits of the fraction of a longitude
        # in a LookAt are any number. Only January 1st passes, as with the
        # other shapes that are no ISO.
        re.compile(
            r"(?<!\d)(?<!\d\.)"
            + unless(rf"0101(?:19|20)\d{{2}}(?:{_HHMM})?(?!\d)")
            + rf"(?:{_DAY_2}{_MONTH_2}|{_MONTH_2}{_DAY_2})(?:19|20)\d{{2}}"
            + rf"(?=(?:{_HHMM})?(?!\d))"
        ),
    )


_NUMERIC_STRAY = _numeric_patterns(skip_near_jan_first=True)
_NUMERIC_ALL = _numeric_patterns(skip_near_jan_first=False)


def _first_letters(names: Iterable[str]) -> str:
    """A lookahead for the first letters of ``names``, in either case.

    Put up front, as for _WEEKDAY: the obfuscator's check runs the patterns
    over whole files, and case-insensitive names are slow to try at every
    character.
    """
    letters = {c for name in names for c in (name[0], name[0].upper())}
    return "(?=[" + "".join(sorted(letters)) + "])"


def _names_re(names: Iterable[str]) -> str:
    """Any of ``names``, in any case, the longest first."""
    return (
        _first_letters(names)
        + "(?i:"
        + "|".join(sorted(names, key=len, reverse=True))
        + ")"
    )


# Only the month names themselves: a word that merely looks like one would
# take the place of a date after it ("EDDS 2026/Aug/16" is no "EDDS 2026")
_MONTH_NAME_RE = _names_re(_MONTH_NUMBERS)
_MONTH_RE = rf"{_MONTH_NAME_RE}(?![A-Za-z])"
_DAY_FIRST_MONTH_RE = _names_re(_DAY_FIRST_MONTH_NUMBERS)
_WITH_A_DAY_MONTH_RE = _names_re(WITH_A_DAY_MONTHS)
_WITH_A_DAY_AND_YEAR_MONTH_RE = _names_re(WITH_A_DAY_AND_YEAR_MONTHS)
# Where the day of a date with a month name starts: not right after a letter
# or a digit, but right after an abbreviated weekday ("Sat16Aug",
# "FRI16AUG26"), which _with_weekday_around takes along. The digit up front:
# the obfuscator's check runs these over whole files.
_AFTER_A_WEEKDAY = "|".join(
    rf"(?<=(?<![^\W\d_]){form})"
    for form in sorted(
        {f for name in WEEKDAY_ABBREVIATIONS for f in (name, name.upper())}
    )
)
_DAY_START = rf"(?=\d)(?:(?<![A-Za-z\d])|{_AFTER_A_WEEKDAY})"
_DAY_FIRST_DAY_START = rf"(?=\d)(?:(?<![^\W_])|{_AFTER_A_WEEKDAY})"
# With the ending of an ordinal, the "16th" of English and the "16ter" and
# "16ten" of German
_DAY_RE = r"\d{1,2}(?:st|nd|rd|th|te[rn])?"
# A slash as well: "16/Aug/2026" and "2026/Aug/16"
_SEP_RE = r"[\s_.,/-]"
# Only years of this and the last century: "Juli 7000" is a squawk, and in
# "16-AUG-26 1430L" the time is no year
_YEAR_RE = r"(?:19|20)\d{2}"
# What stands between a year and the month or season after it ("2026
# August", "2026-Aug", "2026. augusztus", "2026_Sommer", "2026, August"),
# with the word for the year of Polish, Czech, Slovak, Russian and
# Hungarian as well ("2026 r. sierpień", "2026 roku sierpień", "2026 года
# август" and its abbreviation, "2026. év augusztus")
_YEAR_FIRST_SEP = (
    r"(?:\.?\s?(?i:\u0433\.?|года|году|r\.|roku|év)(?![^\W\d_]))?"
    r"(?:\.\s*|\s*[_/,-]\s*|\s+)?"
)
# The word for the year before it, "srpen roku 2026" and "v srpnu r. 2026"
# of Czech and Slovak, and the "de" of Spanish and Portuguese ("agosto de
# 2026")
_BEFORE_A_YEAR = r"(?:(?i:de|roku)\s+|(?i:r)\.\s*)?"
# "16th of August" as well, and "August the 16th" (with the ending of the
# day only: "May the 2 of us" is no date)
_OF_RE = rf"(?:(?i:of){_SEP_RE}+)?"
_THE_RE = rf"(?:(?i:the){_SEP_RE}+(?=\d{{1,2}}(?i:st|nd|rd|th)))?"
# What joins the first of a range of days or months to the next ("16-18
# Aug 2026", "16./17. Mai", "Jul/Aug 2026", "July to August 2026"), which
# goes with the date: the first would be left behind otherwise. No comma
# and no spaced hyphen between days: "Leg 2 - 16 Aug" is no range.
# At most three before the last, which keeps a scan linear: a repeat
# without a bound started again at every one of a long run of "1-" or
# "Jan/". In a group of their own, so that _text_month_spans can check the
# days go up ("PA-28-16 Aug" is the type, not a range) and that all of a
# range is near January 1st.
_DAY_JOIN = r"\.?(?:[/&+-]|\s+(?i:to|and|bis|und|&)\s+)"
_DAYS_BEFORE = rf"(?P<range_days>(?:{_DAY_RE}{_DAY_JOIN}){{0,3}})"
_DAYS_AFTER_RE = rf"(?:{_DAY_JOIN}{_DAY_RE}(?!\d)){{0,3}}"
_DAYS_AFTER = rf"(?P<range_days_after>{_DAYS_AFTER_RE})"
# ... and after the day of a date with the year first ("2026 Aug 16-18")
_DAYS_AFTER_YEAR_FIRST = rf"(?P<range_days_after4>{_DAYS_AFTER_RE})"
_MONTH_JOIN = r"\.?\s*(?:[/&+,-]|\s(?i:to|and|bis|und)\s)\s*"
# Any month name, English or of a language that writes the day first, as
# the first of a range
_MONTHS_BEFORE = (
    rf"(?P<range_months>(?:(?:{_MONTH_NAME_RE}|{_DAY_FIRST_MONTH_RE})"
    rf"(?![^\W\d_]){_MONTH_JOIN}){{0,3}})"
)
# ... and as the rest of a range after a year ("2026 Jan/Feb")
_MONTHS_AFTER = (
    rf"(?P<range_months_after>(?:{_MONTH_JOIN}(?:{_MONTH_NAME_RE}|{_DAY_FIRST_MONTH_RE})"
    rf"(?![^\W\d_])){{0,3}})"
)
# A two-digit year with an apostrophe, "Aug '26", also after the dot of an
# abbreviation ("Aug. '26"), but no decade ("Dec '80s"). "May '68" goes as
# well: it could be a flight of 1968 or 2068 as "Aug '98" one of 1998.
_APOSTROPHE_YEAR = r"\.?\s*['\u2018\u2019]\d{2}(?![\d'\u2018\u2019]|s(?![^\W\d_]))"
_TEXT_MONTH = re.compile(
    rf"{_DAY_START}{_DAYS_BEFORE}(?P<day1>{_DAY_RE}){_SEP_RE}*{_OF_RE}"
    rf"(?P<month1>{_MONTH_RE})(?:{_SEP_RE}*(?P<year1>{_YEAR_RE})(?!\d)|{_APOSTROPHE_YEAR})|"
    rf"(?<![A-Za-z])(?P<month2>{_MONTH_RE}){_SEP_RE}*{_THE_RE}(?P<day2>{_DAY_RE})"
    rf"{_DAYS_AFTER}{_SEP_RE}*(?P<year2>{_YEAR_RE})(?!\d)|"
    # ... and "Aug2026" as "2026Aug" below
    rf"(?<![A-Za-z]){_MONTHS_BEFORE}(?P<month3>{_MONTH_RE})"
    rf"(?:{_SEP_RE}*(?P<year3>{_YEAR_RE})(?!\d)|{_APOSTROPHE_YEAR})|"
    # The year first, "2026-Aug-16", "2026/Aug/16" and "2026 Aug 16-18",
    # and without the day, "2026 August", "2026-Aug" and "2026 Jul/Aug",
    # after an underscore as well ("Flug_2026_Mai", as file names have it)
    rf"(?<![^\W_]|\.)(?P<year4>{_YEAR_RE}){_SEP_RE}*(?P<month4>{_MONTH_RE})"
    rf"{_SEP_RE}*(?P<day4>{_DAY_RE}){_DAYS_AFTER_YEAR_FIRST}(?![A-Za-z\d])|"
    rf"(?<![^\W_]|\.)(?P<year6>{_YEAR_RE}){_YEAR_FIRST_SEP}(?P<month6>{_MONTH_RE})"
    rf"(?![^\W\d_]){_MONTHS_AFTER}"
)
# Only taken out of names: a day and a month without the year ("16 Aug",
# "August 16th"), which the year of the flight completes, and a time of day
# ("Flight 16 August" must not match "Flight 16" first, so only month names)
# The day-first form takes a two-digit year written right after the month
# along ("16AUG26", "16-AUG-26"), or the year would be left behind on its
# own. A time of day is no year ("16 Aug 14:30").
_TEXT_MONTH_WITHOUT_YEAR = re.compile(
    rf"{_DAY_START}{_DAYS_BEFORE}(?P<day1>{_DAY_RE}){_SEP_RE}*{_OF_RE}"
    rf"(?P<month1>{_MONTH_NAME_RE})"
    rf"(?![A-Za-z])(?:{_SEP_RE}?\d{{2}}(?![\d:]))?|"
    rf"(?<![A-Za-z])(?P<month2>{_MONTH_NAME_RE}){_SEP_RE}*{_THE_RE}(?P<day2>{_DAY_RE})"
    rf"{_DAYS_AFTER}(?![A-Za-z\d])"
)
# The same in German and the other languages that write the day first: a day
# and month with a year ("16. Mai 2026", "16.Mai.2026", "16-Mai-2026", the
# "16 de agosto de 2026" of Spanish and Portuguese, the "1er août 2026" of
# French) or without one ("16. Mai", "16MAI26" with its two-digit year), a
# month with a year ("Mai 2026") and the year first, as Hungarian writes it
# ("2026. augusztus 16."). No letter may touch the name on either side,
# umlauts included ("Maier 2026" is no date). The abbreviations that are
# words as well only go with a day before them (WITH_A_DAY_MONTHS: "16 sie",
# not "Sie 2026"), and some with the year after it too
# (WITH_A_DAY_AND_YEAR_MONTHS: "16 out 2026", not "3 out of 5").
_DAY_FIRST_MONTH = rf"(?<![^\W\d_])(?:{_DAY_FIRST_MONTH_RE})(?![^\W\d_])"
_WITH_A_DAY_MONTH = (
    rf"(?<![^\W\d_])(?:{_DAY_FIRST_MONTH_RE}|{_WITH_A_DAY_MONTH_RE})(?![^\W\d_])"
)
_WITH_A_DAY_AND_YEAR_MONTH = (
    rf"(?<![^\W\d_])(?:{_DAY_FIRST_MONTH_RE}|{_WITH_A_DAY_MONTH_RE}"
    rf"|{_WITH_A_DAY_AND_YEAR_MONTH_RE})(?![^\W\d_])"
)
# With the ending of an ordinal: the "1er" of French, the "16ter" of German,
# the "16-go" of Polish and the same two endings of Russian, "-go" and "-e"
# in Cyrillic
_DAY_FIRST_DAY = r"\d{1,2}(?:er|te[rn]|-?(?:\u0433\u043e|\u0435|go))?"
_DE = r"(?:(?i:de)\s+)?"
# The word Russian puts after the year, "года" ("2026 года") and its
# abbreviation, its first letter with a dot, and those of Polish ("2026 r.",
# "2026 roku")
_YEAR_WORD = r"(?:\s?(?:(?i:\u0433\.?|года|roku)|r\.)(?![^\W\d_]))?"
# The month first, as Hungarian writes it without the year ("augusztus
# 16.", with the ending of the day "augusztus 16-án") and some write the
# others ("agosto 16", "agosto 16, 2026"). Without the year only a name of
# five letters or more: "Mars 2" is a probe and "Juli 5" a name as often.
_LONG_DAY_FIRST_MONTH = (
    r"(?<![^\W\d_])(?:"
    + _names_re([name for name in _DAY_FIRST_MONTH_NUMBERS if len(name) >= 5])
    + r")(?![^\W\d_])"
)
_HUNGARIAN_DAY_ENDING = r"-(?:j?[áéae]n|[ae]i?|ig|t[óőoö]l)"
_MONTH_FIRST_DAY = rf"(?P<day2>{_DAY})(?!\d)(?:\.|{_HUNGARIAN_DAY_ENDING})?"
# The German ones that are no word or name go however short they are ("Okt
# 3", "März 3", and "OKT3" as the type of a file name has it); "Mai 16" and
# "Juli 16" stay, Mai and Juli are names
_SHORT_MONTH_FIRST = _names_re(["okt", "dez", "mär", "märz", "maerz", "mrz", "jän"])
_TEXT_MONTH_DAY_FIRST = re.compile(
    rf"{_DAY_FIRST_DAY_START}{_DAYS_BEFORE}(?P<day1>{_DAY_FIRST_DAY}){_SEP_RE}*{_DE}"
    rf"(?P<month1>{_WITH_A_DAY_AND_YEAR_MONTH})(?:{_SEP_RE}*{_BEFORE_A_YEAR}"
    rf"(?P<year1>{_YEAR_RE})(?!\d){_YEAR_WORD}|{_APOSTROPHE_YEAR})|"
    rf"(?<![^\W\d_])(?P<month2>{_DAY_FIRST_MONTH})\s+{_MONTH_FIRST_DAY},?\s+"
    rf"(?P<year2>{_YEAR_RE})(?!\d)|"
    rf"(?<![^\W\d_]){_MONTHS_BEFORE}(?P<month3>{_DAY_FIRST_MONTH})"
    rf"(?:{_SEP_RE}*{_BEFORE_A_YEAR}(?P<year3>{_YEAR_RE})(?!\d){_YEAR_WORD}"
    rf"|{_APOSTROPHE_YEAR})|"
    rf"(?<![^\W_]|\.)(?P<year4>{_YEAR_RE})(?:\.?\s+|[/_-])(?P<month4>{_DAY_FIRST_MONTH})"
    rf"(?:\.?\s+|[/_-])(?P<day4>\d{{1,2}}){_DAYS_AFTER_YEAR_FIRST}"
    rf"(?:\.|{_HUNGARIAN_DAY_ENDING})?"
    r"(?![^\W_]|[.,]?\d)|"
    rf"(?<![^\W_]|\.)(?P<year6>{_YEAR_RE}){_YEAR_FIRST_SEP}(?P<month6>{_DAY_FIRST_MONTH})"
    rf"{_MONTHS_AFTER}"
)
_TEXT_MONTH_DAY_FIRST_WITHOUT_YEAR = re.compile(
    rf"{_DAY_FIRST_DAY_START}{_DAYS_BEFORE}(?P<day1>{_DAY_FIRST_DAY}){_SEP_RE}*{_DE}"
    rf"(?P<month1>{_WITH_A_DAY_MONTH})(?:{_SEP_RE}?\d{{2}}(?![\d:]))?|"
    rf"(?P<month2>{_LONG_DAY_FIRST_MONTH})\s+{_MONTH_FIRST_DAY}(?![^\W_]|[.,:]?\d)|"
    rf"(?<![^\W\d_])(?P<month3>{_SHORT_MONTH_FIRST})(?![^\W\d_])\.?\s*"
    rf"(?P<day3>{_DAY})(?!\d)\.?(?![^\W_]|[.,:]?\d)"
)
# A day, a month name and a two-digit year: "16 Aug 26", "16-AUG-26",
# "16AUG26" (the aviation form) and "16. Mai 26". The separators after the
# month have to be those before it, which keeps "3 May 10 minutes" out: the
# obfuscator's check reports these, where a day and month alone say too
# little to fail a file on.
_TEXT_MONTH_SHORT_YEAR = re.compile(
    rf"{_DAY_START}(?P<day1>{_DAY_RE})(?P<sep>{_SEP_RE}*)"
    rf"(?P<month1>{_MONTH_NAME_RE}|{_DAY_FIRST_MONTH_RE}|{_WITH_A_DAY_MONTH_RE})"
    r"(?![^\W\d_])"
    r"(?P=sep)(?P<year1>\d{2})(?![\d:]|\.\d)"
)
# The month in Roman numerals, as Poland, Czechia, Hungary and others write
# it: "16.VII.2026", "16. VII. 2026", "16-VII-2026", "16/VII/2026", the year
# first as in Hungary ("2026. VII. 16."), and in lowercase ("16.vii.2026").
# With spaces alone only a numeral of two letters or more: "16 X 2026" is a
# product or a multiplication as often. Without the day or without the
# year only a numeral in capitals of two letters or more, and a space after
# the dot only with a dot after the numeral as well: "16.VII.", "16.VII",
# "16. VII.", "16-VII", "16/VII", "VII/2026", "VII.2026", "2026/VII" and
# "2026. VII." are dates,
# "Section 2. IV", "Leg 3. II", "Model 3. V", "2026. I liked it" and
# "v.2024" are not. Nor is a day and a numeral with a space alone ("16
# VIII"), as "Gate 12 VI", "Part 12 II" and "Mk 12 IV" are written too.
_ROMAN_MONTH_NUMBERS = {name: i + 1 for i, name in enumerate(ROMAN_MONTHS)}
_ROMAN_MONTH_NUMBERS.update(
    {name.lower(): i + 1 for i, name in enumerate(ROMAN_MONTHS)}
)
_ROMAN_RE = "(?:" + "|".join(sorted(_ROMAN_MONTH_NUMBERS, key=len, reverse=True)) + ")"
_ROMAN_LONG_RE = (
    "(?:"
    + "|".join(
        sorted((n for n in _ROMAN_MONTH_NUMBERS if len(n) > 1), key=len, reverse=True)
    )
    + ")"
)
_ROMAN_CAPITALS_RE = (
    "(?:"
    + "|".join(sorted((n for n in ROMAN_MONTHS if len(n) > 1), key=len, reverse=True))
    + ")"
)
_ROMAN_SEP = r"\.\s?|[/_-]"
_ROMAN_DATE = re.compile(
    rf"(?<![^\W_]|\.)(?P<day1>{_DAY})(?P<sep1>{_ROMAN_SEP})(?P<month1>{_ROMAN_RE})"
    rf"(?P=sep1)(?P<year1>{_YEAR_RE})(?![^\W_]|[.,]\d)|"
    rf"(?<![^\W_]|\.)(?P<day2>{_DAY})\s+(?P<month2>{_ROMAN_LONG_RE})\s+"
    rf"(?P<year2>{_YEAR_RE})(?![^\W_]|[.,]\d)|"
    rf"(?<![^\W_]|\.)(?P<year3>{_YEAR_RE})(?P<sep3>{_ROMAN_SEP})(?P<month3>{_ROMAN_RE})"
    rf"(?P=sep3)(?P<day3>{_DAY})\.?(?![^\W_]|[.,]?\d)"
)
_ROMAN_DAY_MONTH = re.compile(
    rf"(?<![^\W_]|\.)(?:(?P<day1>{_DAY})"
    rf"(?:\.(?P<month1>{_ROMAN_CAPITALS_RE})\.?|\.\s(?P<month2>{_ROMAN_CAPITALS_RE})\.))"
    r"(?![^\W_]|\.?\d)|"
    # "16-VIII" and "16/VIII" as well, but not after a hyphen ("Mk-16-II")
    rf"(?<![^\W_]|[./-])(?P<day3>{_DAY})[/-](?P<month3>{_ROMAN_CAPITALS_RE})"
    rf"(?![^\W_]|\.\d|[/-]{_MORE_DIGITS})"
)
_ROMAN_MONTH_YEAR = re.compile(
    rf"(?<![^\W_]|[./-])(?P<month1>{_ROMAN_CAPITALS_RE})[/.](?P<year1>{_YEAR_RE})"
    rf"(?![^\W_]|/{_MORE}|[.,]\d)|"
    rf"(?<![^\W_]|[./-])(?P<year2>{_YEAR_RE})"
    rf"(?:[/.](?P<month2>{_ROMAN_CAPITALS_RE})\.?|\.\s(?P<month3>{_ROMAN_CAPITALS_RE})\.)"
    rf"(?![^\W_]|/{_MORE}|[.,]\d)"
)
# A day and month in German notation, "16.08." and "16. 8." (DIN 5008), with
# the year left out, and "26.08" or "16.8" without the last dot when the day
# has two digits, with an underscore around it as in a file name
# ("EDDS_16.08"): 118.30 is a frequency and 1.2 a version, which the digits
# and dots around keep out. After a word that says it is a version
# ("firmware 12.10", or an app that numbers its versions by year and month,
# "ForeFlight 2026.03") it is one (see _day_month_dotted_spans and
# _month_year_spans).
_DAY_MONTH_DOTTED = re.compile(
    rf"(?<![\d.]){_DAYS_BEFORE_DOTTED}(?:0?[1-9]|[12]\d|3[01])\.\s?(?:0?[1-9]|1[0-2])"
    r"\.(?![\d.])|"
    r"(?<![^\W_]|\.)(?:(?:0[1-9]|[12]\d|3[01])\.(?:0[1-9]|1[0-2])|"
    r"(?:[12]\d|3[01])\.[1-9])(?![^\W_]|\.|,\d)"
)
# A word that names a version, with what may stand between it and the number:
# where each one ends is found once per text (see _version_word_ends), as
# searching all of the text before every number took quadratic time on a
# long run of them
_VERSION_WORD = re.compile(
    r"(?i:\b(?:v|ver|version|firmware|fw|software|sw|release|build|update|app"
    r"|ios|android|foreflight|skydemon|garmin\s+pilot|easyvfr))(?![^\W\d_])\.?\s*"
)
# A day and month with a slash, "16/08" or "08/16", or with a hyphen or an
# underscore and two digits each, "16-08" and the "16_08" of a file name (a
# range such as 5-10 has a single digit more often), with the year left
# out; which of them is a date is up to _is_day_month. With a month of one
# digit after the hyphen or the underscore only a day that can be no month
# ("16-8", "25_7"): a range goes up, "8-16" is one.
_DAY_MONTH_SLASHED = re.compile(
    rf"{_PART_START}(?:(?P<first>\d{{1,2}})/(?P<second>\d{{1,2}})|"
    r"(?P<first_h>\d{2})[-_](?P<second_h>\d{2})|"
    r"(?P<first_d>1[3-9]|2\d|3[01])[-_](?P<second_d>[1-9]))"
    rf"(?![^\W_]|[/-]{_MORE}|\.\d)"
)
# Their month and day without the year ("8月16日", "8월 16일") and their year
# and month without the day ("2026年8月"), which go as the other parts of a
# date do (see _east_spans); the month alone stays
_EAST_DATE = re.compile(
    rf"(?<!\d)(?:(?P<year>(?:19|20)\d{{2}}){_EAST_YEAR})?(?P<month>{_MONTH})"
    rf"{_EAST_MONTH}(?:(?P<day>{_DAY}){_EAST_DAY})?"
)
# Four digits after an aircraft type and its hyphen that are a day and a
# month, either way round: the "DA20-2608", "DA40-0816" and "PA-28-1608" of a
# file name, whose type every path would publish, also after the letters
# of a variant ("DA40NG-1608", "PA-28R-1608", "A320NEO-1208"), with a hyphen
# or a slash between them ("DA20-16-08", "DA20-16/08", and "DA20-16-8" with
# a day that is no month, as _DAY_MONTH_SLASHED has it), and with the year
# or the time after it ("DA20-1608-26", "DA20-2608-1430"). A type ends in a
# digit here, or in the letters of a variant right after one; its own
# groups of four digits are no day and month ("B737-8200", "A350-1000"),
# and after a code or a word they stay ("EDDS-1608").
_TYPE_DATE = re.compile(
    r"(?<![^\W_])[A-Za-z][A-Za-z\d]{0,5}(?:-\d{1,3})?(?<=\d)(?:-?[A-Za-z]{1,3})?"
    rf"(?P<date>-(?:{_DAY_2}[-/]?{_MONTH_2}|{_MONTH_2}[-/]?{_DAY_2}"
    rf"|(?:1[3-9]|2\d|3[01])-[1-9])(?:-\d{{2}}(?:\d{{2}})?)?(?:-{_HHMM})?)"
    r"(?![^\W_]|[./-]?\d)"
)
# A day, a month and a two-digit year with single spaces alone, "16 8 26" and
# "8 16 26" (with a year of four digits it is one of the numeric shapes):
# only a real day and month, not both of one digit, no other number right
# before or after but a time (a row of numbers is no date) and no unit after the
# year.
_SPACED_SHORT_YEAR = re.compile(
    rf"{_PART_START}(?<![,:])(?<!\d )"
    rf"(?=(?:{_DAY} {_MONTH}|{_MONTH} {_DAY})(?!\d))"
    r"(?!\d \d(?!\d))"
    rf"\d{{1,2}} \d{{1,2}} \d{{2}}(?![^\W_]|(?:[.:]|,? ){_MORE_DIGITS}|[/-]{_MORE})"
    r"(?!\s*(?i:kts?|kn|km|nm|mi|mph|ft|m|kg|lbs?|%|mins?|hrs?|h)(?![^\W\d_]))"
)
# Six digits that are a date with a two-digit year, the year first as in the
# DOF/260816 of an ICAO flight plan or last as in 160826 and, the month first,
# 081626 (to 2039: a time with its seconds reads as one, "101545"). Only taken
# out of names and descriptions: a number of six digits is rarely anything else
# there, but the colour of a style is. An underscore, a hyphen or a slash may
# stand around them, as in a file name or the name of a branch ("log_260816",
# "1_DEHYL_DA40_260816", "flights-260816", "refs/heads/260816"), and after one
# of them the number of the flight on that day ("260816_2", "260816-02"). No
# digit may stand before the hyphen or the slash (the "0345-120816" of a phone
# number), and no dot (a decimal, a version). The time of day may follow, with
# a hyphen or an underscore ("260816-1430", "260816_14:30", "260816_14-30") or
# right after the year first ("2608161430"; see _six_digit_spans), and a zone
# after it ("260816-1430Z"): only a digit more ends it being one.
_YYMMDD = rf"\d{{2}}{_MONTH_2}{_DAY_2}"
# "#102030" after "color:", "color=" (with a quote or not) and "background:"
_NO_COLOR_BEFORE = (
    r"(?<!olor:#)(?<!olor: #)(?<!olor=#)(?<!olor=[\"']#)(?<!ound:#)(?<!ound: #)"
)
_DAY_COUNTER = r"[/_-]0?\d(?!\d)"
_DAY_COUNTER_PATTERN = re.compile(_DAY_COUNTER)
_SIX_DIGITS = re.compile(r"\d{6}")
# The date header of an IGC file, "HFDTE160826", is the one word it follows.
_SIX_DIGIT_DATE = re.compile(
    rf"(?:(?<![^\W_]|\.)|(?<=HFDTE))(?<!\d[/-]){_NO_COLOR_BEFORE}"
    rf"(?:(?P<with_time>{_YYMMDD})(?=(?:[01]\d|2[0-3])[0-5]\d(?!\d))|"
    rf"(?:{_YYMMDD}|{_DAY_2}{_MONTH_2}\d{{2}}|{_MONTH_2}{_DAY_2}[0-3]\d)"
    rf"(?:(?=[-_]{_CLOCK})|(?![^\W_]|(?!{_DAY_COUNTER})[/_-]\d|\.\d)))"
)
# The date of flight of an ICAO flight plan, which the obfuscator's check
# reports in any document: "DOF/260816", YYMMDD
_FLIGHT_PLAN_DATE = re.compile(
    r"(?<![^\W_])DOF/(?P<year>\d{2})(?P<month>0[1-9]|1[0-2])(?P<day>0[1-9]|[12]\d|3[01])"
    r"(?!\d)"
)
# A date-time group, the day, the time, its zone, the month and the year in one
# ("161430ZAUG26", "161430ZAUG2026"), or with a separator after its Z ("161430Z
# AUG 26"), and without the year or the zone ("161430AUG")
_DATE_TIME_GROUP = re.compile(
    rf"(?<![^\W_])(?P<day>{_DAY_2})(?P<time>(?:[01]\d|2[0-3])[0-5]\d)"
    rf"(?:[A-Za-z]?|[Zz][\s_-])(?P<month>{_MONTH_NAME_RE}|{_DAY_FIRST_MONTH_RE})"
    r"(?:[\s_-]?(?:(?:19|20)\d{2}|\d{2}))?(?![^\W_]|:\d)"
)
# A runway is named by its two directions, which are 180 degrees apart:
# 08/26, 16/34. 26/08 is August 26th as well, so such a pair only counts as
# a runway in a name that says it speaks of one.
_RUNWAY_DIFFERENCE = 18
_RUNWAY_WORD = re.compile(r"(?i:\b(?:rwys?|rw|runways?|piste|(?:lande)?bahn)\b)")
# A month and a year without the day: "03/2026", "3/2026", "03.2026",
# "2026/03", "08-2026", "08_2026", "2026_08" and "2026.08" (2026-03 is one
# of the numeric shapes above). With a dot or a hyphen or an underscore only
# a month of two digits: 2026.3 is a version number and 3.2026 a decimal. A
# decimal such as 12.2026 or 2026.12 goes as well, which a name rarely has.
_MONTH_YEAR = re.compile(
    r"(?<![^\W_]|[./])(?:(?:0?[1-9]|1[0-2])/|(?:0[1-9]|1[0-2])\.)(?:19|20)\d{2}"
    rf"(?![^\W_]|/{_MORE}|\.\d)|"
    # No word after an underscore: "2025/10_DEHYL_DA40.kml" is the tenth file in
    # the directory of a year
    rf"(?<![^\W_]|[./])(?:19|20)\d{{2}}/(?:0?[1-9]|1[0-2])"
    rf"(?![^\W_]|_(?!{_CLOCK})|/{_MORE}|\.\d)|"
    # "08-2026" and the "08_2026" of a file name, two digits for the month
    rf"{_PART_START}(?:0[1-9]|1[0-2])[-_](?:19|20)\d{{2}}(?![^\W_]|[/-]{_MORE}|\.\d)|"
    # "2026.08" and "2026_08", two digits as well; with the dot not after a
    # word that names a version (see _month_year_spans), and "2026-08" where a
    # word or a time joined to it hides it from the numeric shapes
    rf"{_PART_START}(?P<year_first>(?:19|20)\d{{2}})(?P<sep>[._-])(?:0[1-9]|1[0-2])"
    rf"(?![^\W_]|[/-]{_MORE}|[.,]\d)"
)
# An ordinal date with a dot or with nothing between the year and the day,
# "2026.228" and "2026228" (2026-228 is one of the numeric shapes above, and only
# found here where a word or a time is joined to it), which only names hold as
# often: in a coordinate "2026.228" is a height. The dot not after a word that
# names a version (see _ordinal_spans). A slash not where the number starts the
# name of a file: "2025/101_DEHYL_DA40.kml" and "2025/101.kml" are the 101st in
# the directory of a year. A directory 101 of 2025 is taken for its day.
_ORDINAL_DATE = re.compile(
    rf"{_PART_START}(?:19|20)\d{{2}}"
    r"(?:(?P<sep>[.-]?)|/(?=\d{3}(?!_|\.[A-Za-z])))"
    r"(?P<day>00[1-9]|0[1-9]\d|[12]\d\d|3[0-5]\d|36[0-6])"
    rf"(?![^\W_]|[/-]{_MORE_DIGITS}|[.,]\d)"
)
# A season, a quarter or a half of a year with its year: "Summer 2026",
# "summer of 2026", "summer2026", "Summer '26", "Sommer26", "Sommer 2026",
# "Spätsommer 2026", "Frühjahr 2026", "Winter 2025/26" and "2025-26", "été 2026", the
# year first ("2026 Summer", "2026. nyár"), "Q3 2026", "Q3/2026", "Q3/26",
# "Q3-26", "2026 Q3", "2026-Q3", "3Q26", "H2 2026", "H2/26", "2H/26" and
# "1H 2026". Without the year they stay: a
# "Summer camp" or the "Q3" of a code is no date. A two-digit year goes
# only with an apostrophe or a slash or a hyphen before it, or right after
# a season or a quarter ("Sommer26", "3Q26"): "Summer 26 kt" is a wind,
# "H125" a helicopter and "2H26" two hours and 26 minutes, as "1H30" is.
_SEASON_RE = (
    "(?i:(?:früh|frueh|spät|spaet|hoch)?(?:"
    + "|".join(sorted(SEASONS, key=len, reverse=True))
    + "))"
)
_PART_OF_YEAR = r"(?:(?i:q)[1-4]|H[12])"
_QUARTER_FIRST = r"[1-4](?i:q)"
_AFTER_A_YEAR = rf"(?![^\W_]|[/-]{_MORE}|[.,]\d)"
_SEASON_YEAR = re.compile(
    rf"(?<![^\W\d_]){_SEASON_RE}(?:[\s_/,-]*(?:(?i:of|roku)\s+|(?i:r)\.\s*)?{_YEAR_RE}"
    rf"(?:[/-](?:\d{{2}}){{1,2}})?{_YEAR_WORD}|\s?['\u2018\u2019]\d{{2}}|\d{{2}}){_AFTER_A_YEAR}|"
    rf"(?<![^\W_]){_PART_OF_YEAR}(?:[\s_/'-]+{_YEAR_RE}|[/'-]\d{{2}}){_AFTER_A_YEAR}|"
    rf"{_PART_START}(?:{_QUARTER_FIRST}(?:[\s_/'-]*{_YEAR_RE}|[/'-]?\d{{2}})"
    rf"|[12]H(?:[\s_/'-]*{_YEAR_RE}|[/'-]\d{{2}})){_AFTER_A_YEAR}|"
    rf"{_PART_START}{_YEAR_RE}[\s_/-]?{_PART_OF_YEAR}(?![^\W_])|"
    rf"{_PART_START}{_YEAR_RE}{_YEAR_FIRST_SEP}{_SEASON_RE}(?![^\W\d_])"
)
# ... and its quarters and halves in words, "3rd quarter 2026", "first half of
# 2026", "3. Quartal 2026", "Quartal 3 2026" and "2026 3rd quarter"
_PART_IN_WORDS = (
    r"(?i:(?:[1-4](?:\.|st|nd|rd|th)?|first|second|third|fourth|last|erste[ns]?"
    r"|zweite[ns]?|dritte[ns]?|vierte[ns]?|letzte[ns]?)"
    r"[\s_-]?(?:quarter|quartal|half|halbjahr|hälfte|haelfte)"
    r"|(?:quarter|quartal|halbjahr)[\s_-]?[1-4])"
)
_PART_IN_WORDS_YEAR = re.compile(
    rf"{_PART_START}{_PART_IN_WORDS}[\s_/,-]+(?:(?i:of)\s+)?{_YEAR_RE}"
    rf"{_AFTER_A_YEAR}{_UNIT_AFTER}|"
    rf"{_PART_START}{_YEAR_RE}[\s_/,-]{{1,3}}{_PART_IN_WORDS}(?![^\W_])"
)
_TRIP_RE = "(?i:" + "|".join(sorted(TRIP_WORDS, key=len, reverse=True)) + ")"
# A season or a quarter with a word for a flight between it and the year, which
# may have another one or two before it: "Summer tour 2026", "Q3 trip Italy
# 2026", "Sommertour 2026" and "2026 Sommertour". Only the season goes, or the
# word it is a part of. Without the year it stays, as above, and with any other
# word ("Winter Haven 2026", "Spring break 2026") find_possible_date_tokens
# reports it.
_SEASON_TRIP = re.compile(
    rf"(?<![^\W\d_])(?:(?P<word>{_SEASON_RE}s?{_TRIP_RE})"
    rf"|(?P<season>{_SEASON_RE}|(?i:q)[1-4])(?=[\s_-]+{_TRIP_RE}(?![^\W\d_])))"
    r"(?![^\W\d_])"
)
_YEAR_AFTER_WORDS = re.compile(
    rf"(?:[\s_,/-]++[^\W_]++){{0,3}}[\s_,/-]+{_YEAR_RE}(?![^\W_]){_UNIT_AFTER}"
)
_YEAR_RIGHT_BEFORE = re.compile(rf"(?<!\d){_YEAR_RE}[\s_,/-]{{1,3}}\Z")
_YEAR_RIGHT_BEFORE_WINDOW = 8
# A month in one word with such a word, which names nothing else, with the year
# or without it: "Augusttour", "Septemberflug", "Maiflüge". Not the river
# March, nor the planet Mars.
_TRIP_MONTH_RE = _names_re(
    [name for name in MONTHS_LONG if name != "March"]
    + [name for name in GERMAN_MONTHS if len(name) > 3 or name == "mai"]
    + ["januari", "februari", "maj", "augusti", "marts", "desember"]
)
_MONTH_TRIP = re.compile(
    rf"(?<![^\W\d_])(?P<month>{_TRIP_MONTH_RE})s?{_TRIP_RE}(?![^\W\d_])"
)


def _version_word_ends(text: str) -> frozenset[int]:
    """Where a number right after a word that names a version starts."""
    return frozenset(match.end() for match in _VERSION_WORD.finditer(text))


def _month_year_spans(text: str) -> list[tuple[int, int]]:
    """The months with their year (``_MONTH_YEAR``), but no version numbers.

    "2026.08" is a date, "firmware 2024.10" a version (see _VERSION_WORD).
    """
    matches = list(_MONTH_YEAR.finditer(text))
    versions = _version_word_ends(text) if matches else frozenset()
    return [
        match.span()
        for match in matches
        if match["sep"] != "." or match.start() not in versions
    ]


def _ordinal_spans(text: str) -> list[tuple[int, int]]:
    """The ordinal dates of ``_ORDINAL_DATE``, but no version numbers."""
    matches = list(_ORDINAL_DATE.finditer(text))
    versions = _version_word_ends(text) if matches else frozenset()
    return [
        match.span()
        for match in matches
        if match["sep"] != "." or match.start() not in versions
    ]


def _season_spans(text: str) -> list[tuple[int, int]]:
    """The seasons, quarters and halves of a year with it (``_SEASON_YEAR``).

    And those a flight with a year is named after (``_SEASON_TRIP``).
    """
    spans = [
        match.span()
        for pattern in (_SEASON_YEAR, _PART_IN_WORDS_YEAR)
        for match in pattern.finditer(text)
    ]
    spans.extend(
        match.span()
        for match in _SEASON_TRIP.finditer(text)
        if _YEAR_AFTER_WORDS.match(text, match.end())
        or _YEAR_RIGHT_BEFORE.search(
            text, max(0, match.start() - _YEAR_RIGHT_BEFORE_WINDOW), match.start()
        )
    )
    return spans


def _month_trip_spans(text: str) -> list[tuple[int, int]]:
    """The months in one word with a flight (``_MONTH_TRIP``)."""
    return [match.span() for match in _MONTH_TRIP.finditer(text)]


# The zones a time of day is given in: UTC, UT and GMT, with an offset of up
# to 14 hours or without ("UTC+2", "GMT-05:00"), Zulu, the local time ("LT",
# "LCL", "LOC", "local" and "local time"), the common zones of Europe (WET,
# WEST, CET, CEST, the German MEZ and MESZ, BST, IST, EET, EEST, MSK), of
# North America (EST, EDT, CST, CDT, MST, MDT, PST, PDT, AKST, AKDT, HST,
# AST, ADT, NST, NDT), of Australia and New Zealand (AEST, AEDT, ACST, ACDT,
# AWST, NZST, NZDT) and a few more (IDT, SAST, JST, HKT, SGT). The
# abbreviations count in capitals only: "est" and "ist" are words.
_ZONE_NAME = (
    r"(?:[Zz]|(?i:utc|gmt)(?:[+-](?:1[0-4]|0?\d)(?::?[0-5]\d)?)?|UT|(?i:zulu)"
    r"|LT|(?i:lcl)|LOC|(?i:local)(?:\s+(?i:time))?|WES?T|CES?T|MES?Z|EES?T|BST"
    r"|IST|MSK|[ACEMNP][SD]T|AK[SD]T|HST|A[CE][SD]T|AWST|NZ[SD]T|IDT|SAST|JST"
    r"|HKT|SGT)"
)
# A UTC offset right after a time, "+02:00", "+0200" and "+02", and with a
# space before it only with its minutes, "14:30 +02:00" ("12:00 +10 min" is
# no offset)
_OFFSET = (
    r"(?:[+-](?:[01]\d|2[0-3])(?::?[0-5]\d)?"
    r"|\s+[+-](?:[01]\d|2[0-3]):?[0-5]\d)"
)
# "1430h", "1430hrs", "1430 hrs" and the military "0930 hours"
_HOURS = r"(?:(?i:h(?:rs|ours)?)|\s+(?i:hrs|hours))"
# A zone after a time, and the "L" of "1430L"
_ZONE = rf"(?:\s*{_ZONE_NAME}|L)"
# "14:30h" and "14:30 hours" take their hours along, "14:30:00.5" and
# "14:30:00,5" their fraction, "3:15 pm EST" and "14:30+02:00" their zone,
# and the T of an ISO time "T14:30" its T
_TIME_OF_DAY = re.compile(
    r"(?:(?<![A-Za-z\d])T)?(?<![\d:])(?:[01]?\d|2[0-3]):[0-5]\d"
    r"(?::[0-5]\d)?(?:[.,]\d+)?"
    r"(?:\s*[AaPp]\.?[Mm]\.?(?![A-Za-z]))?"
    rf"(?:{_OFFSET}|\s*{_ZONE_NAME}(?![A-Za-z])|{_HOURS}(?![A-Za-z]))?"
    r"(?![\d:])"
)
# The French and German forms: "14h30" (and "14H30") and "14.30" with the
# hours or the "L" of the local time ("14.30h", "14.30 hrs", "14.30L"; two
# digits for the hour, or one from 4 on as in "9h30": "1h30" and "1.30 hrs"
# are durations, and "14h30m" and "14h30min" times too), either with a zone
# ("14h30Z", "9h30 UTC", "14.30Z", "9.30 CET"), anything with "Uhr" ("14.30
# Uhr", "1430 Uhr", "14 Uhr", "14 Uhr 30"), the hour
# alone with its zone ("14Z", "14 UTC"; two digits) or with its "h" ("14h",
# "14 h"; two digits as well, and in lowercase:
# "21H" is an airport in the US; so is "15Z", which goes with the hours in
# UTC, far more common in a log), and the English "3pm", "3 p.m.", "10 AM",
# "930am", "0930a" (four digits for the letter alone) and
# "11.30am" ("3 am" is German for "3 at the", while "10 AM" in capitals is
# the time, and so is a German "2 AM RHEIN" written in capitals, which
# cannot be told from one). After a hyphen it is a type or a registration
# ("Mi-8AM", "PA-1 PM"), unless a time stands before the hyphen: then it is
# the end of a range ("10am-12pm", "10 AM-12 PM", "9 a.m.-5 p.m."), and a
# lowercase "am" at either end of one is the time as well ("10 am-12 pm").
# An underscore may stand before them, as in a file name ("1_DEHYL_14h30").
# An hour of the clock with a half of the day ("3", "11.30", "930")
_HOUR_12 = r"(?:1[0-2]|0?[1-9])(?:\.?[0-5]\d)?"
# A hyphen with a time before it ("10am-", "9 a.m.-"), which makes the time
# after it the end of a range rather than part of a name ("Mi-8AM")
_AFTER_A_TIME = r"(?:(?<=[AaPp][Mm]-)|(?<=[AaPp]\.[Mm]\.-))"
_NOT_AFTER_A_NAME = rf"(?:(?<!-)|{_AFTER_A_TIME})"
# What ends a range after a time ("-12 pm", "-1:15pm")
_RANGE_END = r"-(?:1[0-2]|0?[1-9])(?:[.:]?[0-5]\d)?\s?(?i:[ap]\.?m)"
# A range of times with a dot ("14.30-15.45 Uhr", "14.30-15.45Z", "9-11
# Uhr", "14.30 bis 15.45 Uhr", "14.30 to 15.45Z", "12-14Z", "1430-15Z") goes
# whole when its end makes it one, as "0930Z-1045Z" does: "14.30" alone stays,
# and taking out its end alone left the start behind ("14.30 bis"). The other
# dashes read as the hyphen (see _DASHES).
_TIME_JOIN = r"(?:\s?-\s?|\s+(?i:bis|to|until|till)\s+)"
_TIME_RANGE_WORDS = (
    rf"(?:[01]?\d|2[0-3])(?:[.:]?[0-5]\d)?{_TIME_JOIN}"
    r"(?:[01]?\d|2[0-3])(?:[.:]?[0-5]\d)?\s*Uhr|"
    rf"(?:[01]?\d|2[0-3])\.[0-5]\d{_TIME_JOIN}(?:[01]?\d|2[0-3])\.[0-5]\d"
    rf"(?:\s*{_ZONE_NAME}|L|{_HOURS})(?![A-Za-z])|"
    rf"{_NOT_AFTER_A_NAME}(?:[01]\d|2[0-3])(?:[.:]?[0-5]\d)?(?:Z|\s?UTC)?{_TIME_JOIN}"
    r"(?:[01]\d|2[0-3])(?:Z|\s?UTC)(?![A-Za-z])"
)
# The "m" after the minutes of "14h30m", with the seconds ("14h30m00s")
_SECONDS_AFTER_M = r"(?:\s?[0-5]\ds(?:ec)?)?"
_MINUTES_AFTER_H = rf"(?:m(?:in)?{_SECONDS_AFTER_M})?"
_TIME_OF_DAY_WORDS = re.compile(
    r"(?<![^\W_]|[.:])"
    rf"(?:{_TIME_RANGE_WORDS}|"
    rf"(?:[01]?\d|2[0-3])[hH.][0-5]\d\s*{_ZONE_NAME}(?![A-Za-z])|"
    rf"(?:[01]\d|2[0-3])(?:[hH][0-5]\d{_MINUTES_AFTER_H}"
    rf"|[hH]\s[0-5]\dm(?:in)?{_SECONDS_AFTER_M}|\.[0-5]\d(?:L|{_HOURS})(?![A-Za-z]))|"
    rf"[4-9][hH][0-5]\d{_MINUTES_AFTER_H}|"
    rf"{_NOT_AFTER_A_NAME}(?:1[0-2]|0[1-9])[0-5]\d[ap]|"
    rf"(?:[01]?\d|2[0-3])\s*Uhr\s?[0-5]\d(?!\d){_UNIT_AFTER}|"
    r"(?:[01]?\d|2[0-3])(?:[.:]?[0-5]\d)?\s*Uhr|"
    rf"{_NOT_AFTER_A_NAME}{_HOUR_12}(?i:p\.?m\.?|a\.m\.|am)|"
    rf"{_NOT_AFTER_A_NAME}{_HOUR_12}(?:\s(?i:p\.?m\.?|a\.m\.)|\sA\.?M\.?)|"
    rf"{_AFTER_A_TIME}{_HOUR_12}\s(?i:am)|"
    rf"{_NOT_AFTER_A_NAME}{_HOUR_12}\s(?i:am)(?={_RANGE_END})|"
    rf"{_NOT_AFTER_A_NAME}(?:[01]\d|2[0-3])(?:Z|\s?UTC)|"
    r"(?:[01]\d|2[0-3])\s?h)"
    r"(?![^\W_])"
)
# The words that make the number after them a time: the "kl." of Swedish,
# Danish and Norwegian, the "klo" of Finnish and the "um" of German. In
# lowercase, or with a capital as the first word: "KL 1430" is a flight of
# KLM.
_CLOCK_WORD = r"(?:[Kk]lo?\.?|[Kk]lockan|[Kk]lokken|[Uu]m)"
# ... before a time with a dot or with nothing in it, "kl. 1430", "kl 14.30",
# "klo 9.30" and "um 14.30", with the end of a range ("kl. 14.30-15.45"). An
# "um" is an "about" or a "by" as often, so not with an amount after the
# number ("um 14.30 Euro", "um 1430 ft"), and only from the hour 4 on where
# it has one digit, as in "9h30". A year goes as well ("um 1930").
_AMOUNT_AFTER = (
    r"(?!\s*(?:[€$£%°]|(?i:eur|euros?|chf|franken|dollars?|usd|cents?|prozent"
    r"|liter|l|grad|fu(?:ß|ss)|meter|kilometer|kn|knoten|kilo|min(?:uten)?|stunden)"
    r"(?![^\W\d_])))"
)
_CLOCK_WORD_TIME = re.compile(
    r"(?<![^\W_])(?:"
    r"(?:[Kk]lo?\.?|[Kk]lockan|[Kk]lokken)\s*(?:[01]?\d\.|2[0-3]\.|[01]\d|2[0-3])"
    r"|[Uu]m\s+(?:[4-9]\.|(?:[01]\d|2[0-3])\.?)(?=[0-5]\d"
    + _AMOUNT_AFTER
    + rf"))[0-5]\d(?:{_TIME_JOIN}(?:[01]?\d|2[0-3])[.:]?[0-5]\d)?(?!\d|[.:]\d)"
    + _UNIT_AFTER
)
# ... and right before any other time, which it goes with ("kl. 14:30", "um 14
# Uhr", "klo 1430Z")
_CLOCK_WORD_BEFORE = re.compile(rf"(?<![^\W_]){_CLOCK_WORD}\s*\Z")
_CLOCK_WORD_LENGTH = 12
# A calendar week without the year, "KW33", "KW-33", "KW_33", "CW33", "Week
# 33" and "Wk 33", which the year of the flight completes ("Week 3" of a
# course goes as well), with a range of weeks or a two-digit year after it
# ("KW 33-34", "KW33/26"), and the order with the number first of German,
# Czech, Slovak, Polish, Slovenian, Hungarian, Danish, Norwegian and
# Finnish, "33. KW", "33. Woche", "33. týden", "33. hét" and "33. uge" (only
# with the dot: "50 KW" is the power of an engine). "W33" alone stays: it is
# the code of an airport in the US as often.
_WEEK_ONLY = re.compile(
    rf"(?<![A-Za-z\d]){_WEEK_WORD}{_WEEK}"
    rf"(?:\s?(?:[/&+]|[_-](?!{_CLOCK}))\s?\d{{1,2}}(?!\d))?(?![^\W_])|"
    rf"(?<![^\W_]|\.){_WEEK}\.\s?(?:KW|(?i:kalenderwoche|woche|h[ée]t|t[yý]den"
    r"|t[yý][zž]de[nň]|tydzie[nń]|teden|uge|uke|viikko))(?![^\W\d_])"
)
# Some of the weeks are airports in the US as well, by their code in
# OurAirports or the code a GPS knows them by (KW05 is Gettysburg): those
# below, and where a route side starts with one, at the start of a route
# name or after its separator, with an airport code on the other side
# ("KW05 - EDDF", "EDDF to KW05", "KW05 Gettysburg - KW22 Upshur"), or at the
# start of a name that says it is an airport. The separators are those of
# airport_lookup (helpers.ROUTE_SEPARATOR), and between two codes, of which
# one is all letters (so that "KW33-KW34" stays a range of weeks), a dash,
# an arrow or a slash without spaces ("KW05-EDDF", "EDDF/KW05"). Any other
# week goes, a route side or not ("Trip - KW33", "EDDS-KW33").
_AIRPORT_KW = frozenset(
    f"KW{week:02d}" for week in (1, 3, 5, 11, 19, 22, 28, 31, 35, 38, 40, 41, 43, 45)
)
_ROUTE_SEPARATOR = re.compile(
    rf"{ROUTE_SEPARATOR}|"
    rf"(?<=\b[A-Z]{{4}}){CODE_SEPARATOR}(?=[A-Z][A-Z\d]{{3}}\b)|"
    rf"(?<=\b[A-Z][A-Z\d]{{3}}){CODE_SEPARATOR}(?=[A-Z]{{4}}\b)"
)
_SIDE_START = re.compile(rf"(?:{ROUTE_SEPARATOR}|(?<=\b[A-Z]{{4}}){CODE_SEPARATOR})\Z")
# The code of an airport at the start of the other side of a route
_CODE_AT_START = re.compile(r"[A-Z][A-Z\d]{3}\b")
_AIRPORT_WORD = re.compile(r"\b(?:Airport|Airfield|Airpark|Field|Strip|Heliport)\b")


def _six_digit_spans(text: str) -> list[tuple[int, int]]:
    """The six digits that are a date (``_SIX_DIGIT_DATE``).

    The year first with the time right after it is ten digits, which are a
    Unix time as well. One of a past flight is no date of this kind: either
    it is the midnight of January 1st that the check lets pass, or
    ``epoch_spans`` reports it; "2608161430" is no time of the past.
    """
    return [
        match.span()
        for match in _SIX_DIGIT_DATE.finditer(text)
        if not (match["with_time"] and _is_past_epoch(text[match.start() :][:10]))
    ]


def _week_only_spans(text: str) -> list[tuple[int, int]]:
    """The calendar weeks without a year (``_WEEK_ONLY``), no airport codes."""
    return [
        match.span()
        for match in _WEEK_ONLY.finditer(text)
        if not (match.group(0) in _AIRPORT_KW and _is_airport(text, match))
    ]


def _is_airport(text: str, match: re.Match[str]) -> bool:
    """Whether a week of ``_AIRPORT_KW`` is the airport (see there)."""
    before = text[: match.start()]
    if not before.strip():
        separator = _ROUTE_SEPARATOR.search(text, match.end())
        if separator is None:
            return _AIRPORT_WORD.search(text) is not None
        return _starts_with_code(text[separator.end() :])
    return _SIDE_START.search(before) is not None and _starts_with_code(text)


def _starts_with_code(text: str) -> bool:
    """Whether a text starts with an airport code, which no week is."""
    code = _CODE_AT_START.match(text)
    return code is not None and (
        code.group(0) in _AIRPORT_KW or not _WEEK_ONLY.fullmatch(code.group(0))
    )


# A time of day without a colon: "1430Z" (and "1430z"), "1430 UTC", "1430
# GMT", "1430 EST" and the other zones, the local "1430L", "1430 LT" and
# "1430 local", the "1430h" of a Charterware file name, "1430hrs" and "0930
# hours", a UTC offset ahead of UTC ("1430+0200": "1200-1400" is a range),
# and the "T1430" an ISO basic timestamp (20260816T1430) leaves once its
# date is out. Four digits alone are an altitude or a squawk as often, so
# only these forms. A letter before them makes them a part of a registration
# ("N1430Z", "N1513H"), and so does a nationality prefix with its hyphen
# ("RA-1513H", but not "EDDS-1513H", nor the second time of a range,
# "0930Z-1045Z"); aircraft types start with a letter as well. A range goes
# whole ("1430 LT-1545 LT", "0930Z-1045"). The day of the month stands before
# it in a weather report ("161430Z"), which reads as a time with its seconds up
# to the 23rd only.
_BARE_OFFSET = r"\+(?:0\d|1[0-4]):?(?:00|30|45)"
_COMPACT_TIME = re.compile(
    r"(?<![A-Za-z\d])(?<!(?<![A-Za-z\d])[A-Z]-)(?<!(?<![A-Za-z\d])[A-Z]{2}-)"
    rf"(?:T{_HHMM}(?:[.,]\d+)?(?:[Zz]|(?i:utc)|{_OFFSET})?"
    rf"|{_DAY_2}(?:[01]\d|2[0-3])[0-5]\d[Zz]"
    rf"|{_HHMM}(?:{_ZONE}|{_HOURS}|{_BARE_OFFSET})"
    rf"(?:-{_HHMM}(?:{_ZONE}|{_HOURS}|{_BARE_OFFSET})?)?)"
    r"(?![A-Za-z\d])"
)
# The hours a forecast (TAF) speaks of, each with its day: "1612/1718" after
# the words that start a period of one or before its wind, and "FM161400". In
# any other text the first may be two heights.
_TAF_HOUR = rf"{_DAY_2}(?:[01]\d|2[0-4])"
_TAF_PERIOD = rf"{_TAF_HOUR}/{_TAF_HOUR}"
_TAF_TIME = re.compile(
    r"(?<![^\W_])(?:"
    r"(?:TAF(?:\s+(?:AMD|COR))?(?:\s+[A-Z]{4})?(?:\s+\d{6}Z)?|TEMPO|BECMG|PROB[34]0"
    rf"|\d{{6}}Z)\s+(?P<after>{_TAF_PERIOD})|"
    rf"(?P<before>{_TAF_PERIOD})(?=\s+(?:\d{{3}}|VRB)\d{{2,3}}(?:G\d{{2,3}})?(?:KT|MPS))|"
    rf"(?P<start>FM{_DAY_2}(?:[01]\d|2[0-3])[0-5]\dZ?))"
    r"(?![^\W_]|/)"
)
# What a pilot writes before a time of four digits: the abbreviations of a
# flight plan, in capitals, and words, which take a time only ...
_PLANNED_TIME_WORD = (
    r"(?:[ACET]?OBT|CTOT|[EAS]T[DA]|(?i:t/o|(?:off|on)[\s-]?blocks?"
    r"|blocks?[\s-]o(?:ff|n)|(?:start|lande|abflug|ankunfts)zeit"
    r"|(?:take-?off|landing|departure|arrival)\stime))"
)
# ... and those a year may follow as well ("Landing 2026"), so that they take
# none from 1950 to 1959 and from 2000 to 2039
_FLOWN_TIME_WORD = (
    r"(?i:take[\s-]?off|landing|landed|touchdown|airborne|dep|departure|departed"
    r"|arr(?:iv(?:al|ed))?|abflug|ankunft|landung|gestartet|gelandet)"
)
# What else makes the number after such a word no time: what a height is above
# ("Landing 1500 AMSL"), a frequency, the width of a runway after its length
# ("1800 x 30 m") and a unit with a hyphen ("1200-ft strip"). A number after
# the reference is another's: the ground frequency of "Landing 1430 GND 121.8",
# the flight of "Arrival 1430 AAL 123".
_HEIGHT_OR_SIZE_AFTER = (
    r"(?![\s_]*(?i:a?msl|agl|asl|[km]hz|(?:gnd|aal)(?!\s*\d))(?![^\W\d_])"
    r"|\s*[x\u00d7]\s*\d{2}"
    r"|-\s?(?i:ft|feet|foot|m|met(?:er|re)s?)(?![^\W\d_]))"
)
# With an airport and an "at" between them ("landing at EDDS 1430"), and the
# end of a range. No height, amount or telephone number.
_FLIGHT_WORD_TIME = re.compile(
    rf"(?<![^\W_])(?:(?P<planned>{_PLANNED_TIME_WORD})|{_FLOWN_TIME_WORD})\.?"
    r"(?![^\W\d_])(?:\s+(?:[A-Z]{4}|(?i:at|in|um))(?![^\W_])){0,3}[\s:=@_-]*"
    r"(?(planned)|(?!(?:195|20[0-3])\d(?!\d)))"
    r"(?P<time>(?:[01]\d|2[0-3])\.?[0-5]\d"
    rf"(?:(?:{_TIME_JOIN}|/)(?:[01]\d|2[0-3])\.?[0-5]\d)?+)"
    r"(?![^\W_]|[.,:]\d|[\s/-]*\d{5}|\s?[/-]\s?\d{4}(?!\d))"
    + _UNIT_AFTER
    + _AMOUNT_AFTER
    + r"(?!\s*(?:['\u2019\u2032]|(?i:foot|met(?:er|re)s?|lit(?:er|re)s?|pounds?|miles?"
    r"|mph|fpm|rpm|qnh|qfe)(?![^\W\d_])))" + _HEIGHT_OR_SIZE_AFTER
)
# The altimeter setting of the standard atmosphere, which "STD" is as well
_STANDARD_PRESSURE = "1013"
# The time of day right after a date is one in any form: the "T14:30:00Z"
# of an ISO timestamp, whose T would be left behind otherwise, the "1430" of
# 20260816-1430, 2026-08-16_1430 and 202608161430, the "14-30" of
# 2026-08-16-14-30, 2026-08-16_14-30 and "2026-08-16 14-30" (and "14_30"),
# the "15.13" of "16.08.2026, 15.13" and the hour alone of an ISO
# timestamp, "T14Z", with fractions of a second, the half of the day
# ("8/16/26 2:30 PM"; a lowercase "am" only right after the time, since
# " am" is German for "at the"), a UTC offset and "Uhr". A range goes whole
# ("16.08.2026 14.30-15.45 Uhr", "16.08.2026 14.30 bis 15.45 Uhr"), or the
# "-15" of its end would pass for an offset. Only a date that ends in a
# digit has a time right after it. The hyphenated form ("T14-30-00Z" too,
# whose hour alone left "30-00Z") is no time before a unit or a runway: the
# "18-24 kt" of a wind, the "11-22 km" of a leg, the "14-30 min" of a wait
# and the "07-25 RWY" of a runway after a date are no times. A bare "h",
# "m" or "s" is the time's own, as "hrs" is: hours and minutes of the
# clock after a date are the time of the flight ("2026-08-16 14-30h",
# "14-30 h", "_14-30m"), and read as a unit they were left in the name and
# passed the check. A range that is no time of the clock ("18-75 m") never
# matched the hours and minutes and stays.
_RANGE_AFTER = (
    r"\s*(?i:kts?|kn|km|nm|mi|mph|ft|kg|lbs?|gal|%|mins?|secs?)"
    r"(?![A-Za-z])|\s*(?i:rwys?|rw|runways?|piste|(?:lande)?bahn)\b"
)
# The letter of the clock after hyphenated hours and minutes ("14-30h")
_CLOCK_LETTER = r"\s*(?i:[hms])(?![A-Za-z])"
_TIME_AFTER_DATE = re.compile(
    rf"(?:(?:[-_]|,?\s+|T|(?<=\d))(?:{_HHMM}|"
    r"(?:[01]?\d|2[0-3])(?P<tsep>[:.])[0-5]\d(?:(?P=tsep)[0-5]\d)?"
    rf"(?:{_TIME_JOIN}(?:[01]?\d|2[0-3])(?P=tsep)[0-5]\d(?:(?P=tsep)[0-5]\d)?)?)|"
    r"(?:[-_T]|,?\s+)(?:[01]\d|2[0-3])(?P<dsep>[-_])[0-5]\d(?:(?P=dsep)[0-5]\d)?"
    rf"(?:{_CLOCK_LETTER}|(?!{_RANGE_AFTER}))|"
    r"T(?:[01]\d|2[0-3]))"
    r"(?:[.,]\d+)?(?:(?:\s*(?:[AP]\.?M\.?|[ap]\.m\.|pm)|am)(?![A-Za-z]))?"
    rf"{_HOURS}?(?:{_ZONE}|{_OFFSET}|\s*Uhr)?"
    r"(?![A-Za-z\d:])"
)
# A weekday gives the day of a flight away along with its year and the
# order of the files. Only the full names, in English, German and the
# languages of MONTHS_DAY_FIRST, go wherever they stand, with the forms
# made of them: "Sundays", "Sunday's", "sonntags", "Sonntagsflug" and
# "Sonntagabend" ("Montage" is no Monday), and so in Swedish, Danish and
# Norwegian ("lördagen", "i lördags", "lördagsflyg") and in Finnish, whose
# endings go on the name ("lauantaina", "lauantailento").
# The places OurAirports names after one keep it: Friday Harbor (KFHR, the
# only airport with an ICAO code among them), Thursday Island and Sunday
# Creek. Other names lose it, family names (Freitag, Sonntag) and "1WA9
# Friday West" among them: a name kept whole would publish the day.
_PLACE_AFTER_WEEKDAY = r"[\s_-]+(?:harbou?r|island|creek)(?![^\W\d_])"
_PARTS_OF_THE_DAY_GERMAN = "morgen|vormittag|nachmittag|mittag|abend|nacht"
# The endings of the Nordic weekdays: the day ("lördagen"), the days
# ("lördagar", "lördagarna", "lørdage", "lørdagene", "lørdager"), and a
# genitive of any of them or a word made of it ("i lördags", "lördagens",
# "lördagarnas", "søndagstur"), and a part of the day right after it, as
# in "lördagkväll", "fredagmorgon", "lørdagaften" and "søndagmorgen"
_PARTS_OF_THE_DAY_NORDIC = (
    r"kv[äa]ll|kveld|morgon|morgen|f[öo]rmiddag|e[ft]termiddag|middag|aften|nat"
)
_NORDIC_WEEKDAY_ENDINGS = (
    rf"(?:(?:{_PARTS_OF_THE_DAY_NORDIC})[^\W\d_]*"
    r"|(?:en|e(?:ne|r)?|ar(?:na)?)?(?:s[^\W\d_]*)?)"
)
# The weekdays of the languages of MONTHS_DAY_FIRST, with the letters
# without their accents as well. The places named after one keep it: Murska
# Sobota (LJMS) and Rimavska Sobota, Santo Domingo (and Sto. Domingo), Sroda
# Slaska and Sroda Wielkopolska, Dunajska Streda (LZDS) and Streda nad
# Bodrogom, Mardi Station (YMDZ), and Domingo Faustino Sarmiento (SANU), a
# person's name.
_TOWN_BEFORE_WEEKDAY = (
    r"(?<!murska[\s_-])(?<!rimavska[\s_-])(?<!rimavská[\s_-])(?<!santo[\s_-])"
    r"(?<!sto\.[\s_-])(?<!dunajska[\s_-])(?<!dunajská[\s_-])"
)
_TOWN_AFTER_WEEKDAY = (
    r"[\s_-]+(?:śląska|slaska|wielkopolska|nad|station|faustino)(?![^\W\d_])"
)
# The first letter up front: the obfuscator's check runs this over whole
# files, and the case-insensitive names are slow to try at every character
_WEEKDAY = re.compile(
    _first_letters(
        WEEKDAYS_ENGLISH
        + WEEKDAYS_GERMAN
        + WEEKDAYS_NORDIC
        + WEEKDAYS_FINNISH
        + WEEKDAYS_OTHER
    )
    + r"(?<![^\W\d_])(?i:"
    rf"(?:{'|'.join(WEEKDAYS_ENGLISH)})(?!{_PLACE_AFTER_WEEKDAY})(?:'?s)?|"
    rf"(?:{'|'.join(WEEKDAYS_GERMAN)})"
    rf"(?:s[^\W\d_]*|(?:{_PARTS_OF_THE_DAY_GERMAN})s?)?|"
    rf"(?:{'|'.join(WEEKDAYS_NORDIC)}){_NORDIC_WEEKDAY_ENDINGS}|"
    rf"(?:{'|'.join(WEEKDAYS_FINNISH)})[^\W\d_]*|"
    rf"{_TOWN_BEFORE_WEEKDAY}"
    rf"(?:{'|'.join(sorted(WEEKDAYS_OTHER, key=len, reverse=True))})"
    rf"(?!{_TOWN_AFTER_WEEKDAY})"
    r")(?![^\W\d_])"
)
# A holiday names the day of a flight as well, with the year of the flight
# even the movable ones ("Easter Monday 2026"). The common ones of the
# English and German speaking countries, each in both languages where it has
# a name in both, a few of the other languages, and the forms made of the
# German ones ("Weihnachtsflug", "Vorweihnachtsflug", "Ostermontagsflug"; see
# date_words). The places named after one keep
# it, as those of the weekdays do, and so do the airfields: Christmas
# Island, Christmas Creek, Christmas Valley, Easter Island, Easter Field,
# High Easter Airfield, Pentecost Island, Pentecost Airport and Proserpine
# Whitsunday Coast have airports, as have the Whitsunday Islands and the
# Christmas Flying Service; Weihnachtsinsel is Christmas Island in German.
# Churches, chapels and schools keep theirs as well ("Easter Chapel",
# often a VFR reporting point). "Oster" alone starts town names
# (Osterholz, Osterode, Osterfeld), so only its holidays go.
_PLACE_AFTER_HOLIDAY = (
    r"[\s_/-]+(?:harbou?r|island|creek|valley|coast|hill|township|province"
    r"|field|airfield|airport|airstrip"
    r"|church|chapel|cathedral|college|parish|school)s?(?![^\W\d_])"
    r"|[\s_/-]+flying[\s_/-]+service\b"
)
_HOLIDAY = re.compile(
    r"(?=[ABCDEFGHIJKLMNOPRSTUVWXZabcdefghijklmnoprstuvwxz1-4])(?<![^\W_])(?i:(?:"
    + "|".join(HOLIDAYS_ENGLISH + HOLIDAYS_GERMAN + HOLIDAYS_OTHER)
    + rf")(?!{_PLACE_AFTER_HOLIDAY}))(?![^\W\d_])"
)
# The abbreviations are words, codes and types of their own: "Sun" and
# "Sat" are words, SAT and THU airports (IATA), "Do 27" a Dornier and "Mo"
# a name. They only go right before a date or a time ("Sat 16 Aug 2026",
# "Sa., 16.08.2026", "Sat 14:30", "sáb 16 ago") or after a date in brackets
# or at the end of a name ("16.08.2026 (Sa)", "2026-08-16 Sat", "16.08.2026
# (sam.)"); not after a letter or a hyphen, as in the registrations D-EFRI
# and OE-SAT. Next to a time the airport code goes as well ("KAUS to SAT
# 14:30" keeps "KAUS to"): it cannot be told from a weekday there, and a
# weekday with a time is a leak. Those of English and German in capitals
# or with one, those of the other languages in lowercase or with one: in
# capitals they are the codes of airports (VIE, TER, LUN, SAB), states and
# countries (MA, ND, UT, ZA) as often, and "SZG - VIE 16.08.2026" kept no
# arrival.
_WEEKDAY_FORMS = {
    form for name in WEEKDAY_ABBREVIATIONS for form in (name, name.upper())
} | {form for name in WEEKDAY_ABBREVIATIONS_OTHER for form in (name, name.capitalize())}
_WEEKDAY_ABBREVIATION = (
    "(?:" + "|".join(sorted(_WEEKDAY_FORMS, key=len, reverse=True)) + r")\.?"
)
# One of them right before a date, searched for backwards from the date one
# at a time (see _weekday_start_before): "Sat Sat 16 Aug 2026" keeps no
# "Sat" once the first one is gone. The longest one is "THURS." with a comma.
_WEEKDAY_BEFORE_DATE = re.compile(rf"(?<![^\s_,(\[]){_WEEKDAY_ABBREVIATION},?\Z")
_WEEKDAY_ABBREVIATION_LENGTH = 7
_WEEKDAY_AFTER_DATE = re.compile(
    rf",?[\s_]*\(\s*{_WEEKDAY_ABBREVIATION}\s*\)|"
    rf"(?:,?[\s_]+{_WEEKDAY_ABBREVIATION})+(?=\s*\Z|[_,;])"
)
# One of them with the day of the month after it and no month: "Sa 16", "Sat.
# 16th", "Sa., 16.", "Fri 13th", which the year of the flight completes to the
# day (in 2026 only May 16th is a Saturday the 16th). Only with a separator
# between them: "SA16" is a code as often (aircraft._DATED_TYPE takes it out
# of a type). Those that are words or types as well count only with more (see
# _weekday_day_spans).
_WEEKDAY_DAY = re.compile(
    _first_letters(_WEEKDAY_FORMS)
    + r"(?<![^\s_,(\[])(?P<weekday>"
    + "|".join(sorted(_WEEKDAY_FORMS, key=len, reverse=True))
    + r")(?P<mark>\.?,?)(?P<gap>[\s_]*)"
    + rf"(?P<day>{_DAY})(?P<ending>(?i:st|nd|rd|th)|\.(?!\d))?"
    + rf"(?![^\W_]|[.,:/]?\d|-{_MORE_DIGITS})"
)
# The abbreviations of English and German as _WEEKDAY_FORMS has them, which
# go before a day on their own ("Sa 16", "SAT 16") ...
_WEEKDAY_ALONE_FORMS = frozenset(
    form
    for name in WEEKDAY_ABBREVIATIONS
    if name.lower() not in ("do", "mi", "so")
    for form in (name, name.upper())
)
# ... and those that are a type as well, which go only with a dot or a comma
# after them ("Do., 16.", "Mi. 16"): "Do 27" is a Dornier and "Mi 8" a Mil
_WEEKDAY_TYPE_FORMS = frozenset(("Do", "DO", "do", "Mi", "MI"))
# What is left around a removed date: separators at either end, a separator
# that now stands next to another one, and empty brackets
_EDGE_SEPARATORS = re.compile(r"^[\s\-_,.:;/|>\u2192]+|[\s\-_,.:;/|>\u2192]+$")
_DOUBLE_SEPARATORS = re.compile(r"\s*([-_,;/|])(?:\s*[-_,;/|])+\s*")
_EMPTY_BRACKETS = re.compile(r"\(\s*\)|\[\s*\]")
_SPACES = re.compile(r"\s+")


def month_number(name: str) -> int | None:
    """The number of an English month name, long or short, in any case."""
    return _MONTH_NUMBERS.get(name.lower())


# Charterware description: "Flight Jan 12 2026 03:01PM path of OE-AKI", the
# month short or long ("January", "Sept") and the hour with one digit or two.
# The parser reads the time of a flight from it and the obfuscator moves it,
# so both read it the same way.
CHARTERWARE_DATE_PATTERN = re.compile(
    r"(Flight\s+)([A-Za-z]{3,9})\s+(\d{1,2})\s+(\d{4})\s+(\d{1,2}):(\d{2})(AM|PM)"
)


def charterware_datetime(match: re.Match[str]) -> datetime | None:
    """The time a ``CHARTERWARE_DATE_PATTERN`` match names, as UTC.

    The description has no time zone; it is read as UTC, as the parser
    reads every time without one. None when it is no date.
    """
    _, month_name, day, year, hour_text, minute, meridiem = match.groups()
    month = month_number(month_name)
    if month is None:
        return None
    hour = int(hour_text)
    if meridiem == "PM" and hour != 12:
        hour += 12
    elif meridiem == "AM" and hour == 12:
        hour = 0
    try:
        return datetime(int(year), month, int(day), hour, int(minute), tzinfo=UTC)
    except ValueError:
        return None


def near_jan_first(month: int, day: int) -> bool:
    """Whether a date is one of the days a flight moved to January 1st spans."""
    return month == 1 and 1 <= day <= 1 + MAX_DAYS_AFTER_JAN_1


# Unix time, in seconds, milliseconds, microseconds (as the logs of drones and
# Android have it) or nanoseconds, in a data value
# ("<value>1710406320</value>"), a name ("Flight 1710406320") or anywhere
# else in the text: 10, 13, 16 or 19 digits that are no part of a longer
# number. The fraction of a decimal number (12.1710406320) is none either,
# but a dot after a word ("log.1710406320") is only a separator.
EPOCH_PATTERN = re.compile(
    r"(?<!\d)(?<!\d\.)(\d{19}|\d{16}|\d{13}|\d{10})(?:\.\d+)?(?!\d)"
)
# The digits of a Unix time in seconds, from 2001 to 2286
_EPOCH_DIGITS = 10
# Before 2000 a ten-digit number is no time a flight log would hold
_EPOCH_START = datetime(2000, 1, 1, tzinfo=UTC).timestamp()
# The latest a recorded flight can be: its time is never in the future. A
# day of slack covers a clock ahead of UTC.
_EPOCH_SLACK = timedelta(days=1)


def _epoch_seconds(value: str) -> Fraction:
    """The digits of ``EPOCH_PATTERN`` as seconds, exact to the nanosecond."""
    return Fraction(int(value), 10 ** (len(value) - _EPOCH_DIGITS))


def _is_past_epoch(value: str) -> bool:
    """Whether the digits are the Unix time of a past flight."""
    seconds = _epoch_seconds(value)
    return _EPOCH_START <= seconds < (datetime.now(UTC) + _EPOCH_SLACK).timestamp()


def epoch_is_obfuscated(value: str) -> bool:
    """Whether a Unix time gives neither a date nor a time of day away.

    The rewrite leaves data values alone, so only midnight passes, on
    January 1st or the days a flight runs into after it.
    """
    if not _is_past_epoch(value):
        # Not the time of a past flight: a phone number, a serial number
        return True
    seconds = _epoch_seconds(value)
    dt = datetime.fromtimestamp(int(seconds), tz=UTC)
    return (
        near_jan_first(dt.month, dt.day)
        and dt.time() == time()
        and seconds.denominator == 1
    )


def epoch_spans(text: str) -> list[tuple[int, int]]:
    """The Unix times of past flights in a text that give the flight away.

    Those ``epoch_is_obfuscated`` does not let pass: the obfuscator's check
    reports them, the rewrite takes them out of the elements of free text and
    ``strip_dates`` out of what the site publishes.
    """
    return [
        match.span()
        for match in EPOCH_PATTERN.finditer(text)
        if not epoch_is_obfuscated(match.group(1))
    ]


def _is_day_month(first: str, second: str, runways: bool) -> bool:
    """Whether two numbers around a slash are a day and a month.

    Either order, since "08/16" is August 16th in the US. Two numbers of
    one digit are more often a fraction ("1/2"), and in a name that speaks
    of runways (``runways``) a pair of runway directions is a runway (see
    ``_RUNWAY_DIFFERENCE``).
    """
    if len(first) == len(second) == 1:
        return False
    a, b = int(first), int(second)
    if runways and abs(a - b) == _RUNWAY_DIFFERENCE:
        return False
    return (1 <= a <= 31 and 1 <= b <= 12) or (1 <= a <= 12 and 1 <= b <= 31)


def _day_month_slashed_spans(text: str) -> list[tuple[int, int]]:
    runways = _RUNWAY_WORD.search(text) is not None
    return [
        match.span()
        for match in _DAY_MONTH_SLASHED.finditer(text)
        if _is_day_month(
            match["first"] or match["first_h"] or match["first_d"],
            match["second"] or match["second_h"] or match["second_d"],
            runways,
        )
    ]


def _type_date_spans(text: str) -> list[tuple[int, int]]:
    """The days and months after an aircraft type, with their hyphen."""
    return [match.span("date") for match in _TYPE_DATE.finditer(text)]


def _east_spans(text: str) -> list[tuple[int, int]]:
    """The parts of a date of ``_EAST_DATE``: a month with a year or a day."""
    return [
        match.span()
        for match in _EAST_DATE.finditer(text)
        if match["year"] or match["day"]
    ]


def _spaced_short_year_spans(text: str) -> list[tuple[int, int]]:
    return [match.span() for match in _SPACED_SHORT_YEAR.finditer(text)]


def _day_month_dotted_spans(text: str) -> list[tuple[int, int]]:
    """The days and months with dots, but none of a version ("v 12.10")."""
    matches = list(_DAY_MONTH_DOTTED.finditer(text))
    versions = _version_word_ends(text) if matches else frozenset()
    return [match.span() for match in matches if match.start() not in versions]


def _with_time_after(text: str, spans: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """The spans of dates, each with the time of day that follows it.

    The year of the next date in a list ("2026-08-16 2026-08-17") is no time
    of the one before it.
    """
    starts = sorted({start for start, _ in spans})
    extended = []
    for start, end in spans:
        time = _TIME_AFTER_DATE.match(text, end)
        # Whether another date starts after this one ends, before the time
        # does
        overlaps = time is not None and (
            bisect_left(starts, time.end()) > bisect_right(starts, end)
        )
        extended.append((start, time.end() if time and not overlaps else end))
    return extended


def _time_spans(text: str) -> list[tuple[int, int]]:
    """The times of day of a text, wherever they stand.

    Each with the clock word before it ("kl. 14:30"), but without the word of
    a flight ("Takeoff 1430"), and none that is only a part of another ("um
    14.30" of "um 14.30 Uhr").
    """
    spans = []
    for pattern in (_TIME_OF_DAY, _TIME_OF_DAY_WORDS, _COMPACT_TIME, _CLOCK_WORD_TIME):
        for match in pattern.finditer(text):
            start, end = match.span()
            word = _CLOCK_WORD_BEFORE.search(
                text, max(0, start - _CLOCK_WORD_LENGTH), start
            )
            spans.append((word.start() if word else start, end))
    spans.extend(match.span(match.lastgroup or 0) for match in _TAF_TIME.finditer(text))
    spans.extend(
        match.span("time")
        for match in _FLIGHT_WORD_TIME.finditer(text)
        if (match["planned"], match["time"]) != ("STD", _STANDARD_PRESSURE)
    )
    whole: list[tuple[int, int]] = []
    for start, end in sorted(set(spans), key=lambda span: (span[0], -span[1])):
        if not whole or end > whole[-1][1]:
            whole.append((start, end))
    return whole


def _weekday_start_before(text: str, start: int) -> int:
    """Where the abbreviated weekdays right before ``start`` begin, if any.

    One or more of them, with spaces or underscores between them and before
    ``start``; ``start`` without one. Each is looked for in the few
    characters before the last: a pattern for all of them, searched in all
    of the text before every date, took cubic time on a long run of them.
    """
    found = start
    end = start
    while True:
        position = end
        while position > 0 and (
            text[position - 1].isspace() or text[position - 1] == "_"
        ):
            position -= 1
        if found != start and position == end:
            # Two of them with nothing between are no two weekdays
            return found
        match = _WEEKDAY_BEFORE_DATE.search(
            text, max(0, position - _WEEKDAY_ABBREVIATION_LENGTH), position
        )
        if match is None:
            return found
        found = end = match.start()


def _with_weekday_around(
    text: str, spans: list[tuple[int, int]]
) -> list[tuple[int, int]]:
    """The spans of dates, each with the abbreviated weekday next to it."""
    extended = []
    for start, end in spans:
        after = _WEEKDAY_AFTER_DATE.match(text, end)
        extended.append(
            (_weekday_start_before(text, start), after.end() if after else end)
        )
    return extended


def _weekday_day_spans(text: str) -> list[tuple[int, int]]:
    """The abbreviated weekdays with the day after them (``_WEEKDAY_DAY``).

    The other abbreviations, words as often ("So 16" of English, "Po 16" of
    Czech, "Dom 16" of Spanish), go only with a dot or a comma after them or
    an ending after the day ("dom. 16", "po 16.", "So 16th"), and those of
    ``_WEEKDAY_TYPE_FORMS`` only with the dot or the comma.
    """
    spans = []
    for match in _WEEKDAY_DAY.finditer(text):
        weekday, mark = match["weekday"], match["mark"]
        if not (mark or match["gap"]):
            continue
        if weekday in _WEEKDAY_TYPE_FORMS:
            if not mark:
                continue
        elif weekday not in _WEEKDAY_ALONE_FORMS and not (mark or match["ending"]):
            continue
        spans.append(match.span())
    return spans


def _day_number(day_text: str | None) -> int:
    # A month with a year but no day gives the month away as well
    return int(re.sub(r"\D+$", "", day_text)) if day_text else 1


def _day_first_month_number(name: str) -> int | None:
    return _ANY_DAY_FIRST_MONTH_NUMBERS.get(name.lower())


def any_month_number(name: str) -> int | None:
    """The number of a month name of ``find_date_tokens``, in any case."""
    return month_number(name) or _day_first_month_number(name)


def _text_month_spans(
    pattern: re.Pattern[str],
    text: str,
    skip_near_jan_first: bool,
    months: Callable[[str], int | None] = month_number,
) -> list[tuple[int, int]]:
    """The dates with a month name that ``pattern`` finds in a text.

    ``months`` gives the number of a month name, None for a word that is no
    month name.
    """
    spans = []
    for match in pattern.finditer(text):
        groups = match.groupdict()
        month_name = next(
            (value for key, value in groups.items() if key[:5] == "month" and value),
            "",
        )
        month = months(month_name)
        if month is None:
            continue
        day_key, day_text = next(
            (
                (key, value)
                for key, value in groups.items()
                if key[:3] == "day" and value
            ),
            ("", None),
        )
        day = _day_number(day_text)
        start = match.start()
        days = [day]
        before = groups.get("range_days")
        if before:
            first = _numbers(before)
            if _ascending_days([*first, day]):
                days[:0] = first
            else:
                # No range: the numbers before are a type ("PA-28-16 Aug
                # 2026"), a route or a leg, and stay
                start = match.start(day_key)
        for key in ("range_days_after", "range_days_after4"):
            days.extend(_numbers(groups.get(key) or ""))
        dates = [(month, day) for day in days]
        dates.extend(
            (number, 1)
            for key in ("range_months", "range_months_after")
            for name in _MONTH_WORD.findall(groups.get(key) or "")
            if (number := any_month_number(name)) is not None
        )
        # A range passes only when all of it does: "Dec/Jan 2026" and "Jan
        # 1-20, 2026" give away more than January 1st
        if skip_near_jan_first and all(near_jan_first(*date) for date in dates):
            continue
        spans.append((start, match.end()))
    return spans


# The words of a range of months (_MONTHS_BEFORE), umlauts included
_MONTH_WORD = re.compile(r"[^\W\d_]+")


def _ascending_days(days: list[int]) -> bool:
    """Whether numbers are the days of a range: days that go up."""
    return all(1 <= day <= 31 for day in days) and all(a < b for a, b in pairwise(days))


def _roman_month_number(name: str) -> int | None:
    return _ROMAN_MONTH_NUMBERS.get(name)


# A year next to a compact day and month, either way round: "2026-0816",
# "2026_0816", "2026 0816", "2026/1608", "1608-2026" and "0816 2026", with no
# digit around them; with a dot between them it is a decimal as often, so
# "2026.0816" counts only as a part of a date (see _partial_date_spans). A
# year last goes after no letter, and a year first after no letter alone:
# "N1012" and "N2026" are registrations. A letter after the year first makes
# it something else (the color of a style, "1899-0816AB"), but for the T of a
# time. Nor does a year last go after the nationality mark of a register that
# gives its gliders four digits, "D-1012 2026": only these marks, in capitals
# and at the start of a word, as "EDAQ-1608 2026" and "Flug-1608 2026" are
# dates. After one it may still be a date, the day after a country code
# ("EDDS OE-1608-2026"), which a person has to tell (see _GLIDER_OR_DATE).
_GLIDER_MARKS = "D|ES|HA|HB|OE|OH|OK|OM|PH|SP|YR|YU"
_NOT_A_REGISTRATION = "".join(
    rf"(?<!(?<![^\W_]){mark}-)" for mark in _GLIDER_MARKS.split("|")
)
_COMPACT_DAY = rf"(?P<day>{_MONTH_2}{_DAY_2}|{_DAY_2}{_MONTH_2})"
_COMPACT_DAY_AND_YEAR = re.compile(
    rf"(?<![^\W_])(?<!\d\.){_NOT_A_REGISTRATION}{_COMPACT_DAY}(?P<sep>[-_ ./])"
    rf"(?P<year>{_YEAR_RE})(?!\d|[.,]\d)"
)
_YEAR_AND_COMPACT_DAY = re.compile(
    rf"(?<![\d.])(?<!(?<![A-Za-z\d])[A-Z])(?P<year>{_YEAR_RE})(?P<sep>[-_ ./])"
    rf"{_COMPACT_DAY}(?!\d|[.,]\d|(?!T\d)[^\W\d_])"
)


def _compact_day_spans(
    text: str, skip_near_jan_first: bool, *, dotted: bool = False
) -> list[tuple[int, int]]:
    """The years next to a compact day and month (``_COMPACT_DAY``).

    Not where the year is that of another date and the four digits are the
    time after it ("16 Aug 2026 1012", "Q3 2026 1012"), nor where they stand
    after an aircraft type (see _TYPE_DATE), nor where they are a
    time or a height with its mark ("2026 1012Z", "2000 1012 ft"), nor two
    years that go up ("2010-2012"): a range of years, although "2008-2026"
    may be August 20th as well.
    """
    matches = [
        match
        for pattern in (_COMPACT_DAY_AND_YEAR, _YEAR_AND_COMPACT_DAY)
        for match in pattern.finditer(text)
        if (match["sep"] == ".") is dotted
    ]
    if not matches:
        return []
    # The characters that belong to another date
    taken = bytearray(len(text))
    for low, high in (
        _written_date_spans(text)
        + _month_year_spans(text)
        + _season_spans(text)
        + _type_date_spans(text)
        + [match.span() for match in _ROMAN_MONTH_YEAR.finditer(text)]
    ):
        taken[low:high] = b"\1" * (high - low)
    versions = _version_word_ends(text) if dotted else frozenset()
    spans = []
    for match in matches:
        start, end = match.span()
        year_first = match.start("year") == start
        first, last = match["year"], match["day"]
        if not year_first:
            first, last = last, first
        if (
            start in versions
            or any(taken[start:end])
            or _COMPACT_TIME.match(text, end - len(last))
            or not _NO_UNIT_AFTER.match(text, end)
            or (match["day"][:2] in ("19", "20") and first < last)
        ):
            continue
        # A time after the year is the date's, and no second date
        taken[start:end] = b"\1" * (end - start)
        month, day = int(match["day"][:2]), int(match["day"][2:])
        if skip_near_jan_first and (
            near_jan_first(month, day) if year_first else month == day == 1
        ):
            continue
        spans.append((start, end))
    return spans


def _date_time_group_spans(
    text: str, skip_near_jan_first: bool
) -> list[tuple[int, int]]:
    """The date-time groups of a text (``_DATE_TIME_GROUP``).

    One of January 1st passes only at midnight, as it holds the time as well.
    """
    return [
        match.span()
        for match in _DATE_TIME_GROUP.finditer(text)
        if not (
            skip_near_jan_first
            and match["time"] == "0000"
            and near_jan_first(any_month_number(match["month"]) or 0, int(match["day"]))
        )
    ]


def _written_date_spans(text: str) -> list[tuple[int, int]]:
    """The dates of ``_date_spans`` but those of ``_compact_day_spans``."""
    spans = [
        match.span() for pattern in _NUMERIC_ALL for match in pattern.finditer(text)
    ]
    spans.extend(_text_month_spans(_TEXT_MONTH, text, skip_near_jan_first=False))
    spans.extend(
        _text_month_spans(_TEXT_MONTH_DAY_FIRST, text, False, _day_first_month_number)
    )
    spans.extend(_text_month_spans(_ROMAN_DATE, text, False, _roman_month_number))
    spans.extend(match.span() for match in _FLIGHT_PLAN_DATE.finditer(text))
    spans.extend(_date_time_group_spans(text, skip_near_jan_first=False))
    return spans


# Asked for several times on the way through one text
@functools.lru_cache(maxsize=64)
def _cached_date_spans(text: str) -> tuple[tuple[int, int], ...]:
    return (*_written_date_spans(text), *_compact_day_spans(text, False))


def _date_spans(text: str) -> list[tuple[int, int]]:
    """The dates of ``find_date_tokens`` in a text, January 1st included."""
    return list(_cached_date_spans(text))


def _full_date_spans(text: str, skip_near_jan_first: bool) -> list[tuple[int, int]]:
    """The spans of ``find_date_tokens`` in a text whose dashes are hyphens."""
    numeric = _NUMERIC_STRAY if skip_near_jan_first else _NUMERIC_ALL
    spans = [match.span() for pattern in numeric for match in pattern.finditer(text)]
    spans.extend(
        _text_month_spans(_TEXT_MONTH, text, skip_near_jan_first)
        + _text_month_spans(
            _TEXT_MONTH_DAY_FIRST, text, skip_near_jan_first, _day_first_month_number
        )
        + _text_month_spans(
            _TEXT_MONTH_SHORT_YEAR, text, skip_near_jan_first, any_month_number
        )
        + _text_month_spans(_ROMAN_DATE, text, skip_near_jan_first, _roman_month_number)
    )
    spans.extend(
        match.span()
        for match in _FLIGHT_PLAN_DATE.finditer(text)
        if not skip_near_jan_first
        or not near_jan_first(int(match["month"]), int(match["day"]))
    )
    spans.extend(_date_time_group_spans(text, skip_near_jan_first))
    spans.extend(_compact_day_spans(text, skip_near_jan_first))
    return spans


def find_date_tokens(text: str, *, skip_near_jan_first: bool = False) -> list[str]:
    """The date-like tokens of a text, in the order of the patterns.

    With ``skip_near_jan_first`` the dates within ``MAX_DAYS_AFTER_JAN_1``
    days after January 1st are left out: those of an obfuscated file.
    """
    plain, positions = _plain(text)
    source = text if positions is None else plain
    return [
        source[start:end] for start, end in _full_date_spans(plain, skip_near_jan_first)
    ]


# A year of four digits that stands on its own in a date
_OWN_YEAR = re.compile(rf"(?<!\d){_YEAR_RE}(?!\d)")


def flight_log_date(name: str) -> re.Match[str] | None:
    """The date of a name in a form of ``DATE_PATTERN``, None without one.

    The first whose word is a month: the "2 Sat 2026" of "Leg 2 Sat
    2026-08-16" is none, but hides the date that starts within it. Without
    one the first with a year of this or the last century, as the word may be
    a month in a language the patterns do not know ("16 kol 2026"), but not
    where the minutes of a time are its day ("14:30 for 2000 ft"). The
    parser reads the year of a flight from it and the obfuscator keeps that
    year, both through this.
    """
    unknown = None
    position = 0
    while match := DATE_PATTERN.search(name, position):
        words = match[1].split()
        if len(words) == 1 or any_month_number(words[1]) is not None:
            return match
        if (
            unknown is None
            and _OWN_YEAR.fullmatch(words[2])
            and name[max(match.start() - 1, 0)] != ":"
        ):
            unknown = match
        position = match.start() + 1
    return unknown


def dated_name(name: str) -> tuple[int, int, int] | None:
    """The first date of a name in any other form than ``DATE_PATTERN``'s.

    Its start, its end and its year, None without one: "16 August 2026",
    "16.08.2026", "Aug 16, 2026" and the others of ``find_date_tokens`` that
    write the year out. A year of two digits ("16.08.26") or one in a row of
    digits ("20260816") is as often no year at all. The parser takes the year
    of a flight from it when nothing else gives one, and the obfuscator
    moves it to January 1st, both through this. None as well for a name with
    a ``flight_log_date``, which the parser reads in its place.
    """
    if flight_log_date(name):
        return None
    plain, positions = _plain(name)
    first: tuple[int, int] | None = None
    for start, end in sorted(_date_spans(plain)):
        if first is not None and start < first[1]:
            # Two patterns read one date, a part of it or more of it
            first = (first[0], max(first[1], end))
        elif first is None and _OWN_YEAR.search(plain, start, end):
            first = (start, end)
    if first is None:
        return None
    start, end = first
    year = _OWN_YEAR.search(plain, start, end)
    assert year is not None  # noqa: S101 - searched above
    if positions is not None:
        start, end = positions[start], positions[end]
    return start, end, int(year[0])


def glider_year(name: str) -> tuple[int, int, int] | None:
    """The first year after the number of a glider in a name.

    Its start, its end and the year, None without one: "OE-1608 2026" is that
    glider in 2026 or August 16th 2026, so the flight is of 2026 either way.
    ``dated_name`` leaves it out, as what it finds moves to January 1st, the
    number of the glider with it. The parser takes the year from here when
    ``dated_name`` finds none, and the obfuscator keeps it for that.
    """
    plain, positions = _plain(name)
    match = _GLIDER_OR_DATE.search(plain)
    if match is None:
        return None
    start, end = match.span("year")
    if positions is not None:
        start, end = positions[start], positions[end]
    return start, end, int(match["year"])


def _numbers(text: str) -> list[int]:
    return [int(number) for number in re.findall(r"\d+", text)]


def _partial_near_jan_first(kind: str, text: str) -> bool:
    """Whether a part of a date (``_partial_date_spans``) is of January 1st.

    As with the numeric shapes of a full date, those without a month name
    only pass as January 1st itself: "02/01" is February 1st in the US.
    """
    numbers = _numbers(text)
    if kind == "dotted":
        return near_jan_first(numbers[1], numbers[0])
    if kind in ("slashed", "spaced"):
        return numbers[:2] == [1, 1]
    if kind == "type":
        return re.match(r"-01[-/]?01(?!\d)", text) is not None
    if kind == "east":
        east = _EAST_DATE.fullmatch(text)
        assert east is not None  # noqa: S101 - the spans are its matches
        if east["day"]:
            return near_jan_first(int(east["month"]), int(east["day"]))
        return int(east["month"]) == 1
    if kind == "week":
        # Of the first week, and so is a two-digit year after it ("KW01/26"),
        # but not a range of weeks ("KW01-02")
        week, *rest = numbers
        return week == 1 and ("/" in text or all(number == 1 for number in rest))
    if kind == "season":
        # The winter and the first quarter hold January 1st, but the obfuscator
        # never writes one
        return False
    if kind == "trip":
        trip = _MONTH_TRIP.fullmatch(text)
        assert trip is not None  # noqa: S101 - the spans are its matches
        return any_month_number(trip["month"]) == 1
    if kind == "ordinal":
        return int(text[-3:]) <= 1 + MAX_DAYS_AFTER_JAN_1
    if kind == "six":
        digits = "".join(str(number) for number in numbers).zfill(6)
        return near_jan_first(int(digits[2:4]), int(digits[4:])) or near_jan_first(
            int(digits[2:4]), int(digits[:2])
        )
    # A month and a year, either way round
    return 1 in numbers


def _partial_date_spans(
    text: str, skip_near_jan_first: bool, *, days_only: bool = False
) -> list[tuple[int, int]]:
    """The parts of dates that ``strip_dates`` takes out besides the dates.

    A day and a month without the year, a calendar week without it, six
    digits that are a date, a month with its year, an ordinal date with a
    dot or without a separator and a season, quarter or half of a year with
    it, and an abbreviated weekday with the day after it, found in ``text``
    (whose dashes are hyphens) once its dates are out. With
    ``skip_near_jan_first`` those of January 1st are left out, with
    ``days_only`` those that name no day: a week, a month, a season.
    """
    return list(_cached_partial_spans(text, skip_near_jan_first, days_only))


@functools.lru_cache(maxsize=64)
def _cached_partial_spans(
    text: str, skip_near_jan_first: bool, days_only: bool
) -> tuple[tuple[int, int], ...]:
    """The spans of ``_partial_date_spans``, which one text asks for thrice."""
    rest = _blank(text, _with_time_after(text, _date_spans(text)))
    spans = (
        _text_month_spans(_TEXT_MONTH_WITHOUT_YEAR, rest, skip_near_jan_first)
        + _text_month_spans(
            _TEXT_MONTH_DAY_FIRST_WITHOUT_YEAR,
            rest,
            skip_near_jan_first,
            _day_first_month_number,
        )
        + _text_month_spans(
            _ROMAN_DAY_MONTH, rest, skip_near_jan_first, _roman_month_number
        )
    )
    if not days_only:
        spans += _text_month_spans(
            _ROMAN_MONTH_YEAR, rest, skip_near_jan_first, _roman_month_number
        )
    for kind, found in (
        ("dotted", _day_month_dotted_spans(rest)),
        ("slashed", _day_month_slashed_spans(rest)),
        ("spaced", _spaced_short_year_spans(rest)),
        ("east", _east_spans(rest)),
        ("type", _type_date_spans(rest)),
        ("week", _week_only_spans(rest)),
        ("six", _six_digit_spans(rest)),
        ("month", _month_year_spans(rest)),
        ("ordinal", _ordinal_spans(rest)),
        ("season", _season_spans(rest)),
        ("trip", _month_trip_spans(rest)),
    ):
        if days_only and kind in ("week", "month", "season", "trip"):
            continue
        spans.extend(
            (start, end)
            for start, end in found
            if not (
                skip_near_jan_first and _partial_near_jan_first(kind, rest[start:end])
            )
        )
    spans.extend(_compact_day_spans(rest, skip_near_jan_first, dotted=True))
    # Last, where none of the others stands: the "Sat 16" of "Sat 16 Aug" is
    # the date's, which goes with its weekday. Nor over one: the "Sat" and the
    # "1" of "Sat 16 Aug 2026 1" are no "Sat 1", which took the year between
    # them along.
    blanked = _blank(rest, spans)
    spans.extend(
        (start, end)
        for start, end in _weekday_day_spans(blanked)
        if blanked[start:end] == text[start:end]
    )
    return tuple(spans)


# A year, which the time of the pattern is not where the day before it has
# none ("01/01 2026"); after six digits, which have one, it is a time
_BARE_YEAR = re.compile(r"[-_,\s]*(?:19|20)\d{2}")


def _around_jan_first_days(
    text: str,
) -> tuple[list[tuple[int, int]], list[tuple[int, int]]]:
    """The weekdays around and the times after a January 1st without its year.

    Or with two digits of it: "260101_1430", "Sat 01.01.". Nothing else
    finds them, as a date of January 1st is no date to report or take out,
    and four digits alone are no time. A number with a unit is none either
    ("01.01. 1500 ft").
    """
    days = _partial_date_spans(text, False, days_only=True)
    if not days:
        return [], []
    days = sorted(set(days).difference(_partial_date_spans(text, True, days_only=True)))
    weekdays, times = [], []
    for (start, end), (_, stop) in zip(days, _with_time_after(text, days), strict=True):
        before = _weekday_start_before(text, start)
        if before < start:
            weekdays.append((before, start))
        year = _BARE_YEAR.fullmatch(text, end, stop) and not text[start:end].isdigit()
        if stop > end and not year and _NO_UNIT_AFTER.match(text, stop):
            times.append((end, stop))
            end = stop  # noqa: PLW2901 - the weekday may follow the time
        if after := _WEEKDAY_AFTER_DATE.match(text, end):
            weekdays.append(after.span())
    return weekdays, times


def find_partial_date_tokens(text: str) -> list[str]:
    """The parts of dates in a name that are no January 1st.

    "16 Aug", "16.08.", "16/08", "KW33", "260816" and "03/2026" name the day
    or the month of a flight once the year of the flight completes them,
    and so does an abbreviated weekday next to a date ("Sat" in "Sat 01 Jan
    2026"). The obfuscator's check reports them in names, descriptions and
    file names, which the site and the repository publish.
    """
    plain, positions = _plain(text)
    if positions is not None:
        text = plain
    dates = _date_spans(plain)
    partial = _partial_date_spans(plain, skip_near_jan_first=True)
    found = [text[start:end] for start, end in _with_weekday_around(plain, partial)]
    for (start, end), (before, after) in zip(
        dates, _with_weekday_around(plain, dates), strict=True
    ):
        found.extend(
            text[low:high].strip(" ,_.()[]")
            for low, high in ((before, start), (end, after))
            if high > low
        )
    # The times are find_times_after_jan_first's
    weekdays, _ = _around_jan_first_days(plain)
    found.extend(text[start:end].strip(" ,_.()[]") for start, end in weekdays)
    return found


def find_times_after_jan_first(text: str, *, skip_midnight: bool = False) -> list[str]:
    """The times right after a January 1st without its year ("260101_1430").

    The obfuscator's check reports them in names, descriptions and file
    names, next to the times of ``find_time_tokens``, which need a full
    date before them or a mark of their own. Not in all of a document: the
    id of a line style ("line-010101-1200") is no date and time.
    ``skip_midnight`` is that of ``find_time_tokens``.
    """
    plain, positions = _plain(text)
    if positions is not None:
        text = plain
    _, times = _around_jan_first_days(plain)
    found = [text[start:end].strip("-_, \t") for start, end in times]
    return [token for token in found if not (skip_midnight and _is_midnight(token))]


def find_day_tokens(text: str, *, skip_midnight: bool = False) -> list[str]:
    """Everything in a text that gives the day or the time of a flight away.

    What the checks refuse in the name of a directory, a branch or a tag and in
    the message of a commit, as in the name of a file: the one list of the
    finders, so that none of these misses one. ``skip_midnight`` is that of
    ``find_time_tokens``. What only may be a date is
    ``find_possible_date_tokens``'.
    """
    return (
        find_date_tokens(text, skip_near_jan_first=True)
        + find_partial_date_tokens(text)
        + find_weekday_tokens(text)
        + find_holiday_tokens(text)
        + find_time_tokens(text, skip_midnight=skip_midnight)
        + find_times_after_jan_first(text, skip_midnight=skip_midnight)
        + [text[start:end] for start, end in epoch_spans(text)]
    )


def stray_date_spans(text: str) -> list[tuple[int, int]]:
    """Where a name or a description gives the day of a flight away.

    Everything the obfuscator's check reports in it: the dates that are no
    January 1st (``find_date_tokens`` with ``skip_near_jan_first``), the
    parts of dates (``find_partial_date_tokens``), the times of day, those
    after a date of January 1st included, the weekdays and the abbreviated
    weekdays next to a date or a time of day, and the holidays. The dates
    of January 1st stay: the parser may read the year of a flight from
    them. The Unix times are the caller's (``epoch_spans``).
    """
    return list(_cached_stray_spans(text))


# The rewrite goes over a text until nothing changes, and the check after it
# over all of them again: an export with a description to every point of the
# track took minutes
@functools.lru_cache(maxsize=4096)
def _cached_stray_spans(text: str) -> tuple[tuple[int, int], ...]:
    plain, positions = _plain(text)
    spans = _stray_spans(plain)
    if positions is None:
        return tuple(spans)
    return tuple((positions[start], positions[end]) for start, end in spans)


def _stray_spans(plain: str) -> list[tuple[int, int]]:
    """The spans of ``stray_date_spans`` in the plain text of ``_plain``."""
    dates = _date_spans(plain)
    stray = set(_full_date_spans(plain, skip_near_jan_first=True))
    with_times = _with_time_after(plain, dates)
    spans: list[tuple[int, int]] = []
    for (start, end), (before, after) in zip(
        dates, _with_weekday_around(plain, with_times), strict=True
    ):
        if (start, end) in stray:
            spans.append((before, after))
        else:
            # The date of January 1st stays, what stands around it goes
            spans.extend(
                span for span in ((before, start), (end, after)) if span[1] > span[0]
            )
    partial = _partial_date_spans(plain, skip_near_jan_first=True)
    spans.extend(_with_weekday_around(plain, _with_time_after(plain, partial)))
    for around in _around_jan_first_days(plain):
        spans.extend(around)
    rest = _blank(
        plain,
        with_times + _partial_date_spans(plain, skip_near_jan_first=False),
    )
    # An abbreviated weekday goes with a time next to it as well: in "Sat
    # 14:30 16 Aug 2026" it is next to the date once the time is out
    spans.extend(_with_weekday_around(plain, _time_spans(rest)))
    spans.extend(
        match.span()
        for pattern in (_WEEKDAY, _HOLIDAY)
        for match in pattern.finditer(rest)
    )
    return spans


def find_holiday_tokens(text: str) -> list[str]:
    """The holidays named in a text ("Christmas Eve", "Ostermontag").

    The obfuscator's check reports them anywhere, as it does the weekdays:
    with the year of the flight they name its day.
    """
    return [match.group(0) for match in _HOLIDAY.finditer(_plain(text)[0])]


def find_weekday_tokens(text: str) -> list[str]:
    """The weekdays named in full in a text ("Sunday", "Sonntagsflug").

    The obfuscator's check reports them anywhere: the timestamps of a file
    move to January 1st, its weekdays would not.
    """
    return [match.group(0) for match in _WEEKDAY.finditer(_plain(text)[0])]


# A day, a word and a year, which is a date in a language whose month names
# the patterns above do not know ("16 setyembre 2026", "16 kolovoza 2026",
# "16-kolovoza-2026", "16kolovoza2026"): the obfuscator's check warns of it
# for a person to look at (``find_possible_date_tokens``), without
# refusing the file, and the rewrite leaves it. The words that
# stand between a number and a year as often are none ("3 from 2019", "2
# Platzrunden 2026"), and neither is a month name of the patterns, which
# report a date of their own, or a Roman numeral, or three or four capitals
# (an airport code, "Fly-in 3 EDNY 2025"), or a number with a unit after it
# ("Rwy 25 elevation 1950 ft"), or capitals before January 1st, a registration
# in a name of the obfuscator's own ("1_DEHYL_2026-01-01").
# An airport code: IATA has three letters, ICAO four
_CODE_LETTERS = 4
_POSSIBLE_DATE = re.compile(
    r"(?<![^\W_])(?:0?[1-9]|[12]\d|3[01])[\s_.-]*(?P<word>[^\W\d_]{3,})"
    rf"[\s_.,-]*(?:19|20)\d{{2}}(?![^\W_]){_UNIT_AFTER}"
)
# The other date for a person to look at: a day, a month and a year after one of
# the marks of _GLIDER_MARKS, which are a glider and a year as often. Either way
# the year is that of the flight (see glider_year).
_GLIDER_OR_DATE = re.compile(
    rf"(?<![^\W_])(?:{_GLIDER_MARKS})-(?P<date>{_COMPACT_DAY}"
    rf"[-_ ./](?P<year>{_YEAR_RE}))(?!\d|[.,]\d){_UNIT_AFTER}"
)


_JAN_FIRST_AFTER = re.compile(r"[-_.]01[-_.]01(?!\d)")
# A day alone, or a year alone, next to a month name of POSSIBLE_MONTHS is
# enough to warn of ("16. kolovoza", "Ağustos 2026", "2026 m. rugpjūčio 16"):
# the site publishes the year of every flight, which completes the first.
# Any other word there is a count or a place far more often ("Day 2
# Stuttgart"). What stands before the name, read in a window that holds the
# longest of it, and what stands after.
_LETTERS = re.compile(r"[^\W\d_]+")
_MONTH_JOINT = r"[\s_./-]{0,3}"
_YEAR_OF_A_MONTH = r"(?:19|20)\d{2}"
_BEFORE_POSSIBLE_MONTH = re.compile(
    rf"(?<![^\W_])(?<!\d[.,])(?:(?P<year>{_YEAR_OF_A_MONTH})(?:\s?m\.)?{_MONTH_JOINT})?"
    rf"(?:(?P<day>{_DAY}){_MONTH_JOINT})?\Z"
)
_BEFORE_POSSIBLE_MONTH_WINDOW = 16
_AFTER_POSSIBLE_MONTH = re.compile(
    rf"(?:{_MONTH_JOINT}(?P<day>{_DAY})(?![^\W_]){_UNIT_AFTER})?"
    rf"(?:,?{_MONTH_JOINT}(?P<year>{_YEAR_OF_A_MONTH})(?![^\W_]){_UNIT_AFTER})?"
)


def _possible_month_spans(plain: str) -> list[tuple[int, int, int]]:
    """The month names of POSSIBLE_MONTHS next to a day or a year, with it.

    Where each starts, where the name in it starts and where each ends.
    """
    spans = []
    for match in _LETTERS.finditer(plain):
        # A capital İ is an i with a dot of its own in lower case
        word = match.group(0).lower().replace("\u0307", "")
        with_a_year = word in POSSIBLE_MONTHS_WITH_A_YEAR
        if not with_a_year and word not in POSSIBLE_MONTHS:
            continue
        # Without its accents one may be a month the patterns know, which
        # report a date of their own
        if any_month_number(word) is not None:
            continue
        start, end = match.span()
        before = _BEFORE_POSSIBLE_MONTH.search(
            plain, max(0, start - _BEFORE_POSSIBLE_MONTH_WINDOW), start
        )
        after = _AFTER_POSSIBLE_MONTH.match(plain, end)
        around = [found for found in (before, after) if found is not None]
        if any(found["year"] for found in around) or (
            not with_a_year and any(found["day"] for found in around)
        ):
            spans.append(
                (
                    before.start() if before else start,
                    start,
                    after.end() if after else end,
                )
            )
    return spans


# A month the patterns know, or a season, with up to three words between it and
# a year ("August tour 2026", "Juli Rundflug 2026", "2026 trip in September",
# "Summer in Italy 2026"), and a month with a word for a flight after it
# ("August tour"): as often a name or a place ("April Smith 2026", "Winter
# Haven 2026"), so a person has to tell. One of three letters, a word as often
# ("may", the "ago" of Spanish), needs its capital.
_MONTHS_APART = frozenset(_MONTH_NUMBERS) | frozenset(_DAY_FIRST_MONTH_NUMBERS)
_SEASONS_APART = frozenset(SEASONS)
_SHORT_MONTH = 3
_TRIP_AFTER = re.compile(rf"[\s_-]+{_TRIP_RE}(?![^\W\d_])")
_YEAR_BEFORE_WORDS = re.compile(
    rf"(?<![^\W_]){_YEAR_RE}(?:[\s_,/-]++[^\W\d_]++){{1,3}}[\s_,/-]+\Z"
)
_YEAR_BEFORE_WORDS_WINDOW = 60


def _month_apart_spans(plain: str) -> list[tuple[int, int]]:
    """The months and seasons with words between them and a year (see above)."""
    spans = []
    for match in _LETTERS.finditer(plain):
        word = match[0].lower()
        a_month = word in _MONTHS_APART
        if not a_month and word not in _SEASONS_APART:
            continue
        if len(word) <= _SHORT_MONTH and match[0] == word:
            continue
        start, end = match.span()
        if (after := _YEAR_AFTER_WORDS.match(plain, end)) or (
            a_month and (after := _TRIP_AFTER.match(plain, end))
        ):
            spans.append((start, after.end(), start, end))
        elif before := _YEAR_BEFORE_WORDS.search(
            plain, max(0, start - _YEAR_BEFORE_WORDS_WINDOW), start
        ):
            spans.append((before.start(), end, start, end))
    if not spans:
        return []
    # Not a month of a date that the check and the rewrite know as one
    known = _blank(
        plain,
        _date_spans(plain) + _partial_date_spans(plain, skip_near_jan_first=False),
    )
    return [
        (start, end)
        for start, end, low, high in spans
        if known[low:high] == plain[low:high]
    ]


def find_possible_date_tokens(text: str) -> list[str]:
    """What may be a date, for a person to look at.

    In a language the patterns do not know a day, a word and a year ("16
    setyembre 2026", see _POSSIBLE_DATE), and a month name of POSSIBLE_MONTHS
    next to a day or a year ("16. kolovoza", "Ağustos 2026"); in one they know
    a month or a season apart from its year ("August tour 2026", see
    _MONTHS_APART). And the day and the year after the nationality mark of a
    glider ("OE-1608-2026", see _GLIDER_OR_DATE).
    """
    plain = _plain(text)[0]
    spans = [
        match.span()
        for match in _POSSIBLE_DATE.finditer(plain)
        if match["word"].lower() not in NO_MONTH_WORDS
        and not (
            match["word"].isupper()
            and (
                len(match["word"]) <= _CODE_LETTERS
                or _JAN_FIRST_AFTER.match(plain, match.end())
            )
        )
        and any_month_number(match["word"]) is None
        and match["word"] not in _ROMAN_MONTH_NUMBERS
    ]
    found = list(spans)
    starts = [start for start, _ in spans]
    for start, month, end in _possible_month_spans(plain):
        # Not the date found already that the month is in
        index = bisect_right(starts, month) - 1
        if index < 0 or spans[index][1] <= month:
            found.append((start, end))
    found.extend(_month_apart_spans(plain))
    # Not January 1st, which the obfuscator writes
    found.extend(
        match.span("date")
        for match in _GLIDER_OR_DATE.finditer(plain)
        if match["day"] != "0101"
    )
    return [plain[start:end] for start, end in sorted(found)]


# The words that name a part of a date in a field of its own (Day=16), in a link
# (?y=2026&m=08&d=16) or in a table, and what names more than one part of it
_PART_NAMES = {
    "day": "day",
    "tag": "day",
    "month": "month",
    "monat": "month",
    "year": "year",
    "jahr": "year",
    "hour": "hour",
    "stunde": "hour",
    "minute": "minute",
}
_PART_LETTERS = {"d": "day", "m": "month", "y": "year"}
_FIELD_NAMES = _PART_NAMES | {
    "date": "date",
    "datum": "date",
    **dict.fromkeys(("time", "uhrzeit", "departure", "arrival", "abflug"), "time"),
    **dict.fromkeys(("ankunft", "takeoff", "take", "landing", "landung"), "time"),
}
# What stands with those in the name of a field ("ScheduledDepartureTime"). Any
# other word makes it something else ("LandingAltitude", "MonthlyHours").
_FIELD_FILLERS = frozenset(
    ("actual", "block", "flight", "flug", "local", "of", "scheduled", "utc", "z")
) | {"end", "off", "on", "start", "stop"}
_FIELD_WORD = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[^\W_a-zA-Z]+")
_PART_VALUES = {
    "day": re.compile(r"0?[1-9]|[12]\d|3[01]"),
    "month": re.compile(r"0?[1-9]|1[0-2]"),
    "year": re.compile(_YEAR_RE),
    "hour": re.compile(r"[01]?\d|2[0-3]"),
    "minute": re.compile(r"[0-5]?\d"),
    "time": re.compile(r"(?:[01]?\d|2[0-3])\.?[0-5]\d(?:\.?[0-5]\d)?"),
    "date": re.compile(rf"\d{{1,2}}\.\d{{1,2}}|(?!{_YEAR_RE}\Z)\d{{3,8}}"),
}
# Midnight and January 1st, as the obfuscator writes them
_NO_PART = {
    "day": re.compile(r"0?1"),
    "month": re.compile(r"0?1"),
    "date": re.compile(r"(?:\d\d){0,2}(?:0101|0?1\.0?1)(?:\d\d){0,2}"),
    **dict.fromkeys(("hour", "minute", "time"), re.compile(r"[0.]+")),
}
_NAMED_PART = re.compile(
    rf"(?<![^\W_])(?:(?P<name>(?i:{'|'.join(_PART_NAMES)}))[\s=:]{{1,3}}"
    r"|(?P<letter>(?i:[dmy]))=)(?P<value>\d{1,4}+|[^\W\d_]{3,}+)(?![^\W_])"
)
_PART_JOINT = re.compile(r"[\s&;,|]{0,4}")


def _is_part(kind: str, value: str) -> bool:
    """Whether a value may be the part of a date that its name says."""
    if kind == "month" and any_month_number(value) is not None:
        return True
    return _PART_VALUES[kind].fullmatch(value) is not None


def _tells_nothing(kind: str, value: str) -> bool:
    """Whether a part of a date is the year, midnight or of January 1st."""
    if kind == "year" or (kind == "month" and any_month_number(value) == 1):
        return True
    return _NO_PART[kind].fullmatch(value) is not None


def field_may_be_date(name: str, value: str) -> bool:
    """Whether a field holds a part of a date that only its name tells.

    A number alone is a number to the other patterns, and a month alone may be
    a name: "Day" 16, "Month" August, "DepartureTime" 1430, "Date" 160826.
    """
    words = [word.lower() for word in _FIELD_WORD.findall(name)]
    kinds = {_FIELD_NAMES[word] for word in words if word in _FIELD_NAMES}
    if any(word not in _FIELD_NAMES and word not in _FIELD_FILLERS for word in words):
        return False
    if words == ["utc"]:
        # The zone alone names the time ("utc" 143000); "z" is a height
        kinds = {"time"}
    value = value.strip()
    return any(
        _is_part(kind, value) and not _tells_nothing(kind, value) for kind in kinds
    )


def find_named_date_parts(text: str) -> list[str]:
    """The parts of a date that stand together under names of their own.

    Those of a link ("?y=2026&m=08&d=16") or of a table ("Day 16 Month 8 Year
    2026"), for a person to look at: one alone is as often a count ("Day 2").
    """
    found = []
    run: list[tuple[str, str]] = []
    start = end = 0
    for match in _NAMED_PART.finditer(text):
        kind = (
            _PART_NAMES[match["name"].lower()]
            if match["name"]
            else _PART_LETTERS[match["letter"].lower()]
        )
        if not _is_part(kind, match["value"]):
            continue
        if not run or not _PART_JOINT.fullmatch(text, end, match.start()):
            found.append((run, start, end))
            run, start = [], match.start()
        run.append((kind, match["value"]))
        end = match.end()
    found.append((run, start, end))
    return [
        text[start:end]
        for run, start, end in found
        if len({kind for kind, _ in run}) > 1
        and not all(_tells_nothing(*part) for part in run)
    ]


# The short name a glider's flight recorder gives an IGC file, which a file
# converted from one may keep: the last digit of the year, the month (1 to 9,
# A to C), the day (1 to 9, A to V), the letter of the manufacturer, three
# characters of the recorder's serial number and the number of the flight
# on that day ("68GV0FS1" is the first flight of August 16th 2026).
_RECORDER_NAME = re.compile(
    r"(?<![^\W_])\d[1-9A-C][1-9A-V][A-Z][A-Z\d]{3}[1-9A-Z](?![^\W_])",
    re.IGNORECASE | re.ASCII,
)


def find_recorder_names(text: str) -> list[str]:
    """What may be the name of an IGC file, whose first characters are a date.

    Eight characters of this shape are as well a name of someone's own, so
    the obfuscator's check only warns of them, as of the dates of
    ``find_possible_date_tokens``.
    """
    return _RECORDER_NAME.findall(text)


def find_time_tokens(text: str, *, skip_midnight: bool = False) -> list[str]:
    """The times of day of a text, those ``strip_dates`` takes out.

    The obfuscator's check reports them in file names, which it keeps free
    of the time of a flight as it does of the date (the time of a
    Charterware name becomes a sequence number), and in the content of a
    file without its timestamps, which start every flight at midnight.
    With ``skip_midnight`` midnight is left out ("00:00:00 UTC",
    "12:00AM"): the time every obfuscated flight starts at, which a commit
    message that speaks of the obfuscation names.
    """
    plain, positions = _plain(text)
    if positions is not None:
        text = plain
    dates = _date_spans(plain)
    with_times = _with_time_after(plain, dates)
    found = []
    for (_, end), (_, stop) in zip(dates, with_times, strict=True):
        if stop > end:
            time = plain[end:stop]
            found.append(text[stop - len(time.lstrip("-_, \t")) : stop])
    rest = _blank(plain, with_times)
    found.extend(text[start:end].strip() for start, end in _time_spans(rest))
    if skip_midnight:
        return [token for token in found if not _is_midnight(token)]
    return found


# The id of a style after the word of a flight: with what an app puts next to
# the name of a style ("sn_landing_1200", "takeoff-1200-highlight") and
# nothing else, as "landing_1200_utc", "landing_1200-30" and "Sat_landing_1200"
# tell a time or a day
_STYLE_WORD = (
    r"(?i:m?s[nh]|style(?:map)?|schema|line|poly(?:gon)?|icon|label|track|path"
    r"|normal|highlight(?:ed)?|hover|nodesc|colou?r)"
)
_FLIGHT_WORD_STYLE = re.compile(
    rf"(?:{_STYLE_WORD}[-_.]+)*{_FLOWN_TIME_WORD}[-_.]*\d{{4}}(?:[-_.]+{_STYLE_WORD})*"
)


def is_style_of_a_flight_word(identifier: str) -> bool:
    """Whether an id is the word of a flight and a number, and no time of day.

    ``find_time_tokens`` reads "Landing 1200" as a time, but in the id of a
    style ("landing_1200") the number is as often a width or a place in a list.
    Not after a word that takes nothing but a time ("ETD_1200").
    """
    return _FLIGHT_WORD_STYLE.fullmatch(identifier) is not None


# The half of the day after a time, of which "12" is midnight in the first
_BEFORE_NOON = re.compile(r"(?i:a\.?m)")


def _is_midnight(token: str) -> bool:
    """Whether a time of ``find_time_tokens`` is midnight ("T00:00Z", "12am").

    Every digit of it is a zero, but for the 12 of a time before noon, an
    offset from UTC as well: "00:00 +02:00" is no midnight UTC.
    """
    digits = "".join(re.findall(r"\d", token))
    if digits.startswith("12") and _BEFORE_NOON.search(token):
        digits = "0" + digits[2:]
    return bool(digits) and set(digits) == {"0"}


def strip_dates(text: str | None) -> str | None:
    """A name without its dates and times of day, None when nothing is left.

    Every date shape of ``find_date_tokens`` is taken out, and so are a day
    and month without a year ("16 Aug", "16/08", "16-08", "26.08",
    "16.VII."), six digits that are a date ("260816"), a time of day
    ("14:30", "1430Z", "1430L", "1430h", "14h30", "14.30 Uhr", "1430 GMT",
    "0930 hours") with its zone, fraction and offset, a weekday ("Sunday",
    "Sonntag", and "Sat" or "Sa." next to a date or a time), a holiday
    ("Christmas Eve", "Ostermontag") and a Unix time of a flight
    (``epoch_spans``). The separators the date stood between go with it
    ("EDDS to EDDP - 16 Aug 2026" is "EDDS to EDDP"). A name without a
    single letter left says nothing and is None. A dash other than the
    hyphen comes out as one where the name changes. What is left holds
    nothing of this either: the result is stripped again until it stays
    the same ("Sat Sat 16 Aug" loses both), and a name that still changes
    after ``MOST_PASSES`` of them is None. A date that only shows once the
    character references, the percent codes and the tags of the name are
    read ("16&nbsp;Aug", "2026%2D08%2D16", "16<b>.</b>08.") goes too, and
    the name is then as it reads (``_as_read``). One encoded more than
    ``MOST_PASSES`` times over is None.

    Runway designators (RWY 08/26, 07L/25R), frequencies (118.500),
    altitudes and squawks (7000, FL100) are no dates and stay, and so are
    aircraft types and registrations (C172, DA20, N1430Z).
    """
    stripped = text
    for _ in range(MOST_PASSES):
        if stripped is None:
            return None
        again = _stripped_once(stripped)
        if again == stripped:
            return stripped
        stripped = again
    # Built to give a date up whenever one is taken out: none of it is safe
    if stripped is not None and _stripped_once(stripped) == stripped:
        return stripped
    return None


def _stripped_once(text: str | None) -> str | None:
    """One pass of ``strip_dates``."""
    if not text:
        return None
    if _ENCODED.search(text):
        read = _as_read(text)
        if read is None:
            return None
        if read != text:
            without, dated = _without_dates(read)
            if dated:
                return without
    return _without_dates(text)[0]


def _without_dates(text: str) -> tuple[str | None, bool]:
    """``text`` without its dates, None without a letter left, and whether
    it had any."""
    plain, _ = _plain(text)
    dates = _with_weekday_around(
        plain, _with_time_after(plain, _date_spans(plain))
    ) + epoch_spans(plain)
    rest = _blank(plain, dates)
    parts = _with_time_after(rest, _partial_date_spans(rest, skip_near_jan_first=False))
    # And the number of the flight on that day: the second one from a field is
    # from the same field
    parts = [
        (start, counter.end())
        if _SIX_DIGITS.fullmatch(rest, start, end)
        and (counter := _DAY_COUNTER_PATTERN.match(rest, end))
        else (start, end)
        for start, end in parts
    ]
    found = _with_weekday_around(rest, parts + _time_spans(rest)) + [
        match.span()
        for pattern in (_WEEKDAY, _HOLIDAY)
        for match in pattern.finditer(rest)
    ]
    # The common case, and the one that keeps a name exactly as it was
    if not dates and not found:
        return text if any(c.isalpha() for c in text) else None, False
    stripped = _blank(rest, found)
    stripped = _tidy(stripped)
    return stripped if any(c.isalpha() for c in stripped) else None, True


# What may be a character reference, a percent code or a tag
_ENCODED = re.compile(r"[&%<]")
_TAG = re.compile(r"<!--(?:(?!<!--).)*?-->|</?[A-Za-z][^<>]*>", re.DOTALL)


# What a code can stand for that no name shows: control characters, and what
# bytes that are no UTF-8 are read as
_UNSHOWN = re.compile(r"[\x00-\x1f\x7f-\x9f\ufffd]")


def _as_read(text: str) -> str | None:
    """A name as a balloon or a browser shows it, whatever it is encoded in.

    None for one encoded more than ``MOST_PASSES`` times over.
    """
    for _ in range(MOST_PASSES):
        read = _UNSHOWN.sub(" ", _TAG.sub("", unquote(html.unescape(text))))
        if read == text:
            return text
        text = read
    return None


def _tidy(text: str) -> str:
    """What is left around removed dates, without the separators they left."""
    # The spaces first: the separators around a long run of them took
    # quadratic time to find
    text = _SPACES.sub(" ", _EMPTY_BRACKETS.sub(" ", text))
    text = _DOUBLE_SEPARATORS.sub(lambda m: f" {m.group(1)} ", text)
    text = _SPACES.sub(" ", text)
    return _EDGE_SEPARATORS.sub("", text)


# What stands between the words around a removed date, which goes with it
_JOINT = re.compile(r"[ \t\r\n,;:/|_-]*")


def merged_spans(text: str, spans: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """Spans sorted and joined where only separators stand between them."""
    merged: list[tuple[int, int]] = []
    for start, end in sorted(span for span in spans if span[1] > span[0]):
        if merged and _JOINT.fullmatch(text, merged[-1][1], start):
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def _joint(before: str, after: str) -> str:
    """What joins the text around a removed date: one of the separators.

    A line break where one stood ("16 Aug\nback"), else a separator other
    than a space where one stood (" - ", ", "), else a space where one
    stood, else nothing.
    """
    for joint in (before, after):
        if "\n" in joint:
            return joint[joint.index("\n") :].rstrip(" \t") or "\n"
    for joint in (before, after):
        if joint.strip():
            return joint
    return " " if before or after else ""


def without_spans(text: str, spans: list[tuple[int, int]]) -> str:
    """``text`` without ``spans``, with the separators around each joined.

    Only what stands right next to a removed span changes: the separators
    on its two sides become one ("EDDS - 16 Aug 2026 - EDDF" is "EDDS -
    EDDF"), and brackets left empty go. A URL, a line break or a double
    comma elsewhere stays as it was. The text itself where there is
    nothing to take out.
    """
    if not spans:
        return text
    kept = ""
    position = 0
    for span_start, span_end in merged_spans(text, spans):
        if span_end <= position:
            continue
        head = text[position : max(span_start, position)]
        tail = _JOINT.match(text, span_end)
        assert tail is not None  # noqa: S101 - the pattern matches empty
        resume = tail.end()
        core = head.rstrip(" \t\r\n,;:/|_-")
        joint_after = text[span_end:resume]
        # Brackets around nothing but the date go with it: "Trip (16 Aug)"
        if core.endswith(("(", "[")) and text[resume : resume + 1] in (")", "]"):
            head = core[:-1]
            core = head.rstrip(" \t\r\n,;:/|_-")
            after = _JOINT.match(text, resume + 1)
            assert after is not None  # noqa: S101 - the pattern matches empty
            joint_after = text[resume + 1 : after.end()]
            resume = after.end()
        joint_before = head[len(core) :]
        at_an_end = not (kept or core) or resume >= len(text)
        kept += core + ("" if at_an_end else _joint(joint_before, joint_after))
        position = resume
    return kept + text[position:]


def _blank(text: str, spans: list[tuple[int, int]]) -> str:
    """``text`` with every span replaced by a space."""
    if not spans:
        return text
    parts: list[str] = []
    position = 0
    for start, end in sorted(spans):
        if end <= position:
            continue
        begin = max(start, position)
        parts += (text[position:begin], " " * (end - begin))
        position = end
    parts.append(text[position:])
    return "".join(parts)
