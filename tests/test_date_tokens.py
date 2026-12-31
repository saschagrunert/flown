"""Tests for date_tokens module."""

import sys
import unicodedata
from datetime import date

import pytest
from hypothesis import given
from hypothesis import strategies as st

from flown.date_tokens import (
    _INVISIBLE,
    MOST_PASSES,
    any_month_number,
    field_may_be_date,
    find_date_tokens,
    find_day_tokens,
    find_holiday_tokens,
    find_named_date_parts,
    find_partial_date_tokens,
    find_possible_date_tokens,
    find_recorder_names,
    find_time_tokens,
    find_times_after_jan_first,
    find_weekday_tokens,
    month_number,
    stray_date_spans,
    strip_dates,
    without_spans,
)
from tests.conftest import LINEAR_GROWTH, growth


class TestFindDateTokens:
    @pytest.mark.parametrize(
        "text",
        [
            "2024-03-14",
            "2024_03_14",
            "2024.03.14",
            "14.03.2024",
            "3/14/2024",
            "2026/8/16",
            "2026/08/6",
            "2026-8-16",
            "2026_8_6",
            "20240314",
            "2024-03",
            "2024-W11",
            "2024-074",
            "14 Mar 2024",
            "14 Sept 2024",
            "March 14, 2024",
            "March 2024",
            # German, the day first
            "14. März 2024",
            "14. Maerz 2024",
            "14.Mrz.2024",
            "14-Okt-2024",
            "24. Dez. 2024",
            "14 JULI 2024",
            "Mai 2024",
            "Dezember 2024",
            # With slashes, and the year first
            "16/Aug/2024",
            "Aug/16/2024",
            "2024/Aug/16",
            "2024-Aug-16",
            # A day and month name with a two-digit year
            "16 Aug 24",
            "16-AUG-24",
            "16AUG24",
            "16/Aug/24",
            "16MAI24",
            # The date of flight of an ICAO flight plan
            "DOF/240816",
            # Underscores and spaces between the numbers
            "16_08_2024",
            "16 08 2024",
            "16 - 08 - 2024",
            "8 16 2024",
            # A calendar week with its year, and the ISO week without the
            # hyphen
            "KW33 2024",
            "KW 33/2024",
            "Week 33 2024",
            "week 33/2024",
            "W33 2024",
            "2024W33",
            "2024W336",
            # "of" between the day and the month
            "16th of August 2024",
        ],
    )
    def test_every_shape_is_found(self, text):
        assert find_date_tokens(f"x {text} y") == [text]

    @pytest.mark.parametrize(
        "text",
        ["20260816143015", "flight_202608161430", "Log_20260816-1430"],
    )
    def test_a_compact_date_with_its_time_is_found(self, text):
        """The time of day right after it no longer hides the date."""
        assert find_date_tokens(text) == ["20260816"]

    @pytest.mark.parametrize(
        "text",
        [
            "2024-01-02",
            "2024_01_02",
            "01.01.2024",
            "20240101",
            "2024-01",
            "1 Jan 2024",
            "2024/1/1",
            "2024-1-3",
            "2024_01_2",
            "1. Januar 2024",
            "3. Jänner 2024",
            "Januar 2024",
            "2024/Jan/2",
            "1 JAN 24",
            "01JAN24",
            "DOF/240103",
            "01_01_2024",
            "01 01 2024",
            "KW1 2024",
            "2024W01",
            "202401010000",
        ],
    )
    def test_the_days_after_jan_first_pass_only_when_asked(self, text):
        assert find_date_tokens(text) != []
        assert find_date_tokens(text, skip_near_jan_first=True) == []

    def test_no_month_no_date(self):
        assert find_date_tokens("Runway 25 2024") == []

    @pytest.mark.parametrize(
        "text",
        [
            # Versions are written with dots, and 2024.3.1 is one as often
            "ForeFlight 2024.3.1",
            # No month 13, no century before 1900
            "2026/13/1",
            "1234-5-6",
            # Without a year the check has nothing to go by
            "16/08",
            "Runway 08/26",
            "1430Z",
            # German month names only count next to a day or a year
            "Mai 16",
            "Maier 2026",
            "Juli 7000",
            "16. Mai",
            # A letter before a German month name makes it another word,
            # an umlaut as well; an underscore does not (see below)
            "Ämai 2026",
            "Rosenmai 2026",
            # A time is no two-digit year, nor is anything after other
            # separators than those between the day and the month
            "16 Aug 14:30",
            "16-Aug 26",
            "DOF/261316",
            # Numbers in a row: not both of one digit, a real day and month,
            # and a year of this or the last century
            "1 8 2024",
            "Heading 270 15 2024",
            "16 13 2024",
            "16 08 1024",
            "KW 54 2024",
            # Twelve digits that are no date and time, a week of a
            # registration, and a calendar week without its year
            "EDDS 123456789012",
            "EDDS 202613161430",
            "N2026W33",
            "2024W54",
            "W33",
            "Week 33",
        ],
    )
    def test_not_a_date_with_a_year(self, text):
        assert find_date_tokens(text) == []

    def test_a_german_month_after_an_underscore(self):
        # File names separate their words with underscores
        assert find_date_tokens("Flug_Mai_2026") == ["Mai_2026"]

    def test_a_time_is_no_year(self):
        # The four digits of a time of day are no year: the day, the month
        # and the two-digit year are the date, and nothing else
        assert find_date_tokens("Local flight 16-AUG-26 1430L") == ["16-AUG-26"]

    def test_a_date_near_jan_first_only_when_it_is_one(self):
        assert find_date_tokens("2024-1-4", skip_near_jan_first=True) == ["2024-1-4"]
        assert find_date_tokens("2024/2/1", skip_near_jan_first=True) == ["2024/2/1"]

    @pytest.mark.parametrize(
        "text",
        [
            "Monday",
            "Tuesday",
            "Wednesday",
            "Thursday",
            "Friday",
            "Saturday",
            "SUNDAY",
            "sunday",
            "Sundays",
            "Montag",
            "Dienstag",
            "Mittwoch",
            "Donnerstag",
            "Freitag",
            "Samstag",
            "Sonnabend",
            "Sonntag",
            "sonntags",
            "Sonntagsflug",
            "Samstagnachmittag",
        ],
    )
    def test_a_weekday_in_full(self, text):
        # Reported apart from the dates: the obfuscator rewrites none
        assert find_weekday_tokens(f"x_{text} y") == [text]
        assert find_date_tokens(f"x_{text} y") == []

    @pytest.mark.parametrize(
        "text",
        [
            # Abbreviations alone are words, codes and types of their own
            "Sun n Fun",
            "SAT",
            "Do 27",
            "EDMO",
            "Mo",
            "Wed",
            # Words that begin like a weekday
            "Montage",
            "Sundance",
            "Freitagen",
            # Places named after a weekday
            "KFHR Friday Harbor",
            "Thursday Island",
            "Sunday Creek",
            # A time of day is none either (see find_time_tokens)
            "1513h",
            "14:30",
        ],
    )
    def test_no_weekday(self, text):
        assert find_weekday_tokens(text) == []
        assert find_date_tokens(text) == []


class TestFindTimeTokens:
    @pytest.mark.parametrize(
        ("text", "expected"),
        [
            ("1_DEHYL_1513h", ["1513h"]),
            ("1_DEHYL_15h13", ["15h13"]),
            ("EDDS 0930z", ["0930z"]),
            ("EDDS_0930Z", ["0930Z"]),
            ("EDDS 0930UTC", ["0930UTC"]),
            ("EDDS 1430hrs", ["1430hrs"]),
            ("EDDS 1430L", ["1430L"]),
            ("EDDS 15:13", ["15:13"]),
            ("EDDS 1513 Uhr", ["1513 Uhr"]),
            ("1_DEHYL_1513H", ["1513H"]),
            ("EDDS 1513 hrs", ["1513 hrs"]),
            ("EDDS 15.13h", ["15.13h"]),
            ("EDDS 1513 MEZ", ["1513 MEZ"]),
            ("EDDS 15:13 CEST", ["15:13 CEST"]),
            ("EDDS T15:13", ["T15:13"]),
            ("EDDS 3pm", ["3pm"]),
            ("EDDS 3 p.m.", ["3 p.m."]),
            ("EDDS_11.30am", ["11.30am"]),
            # The morning in capitals, which German "am" never is
            ("Flight at 10 AM", ["10 AM"]),
            ("Flight at 10 A.M.", ["10 A.M."]),
            ("Flight at 10AM", ["10AM"]),
            # Both ends of a range, the second after a hyphen
            ("EDAW 10 AM-12 PM EDAQ", ["10 AM", "12 PM"]),
            ("10 pm-12 pm", ["10 pm", "12 pm"]),
            ("10am-12pm", ["10am", "12pm"]),
            ("10AM-12PM", ["10AM", "12PM"]),
            ("10 am-12 pm", ["10 am", "12 pm"]),
            ("10:30am-1:15pm", ["10:30am", "1:15pm"]),
            ("9 a.m.-5 p.m.", ["9 a.m.", "5 p.m."]),
            ("EDDS-1513Z", ["1513Z"]),
            # After a date in any form, whether or not the date counts
            ("Log_2026-01-01_1430", ["1430"]),
            ("EDDS 20260816T1430", ["T1430"]),
            ("EDDS 16.08.2026, 15.13", ["15.13"]),
            # Zones of other countries, the local time and the hours, whole
            ("Home strip - Aunt farm 1430 GMT", ["1430 GMT"]),
            ("Aunt farm 1430 EST", ["1430 EST"]),
            ("Aunt farm 14:30 BST", ["14:30 BST"]),
            ("Aunt farm 09:30 EDT", ["09:30 EDT"]),
            ("Aunt farm 14:30 AEST", ["14:30 AEST"]),
            ("Aunt farm 14:30 local", ["14:30 local"]),
            ("Aunt farm 1430 local time", ["1430 local time"]),
            ("Aunt farm 0930 hours", ["0930 hours"]),
            ("Aunt farm 14:30 UTC+2", ["14:30 UTC+2"]),
            ("Takeoff 3:15 pm EST", ["3:15 pm EST"]),
            # A fraction of a second and a UTC offset along with the time
            ("Aunt farm 14:30 +02:00", ["14:30 +02:00"]),
            ("Aunt farm 14:30:00+0200", ["14:30:00+0200"]),
            ("Aunt farm 14:30:00.123Z", ["14:30:00.123Z"]),
            ("Aunt farm 14:30:00,5Z", ["14:30:00,5Z"]),
            ("EDDS T1430+0200", ["T1430+0200"]),
            ("EDDS 1430+0200", ["1430+0200"]),
            # After a compact date without a separator, and after a date as
            # hours and minutes with hyphens
            ("20260816143015", ["143015"]),
            ("flight_202608161430", ["1430"]),
            ("log-2026-08-16-14-30", ["14-30"]),
            ("log_2026_08_16_14_30_15", ["14_30_15"]),
            # A range, whole
            ("Block 0930Z-1045Z", ["0930Z-1045Z"]),
            ("Block 0930Z-1045", ["0930Z-1045"]),
            ("EDDS 1430L-1545L", ["1430L-1545L"]),
            ("EDDS 1430 LT-1545 LT", ["1430 LT-1545 LT"]),
            ("EDDS 1430 UTC-1545 UTC", ["1430 UTC-1545 UTC"]),
            ("EDDS 1430Z - 1545Z", ["1430Z", "1545Z"]),
            ("1_DEHYL_DA40-1430Z-1545Z", ["1430Z-1545Z"]),
            # Zulu, and the other common zones
            ("EDDS 1430 Zulu", ["1430 Zulu"]),
            ("EDDS 1430 ZULU", ["1430 ZULU"]),
            ("EDDS 1430 UT", ["1430 UT"]),
            ("EDDS 1430 WET", ["1430 WET"]),
            ("EDDS 1430 WEST", ["1430 WEST"]),
            ("EDDS 1430 LOC", ["1430 LOC"]),
            ("EDDS 1430 lcl", ["1430 lcl"]),
            ("EDDS 14:30 IDT", ["14:30 IDT"]),
            ("EDDS 14:30 SAST", ["14:30 SAST"]),
            ("EDDS 14:30 JST", ["14:30 JST"]),
            ("EDDS 14:30 HKT", ["14:30 HKT"]),
            ("EDDS 14:30 SGT", ["14:30 SGT"]),
            # A dot or an "h" with a zone, the local time or the hours
            ("EDDS 14.30Z", ["14.30Z"]),
            ("EDDS 14.30 UTC", ["14.30 UTC"]),
            ("EDDS 9.30 CET", ["9.30 CET"]),
            ("EDDS 14.30L", ["14.30L"]),
            ("EDDS 14.30 hrs", ["14.30 hrs"]),
            ("EDDS 14h30Z", ["14h30Z"]),
            ("EDDS 9h30 UTC", ["9h30 UTC"]),
        ],
    )
    def test_times(self, text, expected):
        assert find_time_tokens(text) == expected

    @pytest.mark.parametrize(
        "text",
        [
            "1_DEHYL_DA40",
            "1_DEAGJ_C172",
            # Registrations: a letter, or a nationality prefix and its hyphen
            "N1430Z",
            "N1513H",
            "N0930Z",
            "1_N1513H_C172",
            "RA-1513H",
            "HB-1430L",
            "Mi-8AM",
            # Hours and minutes that are no time of day
            "TT 2500h",
            "EDDS 1h30 flight",
            "EDDS 1.5h",
            "Flug 3 am Rhein",
            "EDDS 1 AMSTERDAM",
            # After a hyphen without a time before it: a type or a registration
            "Mi-8 PM",
            "PA-1 PM",
            "Mi-8PM",
            "3 am-Treffen",
            "Squawk 7000",
            "FL100 1430",
            "2026-08-16",
            "LOAV-LOAV",
            # Frequencies, runways, codes and years, whatever follows them
            "EDDS 123.45 EST",
            "RWY 09/27 local",
            "EDDS 2026",
            "Squawk 7000 hours",
            "EDDS 1200 ist gut",
            "EDDS 1430 ESTATE",
            # "14.30" is a decimal as often (fuel, a distance)
            "Aunt farm 14.30",
            # A frequency, a version, durations and litres
            "EDDS 118.30 UTC",
            "v14.30Z",
            "EDDS 1.30 hrs",
            "Fuel 5.30L",
            "Fuel 14.30 l",
            # Registrations and types with hyphens, ranges and offsets that
            # are none
            "HB-EST",
            "OE-KLT",
            "PA-28-181",
            "A320-214",
            "B737-800",
            "EDDS 1000-2000 ft",
            "EDDS 1200-1400",
            "EDDS 1430+02",
            # Zulu and localizer without a time, METAR winds
            "ATIS Zulu",
            "ILS 27 LOC",
            "27015G25KT",
        ],
    )
    def test_no_times(self, text):
        assert find_time_tokens(text) == []


class TestStripDates:
    @pytest.mark.parametrize(
        ("text", "expected"),
        [
            ("EDDS Stuttgart", "EDDS Stuttgart"),
            # Unchanged when there is no date, separators and all
            ("Niort - Marais Poitevin.", "Niort - Marais Poitevin."),
            ("Sunday flight 16 Aug 2026", "flight"),
            ("EDDS to EDDP - 16 Aug 2026", "EDDS to EDDP"),
            ("EDDS - 16.08.2026 - EDDP", "EDDS - EDDP"),
            ("EDDS (2026-08-16) Stuttgart", "EDDS Stuttgart"),
            ("Flight 16 August", "Flight"),
            ("August 16th flight", "flight"),
            ("Log_2026_08_16", "Log"),
            ("Sept 16 flight", "flight"),
            ("EDDS 16.08.", "EDDS"),
            ("Version 1.2.3 EDDS", "Version 1.2.3 EDDS"),
            ("Runway 09/27 EDDS 25R", "Runway 09/27 EDDS 25R"),
            ("Flugplatz 2000", "Flugplatz 2000"),
            ("EDDS 08:50 Z", "EDDS"),
            # The half of the day goes with the time after a date
            ("Flight 8/16/26 2:30 PM home", "Flight home"),
            ("Flight 8/16/26 2:30 p.m. home", "Flight home"),
            ("16.08.2026 9:30am EDDS", "EDDS"),
            # " am" after it is German for "at the", and stays
            ("16.08.2026, 15.13 am Platz", "am Platz"),
            ("Takeoff 3:15 pm", "Takeoff"),
            ("Flight at 10 AM", "Flight at"),
            ("Off blocks 10 AM", "Off blocks"),
            ("Block 10am-12pm EDDS", "Block - EDDS"),
            ("Block 10 am-12 pm EDDS", "Block - EDDS"),
            ("Block 9 a.m.-5 p.m. EDDS", "Block - EDDS"),
            ("Mi-8 PM", "Mi-8 PM"),
            ("Mayfield 12", "Mayfield 12"),
            ("DA40", "DA40"),
            # A day and month without the year, in either order
            ("Aunt farm 16/08", "Aunt farm"),
            ("Home strip - Aunt farm 16/08", "Home strip - Aunt farm"),
            ("Aunt farm 08/16", "Aunt farm"),
            ("Aunt farm 16/8", "Aunt farm"),
            ("(16/08) Aunt farm", "Aunt farm"),
            # August 26th, whose day and month are 18 apart like the two
            # directions of a runway: only a name about runways has one
            ("Aunt farm 26/08", "Aunt farm"),
            ("EDDS 07/25", "EDDS"),
            # The aviation form with a two-digit year
            ("EDDS 16AUG26", "EDDS"),
            # German, with and without the year
            ("Rundflug 16. Mai 2026", "Rundflug"),
            ("EDDS 16.Mai.2026 EDDP", "EDDS EDDP"),
            ("EDDS 16-Mai-2026", "EDDS"),
            ("EDDS 16MAI26", "EDDS"),
            ("EDDS 16. Mai", "EDDS"),
            ("EDDS 3. März", "EDDS"),
            ("EDDS 24. Dez. 2026", "EDDS"),
            ("EDDS Mai 2026", "EDDS"),
            ("EDDS 16. August", "EDDS"),
            # A German month name alone is a name
            ("Mai", "Mai"),
            ("Flugplatz Juli", "Flugplatz Juli"),
            ("Juni EDDS", "Juni EDDS"),
            ("Maier 2026", "Maier 2026"),
            ("Mai 16 EDDS", "Mai 16 EDDS"),
            ("Squawk Juli 7000", "Squawk Juli 7000"),
            # A month and year without the day
            ("EDDS 03/2026", "EDDS"),
            ("EDDS 3/2026 EDDP", "EDDS EDDP"),
            ("EDDS 03.2026", "EDDS"),
            ("EDDS 2026/03", "EDDS"),
            # A year first with a month or day of one digit
            ("EDDS 2026/8/16", "EDDS"),
            ("EDDS 2026-8-6 EDDP", "EDDS EDDP"),
            # The time of day after a date, and nothing of it left behind
            ("EDDS 2026-08-16T14:30:00Z", "EDDS"),
            ("EDDS 2026-08-16T14:30:00.5+02:00 - EDDP", "EDDS - EDDP"),
            ("EDDS 20260816-1430", "EDDS"),
            ("Log_2026-08-16_1430", "Log"),
            ("16 Aug 2026 1430 EDDS", "EDDS"),
            ("Aunt farm 16/08 1430", "Aunt farm"),
            # Times of day without a colon
            ("EDDS 1430Z", "EDDS"),
            ("EDDS 1430 UTC", "EDDS"),
            ("EDDS 20260816T1430", "EDDS"),
            ("EDDS 20260816T143000Z", "EDDS"),
            ("EDDS T0850Z - EDDP", "EDDS - EDDP"),
            # Slashes around a month name, and the year first
            ("Rundflug 16/Aug/2026", "Rundflug"),
            ("EDDS Aug/16/2026", "EDDS"),
            ("EDDS 2026/Aug/16", "EDDS"),
            # A two-digit year after a separator, and a local time
            ("Local flight 16-AUG-26 1430L", "Local flight"),
            ("EDDS 16 Aug 26", "EDDS"),
            ("EDDS 1430 LT", "EDDS"),
            # German and French times, the date of an ICAO flight plan
            ("EDDS 14h30", "EDDS"),
            ("EDDS 14.30 Uhr", "EDDS"),
            ("Rundflug 9 Uhr EDDS", "Rundflug EDDS"),
            ("EDDS DOF/260816", "EDDS"),
            ("EDDS 260816", "EDDS"),
            # The date header of an IGC file
            ("EDDS HFDTE160826", "EDDS HFDTE"),
            # Behind character references, percent codes and tags
            ("Home strip 2026%2D08%2D16", "Home strip"),
            ("Home strip 16&nbsp;Aug", "Home strip"),
            ("Home strip 16&amp;nbsp;Aug", "Home strip"),
            ("Hof 16<b>.</b>08<!-- -->.2026", "Hof"),
            ("M&uuml;nchen 16.08.2026", "München"),
            # A code of nothing a name shows
            ("Hof%1B 2026-08-16", "Hof"),
            ("Hof %E9 2026-08-16", "Hof"),
            ("EDDS 160826", "EDDS"),
            # A day and month without the last dot or with a hyphen
            ("EDDS 26.08", "EDDS"),
            ("EDDS 16-08 EDDP", "EDDS EDDP"),
            # ... with a month of one digit, and a decimal that looks like one
            ("Flight 16.8", "Flight"),
            ("Fuel 16.8 l", "Fuel l"),
            # Underscores and spaces between the numbers
            ("Flight 16_08_2026", "Flight"),
            ("Log_16_08", "Log"),
            ("EDDS 16_08 EDDP", "EDDS EDDP"),
            ("Flight 16 08 2026", "Flight"),
            ("Flight 16 - 08 - 2026 EDDS", "Flight EDDS"),
            # The German calendar week, with and without the year
            ("Flight KW33 2026", "Flight"),
            ("EDDS KW 33", "EDDS"),
            # "of" between the day and the month
            ("the 16th of August 2026 flight", "the flight"),
            ("EDDS 16th of Aug", "EDDS"),
            # A version is written with dots too
            ("Firmware 12.10 EDDS", "Firmware 12.10 EDDS"),
            ("EDDS app v 16.8", "EDDS app v 16.8"),
            # Runway directions without a word for a runway read as dates
            # ("07/25" is July 25th, and July 2025): the date goes
            ("Stuttgart 07/25", "Stuttgart"),
            ("EDDS 07-25", "EDDS"),
            # No dates: runways, frequencies, squawks, registrations, versions
            ("Runway 08/26 EDDS", "Runway 08/26 EDDS"),
            ("RWY 16/34 EDDS", "RWY 16/34 EDDS"),
            ("EDDS rwy 07/25, 09/27", "EDDS rwy 07/25, 09/27"),
            ("Landebahn 08/26", "Landebahn 08/26"),
            ("EDDS 07L/25R", "EDDS 07L/25R"),
            ("EDDS 118.500", "EDDS 118.500"),
            ("EDDS 118.30", "EDDS 118.30"),
            ("EDDS 1h30 flight", "EDDS 1h30 flight"),
            ("Heading 270-15", "Heading 270-15"),
            ("RWY 08-26 EDDS", "RWY 08-26 EDDS"),
            ("EDDS 5-10 kt", "EDDS 5-10 kt"),
            ("PA-28-181 EDDS", "PA-28-181 EDDS"),
            ("EDDS 1234567", "EDDS 1234567"),
            ("EDDS 999999", "EDDS 999999"),
            ("EDDS 123.45/121.5", "EDDS 123.45/121.5"),
            ("Squawk 7000 EDDS", "Squawk 7000 EDDS"),
            ("EDDS FL100 1430", "EDDS FL100 1430"),
            ("N1430Z Cessna", "N1430Z Cessna"),
            ("D-EAGJ EDDS", "D-EAGJ EDDS"),
            ("Half 1/2 tank", "Half 1/2 tank"),
            ("Wind 270/15 EDDS", "Wind 270/15 EDDS"),
            ("Dortmund/Wickede EDLW", "Dortmund/Wickede EDLW"),
            ("ForeFlight 2024.3.1", "ForeFlight 2024.3.1"),
            ("ForeFlight 2026.03", "ForeFlight 2026.03"),
            ("Circuit 3 of 45/60", "Circuit 3 of 45/60"),
            ("Circuits 3-2026", "Circuits 3-2026"),
            ("EDDS 2026 7000 ft", "EDDS 2026 7000 ft"),
            ("EDDS 1 8 2026", "EDDS 1 8 2026"),
            ("EDDS kW 100", "EDDS kW 100"),
            ("16_34_DA40", "16_34_DA40"),
            # Compact times of day, as a file name holds them
            ("1_DEHYL_1513h", "1_DEHYL"),
            ("1_DEHYL_15h13", "1_DEHYL"),
            ("EDDS 0930z", "EDDS"),
            ("EDDS 0930utc - EDDP", "EDDS - EDDP"),
            ("EDDS 1430hrs", "EDDS"),
            ("EDDS 15:13h", "EDDS"),
            ("EDDS 08:50 z", "EDDS"),
            ("EDDS 1513 Uhr", "EDDS"),
            ("Log_2026-08-16_1430hrs", "Log"),
            ("EDDS 16.08.2026, 15.13", "EDDS"),
            ("EDDS 3pm", "EDDS"),
            # Other zones, the local time and the hours go whole, and so do
            # a fraction and an offset: nothing of the time is left behind
            ("Home strip - Aunt farm 1430 GMT", "Home strip - Aunt farm"),
            ("Aunt farm 1430 EST", "Aunt farm"),
            ("Aunt farm 14:30 BST", "Aunt farm"),
            ("Aunt farm 09:30 EDT", "Aunt farm"),
            ("Aunt farm 14:30 AEST - EDDS", "Aunt farm - EDDS"),
            ("Aunt farm 14:30 local", "Aunt farm"),
            ("Aunt farm 0930 hours", "Aunt farm"),
            ("Aunt farm 14:30 hrs", "Aunt farm"),
            ("Aunt farm 14:30 GMT+1", "Aunt farm"),
            ("Aunt farm 14:30 +02:00", "Aunt farm"),
            ("Aunt farm 14:30:00+0200", "Aunt farm"),
            ("Aunt farm 14:30:00.123Z", "Aunt farm"),
            ("EDDS 2026-08-16T14:30:00,5+02:00 - EDDP", "EDDS - EDDP"),
            ("EDDS 16.08.2026 14:30 +02:00", "EDDS"),
            ("EDDS 12:00 +10 min", "EDDS +10 min"),
            ("EDDS 1430+0200", "EDDS"),
            # A compact date with its time, and a date and time all with
            # hyphens: nothing of them is left behind
            ("20260816143015", None),
            ("Log_20260816143015", "Log"),
            ("flight_202608161430", "flight"),
            ("log-2026-08-16-14-30", "log"),
            ("Log_2026_08_16_14_30", "Log"),
            # Both ends of a range
            ("Block 0930Z-1045Z", "Block"),
            ("Block 1430 LT-1545 LT", "Block"),
            ("Block 1430 UTC-1545 UTC", "Block"),
            ("EDDS 1430L-1545L EDDP", "EDDS EDDP"),
            ("1_DEHYL_DA40-1430Z-1545Z", "1_DEHYL_DA40"),
            # Zulu and the other common zones
            ("EDDS 1430 Zulu", "EDDS"),
            ("EDDS 1430 WEST - EDDP", "EDDS - EDDP"),
            ("EDDS 14:30 JST", "EDDS"),
            ("EDDS 1430 UT", "EDDS"),
            ("EDDS 1430 LOC", "EDDS"),
            # A dot or an "h" with a zone, the local time or the hours
            ("EDDS 14.30Z", "EDDS"),
            ("EDDS 14.30 UTC - EDDP", "EDDS - EDDP"),
            ("EDDS 14.30L", "EDDS"),
            ("EDDS 14.30 hrs", "EDDS"),
            ("EDDS 14h30Z", "EDDS"),
            ("EDDS 14h30 UTC", "EDDS"),
            # Weeks: the ISO week without the hyphen, and a week with or
            # without the year
            ("Flight 2026W33", "Flight"),
            ("EDDS Week 33", "EDDS"),
            ("EDDS W33 2026", "EDDS"),
            # Kept: "W33" alone is an airport code in the US, a range is no
            # time with an offset, a frequency or a version no dotted time,
            # and a METAR wind no time either
            ("W33 Friday Harbor", "W33 Friday Harbor"),
            ("EDDS W10", "EDDS W10"),
            ("EDDS 1200-1400", "EDDS 1200-1400"),
            ("EDDS 1000-2000 ft", "EDDS 1000-2000 ft"),
            ("EDDS 118.30 UTC", "EDDS 118.30 UTC"),
            ("EDDS 1.30 hrs", "EDDS 1.30 hrs"),
            ("EDDS 27015G25KT", "EDDS 27015G25KT"),
            ("ATIS Zulu", "ATIS Zulu"),
            ("ILS 27 LOC", "ILS 27 LOC"),
            ("HB-EST EDDS", "HB-EST EDDS"),
            ("A320-214 EDDS", "A320-214 EDDS"),
            ("EDDS 123456789012", "EDDS 123456789012"),
            # A number before "hours" loses it: a time of day as often
            ("Engine 1500 hours", "Engine"),
            # Kept: a decimal is no time ("fuel 14.30"), nor a frequency
            # before a zone's letters
            ("Aunt farm 14.30", "Aunt farm 14.30"),
            ("EDDS 123.45 EST", "EDDS 123.45 EST"),
            # A year before a zone is a time as well (20:26), and the year
            # is no secret
            ("Rundflug 2026 local", "Rundflug"),
            ("1_N1513H_C172", "1_N1513H_C172"),
            ("RA-1513H EDDS", "RA-1513H EDDS"),
            ("Mi-8AM", "Mi-8AM"),
            ("1513h", None),
            # Weekdays in full, English and German, and the forms of them
            ("EDDS - EDDF Saturday", "EDDS - EDDF"),
            ("Friday flight", "flight"),
            ("Sunday's flight EDDS", "flight EDDS"),
            ("Sundays EDDS", "EDDS"),
            ("EDDS_SAMSTAG", "EDDS"),
            ("Rundflug am Sonntag", "Rundflug am"),
            ("Sonntagsflug EDDS", "EDDS"),
            ("Samstagnachmittag EDDS", "EDDS"),
            ("Flight_Saturday_2026-08-16_1430", "Flight"),
            # Abbreviated only next to a date or a time
            ("Sat 16 Aug 2026 EDDS", "EDDS"),
            ("EDDS Sa., 16.08.2026", "EDDS"),
            ("EDDS 16.08.2026 (Sa)", "EDDS"),
            ("EDDS 2026-08-16 Sat", "EDDS"),
            ("EDDS Mo 16.08.", "EDDS"),
            ("EDDS SUN 16AUG26 1430Z", "EDDS"),
            ("Do 14:30 EDDS", "EDDS"),
            # Not weekdays: places, words, types and registrations
            ("KFHR Friday Harbor", "KFHR Friday Harbor"),
            ("Thursday Island", "Thursday Island"),
            ("Sunday Creek Airpark", "Sunday Creek Airpark"),
            ("Montage EDDS", "Montage EDDS"),
            ("Sun n Fun", "Sun n Fun"),
            ("Mo EDDS", "Mo EDDS"),
            ("Do 27 EDDS", "Do 27 EDDS"),
            ("SAT EDDS", "SAT EDDS"),
            ("EDMO 16.08.2026", "EDMO"),
            ("OE-SAT 16.08.2026", "OE-SAT"),
            ("D-EFRI 16.08.2026", "D-EFRI"),
            # No date behind them: as written
            ("M&uuml;nchen Ost", "M&uuml;nchen Ost"),
            ("<Home strip>", "<Home strip>"),
            ("A & B Field 100%", "A & B Field 100%"),
            ("C172", "C172"),
            ("PA28", "PA28"),
            ("DA20", "DA20"),
            ("SR22", "SR22"),
            ("EDMO", "EDMO"),
            ("2026-08-16", None),
            ("16 Aug 2026 08:50 Z", None),
            ("1234", None),
            ("", None),
            (None, None),
        ],
    )
    def test_strip(self, text, expected):
        assert strip_dates(text) == expected

    @given(
        hour=st.integers(min_value=0, max_value=23),
        minute=st.integers(min_value=0, max_value=59),
        form=st.sampled_from(
            [
                "{h}{m}h",
                "{h}{m}H",
                "{h}{m} hrs",
                "{h}h{m}",
                "{h}.{m}h",
                "{h}{m}z",
                "{h}{m}Z",
                "{h}{m}UTC",
                "{h}:{m}",
                "{h}{m} GMT",
                "{h}{m} EST",
                "{h}{m} local",
                "{h}{m} hours",
                "{h}:{m} PDT",
                "{h}:{m} AEST",
                "{h}:{m} local time",
                "{h}:{m}:00.5Z",
                "{h}:{m}:00+02:00",
                "{h}:{m} -0500",
                "{h}{m} Zulu",
                "{h}{m} UT",
                "{h}{m} WEST",
                "{h}{m} JST",
                "{h}{m}+0200",
                "{h}.{m}Z",
                "{h}.{m} UTC",
                "{h}.{m}L",
                "{h}.{m} hrs",
                "{h}h{m}Z",
                "{h}h{m} CET",
            ]
        ),
        separator=st.sampled_from(["_", " ", " - "]),
        head=st.sampled_from(["1_DEHYL", "1_DEAGJ_DA20", "EDDS", "EDDS - EDDP"]),
    )
    def test_no_time_of_day_is_left(self, hour, minute, form, separator, head):
        time = form.format(h=f"{hour:02d}", m=f"{minute:02d}")
        assert strip_dates(f"{head}{separator}{time}") == head
        assert find_time_tokens(f"{head}{separator}{time}") == [time]

    @given(
        weekday=st.sampled_from(
            [
                "Monday",
                "Tuesday",
                "Wednesday",
                "Thursday",
                "Friday",
                "Saturday",
                "Sunday",
                "Montag",
                "Dienstag",
                "Mittwoch",
                "Donnerstag",
                "Freitag",
                "Samstag",
                "Sonnabend",
                "Sonntag",
            ]
        ),
        case=st.sampled_from([str, str.upper, str.lower]),
        separator=st.sampled_from(["_", " ", " - "]),
        head=st.sampled_from(["1_DEHYL", "EDDS", "EDDS - EDDP", "Rundflug EDMO"]),
    )
    def test_no_weekday_is_left(self, weekday, case, separator, head):
        assert strip_dates(f"{head}{separator}{case(weekday)}") == head
        assert strip_dates(f"{case(weekday)}{separator}{head}") == head

    @given(
        hour=st.integers(min_value=0, max_value=23),
        minute=st.integers(min_value=0, max_value=59),
        second=st.integers(min_value=0, max_value=59),
        form=st.sampled_from(
            [
                "20260816{h}{m}",
                "20260816{h}{m}{s}",
                "2026-08-16-{h}-{m}",
                "2026_08_16_{h}_{m}_{s}",
            ]
        ),
        separator=st.sampled_from(["_", " ", " - "]),
        head=st.sampled_from(["Log", "1_DEHYL", "EDDS - EDDP"]),
    )
    def test_no_date_and_time_is_left(
        self, hour, minute, second, form, separator, head
    ):
        """A date and time written as one run of digits or with hyphens."""
        stamp = form.format(h=f"{hour:02d}", m=f"{minute:02d}", s=f"{second:02d}")
        assert strip_dates(f"{head}{separator}{stamp}") == head
        assert find_date_tokens(stamp) != []
        assert find_time_tokens(stamp) != []

    @given(
        first=st.integers(min_value=0, max_value=23 * 60 + 59),
        second=st.integers(min_value=0, max_value=23 * 60 + 59),
        zone=st.sampled_from(["Z", "L", "z", " LT", " CET", " local"]),
        head=st.sampled_from(["Block", "1_DEHYL_DA40", "EDDS"]),
    )
    def test_no_end_of_a_range_is_left(self, first, second, zone, head):
        """The second time of a range is no registration after a prefix."""
        start = f"{first // 60:02d}{first % 60:02d}{zone}"
        end = f"{second // 60:02d}{second % 60:02d}{zone}"
        assert strip_dates(f"{head} {start}-{end}") == head
        assert find_time_tokens(f"{head} {start}-{end}") == [f"{start}-{end}"]
        assert find_time_tokens(f"{head} {start} - {end}") == [start, end]

    @given(
        number=st.integers(min_value=0, max_value=9999),
        head=st.sampled_from(["HB", "D", "OE", "N", "RA"]),
        suffix=st.sampled_from(["", "Z", "H", "L"]),
    )
    def test_registrations_are_kept(self, number, head, suffix):
        """A nationality prefix and its hyphen, or a letter, before the
        digits make them a registration."""
        joined = "" if head == "N" else "-"
        registration = f"{head}{joined}{number:04d}{suffix}"
        assert strip_dates(f"{registration} EDDS") == f"{registration} EDDS"


def test_month_number():
    assert month_number("aug") == month_number("August") == 8
    assert month_number("Flight") is None


class TestTimesAndRangesThatLeftAPart:
    """Times and ranges that left a time or a day behind until 2026-10."""

    @pytest.mark.parametrize(
        ("text", "kept"),
        [
            # Hours and minutes with a hyphen or an underscore after a date,
            # after a space as well as after an underscore
            ("Aunt farm 2026-08-16 14-30", "Aunt farm"),
            ("Aunt farm 2026-08-16 14_30", "Aunt farm"),
            ("Aunt farm 2026-08-16_14-30", "Aunt farm"),
            ("Aunt farm 2026-08-16_14.30", "Aunt farm"),
            ("Aunt farm 16.08.2026 14-30 EDDS", "Aunt farm EDDS"),
            # A range with dots and Uhr, a zone or the local time, whole
            ("Aunt farm 14.30-15.45 Uhr", "Aunt farm"),
            ("Aunt farm 16.08.2026 14.30-15.45 Uhr", "Aunt farm"),
            ("Aunt farm 16.08.2026 14.30 Uhr", "Aunt farm"),
            ("Aunt farm 14.30-15.45Z", "Aunt farm"),
            ("Aunt farm 14.30 - 15.45 UTC - EDDS", "Aunt farm - EDDS"),
            ("Aunt farm 14.30-15.45L", "Aunt farm"),
            ("Rundflug 9-11 Uhr", "Rundflug"),
            ("Rundflug 1430-1545 Uhr", "Rundflug"),
            # Joined by a word or the en dash of the input, which left
            # "14.30 bis" behind
            ("Aunt farm 14.30 bis 15.45 Uhr", "Aunt farm"),
            ("Aunt farm 14.30 to 15.45Z EDDS", "Aunt farm EDDS"),
            ("Aunt farm 14.30 until 15.45 UTC", "Aunt farm"),
            ("Aunt farm 14.30\u201315.45 Uhr", "Aunt farm"),
            ("Rundflug 9 bis 11 Uhr", "Rundflug"),
            ("Aunt farm 16.08.2026 14.30 bis 15.45 Uhr EDDS", "Aunt farm EDDS"),
            # The whole hyphenated time after the T, which left "30-00Z"
            ("2026-08-16T14-30-00Z EDDS", "EDDS"),
            ("2026-08-16T14-30Z EDDS", "EDDS"),
            ("2026-08-16T14Z EDDS", "EDDS"),
            # Hours and minutes with the letter of the clock, which read as
            # a unit and stayed whole (privacy)
            ("Aunt farm 2026-08-16 14-30h", "Aunt farm"),
            ("Aunt farm 2026-08-16 14-30 h", "Aunt farm"),
            ("Aunt farm 2026-08-16_14-30h", "Aunt farm"),
            ("Aunt farm 2026-08-16 14-30 hrs", "Aunt farm"),
            ("Aunt farm 2026-08-16 14-30m EDDS", "Aunt farm EDDS"),
            ("Aunt farm 2026-08-16 14-30 s", "Aunt farm"),
            ("Aunt farm 2026-08-16 14_30H", "Aunt farm"),
            ("Aunt farm 2026-08-16-14-30-00h", "Aunt farm"),
            ("Aunt farm 2026-08-16T14-30h", "Aunt farm"),
            ("Aunt farm 16.08.2026 14-30h EDDS", "Aunt farm EDDS"),
            # A German range of days, with and without the year
            ("Aunt farm 16.-18.08.2026", "Aunt farm"),
            ("Aunt farm 16. - 18.08.26", "Aunt farm"),
            ("Aunt farm 16.-18.08.", "Aunt farm"),
        ],
    )
    def test_nothing_is_left(self, text, kept):
        assert strip_dates(text) == kept

    @pytest.mark.parametrize(
        ("text", "kept"),
        [
            ("EDDS 2026-08-16 18-24 kt", "EDDS 18-24 kt"),
            ("Leg 2026-08-16 14-30 km", "Leg 14-30 km"),
            ("Climb 2026-08-16 15-20 %", "Climb 15-20 %"),
            ("Hold 2026-08-16 14-30 min", "Hold 14-30 min"),
            ("Hold 2026-08-16 14-30 sec", "Hold 14-30 sec"),
            # No time of the clock, whatever the unit
            ("Climb 2026-08-16 18-75 m", "Climb 18-75 m"),
            ("Climb 2026-08-16 18-75m", "Climb 18-75m"),
            ("Wind 2026-08-16 30-45 kt", "Wind 30-45 kt"),
            ("Leg 2026-08-16 24-30 h", "Leg 24-30 h"),
            # A runway, which main kept as well
            ("EDDS 2026-08-16 07-25 RWY", "EDDS 07-25 RWY"),
            ("EDDS 2026-08-16 07-25 runway", "EDDS 07-25 runway"),
            ("EDDS 2026-08-16 07-25 Piste", "EDDS 07-25 Piste"),
            # The same with a zone is a time
            ("Leg 2026-08-16 14-30 MEZ", "Leg"),
        ],
    )
    def test_a_range_with_a_unit_after_a_date_stays(self, text, kept):
        assert strip_dates(text) == kept

    @pytest.mark.parametrize(
        ("text", "times"),
        [
            ("Aunt farm 2026-01-01 14-30", ["14-30"]),
            ("Aunt farm 2026-01-01_14-30", ["14-30"]),
            ("Aunt farm 2026-01-01 14_30", ["14_30"]),
            ("Aunt farm 14.30-15.45 Uhr", ["14.30-15.45 Uhr"]),
            ("Aunt farm 01.01.2026 14.30-15.45 Uhr", ["14.30-15.45 Uhr"]),
            ("Aunt farm 14.30-15.45 UTC", ["14.30-15.45 UTC"]),
            ("Aunt farm 14.30 bis 15.45 Uhr", ["14.30 bis 15.45 Uhr"]),
            ("Aunt farm 14.30 to 15.45Z EDDS", ["14.30 to 15.45Z"]),
            ("Aunt farm 2026-01-01T14-30-00Z EDDS", ["T14-30-00Z"]),
            ("Aunt farm 2026-01-01 14-30h", ["14-30h"]),
            ("Aunt farm 2026-01-01 14-30 h", ["14-30 h"]),
            ("Aunt farm 2026-01-01_14-30h", ["14-30h"]),
            ("Aunt farm 2026-01-01 14-30 hrs", ["14-30 hrs"]),
            ("Aunt farm 2026-01-01 14-30m EDDS", ["14-30m"]),
            ("Aunt farm 2026-01-01 14-30 s", ["14-30 s"]),
            ("EDDS 2026-01-01 07-25 RWY", []),
            ("Hold 2026-01-01 14-30 min", []),
            ("Climb 2026-01-01 18-75 m", []),
            ("Wind 2026-01-01 30-45 kt", []),
        ],
    )
    def test_the_check_reports_the_times(self, text, times):
        assert find_time_tokens(text) == times

    def test_the_check_reports_a_range_of_days_whole(self):
        assert find_date_tokens(
            "Aunt farm 16.-18.08.2026", skip_near_jan_first=True
        ) == ["16.-18.08.2026"]
        assert find_partial_date_tokens("Aunt farm 16.-18.08.") == ["16.-18.08."]

    @pytest.mark.parametrize(
        "text",
        [
            # Decimals and frequencies with a hyphen between them, or a
            # word without a zone or Uhr after them
            "Fuel 14.30-15.45",
            "Fuel 14.30 to 15.45 EDDS",
            "EDDS 118.30-121.50",
            # Altitudes and headings
            "EDDS 1000-2000 ft",
            "EDDS 3500-4500 ft",
            "Heading 270-15",
            # Runways, a type with numbers before a date stays a type
            "RWY 09-27 EDDS",
            "EDDS 16-34",
        ],
    )
    def test_what_stays(self, text):
        assert strip_dates(text) == text
        assert find_time_tokens(text) == []

    @pytest.mark.parametrize(
        ("text", "kept"),
        [
            # Only right after the date: a runway after a word stays
            ("EDDS 2026-08-16 RWY 09-27", "EDDS RWY 09-27"),
            ("PA-28-16.08.2026", "PA-28"),
            ("Gate 2-16.08.2026", "Gate 2"),
        ],
    )
    def test_what_stays_next_to_a_date(self, text, kept):
        assert strip_dates(text) == kept


class TestDashesAndTheYearFirst:
    """An en dash or a Unicode hyphen stands for the hyphen."""

    @pytest.mark.parametrize("dash", ["\u2010", "\u2011", "\u2012", "\u2013"])
    def test_dashes(self, dash):
        text = f"EDDS 16{dash}08{dash}2026 14:30"
        assert find_date_tokens(text) == [f"16{dash}08{dash}2026"]
        assert strip_dates(text) == "EDDS"

    def test_a_time_after_a_dashed_date_keeps_its_text(self):
        assert find_time_tokens("2026\u201308\u201316 14:30") == ["14:30"]

    @pytest.mark.parametrize(
        "text", ["Flug 2026 08 16", "Flug 2026 - 08 - 16", "Flug 2026 8 16"]
    )
    def test_the_year_first_with_spaces(self, text):
        assert find_date_tokens(text, skip_near_jan_first=True) == [text[5:]]
        assert strip_dates(text) == "Flug"

    @pytest.mark.parametrize("text", ["2026 01 01", "2026 1 2", "Flug 2026 01 03"])
    def test_the_year_first_near_jan_first(self, text):
        assert find_date_tokens(text, skip_near_jan_first=True) == []

    @pytest.mark.parametrize("text", ["2026 8 1", "FL 2026 13 40", "2026 08 1600"])
    def test_numbers_in_a_row_that_are_no_date(self, text):
        assert find_date_tokens(text) == []


class TestFindPartialDateTokens:
    """What the year of the flight completes to its date."""

    @pytest.mark.parametrize(
        ("text", "found"),
        [
            ("EDDS-EDDP 16 Aug", ["16 Aug"]),
            ("Rundflug 16.08.", ["16.08."]),
            ("1_DEHYL_16Aug", ["16Aug"]),
            ("Trip 16/08", ["16/08"]),
            ("KW33 trip", ["KW33"]),
            ("DOF 260816", ["260816"]),
            ("Season 03/2026", ["03/2026"]),
            ("Sat 16 Aug", ["Sat 16 Aug"]),
            # Next to a date of January 1st the weekday gives the day away
            ("Sat 01 Jan 2026", ["Sat"]),
            ("9_C172_Sat_260101", ["Sat"]),
            ("9_C172_260101_Sat", ["Sat"]),
            ("01.01. Sat", ["Sat"]),
            ("260101 1430 Sat", ["Sat"]),
        ],
    )
    def test_found(self, text, found):
        assert find_partial_date_tokens(text) == found

    @pytest.mark.parametrize(
        "text",
        [
            "EDDS 01 Jan",
            "Takeoff: 2025-01-01",
            "Rundflug 01.01.",
            "Rundflug 02.01.",
            "Trip 01/01",
            "KW1",
            "DOF 260101",
            "Season 01/2026",
            "EDAQ Halle-Oppin - EDAQ Halle-Oppin",
            "100_DEAGJ_DA20",
            "RWY 08/26",
        ],
    )
    def test_none(self, text):
        assert find_partial_date_tokens(text) == []

    @pytest.mark.parametrize(
        "text",
        [
            "KW05 Gettysburg Regional Airport - KW22 Upshur County",
            "EDDS to KW05",
            "KW05 Gettysburg Regional Airport",
            # The separators of airport_lookup's route names
            "KW05-EDDF",
            "EDDF \u2013 KW05",
            "EDDF\u2014KW05",
            "EDDF->KW05",
            "EDDF/KW05",
            "EDDF > KW05",
            "EDDS TO KW05",
        ],
    )
    def test_us_airport_codes_are_no_weeks(self, text):
        assert find_partial_date_tokens(text) == []
        assert strip_dates(text) == text

    @pytest.mark.parametrize(
        "text", ["KW33 Ausflug", "Trip KW33", "Trip KW33 - EDDS", "Trip-KW33"]
    )
    def test_weeks_outside_a_route_side(self, text):
        assert find_partial_date_tokens(text) == ["KW33"]

    def test_a_range_of_weeks_is_no_route(self):
        """Between two codes without spaces one has to be all letters."""
        assert find_partial_date_tokens("KW33-KW34") == ["KW33", "KW34"]

    def test_a_two_digit_year_needs_a_boundary(self):
        assert find_date_tokens("DA40_16_08") == []
        assert find_date_tokens("DEHYL_16_08_26") == ["16_08_26"]

    def test_dates_are_not_parts(self):
        """A date with its year is find_date_tokens' to report."""
        assert find_partial_date_tokens("EDDS 16 Aug 2026") == []


class TestStrayDateSpans:
    """What the obfuscator takes out of a name or a description."""

    @pytest.mark.parametrize(
        ("text", "left"),
        [
            ("EDDS 16 Aug 2026 14:30 Sunday", "EDDS"),
            ("EDDS-EDDP 16 Aug", "EDDS-EDDP"),
            ("Rundflug 16.08.", "Rundflug"),
            ("Flug 2026 08 16", "Flug"),
            ("EDDS 16\u201308\u20132026", "EDDS"),
            # A date of January 1st stays, what gives the day away goes
            ("Takeoff: 2025-01-01", "Takeoff: 2025-01-01"),
            ("Sat 01 Jan 2026 14:30", "01 Jan 2026"),
            # So with a part of one (regression)
            ("1_DEHYL_260101_143012", "1_DEHYL_260101"),
            ("1_DEHYL_260102_1430", "1_DEHYL_260102"),
            ("Flight 01.01. 1430", "Flight 01.01."),
            ("9_C172_Sat_260101", "9_C172_260101"),
            ("9_C172_260101_Sat", "9_C172_260101"),
            ("260101 1430 Sat", "260101"),
            ("Flight at 1430Z", "Flight at"),
            (
                "EDAQ Halle-Oppin - EDAQ Halle-Oppin",
                "EDAQ Halle-Oppin - EDAQ Halle-Oppin",
            ),
        ],
    )
    def test_left(self, text, left):
        assert without_spans(text, stray_date_spans(text)) == left

    def test_a_url_and_line_breaks_stay(self):
        text = "https://x.org/a//b on 16 Aug\n\nBob,, Carl"
        assert without_spans(text, stray_date_spans(text)) == (
            "https://x.org/a//b on\n\nBob,, Carl"
        )

    def test_nothing_to_take_out_keeps_the_text(self):
        assert without_spans("  as  it was ", []) == "  as  it was "


class TestRomanMonths:
    @pytest.mark.parametrize(
        "date",
        [
            "16.VII.2026",
            "16. VII. 2026",
            "16-VII-2026",
            "16/VII/2026",
            "16 VII 2026",
            "16 VIII 2026",
            "16.vii.2026",
            "2026. VII. 16.",
            "2026.VII.16",
        ],
    )
    def test_a_full_date(self, date):
        assert find_date_tokens(f"Trip {date} home", skip_near_jan_first=True) == [date]
        assert strip_dates(f"Aunt farm {date} - Home strip") == "Aunt farm - Home strip"

    @pytest.mark.parametrize("date", ["16.VII.2026", "16-VII-2026", "2026.VII.16"])
    def test_a_full_date_between_underscores(self, date):
        """As a file name has it (regression)."""
        assert find_date_tokens(f"Lot_{date}_DA40", skip_near_jan_first=True) == [date]

    @pytest.mark.parametrize("day_month", ["16.VII.", "16.VII", "16. VII.", "16.XII."])
    def test_without_the_year(self, day_month):
        assert find_partial_date_tokens(f"EDDS {day_month} ok") == [day_month]
        assert strip_dates(f"EDDS {day_month} ok") == "EDDS ok"

    @pytest.mark.parametrize(
        ("text", "month"),
        [
            ("EDDS XII/2026", "XII/2026"),
            ("EDDS VII.2026", "VII.2026"),
            ("EDDS 2026/VII", "2026/VII"),
            ("EDDS 2026. VII.", "2026. VII."),
        ],
    )
    def test_a_month_and_year(self, text, month):
        assert find_partial_date_tokens(text) == [month]
        assert strip_dates(text) == "EDDS"

    @pytest.mark.parametrize(
        "text",
        [
            "Section 2. IV of the AIP",
            "Leg 3. II done",
            "Trip 2026. V speeds checked",
            "SkyDemon v.2024 export",
            "Flown in 2026. I liked it",
            "EDDS 16. V.",
            "EDDS 16.v.",
            "EDDS I/2026",
            "EDDS vii/2026",
            "EDDS 2026. VII",
        ],
    )
    def test_without_the_day_or_year_only_capitals_of_two_letters(self, text):
        """A short or lowercase numeral is a date only with day, month and year."""
        assert find_date_tokens(text) == []
        assert find_partial_date_tokens(text) == []
        assert strip_dates(text) == text

    @pytest.mark.parametrize(
        "text",
        [
            "16 X 2026",
            "16 V 2026",
            "Mk II 2026",
            "C172 Mk.IV 2026",
            "Apollo 13",
            "Super Cub Model 3. V",
            "Typ 3. X",
            "Henry VIII 2026",
            "OE-VII/2026",
        ],
    )
    def test_what_is_no_date(self, text):
        assert find_date_tokens(text) == []
        assert strip_dates(text) == text

    def test_january_first_passes_the_check(self):
        assert find_date_tokens("EDDF 01.I.2026", skip_near_jan_first=True) == []
        # The site takes it out all the same
        assert strip_dates("EDDF 01.I.2026") == "EDDF"


class TestHolidays:
    @pytest.mark.parametrize(
        ("text", "holiday"),
        [
            ("Aunt farm Christmas Eve", "Christmas Eve"),
            ("Xmas flight", "Xmas"),
            ("New Year's Day EDDS", "New Year's Day"),
            ("Easter Monday trip", "Easter Monday"),
            ("Thanksgiving EDDS", "Thanksgiving"),
            ("Heiligabend bei Oma", "Heiligabend"),
            ("Weihnachtsflug EDDS", "Weihnachtsflug"),
            ("Ostermontag EDDS", "Ostermontag"),
            ("EDDS Pfingsten", "Pfingsten"),
            ("Home strip - Tag der Einheit", "Tag der Einheit"),
            ("Tag der Deutschen Einheit EDDS", "Tag der Deutschen Einheit"),
            ("Silvesterflug", "Silvesterflug"),
            ("KARFREITAG EDDS", "KARFREITAG"),
            ("Ostermontagsflug EDDS", "Ostermontagsflug"),
            ("Pfingstmontagsausflug", "Pfingstmontagsausflug"),
            ("Vorweihnachtsflug EDDS", "Vorweihnachtsflug"),
            ("Heiligabendflug", "Heiligabendflug"),
            ("Himmelfahrtswochenende EDDS", "Himmelfahrtswochenende"),
            ("Neujahrsflug", "Neujahrsflug"),
            ("X-mas flight", "X-mas"),
            ("Erster Mai EDDS", "Erster Mai"),
            ("Home strip Columbus Day", "Columbus Day"),
            ("Remembrance Day trip", "Remembrance Day"),
            ("Presidents Day EDDS", "Presidents Day"),
            ("Presidents' Day EDDS", "Presidents' Day"),
            ("MLK Day EDDS", "MLK Day"),
            ("Martin Luther King Jr. Day EDDS", "Martin Luther King Jr. Day"),
            ("Reformation Day EDDS", "Reformation Day"),
            ("All Saints' Day EDDS", "All Saints' Day"),
            ("All Souls Day EDDS", "All Souls Day"),
            ("May Day fly-in", "May Day"),
            ("Epiphany Day EDDS", "Epiphany Day"),
            ("Feast of the Epiphany EDDS", "Feast of the Epiphany"),
            ("Three Kings' Day EDDS", "Three Kings' Day"),
            ("German Unity Day EDDS", "German Unity Day"),
            ("Corpus Christi Day EDDS", "Corpus Christi Day"),
            ("Valentinstag EDDS", "Valentinstag"),
            ("Heilige Drei Könige EDDS", "Heilige Drei Könige"),
            ("Dreikoenigstag EDDS", "Dreikoenigstag"),
            ("Nikolaustag EDDS", "Nikolaustag"),
            ("Buß- und Bettag EDDS", "Buß- und Bettag"),
            ("Buss- und Bettag EDDS", "Buss- und Bettag"),
            ("Erntedankfest EDDS", "Erntedankfest"),
            ("Unabhängigkeitstag EDDS", "Unabhängigkeitstag"),
        ],
    )
    def test_found_and_stripped(self, text, holiday):
        assert find_holiday_tokens(text) == [holiday]
        assert holiday not in (strip_dates(text) or "")

    @pytest.mark.parametrize(
        "text",
        [
            "YPXM Christmas Island",
            "Christmas Creek",
            "Easter Island",
            "Pentecost Island",
            "Osterholz-Scharmbeck",
            "Osterode",
            "Osterfeld",
            "Osternienburg",
            "Pfingstberg",
            "Eastern Airways",
            "New York",
            # The airfields of OurAirports named after one
            "YBPN Proserpine Whitsunday Coast Airport",
            "YSHR Shute Harbour/Whitsunday Airport",
            "12II Pentecost Airport",
            "K62S Christmas Valley Airport",
            "High Easter Airfield",
            "Easter Field",
            "Christmas Flying Service Airport",
            "Whitsunday Islands",
            "Weihnachtsinsel",
            "Weihnachtsinseln",
            # Churches, colleges and schools, VFR reporting points as often
            "All Saints Church",
            "All Saints",
            "All Souls College",
            "Epiphany Lutheran",
            "Epiphany",
            "May Day Airfield",
            "Easter Chapel",
            "Christmas Hill School",
        ],
    )
    def test_places_keep_their_names(self, text):
        assert find_holiday_tokens(text) == []
        assert strip_dates(text) == text

    @pytest.mark.parametrize(
        ("text", "kept"),
        [
            ("Christmas flying 2026", "flying 2026"),
            ("Weihnachtsflug", None),
            # Lost on the safe side: the Scottish "Easter" (eastern) and a
            # first name
            ("Easter Nether Cabra Farm Airstrip", "Nether Cabra Farm Airstrip"),
            ("Silvester Meier flight", "Meier flight"),
        ],
    )
    def test_holidays_next_to_other_words_go(self, text, kept):
        assert strip_dates(text) == kept

    @pytest.mark.parametrize(
        ("text", "kept"),
        [("Dep SAT 1430Z", "Dep"), ("KAUS to SAT 14:30", "KAUS to")],
    )
    def test_the_san_antonio_code_goes_before_a_time(self, text, kept):
        """SAT right before a time cannot be told from Saturday."""
        assert strip_dates(text) == kept


class TestUnixTimesInNames:
    def test_a_unix_time_of_a_flight_goes(self):
        assert strip_dates("Kaffee 1755350000 - Home strip") == "Kaffee - Home strip"
        assert strip_dates("Log 1755350000123") == "Log"

    def test_other_numbers_stay(self):
        # Midnight on January 1st, as the obfuscator leaves it, and a number
        # that would be a time in the future
        assert strip_dates("Log 1767225600") == "Log 1767225600"
        assert strip_dates("Call 4915112345678") == "Call 4915112345678"


class TestWeekdaysAroundTimes:
    @pytest.mark.parametrize(
        "text",
        [
            "EDDS Sat 14:30 16 Aug 2026",
            "EDDS Sat Sat 2026-08-16",
            "EDDS 2026-08-16 Sat Sat",
            "EDDS Sa 14.30 Uhr 16.08.2026",
        ],
    )
    def test_no_abbreviation_is_left(self, text):
        assert strip_dates(text) == "EDDS"
        # The obfuscator's rewrite takes the same out
        assert without_spans(text, stray_date_spans(text)) == "EDDS"

    def test_a_long_run_of_them_takes_no_cubic_time(self):
        """Seconds per name, with a pattern searched before every date."""
        text = "EDDS " + "Sat " * 400 + "Sat 14:30 " * 400 + "16 Aug 2026"
        assert strip_dates(text) == "EDDS"
        assert without_spans(text, stray_date_spans(text)) == "EDDS"


class TestMoreDateShapes:
    """Shapes that published a month, a week or an hour until 2026-10."""

    @pytest.mark.parametrize(
        ("text", "kept"),
        [
            ("Aunt farm 08-2026", "Aunt farm"),
            ("EDDS_08_2026", "EDDS"),
            ("EDDS 2026.08", "EDDS"),
            ("EDDS 2026_08", "EDDS"),
            ("EDDS Aug '26", "EDDS"),
            ("EDDS Aug \u201926", "EDDS"),
            ("Mai '26 EDDS", "EDDS"),
            ("Lake strip Jul/Aug 2026", "Lake strip"),
            ("July-August 2026 trip", "trip"),
            ("Juli/August 2026 EDDS", "EDDS"),
            ("Jan - Mar 2026 EDDS", "EDDS"),
            ("EDDS 16-18 Aug 2026", "EDDS"),
            ("EDDS 16./17. Mai 2026", "EDDS"),
            ("EDDS Aug 16-18, 2026", "EDDS"),
            ("EDDS 2026-08-16T10Z", "EDDS"),
            ("EDDS 20260816T10Z", "EDDS"),
            ("EDDS CW33", "EDDS"),
            ("EDDS Wk 33", "EDDS"),
            ("EDDS 2026/W33", "EDDS"),
            ("EDDS CW 33 2026", "EDDS"),
            ("Q3 2026 trip", "trip"),
            ("EDDS 2026-Q3", "EDDS"),
            ("EDDS H2 2026", "EDDS"),
            ("Summer 2026 EDDS", "EDDS"),
            ("EDDS summer of 2026", "EDDS"),
            ("Sommer 2026 EDDS", "EDDS"),
            ("Frühjahr 2026 EDDS", "EDDS"),
            ("Winter 2025/26 EDDS", "EDDS"),
        ],
    )
    def test_stripped(self, text, kept):
        assert strip_dates(text) == kept

    @pytest.mark.parametrize(
        "text",
        [
            "Aunt farm 08-2026",
            "EDDS 2026.08",
            "EDDS 2026_08",
            "EDDS CW33",
            "EDDS Wk 33",
            "Q3 2026",
            "Summer 2026",
            "Sommer 2026",
            # January 1st is in these as well, but the obfuscator writes none
            "Winter 2026",
            "Q1 2026",
            "H1 2026",
        ],
    )
    def test_the_check_reports_the_parts(self, text):
        assert find_partial_date_tokens(text)

    @pytest.mark.parametrize(
        ("text", "date"),
        [
            ("EDDS Aug '26", "Aug '26"),
            ("EDDS Jul/Aug 2026", "Jul/Aug 2026"),
            ("EDDS 16-18 Aug 2026", "16-18 Aug 2026"),
            ("EDDS 2026/W33", "2026/W33"),
            # A range passes only when all of it is near January 1st
            ("EDDS Dec/Jan 2026", "Dec/Jan 2026"),
            ("EDDS Nov-Jan 2026", "Nov-Jan 2026"),
            ("EDDS Dezember/Januar 2026", "Dezember/Januar 2026"),
            ("EDDS Jan 1-20, 2026", "Jan 1-20, 2026"),
            ("EDDS Jan 1 and 20 2026", "Jan 1 and 20 2026"),
            ("EDDS 1-20 Jan 2026", "1-20 Jan 2026"),
        ],
    )
    def test_the_check_reports_the_dates_whole(self, text, date):
        """A range whole, as the rewrite takes it out."""
        assert find_date_tokens(text, skip_near_jan_first=True) == [date]

    @pytest.mark.parametrize("text", ["1-3 Jan 2026", "Jan 1-3, 2026"])
    def test_a_range_near_january_first_passes_the_check(self, text):
        assert find_date_tokens(text, skip_near_jan_first=True) == []

    @pytest.mark.parametrize(
        ("text", "kept"),
        [
            ("PA-28-16 Aug 2026", "PA-28"),
            ("Do-28-16 Aug 2026", "Do-28"),
            ("F-16-16 Aug", "F-16"),
            ("Ju 52-16 Aug 2026", "Ju 52"),
            ("C172 16-18 Aug 2026", "C172"),
            ("EDDS Dec '80s", "EDDS Dec '80s"),
        ],
    )
    def test_numbers_before_a_date_that_are_no_range_stay(self, text, kept):
        assert strip_dates(text) == kept

    def test_a_month_and_a_year_of_the_last_century_go(self):
        """Not told from a flight's year: "Aug '98" could be one."""
        assert strip_dates("May '68 Memorial") == "Memorial"

    @pytest.mark.parametrize("unit", ["1-", "Jan/", "Mar-", "08-", "1st-", "1 to "])
    def test_a_long_run_of_range_joins_takes_no_quadratic_time(self, unit):
        def run(text):
            strip_dates(text)
            find_date_tokens(text)

        # Quadratic, 20 KB of "1-" alone took 10 s; linear, the 8 KB this
        # goes up to take 0.1 to 0.3 s
        ratio = growth(run, lambda size: unit * (size // len(unit)), 1_000)
        assert ratio < LINEAR_GROWTH

    def test_the_check_reports_an_hour_after_a_date(self):
        assert find_time_tokens("EDDS 2026-08-16T10Z") == ["T10Z"]

    @pytest.mark.parametrize(
        "text",
        ["January 2026", "01-2026", "Jan '26"],
    )
    def test_january_passes_the_check(self, text):
        assert find_partial_date_tokens(text) == []
        assert find_date_tokens(text, skip_near_jan_first=True) == []

    @pytest.mark.parametrize(
        "text",
        [
            "ForeFlight 2026.03",
            "firmware 2024.10",
            "Summer camp EDDS",
            "free fall EDDS",
            "Q3 code EDDS",
            "Part 2 II",
            "Gate 12 VI",
            "Part 12 II",
            "Mk 12 IV",
            "EDDS 16 VIII",
            "Leg 2 - EDDS",
            "Circuits 3-2026",
            "Mayday EDDS",
        ],
    )
    def test_what_stays(self, text):
        assert strip_dates(text) == text


class TestCompactDatesAndSeparators:
    """Eight digits with the year last, six after a separator, refs."""

    @pytest.mark.parametrize(
        ("text", "found"),
        [
            # The day first and the month first, with the year last
            ("Home strip 16082025 - Aunt farm", ["16082025"]),
            ("Home strip 08162025 - Aunt farm", ["08162025"]),
            ("log_16082025", ["16082025"]),
            ("log.16082025.kml", ["16082025"]),
            # With the time of day right after it
            ("flight_160820251430", ["16082025"]),
            # Only January 1st passes, as with the other shapes that are no
            # ISO: 02012025 is February 1st in the US
            ("Flight 02012025", ["02012025"]),
            ("Flight 01022025", ["01022025"]),
        ],
    )
    def test_the_year_last_is_found(self, text, found):
        assert find_date_tokens(text, skip_near_jan_first=True) == found

    @pytest.mark.parametrize(
        "text",
        [
            "Flight 01012025",
            # The fraction of a longitude in a LookAt, a serial number, a
            # day or a month that does not exist, too many digits
            "11.16082025",
            "Serial 12345678",
            "Code 32082025",
            "Code 16132025",
            "Code 160820251",
            "1_DEHYL_DA40",
            "100_DEAGJ_DA20",
        ],
    )
    def test_what_passes_the_check(self, text):
        assert find_date_tokens(text, skip_near_jan_first=True) == []

    def test_the_year_first_stays_one_date(self):
        assert find_date_tokens("20240314") == ["20240314"]

    @pytest.mark.parametrize(
        ("text", "found"),
        [
            # Six digits after an underscore, a hyphen or a slash, as file
            # names, branches and refs write them
            ("log_250816", ["250816"]),
            ("1_DEAGJ_DA20_250816", ["250816"]),
            ("flights-250816", ["250816"]),
            ("refs/heads/250816", ["250816"]),
            ("250816_EDDS", ["250816"]),
            # With the time of day after it
            ("250816-1430", ["250816"]),
            ("250816_1430", ["250816"]),
            ("Log 2508161430", ["250816"]),
            # And a zone after it, or the time with a colon
            ("Add flight 250816-1430Z", ["250816"]),
            ("flights-250816-1430z", ["250816"]),
            ("log_250816_1430L.kml", ["250816"]),
            ("2508161430Z", ["250816"]),
            ("250816-14:30", ["250816"]),
            # And the number of the flight of that day
            ("260816_2", ["260816"]),
            ("160826-2", ["160826"]),
            ("160826/2", ["160826"]),
            ("1_DEAGJ_DA20_260816_2", ["260816"]),
            # The month first
            ("260816_02", ["260816"]),
            ("260816_021", []),
            ("081626", ["081626"]),
            # A time with its seconds, and the colours of a style
            ("121545", []),
            ('<font color="#111827">', []),
            ("style='color: #102030'", []),
            ("background:#121212", []),
            ("Flight #260816", ["260816"]),
            ("1_DEHYL_DA40_081626", ["081626"]),
            # A day and a month with a hyphen after a word
            ("refs/heads/flight-16-08", ["16-08"]),
            ("flights/16-08", ["16-08"]),
        ],
    )
    def test_parts_after_a_separator_are_found(self, text, found):
        assert find_partial_date_tokens(text) == found

    @pytest.mark.parametrize(
        "text",
        [
            # A phone number, a decimal, a version and a range
            "Call 0345-120816",
            "Fuel 1.250816",
            "v.250816",
            "250816-12",
            "250816-14301",
            # Registrations, types, headings and the numbering of SkyDemon
            "1_DEHYL_DA40",
            "100_DEAGJ_DA20",
            "1_D-EHYL_DA40",
            "PA-28-181 EDDS",
            "Heading 270-15",
            "Wind 270/15 EDDS",
            "RWY 08/26",
            # January 1st, and the ten digits of a Unix time of the past
            # (January 3rd, 2024, at midnight), which read as 170424 and 0000
            "refs/heads/250101",
            "x_010125",
            "Log 1704240000",
        ],
    )
    def test_what_stays_no_part_of_a_date(self, text):
        assert find_partial_date_tokens(text) == []

    @pytest.mark.parametrize(
        ("text", "stripped"),
        [
            ("Home strip 16082025 - Aunt farm", "Home strip - Aunt farm"),
            ("1_DEAGJ_DA20_250816", "1_DEAGJ_DA20"),
            ("flight 250816-1430", "flight"),
            ("Log 2508161430 EDDS", "Log EDDS"),
            ("Home strip 081626 - Aunt farm", "Home strip - Aunt farm"),
            # With the number of the flight on that day
            ("Home strip 260816_2 - Aunt farm", "Home strip - Aunt farm"),
            ("EDAQ 260816-02 - EDDC", "EDAQ - EDDC"),
            ("Lesson 260816/2", "Lesson"),
            ("flights-16-08", "flights"),
        ],
    )
    def test_strip_dates_takes_them_out(self, text, stripped):
        assert strip_dates(text) == stripped

    @given(
        st.dates(min_value=date(1900, 1, 1), max_value=date(2099, 12, 31)).filter(
            lambda day: day.month > 1
        ),
        st.sampled_from(["%d%m%Y", "%m%d%Y"]),
        st.sampled_from(["Flight ", "log_", "x-", ""]),
    )
    def test_every_date_with_the_year_last_is_found(self, day, shape, before):
        text = day.strftime(shape)
        assert text in find_date_tokens(before + text, skip_near_jan_first=True)

    @given(
        st.dates(min_value=date(2000, 1, 1), max_value=date(2099, 12, 31)).filter(
            lambda day: day.month > 1
        ),
        st.sampled_from(["%y%m%d", "%d%m%y"]),
        st.sampled_from(["_", "-", "/", " "]),
        st.sampled_from(["", "_EDDS", "-1430", "_1430"]),
    )
    def test_every_six_digit_date_after_a_separator_is_found(
        self, day, shape, separator, after
    ):
        text = day.strftime(shape)
        assert text in find_partial_date_tokens(f"log{separator}{text}{after}")

    @given(
        st.integers(min_value=1, max_value=99999),
        st.sampled_from(["DEHYL", "D-EHYL", "DEAGJ", "OE-AKI", "N12345", "HB-1234"]),
        st.sampled_from(["DA40", "DA20", "C172", "C182", "PA-28-181", "GLID"]),
    )
    def test_numbered_file_names_hold_no_date(self, number, registration, kind):
        stem = f"{number}_{registration}_{kind}"
        assert find_date_tokens(stem, skip_near_jan_first=True) == []
        assert find_partial_date_tokens(stem) == []
        assert strip_dates(stem) == stem


@given(
    st.lists(
        st.sampled_from(
            [
                "EDDS",
                "-",
                "Bob",
                "Sat",
                "Sa",
                "14:30",
                "16 Aug",
                "2026",
                "2026-08-16",
                "16.VII.2026",
                "16.VII.",
                "Christmas",
                "Eve",
                "1755350000",
                "(",
                ")",
                "KW33",
                "VII/2026",
                "Easter",
                "Field",
                "Jul/Aug",
                "08-2026",
                "CW33",
                "Summer",
                "Q3",
                "T10Z",
                "16-18",
                "250816",
                "16082026",
                "1430",
            ]
        ),
        max_size=8,
    ),
    st.sampled_from([" ", "_", "-"]),
)
def test_strip_dates_is_idempotent(words, separator):
    once = strip_dates(separator.join(words))
    assert once is None or strip_dates(once) == once


class TestOtherLanguages:
    """Dates of the languages of the countries the flights reach passed the
    check, the rewrite and the names the site publishes (regression)."""

    @pytest.mark.parametrize(
        ("text", "date"),
        [
            ("LKPR - LFPG 16 août 2026", "16 août 2026"),
            ("le 1er aout 2026", "1er aout 2026"),
            ("Lot 16. srpna 2026", "16. srpna 2026"),
            ("16. září 2026", "16. září 2026"),
            ("lot 16 sierpnia 2026", "16 sierpnia 2026"),
            ("16 października 2026", "16 października 2026"),
            ("let 16. avgusta 2026", "16. avgusta 2026"),
            ("16. augusta 2026", "16. augusta 2026"),
            ("2026. augusztus 16.", "2026. augusztus 16."),
            ("vuelo 16 de agosto de 2026", "16 de agosto de 2026"),
            ("voo 16 de dezembro de 2026", "16 de dezembro de 2026"),
            ("volo 16 agosto 2026", "16 agosto 2026"),
            ("vlucht 16 augustus 2026", "16 augustus 2026"),
            ("agosto 2026", "agosto 2026"),
            ("16 mei 26", "16 mei 26"),
        ],
    )
    def test_the_check_reports_them(self, text, date):
        assert find_date_tokens(text, skip_near_jan_first=True) == [date]
        assert [text[a:b] for a, b in stray_date_spans(text)] == [date]

    @pytest.mark.parametrize(
        ("text", "kept"),
        [
            ("LKPR - LFPG 16 août 2026", "LKPR - LFPG"),
            ("3_DEAGJ_DA20 16 sierpnia", "3_DEAGJ_DA20"),
            ("Lot 16. srpna", "Lot"),
            ("vuelo 16 de agosto", "vuelo"),
        ],
    )
    def test_names_lose_them(self, text, kept):
        assert strip_dates(text) == kept

    @pytest.mark.parametrize(
        ("name", "number"),
        [
            ("janvier", 1),
            ("Février", 2),
            ("marzo", 3),
            ("kwiecień", 4),
            ("května", 5),
            ("giugno", 6),
            ("lipca", 7),
            ("srpna", 8),
            ("września", 9),
            ("októbra", 10),
            ("listopadu", 11),
            ("grudnia", 12),
            ("december", 12),
        ],
    )
    def test_their_month_numbers(self, name, number):
        assert any_month_number(name) == number

    def test_first_names_are_no_months(self):
        assert any_month_number("Marc") is None
        assert any_month_number("Julius") is None

    def test_january_first_passes_the_check(self):
        assert find_date_tokens("1 janvier 2026", skip_near_jan_first=True) == []
        assert find_date_tokens("1. ledna 2026", skip_near_jan_first=True) == []

    @pytest.mark.parametrize(
        "weekday", ["samedi", "Sobota", "domingo", "zaterdag", "szombat", "nedeľa"]
    )
    def test_their_weekdays(self, weekday):
        assert find_weekday_tokens(f"Lot {weekday} EDDS") == [weekday]
        assert strip_dates(f"EDDS {weekday}") == "EDDS"

    @pytest.mark.parametrize(
        "text",
        [
            "LJMS Murska Sobota",
            "Rimavska Sobota",
            "MDSD Santo Domingo",
            "Sroda Slaska",
            "Środa Wielkopolska",
            # Regression: the obfuscation check refused these
            "EDAQ Halle-Oppin - LZDS Dunajská Streda",
            "Dunajska Streda-Male Blahovo Airfield",
            "Streda nad Bodrogom Airstrip",
            "Sto. Domingo Zanatepec",
            "SANU Domingo Faustino Sarmiento Airport",
            "YMDZ Mardi Station Airport",
        ],
    )
    def test_towns_named_after_a_weekday_keep_it(self, text):
        assert find_weekday_tokens(text) == []
        assert strip_dates(text) == text
        assert strip_dates(text) == text

    @pytest.mark.parametrize(
        "text",
        [
            # A month name of those languages alone is a word or a name
            "Mars mission",
            "Maja Novak",
            "Agosto",
            # As the German ones: a number before one is no day
            "Gate 16 mars",
        ],
    )
    def test_words_alone_stay(self, text):
        assert find_date_tokens(text) == []


class TestPossibleDates:
    @pytest.mark.parametrize(
        ("text", "found"),
        [
            ("Flug 16 setyembre 2026", ["16 setyembre 2026"]),
            ("16. kolovoza 2026", ["16. kolovoza 2026"]),
            ("16_birželio_2026", ["16_birželio_2026"]),
            ("16 SETYEMBRE 2026", ["16 SETYEMBRE 2026"]),
            # With hyphens, dots or nothing between, as file names have them
            ("16-kolovoza-2026", ["16-kolovoza-2026"]),
            ("16 kolovoza 2026-01-01", ["16 kolovoza 2026"]),
            ("16.kolovoza.2026", ["16.kolovoza.2026"]),
            ("16kolovoza2026", ["16kolovoza2026"]),
        ],
    )
    def test_a_day_a_word_and_a_year(self, text, found):
        assert find_possible_date_tokens(text) == found

    @pytest.mark.parametrize(
        ("text", "found"),
        [
            # Regression: these passed without a word
            ("EDDS 16. kolovoza", ["16. kolovoza"]),
            ("EDDS 16 A\u011fustos", ["16 A\u011fustos"]),
            ("EDDS A\u011fustos 2026", ["A\u011fustos 2026"]),
            ("EDDS Αυγούστου 2026", ["Αυγούστου 2026"]),
            ("EDDS 16 Αυγ", ["16 Αυγ"]),  # noqa: RUF001
            ("EDDS серпень 2026", ["серпень 2026"]),
            ("EDDS 16. августу", ["16. августу"]),
            ("EDDS iulie 2026", ["iulie 2026"]),
            ("1_DEHYL_16_jūlijs", ["16_jūlijs"]),
            ("16juuli", ["16juuli"]),
            # The year first, as Lithuanian and Latvian write a date
            ("2026 m. rugpjūčio 16 d.", ["2026 m. rugpjūčio 16"]),
            ("2026. gada 16. augusts", ["16. augusts"]),
            ("2026-kolovoz", ["2026-kolovoz"]),
            # In capitals, those of Turkish with their own I and without
            ("16 N\u0130SAN", ["16 N\u0130SAN"]),
            ("16 MAYIS", ["16 MAYIS"]),
            ("16 ΑΥΓΟΥΣΤΟΥ", ["16 ΑΥΓΟΥΣΤΟΥ"]),
            # Without the accents
            ("16 Agustos", ["16 Agustos"]),
            ("16. sijecnja 2026", ["16. sijecnja 2026"]),
            # A word as well: only with a year
            ("Ocak 2026", ["Ocak 2026"]),
            # Two of them, in the order of the text
            (
                "Ağustos 2026, 16 setyembre 2026, 3 rujna",
                ["Ağustos 2026", "16 setyembre 2026", "3 rujna"],
            ),
        ],
    )
    def test_a_month_of_further_languages_with_a_day_or_a_year(self, text, found):
        assert find_possible_date_tokens(text) == found
        # Only warned of: the rewrite and the export leave it
        assert strip_dates(text) == text

    @pytest.mark.parametrize(
        "text",
        [
            "Flight 3 from 2019",
            "2 Platzrunden 2026",
            "4 landings 2026",
            # The singular forms and words of a flight log (regression)
            "1 flight 2026",
            "1 landing 2026",
            "1 Flug 2026",
            "1 Platzrunde 2026",
            "1 hour 2026",
            "Day 3 Tour 2026",
            # An airport code, a height
            "Fly-in 3 EDNY 2025",
            "Rwy 25 elevation 1950 ft",
            "Platz 12 Elev 1950 m",
            # Month names the patterns know report their own date
            "16 August 2026",
            "16 août 2026",
            "16 VII 2026",
            "16 août",
            "16 augusti 2026",
            "16_kesäkuuta_2026",
            "16 августа 2026",
            # A glider with letters, with a number that is no day, or without a year
            "D-KBZA 2026",
            "D-3199 2026",
            "D-1012",
            "OE-1012 2000 ft",
            # January 1st, as the obfuscator writes it
            "OE-0101-2026",
            # A name of the obfuscator's own (regression)
            "1_DEHYL_2026-01-01",
            "16_DEHYL_2026-01-01_DA40",
            # A month of the further languages without a day or a year next to
            # it, or with a number that is neither
            "Kolovoz",
            "Ocak 3",
            "DA40 kolovoz",
            "116 kolovoza",
            "kolovoz 1950 ft",
            "kolovoz 45",
            # The patterns know the month without its accents
            "16 augusta",
            # Another word there is a count or a place
            "Day 2 Stuttgart",
            "Stuttgart 2026",
        ],
    )
    def test_what_is_none(self, text):
        assert find_possible_date_tokens(text) == []

    @pytest.mark.parametrize(
        ("name", "value"),
        [
            ("Day", "16"),
            ("Monat", "Mai"),
            ("flight_hour", "14"),
            ("MINUTE", "30"),
            ("ScheduledDepartureTime", " 1430 "),
            ("takeOff", "14.30"),
            ("Date", "16.08"),
            ("flightDate", "46250"),
            # The zone alone names a time
            ("utc", "143000"),
        ],
    )
    def test_a_field_named_after_a_part_of_a_date(self, name, value):
        assert field_may_be_date(name, value)

    @pytest.mark.parametrize(
        ("name", "value"),
        [
            # As they are after the obfuscation, or by hand
            ("Day", "1"),
            ("utc", "000000"),
            ("Month", "January"),
            ("Time", "0000"),
            ("Date", "260101"),
            ("Date", "2026"),
            ("Year", "2026"),
            # Another number, or no number a clock or a calendar has
            ("Altitude", "1430"),
            ("LandingAltitude", "1430"),
            ("Landings", "3"),
            ("Landing", "3"),
            ("FlightTime", "95"),
            ("Day", "45"),
            ("Month", "Stuttgart"),
            ("", "16"),
            ("z", "512"),
        ],
    )
    def test_a_field_of_another_kind(self, name, value):
        assert not field_may_be_date(name, value)

    @pytest.mark.parametrize(
        ("text", "found"),
        [
            ("?y=2026&m=08&d=16", ["y=2026&m=08&d=16"]),
            ("on Day: 16, Month: August at", ["Day: 16, Month: August"]),
            ("hour=14&minute=30", ["hour=14&minute=30"]),
            ("Tag 16 Monat 8 Day 2 Stuttgart", ["Tag 16 Monat 8 Day 2"]),
            ("?y=2026&m=01&d=01", []),
            ("Day 2 of 7, month 3", []),
            ("d 16 m 8", []),
            ("id=16&m=8", []),
        ],
    )
    def test_parts_named_next_to_each_other(self, text, found):
        assert find_named_date_parts(text) == found

    @pytest.mark.parametrize("unit", ["day=16&", "day ", "day aa", "m=08&d=16 ", "d="])
    def test_a_long_run_of_named_parts_is_linear(self, unit):
        ratio = growth(
            find_named_date_parts, lambda size: unit * (size // len(unit)), 5_000
        )
        assert ratio < LINEAR_GROWTH

    @pytest.mark.parametrize("unit", ["16 kolovoza ", "16 setyembre 2026 rujna "])
    def test_a_long_run_of_them_is_linear(self, unit):
        ratio = growth(
            find_possible_date_tokens, lambda size: unit * (size // len(unit)), 1_000
        )
        assert ratio < LINEAR_GROWTH


class TestRecorderNames:
    @pytest.mark.parametrize(
        ("text", "found"),
        [
            ("68GV0FS1", ["68GV0FS1"]),
            ("68gv0fs1", ["68gv0fs1"]),
            ("3_68GV0FS1", ["68GV0FS1"]),
            # October to December and the days from the tenth are letters
            ("5CVXABC2.igc", ["5CVXABC2"]),
        ],
    )
    def test_found(self, text, found):
        assert find_recorder_names(text) == found

    @pytest.mark.parametrize(
        "text",
        [
            "1_DEHYL_DA40",
            "20260101",
            "19980101",
            # No month 0 or D, no day 0 or W, no manufacturer with a digit
            "60GV0FS1",
            "6DGV0FS1",
            "680V0FS1",
            "68WV0FS1",
            "68G10FS1",
            # Longer or shorter
            "68GV0FS12",
            "68GV0FS",
        ],
    )
    def test_none(self, text):
        assert find_recorder_names(text) == []


class TestTimesAfterJanFirst:
    @pytest.mark.parametrize(
        ("text", "times"),
        [
            ("1_DEHYL_260101_143012", ["143012"]),
            ("1_DEHYL_260102_1430", ["1430"]),
            # Six digits have their year: 20:15 is a time after them
            ("1_DEHYL_260101_2015", ["2015"]),
            ("Flight 01.01. 1430", ["1430"]),
            ("1_DEHYL_260101", []),
            # Any other day is reported itself, with its time taken out
            ("1_DEHYL_260816_1430", []),
            # No times: a year, a height, a pressure, and what names no day
            ("EDDS - EDDF 01/01 2026", []),
            ("01/2026 2027", []),
            ("Flight 01.01. 1500 ft", []),
            ("KW01 1013 hPa", []),
            ("KW01 1430", []),
        ],
    )
    def test_found(self, text, times):
        assert find_times_after_jan_first(text) == times
        # The rewrite takes out what the check reports, and nothing else
        left = without_spans(text, stray_date_spans(text))
        assert find_times_after_jan_first(left) == []
        if not times and "0816" not in text:
            assert left == text


class TestHolidayGaps:
    @pytest.mark.parametrize(
        "holiday",
        [
            "July Fourth",
            "July 4th",
            "Nikolausflug",
            "3. Advent",
            "zweiter Advent",
            "Adventssonntag",
            "Walpurgisnacht",
            "Walpurgis Night",
            "Groundhog Day",
        ],
    )
    def test_found_and_stripped(self, holiday):
        assert find_holiday_tokens(f"Flight {holiday} EDDS") == [holiday]
        assert strip_dates(f"EDDS {holiday}") == "EDDS"

    def test_nikolaus_alone_is_a_name(self):
        assert find_holiday_tokens("Flight with Nikolaus") == []


class TestUnicodeForms:
    @pytest.mark.parametrize(
        "text",
        [
            "2026\u221208\u221216",  # minus signs
            "2026\uff0f08\uff0f16",  # fullwidth slashes
            "\uff12\uff10\uff12\uff16-08-16",  # fullwidth digits
            "2026\u204408\u204416",  # fraction slashes
        ],
    )
    def test_the_check_reports_them(self, text):
        assert find_date_tokens(text, skip_near_jan_first=True) == [text]

    def test_a_character_that_shows_nothing_splits_no_date(self):
        """A zero-width space left "16." of the date behind (regression)."""
        text = "Flight 16.\u200b08.2026 EDDS"

        assert find_date_tokens(text, skip_near_jan_first=True) == ["16.08.2026"]
        spans = stray_date_spans(text)
        assert [text[a:b] for a, b in spans] == ["16.\u200b08.2026"]
        assert strip_dates(text) == "Flight EDDS"
        assert find_partial_date_tokens("Flight 16.\u00ad08.") == ["16.08."]
        assert find_time_tokens("Flight 14:\u200b30") == ["14:30"]

    @pytest.mark.parametrize(
        "mark",
        [
            "\u200e",
            "\u200f",
            "\u061c",
            "\u202a",
            "\u2066",
            "\u180e",
            "\u034f",
            # Default ignorable, though no format characters
            "\ufe0f",
            "\u180b",
            "\u17b4",
            "\u3164",
            "\u115f",
            "\U000e0100",
        ],
    )
    def test_a_direction_mark_splits_no_date(self, mark):
        """Windows writes left-to-right marks into the dates it formats."""
        text = f"Home strip {mark}16{mark}/{mark}08{mark}/{mark}2026 - Farm"

        assert find_date_tokens(text, skip_near_jan_first=True) != []
        assert strip_dates(text) == "Home strip - Farm"
        assert find_time_tokens(f"Flight 14{mark}:30") == ["14:30"]

    def test_the_invisible_characters_are_those_of_unicode(self):
        """The format characters of the unicodedata of the running Python,
        and besides them only marks, fillers and code points not assigned
        (the rest of the tags' block): no digit, punctuation or space."""
        format_characters = {
            c
            for c in map(chr, range(sys.maxunicode + 1))
            if unicodedata.category(c) == "Cf"
        }
        assert format_characters <= _INVISIBLE
        assert {unicodedata.category(c) for c in _INVISIBLE - format_characters} <= {
            "Mn",
            "Lo",
            "Cn",
        }

    def test_a_roman_month_with_a_hyphen_or_a_slash(self):
        assert find_partial_date_tokens("Flug 16-VIII") == ["16-VIII"]
        assert strip_dates("EDDS 16/VIII") == "EDDS"
        # After a hyphen it is part of a type
        assert strip_dates("Mk-16-II") == "Mk-16-II"


class TestDatesThatPassedTheCheck:
    """Dates the check, the rewrite and the site's names let through
    (regression): DIN 5008 spaces, the abbreviations of other languages,
    weeks with the number first, a weekday stuck to the day, bare hours."""

    @pytest.mark.parametrize(
        "date", ["16. 8. 26", "1. 9. 26", "16. 08. 26", "16.8. 2026", "16. 8.2026"]
    )
    def test_spaces_after_the_dots(self, date):
        text = f"Home strip {date} EDDS"
        assert find_date_tokens(text, skip_near_jan_first=True) == [date]
        assert strip_dates(f"Home strip Sa. {date}") == "Home strip"

    @pytest.mark.parametrize("day_month", ["16. 8.", "16. 08.", "1. 9."])
    def test_spaces_after_the_dots_without_the_year(self, day_month):
        assert find_partial_date_tokens(f"Flug {day_month}") == [day_month]
        assert strip_dates(f"Flug {day_month} EDDS") == "Flug EDDS"

    def test_spaces_after_the_dots_of_january_first_pass(self):
        assert find_date_tokens("1. 1. 26", skip_near_jan_first=True) == []
        assert find_partial_date_tokens("Flug 1. 1.") == []

    @pytest.mark.parametrize(
        "text", ["firmware 12. 10.", "Leg 2. 3", "Seite 2.3", "COM 118. 30"]
    )
    def test_spaces_after_the_dots_of_no_date(self, text):
        assert find_partial_date_tokens(text) == []
        assert strip_dates(text) == text

    @pytest.mark.parametrize(
        ("text", "date"),
        [
            ("Casa 16 ago 2026", "16 ago 2026"),
            ("vuelo 16 dic 2026", "16 dic 2026"),
            ("vuelo 16 ene 2026", "16 ene 2026"),
            ("voo 16 fev 2026", "16 fev 2026"),
            ("volo 16 ott 2026", "16 ott 2026"),
            ("vlucht 16 mrt 2026", "16 mrt 2026"),
            ("lot 16 kwi 2026", "16 kwi 2026"),
            ("let 16 srp 2026", "16 srp 2026"),
            # The words of English and German as well, with a day and a year
            ("voo 16 out 2026", "16 out 2026"),
            ("voo 16 de out de 2026", "16 de out de 2026"),
            ("volo 16 set 2026", "16 set 2026"),
            ("volo 16 mag 2026", "16 mag 2026"),
            ("lot 16 sie 2026", "16 sie 2026"),
        ],
    )
    def test_abbreviated_months_of_other_languages(self, text, date):
        assert find_date_tokens(text, skip_near_jan_first=True) == [date]
        assert strip_dates(text) == text.split(" ", 1)[0]

    @pytest.mark.parametrize(
        "day_month", ["16 ago", "16 lug", "16 mrt", "16 kwi", "16 sie", "16 srp"]
    )
    def test_abbreviated_months_without_the_year(self, day_month):
        assert find_partial_date_tokens(f"Lot {day_month}") == [day_month]
        assert strip_dates(f"Lot {day_month}") == "Lot"

    @pytest.mark.parametrize(
        "text",
        [
            "3 out of 5",
            "2 mag check",
            "L mag 2000 rpm",
            "4 LED lights",
            "set 2000 rpm",
            "Kommen Sie 2026 wieder",
            "Sie 2026",
            "Gen 2026",
            "out 2026",
        ],
    )
    def test_abbreviations_that_are_words(self, text):
        assert find_date_tokens(text) == []
        assert find_partial_date_tokens(text) == []
        assert strip_dates(text) == text

    @pytest.mark.parametrize(
        "week",
        [
            "33. KW",
            "33.KW",
            "33. Woche",
            "Woche 33",
            "Kalenderwoche 33",
            "semaine 33",
            "semana 33",
            "settimana 33",
            "tydzień 33",
            "týden 33",
            "teden 33",
        ],
    )
    def test_weeks(self, week):
        assert find_partial_date_tokens(f"Home strip {week}") == [week]
        assert strip_dates(f"Home strip {week}") == "Home strip"

    def test_a_week_with_its_year(self):
        assert find_date_tokens("Woche 33 2026", skip_near_jan_first=True) == [
            "Woche 33 2026"
        ]

    @pytest.mark.parametrize("text", ["Motor 50 KW", "100 kW", "1. KW", "Woche 1"])
    def test_no_week_or_the_first(self, text):
        assert find_partial_date_tokens(text) == []

    @pytest.mark.parametrize(
        ("text", "found", "kept"),
        [
            ("Trip Sat16Aug", "Sat16Aug", "Trip"),
            ("Trip FRI16AUG", "FRI16AUG", "Trip"),
            ("Flug Sa16Mai", "Sa16Mai", "Flug"),
            ("EDDS Sat16Aug EDDF", "Sat16Aug", "EDDS EDDF"),
        ],
    )
    def test_a_weekday_stuck_to_the_day(self, text, found, kept):
        assert find_partial_date_tokens(text) == [found]
        assert strip_dates(text) == kept

    def test_a_weekday_stuck_to_a_date_with_its_year(self):
        assert strip_dates("EDDS FRI16AUG26") == "EDDS"

    @pytest.mark.parametrize("text", ["Do27", "DO27", "MI8", "Thesat16Aug"])
    def test_no_weekday_before_a_day(self, text):
        assert strip_dates(text) == text

    @pytest.mark.parametrize(
        "hours",
        [
            "12Z-14Z",
            "12-14Z",
            "12Z - 14Z",
            "12 UTC-14 UTC",
            "12Z to 14Z",
            "1230-14Z",
            "12:30-14Z",
        ],
    )
    def test_a_range_of_bare_hours(self, hours):
        """The end stayed: "Flight -14Z"."""
        assert find_time_tokens(f"Flight {hours}") == [hours]
        assert strip_dates(f"Flight {hours}") == "Flight"

    @pytest.mark.parametrize("hour", ["14h", "14 h", "09h", "14Z", "14UTC", "14 UTC"])
    def test_bare_hours(self, hour):
        assert find_time_tokens(f"Oma {hour}") == [hour]
        assert strip_dates(f"1_DEHYL_{hour}") == "1_DEHYL"

    @pytest.mark.parametrize(
        "text",
        [
            "2h flight",
            "1h30",
            "1013 hPa",
            "10 hPa",
            "24h",
            "R44 heli",
            "14hPa",
            # An airport in the US
            "21H Skyline Seaplane Base",
        ],
    )
    def test_no_hours(self, text):
        assert find_time_tokens(text) == []

    @pytest.mark.parametrize(
        "holiday",
        ["Pfingstsamstag", "Bastille Day", "Nationalfeiertag", "Ferragosto", "Wigilia"],
    )
    def test_holidays(self, holiday):
        assert find_holiday_tokens(f"Oma {holiday} EDDS") == [holiday]
        assert strip_dates(f"EDDS {holiday}") == "EDDS"


class TestShapesThatStillPassed:
    """Dates, weeks, seasons and times the check and the names let through."""

    @pytest.mark.parametrize(
        "text",
        [
            "Trip - KW33",
            "EDDS-KW33",
            "KW33 > Sylt",
            # A week that is an airport, but with no code on the other side
            "KW05 - Sylt",
            "Trip - KW05",
        ],
    )
    def test_a_week_at_a_route_side_is_a_week(self, text):
        week = find_partial_date_tokens(text)
        assert len(week) == 1
        assert week[0].startswith("KW")
        assert "KW" not in (strip_dates(text) or "")

    @pytest.mark.parametrize("text", ["KW05 - KW22", "KW22 \u2192 EDDF", "EDDF/KW45"])
    def test_weeks_that_are_airports_at_a_route_side(self, text):
        assert find_partial_date_tokens(text) == []
        assert strip_dates(text) == text

    @pytest.mark.parametrize(
        ("text", "found"),
        [
            ("Trip Summer '26", "Summer '26"),
            ("Trip Sommer26", "Sommer26"),
            ("Trip summer2026", "summer2026"),
            ("Trip Q3/26", "Q3/26"),
            ("Trip Q3-26", "Q3-26"),
            ("Trip 3Q26", "3Q26"),
            ("Trip H2/26", "H2/26"),
            ("Trip 2H/26", "2H/26"),
            ("Trip 2H 2026", "2H 2026"),
            ("Trip Spätsommer 2026", "Spätsommer 2026"),
            ("Vol été 2026", "été 2026"),
            ("Vuelo verano 2026", "verano 2026"),
            ("Volo estate 2026", "estate 2026"),
            ("Vlucht zomer 2026", "zomer 2026"),
            ("Lot lato 2026", "lato 2026"),
        ],
    )
    def test_seasons_quarters_and_halves(self, text, found):
        assert find_partial_date_tokens(text) == [found]
        assert strip_dates(text) == text.split()[0]

    @pytest.mark.parametrize(
        "text",
        [
            "Trip Winter '26",
            "Trip 1Q26",
            "Trip 1H 2026",
            "Vol hiver 2026",
            "Lot zima 2026",
        ],
    )
    def test_the_first_quarter_and_the_winter_are_reported_too(self, text):
        assert find_partial_date_tokens(text) == [text.partition(" ")[2]]
        assert strip_dates(text) == text.split()[0]

    @pytest.mark.parametrize(
        "text", ["Flight 1H30", "Flight 2H26", "H125", "Summer 26 kt", "Q400"]
    )
    def test_no_season_or_half(self, text):
        assert find_partial_date_tokens(text) == []
        assert strip_dates(text) == text

    @pytest.mark.parametrize(
        "time", ["14H30", "9H30", "14H30Z", "930am", "0930a", "1130pm", "1030 AM"]
    )
    def test_times(self, time):
        assert find_time_tokens(f"Vol {time} EDDS") == [time]
        assert strip_dates(f"Vol {time}") == "Vol"

    @pytest.mark.parametrize(
        "text", ["Flight 1h30", "Flight 3H15", "Exit 115a", "N930a"]
    )
    def test_durations_and_names_are_no_times(self, text):
        assert find_time_tokens(text) == []
        assert strip_dates(text) == text

    def test_a_range_of_compact_times(self):
        assert strip_dates("Flight 1130 am-1230 pm") == "Flight"

    @pytest.mark.parametrize(
        ("text", "kept"),
        [
            ("Rep augusztus 16.", "Rep"),
            ("Rep augusztus 16-án EDDS", "Rep EDDS"),
            ("Vuelo agosto 16", "Vuelo"),
            ("Vuelo agosto 16, 2026", "Vuelo"),
            ("Flug Mai 16, 2026", "Flug"),
        ],
    )
    def test_the_month_first_in_other_languages(self, text, kept):
        assert strip_dates(text) == kept

    def test_the_month_first_with_the_year_is_reported_whole(self):
        assert find_date_tokens("Vuelo agosto 16, 2026") == ["agosto 16, 2026"]
        assert find_partial_date_tokens("Rep augusztus 16-án") == ["augusztus 16-án"]

    @pytest.mark.parametrize("text", ["Mars 2 crater", "Juli 5", "Mai 16:30"])
    def test_a_short_month_first_without_the_year_stays(self, text):
        assert find_partial_date_tokens(text) == []

    def test_no_month_first_before_a_decimal(self):
        # "16.5" is the day and the month of its own
        assert find_partial_date_tokens("agosto 16.5") == ["16.5"]

    @pytest.mark.parametrize(
        ("text", "weekday"),
        [
            ("Vol lun. 16 août 2026", "lun"),
            ("Vuelo sáb 16 ago 2026", "sáb"),
            ("Vol 16.08.2026 (sam.)", "sam"),
            ("Volo 16.08.2026 dom", "dom"),
            ("Voo seg 16.08.2026", "seg"),
            ("Vlucht za 16 aug 2026", "za"),
            ("Let po 16. 8. 2026", "po"),
            ("Lot sob. 16.08.2026", "sob"),
            ("Repülés 2026. augusztus 16., sze", "sze"),
        ],
    )
    def test_weekday_abbreviations_of_other_languages(self, text, weekday):
        assert strip_dates(text) == text.split()[0]
        jan_first = (
            text.replace("16", "01", 1).replace("ago", "jan").replace("août", "janvier")
        )
        assert weekday in find_partial_date_tokens(jan_first.replace(".08.", ".01."))

    def test_an_abbreviation_of_another_language_stuck_to_a_day_stays(self):
        assert find_partial_date_tokens("lun16") == []

    @pytest.mark.parametrize(
        ("text", "kept"),
        [
            ("SZG - VIE 16.08.2026", "SZG - VIE"),
            ("Trip 2026-08-16 VIE", "Trip VIE"),
            ("Lajes TER 16.08.2026", "Lajes TER"),
            ("Bedford MA 16 Aug 2026", "Bedford MA"),
            ("Fargo, ND 2026-08-16", "Fargo, ND"),
            ("Pretoria ZA 16.08.2026", "Pretoria ZA"),
        ],
    )
    def test_codes_in_capitals_are_no_abbreviations_of_other_languages(
        self, text, kept
    ):
        """An airport, a state or a country as often (regression)."""
        assert strip_dates(text) == kept

    @pytest.mark.parametrize(
        "text",
        [
            "Trip 16./17.08.2026",
            "Trip 16. \u2013 18. 8. 2026",
            "Trip 16. u. 17. 8.",
            "Trip KW33/26",
            "Trip KW 33-34",
            "Trip KW-33",
            "Trip KW_33",
            "Trip hét 33",
            "Trip 33. hét",
            "Trip 33. týden",
            "Trip 2026.228",
            "Trip 2026228",
            "Trip 2026/228",
            "Trip August the 16th",
            "Trip August the 16th, 2026",
            "Trip 08/16/'26",
        ],
    )
    def test_nothing_is_left(self, text):
        assert strip_dates(text) == "Trip"
        assert find_date_tokens(text, skip_near_jan_first=True) + (
            find_partial_date_tokens(text)
        )

    @pytest.mark.parametrize(
        "text", ["Trip KW01/26", "Trip 2026.002", "Trip 2026001", "Trip 01/01/'26"]
    )
    def test_january_first_passes_the_check(self, text):
        assert find_date_tokens(text, skip_near_jan_first=True) == []
        assert find_partial_date_tokens(text) == []

    @pytest.mark.parametrize(
        "text", ["firmware 2026.228", "Height 2026.2281", "May the 2 of us", "KW01-02"]
    )
    def test_what_stays(self, text):
        if text == "KW01-02":
            # A range of weeks is no week of January 1st
            assert find_partial_date_tokens(text) == [text]
        else:
            assert strip_dates(text) == text

    @pytest.mark.parametrize(
        "text",
        [
            "Moved to 00:00:00 UTC",
            "Charterware at 12:00AM",
            "Start at T00:00Z",
            "12am",
            "2026-01-01T00:00:00Z",
        ],
    )
    def test_midnight_only_when_asked(self, text):
        assert find_time_tokens(text)
        assert find_time_tokens(text, skip_midnight=True) == []

    @pytest.mark.parametrize("text", ["00:00 +02:00", "12:30AM", "00:30", "12 pm"])
    def test_no_midnight(self, text):
        assert find_time_tokens(text, skip_midnight=True) == [text]


class TestShapesThatPassedTheBuild:
    """Dates the build and the check let through until 2026-10-26."""

    @pytest.mark.parametrize(
        ("text", "kept", "found"),
        [
            ("Wiese Sa 16 - Farm Nord", "Wiese - Farm Nord", "Sa 16"),
            ("Strip A Mon 16 - Farm", "Strip A - Farm", "Mon 16"),
            ("Strip A Sat. 16th - Farm", "Strip A - Farm", "Sat. 16th"),
            ("Trip Sa., 16.", "Trip", "Sa., 16."),
            ("Trip Fri 13th", "Trip", "Fri 13th"),
            ("Trip SAT 16", "Trip", "SAT 16"),
            ("Trip Di 16", "Trip", "Di 16"),
            ("Trip Do., 16.", "Trip", "Do., 16."),
            ("Trip So. 16", "Trip", "So. 16"),
            ("Trip So 16th", "Trip", "So 16th"),
            ("Vuelo dom. 16", "Vuelo", "dom. 16"),
            ("Let po 16.", "Let", "po 16."),
        ],
    )
    def test_an_abbreviated_weekday_with_a_day(self, text, kept, found):
        """With the year of the flight it names the day."""
        assert strip_dates(text) == kept
        assert find_partial_date_tokens(text) == [found]
        assert without_spans(text, stray_date_spans(text)) == kept

    @pytest.mark.parametrize(
        "text",
        [
            # A Dornier, a Mil, English and Italian, stuck together
            "Flight in the Do 27",
            "Mi 8 crew",
            "So 16 of us",
            "Vuelo dom 16",
            "volo di 16 anni",
            "Code SAT16",
            # A month after it makes it the date's
            "Trip Sat 16 Aug",
        ],
    )
    def test_an_abbreviation_and_a_number_that_stay_or_go_with_a_date(self, text):
        found = find_partial_date_tokens(text)
        if text.endswith("Aug"):
            assert found == ["Sat 16 Aug"]
        else:
            assert found == []
            assert strip_dates(text) == text

    @pytest.mark.parametrize(
        "date",
        [
            "16,08,2026",
            "16;08;2026",
            "16:08:2026",
            "16|08|2026",
            "16·08·2026",
            "16•08•2026",
            "16・08・2026",
            "16'08'2026",
            "16~08~2026",
            "08,16,2026",
            "2026:08:16",
            "2026|08|16",
            "2026年8月16日",
            "2026 年 8 月 16 日",
            "2026年8月16号",
            "2026년 8월 16일",
        ],
    )
    def test_dates_with_other_marks(self, date):
        assert strip_dates(f"EDDS {date} EDDP") == "EDDS EDDP"
        assert find_date_tokens(f"EDDS {date}", skip_near_jan_first=True) == [date]

    @pytest.mark.parametrize(
        "date", ["01,01,2026", "2026|01|02", "2026年1月1日", "2026년 1월 2일"]
    )
    def test_january_first_with_other_marks_passes_the_check(self, date):
        assert find_date_tokens(date, skip_near_jan_first=True) == []
        assert strip_dates(f"EDDS {date}") == "EDDS"

    @pytest.mark.parametrize("text", ["List 1,2,2000", "List 1;2;2000"])
    def test_numbers_with_other_marks_that_are_no_date(self, text):
        assert strip_dates(text) == text

    @pytest.mark.parametrize(
        ("text", "found"),
        [
            ("EDDS 16-8", "16-8"),
            ("EDDS 25-7", "25-7"),
            ("1_DEHYL_16_8", "16_8"),
            ("Trip 16 8 26", "16 8 26"),
            ("Trip 8 16 26 EDDS", "8 16 26"),
            ("Flug 8月16日", "8月16日"),
            ("비행 8월 16일", "8월 16일"),
            ("Flug 2026年8月", "2026年8月"),
            ("Dresden Okt 3", "Okt 3"),
            ("Flug Okt. 3.", "Okt. 3."),
            ("Flug März 3", "März 3"),
            ("Flug mrz 12", "mrz 12"),
        ],
    )
    def test_parts_of_dates(self, text, found):
        assert find_partial_date_tokens(text) == [found]
        assert found not in (strip_dates(text) or "")

    @pytest.mark.parametrize(
        "text",
        [
            # A range goes up, and a day of one digit is a month as often
            "Leg 8-16",
            "EDDS 12-8",
            "PA-28-16",
            "Wind 16-8kt",
            "RWY 27-9",
            # A row of numbers, a unit, two numbers of one digit
            "1 2 3 4 5 6 7 8 9 10 11 12 13",
            "Wind 16 8 26 kt",
            "Leg 1 2 26",
            # The month alone, and a month that is a name
            "Flug 8月",
            "Juli 5",
            "Mai 16 EDDS",
        ],
    )
    def test_what_stays(self, text):
        assert find_partial_date_tokens(text) == []
        if any(c.isalpha() for c in text):
            assert strip_dates(text) == text

    def test_january_first_parts_pass_the_check(self):
        assert find_partial_date_tokens("Flug 1月2日 EDDS 2026年1月") == []

    @pytest.mark.parametrize("time", ["14h30m", "14h30min", "9h30m"])
    def test_hours_and_minutes_with_their_letters(self, time):
        assert find_time_tokens(f"Vol {time} EDDS") == [time]
        assert strip_dates(f"Vol {time}") == "Vol"

    def test_a_duration_with_its_letters_stays(self):
        assert strip_dates("Flight 1h30m") == "Flight 1h30m"

    @pytest.mark.parametrize(
        ("text", "kept"),
        [
            ("DA20-2608", "DA20"),
            ("DA40-0816", "DA40"),
            ("PA-28-1608", "PA-28"),
            ("1_DEAGJ_DA20-2608", "1_DEAGJ_DA20"),
            # After the letters of a variant, and with the time after it
            # (regression: the type published them)
            ("DA40NG-1608", "DA40NG"),
            ("PA-28R-1608", "PA-28R"),
            ("A320NEO-1208", "A320NEO"),
            ("DA20-2608-1430", "DA20"),
            # With a hyphen or a slash between them, and with the year after
            # them (regression: the type published them)
            ("DA20-16-08", "DA20"),
            ("DA20-16/08", "DA20"),
            ("DA20-16-8", "DA20"),
            ("DA20-1608-26", "DA20"),
            ("DA20-0816-2026", "DA20"),
        ],
    )
    def test_a_day_and_month_after_an_aircraft_type(self, text, kept):
        assert strip_dates(text) == kept
        assert find_partial_date_tokens(text) == [text[len(kept) :]]
        assert strip_dates(f"Trip {text} EDDS") == f"Trip {kept} EDDS"

    @pytest.mark.parametrize(
        "text",
        [
            "B737-8200",
            "A350-1000",
            "EDDS-1608",
            "PA-28-181",
            "C172-1430",
            "ASW-27-18",
            "LS8-18",
            # A range goes up
            "DA20-8-16",
        ],
    )
    def test_types_and_codes_with_four_digits_stay(self, text):
        assert strip_dates(text) == text
        assert find_partial_date_tokens(text) == []

    @pytest.mark.parametrize(
        "text", ["DA40-0101", "DA40-0101-1430", "DA40-01-01", "DA40-0101-26"]
    )
    def test_a_type_with_january_first_passes_the_check(self, text):
        assert find_partial_date_tokens(text) == []

    @pytest.mark.parametrize(
        ("text", "date"),
        [
            ("Flyg 16 augusti 2026", "16 augusti 2026"),
            ("Fly 16. marts 2026", "16. marts 2026"),
            ("Fly 16. desember 2026", "16. desember 2026"),
            ("Lento 16. elokuuta 2026", "16. elokuuta 2026"),
            ("Полёт 16 августа 2026", "16 августа 2026"),
            ("Полёт 16 августа 2026 \u0433.", "16 августа 2026 \u0433."),
            # Russian abbreviated (regression: published as written)
            ("Полёт 16 авг 2026", "16 авг 2026"),
            ("Полёт 16 сент. 2026", "16 сент. 2026"),
            ("Полёт 16 Дек 2026", "16 Дек 2026"),
        ],
    )
    def test_more_languages(self, text, date):
        assert strip_dates(text) == text.split()[0]
        assert find_date_tokens(text) == [date]

    @pytest.mark.parametrize(
        "text",
        ["Flyg 16 augusti", "Lento 16. elokuuta", "Полёт 16 марта", "Полёт 16 авг"],
    )
    def test_more_languages_without_the_year(self, text):
        assert strip_dates(text) == text.split()[0]

    @pytest.mark.parametrize("unit", ["1. ", "16.08 ", "v 12.10 ", "2026.08 "])
    def test_a_long_run_of_numbers_after_a_version_word_is_linear(self, unit):
        def run(text):
            strip_dates(text)
            find_partial_date_tokens(text)

        # A version word was searched for in all of the text before every
        # number: 24 KB of "1. " took 17 s
        ratio = growth(run, lambda size: unit * (size // len(unit)), 1_000)
        assert ratio < LINEAR_GROWTH

    @pytest.mark.parametrize("unit", ["Sa 16 ", "16-8 ", "16 8 26 ", "8月16日 "])
    def test_a_long_run_of_the_new_shapes_is_linear(self, unit):
        ratio = growth(strip_dates, lambda size: unit * (size // len(unit)), 1_000)
        assert ratio < LINEAR_GROWTH


class TestYearFirstAndTheNordicLanguages:
    """The year before a month or a season, the weekdays and seasons of the
    languages of the Nordic months and Russian, and the endings of a day in
    a date passed the rewrite and the check (regression)."""

    @pytest.mark.parametrize(
        ("text", "date"),
        [
            ("EDAQ 2024 August", "2024 August"),
            ("EDDS 2026 Aug", "2026 Aug"),
            ("EDDS 2026-August", "2026-August"),
            ("EDDS 2026 Mai", "2026 Mai"),
            ("EDDS 2026 März", "2026 März"),
            ("EDDS 2026 août", "2026 août"),
            ("EDDS 2026. augusztus", "2026. augusztus"),
            ("Полёт 16-\u0433\u043e августа 2026", "16-\u0433\u043e августа 2026"),
            ("Lot 16-go sierpnia 2026", "16-go sierpnia 2026"),
            ("Flug 16ter Oktober 2026", "16ter Oktober 2026"),
            ("Flight 16ten August 2026", "16ten August 2026"),
            # With the separators of the year first in English, the ending
            # of a Hungarian day, a range of months and a month of a year
            ("EDDS 2026-Mai-16", "2026-Mai-16"),
            ("EDDS 2026. augusztus 16-án", "2026. augusztus 16-án"),
            ("EDDS 2026. márc. 16.", "2026. márc. 16."),
            ("EDDS 2026 Jan/Feb", "2026 Jan/Feb"),
            ("EDDS 2026 Juli/August", "2026 Juli/August"),
            ("EDDS 2026 augusztusában", "2026 augusztusában"),
            ("Lento elokuussa 2026", "elokuussa 2026"),
            # Stuck to the year, after a comma, with a range of days after
            # the year first and the other cases of a month (regression)
            ("EDDS Aug2026", "Aug2026"),
            ("EDDS Mai2026", "Mai2026"),
            ("EDDS 2026, August", "2026, August"),
            ("EDDS 2026 Aug 16-18", "2026 Aug 16-18"),
            ("EDDS 2026. augusztus 16-18.", "2026. augusztus 16-18."),
            ("EDDS 2026 augusztusban", "2026 augusztusban"),
            ("EDDS 2026. augusztusi", "2026. augusztusi"),
            ("Lot sierpniu 2026", "sierpniu 2026"),
            ("Let srpnu 2026", "srpnu 2026"),
            ("Let auguste 2026", "auguste 2026"),
            ("Let avgustu 2026", "avgustu 2026"),
        ],
    )
    def test_the_check_reports_the_dates(self, text, date):
        assert find_date_tokens(text, skip_near_jan_first=True) == [date]
        assert strip_dates(text) == text.split()[0]

    @pytest.mark.parametrize(
        ("text", "date"),
        [
            ("Flug_2026_Mai", "2026_Mai"),
            ("EDDS_2026_August", "2026_August"),
            ("EDDS_2026_Aug_16", "2026_Aug_16"),
            ("EDDS_2026_augusztus_16_DA40", "2026_augusztus_16"),
        ],
    )
    def test_the_year_first_after_an_underscore(self, text, date):
        """As a file name has it, and "Flug_Mai_2026" the other way round:
        the year after an underscore passed the check (regression)."""
        assert find_date_tokens(text, skip_near_jan_first=True) == [date]
        assert date not in (strip_dates(text) or "")

    @pytest.mark.parametrize(
        ("text", "part"),
        [
            ("EDDS 2026 Sommer", "2026 Sommer"),
            ("EDDS 2026 Summer", "2026 Summer"),
            ("EDDS 2026_Sommer", "2026_Sommer"),
            ("EDDS 2026. nyár", "2026. nyár"),
            ("EDDS sommar 2026", "sommar 2026"),
            ("EDDS sommeren 2026", "sommeren 2026"),
            ("EDDS kesällä 2026", "kesällä 2026"),
            ("EDDS лето 2026", "лето 2026"),
            ("EDDS летом 2026", "летом 2026"),
            ("Полёт 1-\u0433\u043e мая", "1-\u0433\u043e мая"),
            ("Полёт 16-\u0435 августа", "16-\u0435 августа"),
            ("Lot 16-go sierpnia", "16-go sierpnia"),
            ("Flug 16ter August", "16ter August"),
            ("EDDS 2026 nyarán", "2026 nyarán"),
            ("EDDS 2026 tavaszán", "2026 tavaszán"),
            ("Lot latem 2026", "latem 2026"),
            ("конец лета 2026", "лета 2026"),
            ("Полёт летом 2026 года", "летом 2026 года"),
            ("EDDS Summer, 2026", "Summer, 2026"),
            # Regressions: the genitives of Polish, and the seasons of
            # Czech, Slovak and Slovenian
            ("koniec wiosny 2026", "wiosny 2026"),
            ("EDDS jesieni 2026", "jesieni 2026"),
            ("EDDS létě 2026", "létě 2026"),
            ("EDDS jaře 2026", "jaře 2026"),
            ("EDDS podzim 2026", "podzim 2026"),
            ("EDDS lete 2026", "lete 2026"),
            ("EDDS jeseň 2026", "jeseň 2026"),
            ("EDDS poleti 2026", "poleti 2026"),
            ("EDDS spomladi 2026", "spomladi 2026"),
            # Regressions: the other cases of Polish and Finnish
            ("EDDS lecie 2026", "lecie 2026"),
            ("EDDS wiosnę 2026", "wiosnę 2026"),
            ("EDDS wiośnie 2026", "wiośnie 2026"),
            ("Lento kesänä 2026", "kesänä 2026"),
            ("EDDS kesän 2026", "kesän 2026"),
        ],
    )
    def test_the_check_reports_the_parts(self, text, part):
        assert find_partial_date_tokens(text) == [part]
        assert strip_dates(text) == text.split()[0]

    @pytest.mark.parametrize(
        "text",
        [
            "EDDS 2026 Jan",
            "EDDS 2026 Jan 1-2",
            "EDDS styczniu 2026",
        ],
    )
    def test_january_passes_the_check(self, text):
        assert find_date_tokens(text, skip_near_jan_first=True) == []
        assert find_partial_date_tokens(text) == []
        assert strip_dates(text) == "EDDS"

    @pytest.mark.parametrize(
        "part",
        [
            "2026 Winter",
            "vinter 2026",
            "зима 2026",
            "зимой 2026",
            "zimą 2026",
            "2026 telén",
            "télen 2026",
            "zimy 2026",
            "zimě 2026",
            "pozimi 2026",
            "zimie 2026",
            "talvena 2026",
        ],
    )
    def test_the_check_reports_the_winter(self, part):
        assert find_partial_date_tokens(f"EDDS {part}") == [part]
        assert strip_dates(f"EDDS {part}") == "EDDS"

    def test_a_range_of_months_after_a_year_is_no_january(self):
        """A year with a range of months after it ("2026 Jan/Feb") passed the
        check and lost only its first month (regression)."""
        assert find_date_tokens("EDDS 2026 Dez/Jan", skip_near_jan_first=True) == [
            "2026 Dez/Jan"
        ]

    def test_a_range_of_days_after_a_year_is_no_january(self):
        """A range of days after a month with the year first ("2026 Jan
        1-20") passed the check, and kept its last day (regression)."""
        assert find_date_tokens("EDDS 2026 Jan 1-20", skip_near_jan_first=True) == [
            "2026 Jan 1-20"
        ]
        assert strip_dates("EDDS 2026 Jan 1-20 EDDM") == "EDDS EDDM"

    @pytest.mark.parametrize(
        "text", ["EDDS leto 2026", "EDDS konec léta 2026", "Lot lata 2020"]
    )
    def test_a_year_named_as_one_stays(self, text):
        """Slovenian "leto 2026" is the year 2026, and so are Czech "léta"
        and Polish "lata", which are summer as well."""
        assert strip_dates(text) == text
        assert find_partial_date_tokens(text) == []

    def test_a_month_of_a_year_in_polish(self):
        assert strip_dates("Lot w sierpniu 2026") == "Lot w"

    def test_a_month_of_a_year_in_russian(self):
        assert find_date_tokens("Полёт в августе 2026 года") == ["августе 2026 года"]
        assert strip_dates("Полёт в августе 2026 года") == "Полёт в"

    @pytest.mark.parametrize(
        ("text", "date"),
        [
            # Regressions: the word for the year between the year and the
            # month, in Polish, Russian, Czech and Hungarian ...
            ("EDDS 2026 r. sierpień", "2026 r. sierpień"),
            ("EDDS 2026 roku sierpień", "2026 roku sierpień"),
            ("EDDS 2026 R. SIERPIEŃ", "2026 R. SIERPIEŃ"),
            ("EDDS 2026 \u0433. август", "2026 \u0433. август"),
            ("EDDS 2026\u0433. август", "2026\u0433. август"),
            ("EDDS 2026 года август", "2026 года август"),
            ("EDDS 2026 году август", "2026 году август"),
            ("EDDS 2026 \u0433., август", "2026 \u0433., август"),
            ("EDDS 2026 r. srpen", "2026 r. srpen"),
            ("EDDS 2026. év augusztus", "2026. év augusztus"),
            # ... between the month and the year, in Czech and Slovak ...
            ("EDDS srpen r. 2026", "srpen r. 2026"),
            ("EDDS srpnu roku 2026", "srpnu roku 2026"),
            ("EDDS auguste roku 2026", "auguste roku 2026"),
            ("EDDS 16. srpna roku 2026", "16. srpna roku 2026"),
            # ... and after the year, in Polish, which no longer leaves an
            # "r" behind
            ("EDDS 16 sierpnia 2026 r.", "16 sierpnia 2026 r."),
            ("EDDS sierpień 2026 roku", "sierpień 2026 roku"),
        ],
    )
    def test_a_word_for_the_year_goes_with_the_date(self, text, date):
        assert find_date_tokens(text, skip_near_jan_first=True) == [date]
        assert strip_dates(text) == "EDDS"

    @pytest.mark.parametrize(
        ("text", "part"),
        [
            ("EDDS 2026 r. lato", "2026 r. lato"),
            ("EDDS 2026 \u0433. лето", "2026 \u0433. лето"),
            ("EDDS lato 2026 r.", "lato 2026 r."),
            ("EDDS léto roku 2026", "léto roku 2026"),
        ],
    )
    def test_a_word_for_the_year_goes_with_the_season(self, text, part):
        assert find_partial_date_tokens(text) == [part]
        assert strip_dates(text) == "EDDS"

    @pytest.mark.parametrize(
        "text", ["EDDS 2026 r. styczeń", "EDDS 2026 \u0433. январь"]
    )
    def test_a_word_for_the_year_before_january_passes_the_check(self, text):
        assert find_date_tokens(text, skip_near_jan_first=True) == []
        assert strip_dates(text) == "EDDS"

    @pytest.mark.parametrize(
        "text", ["EDDS 2026 r.", "EDDS 2026 \u0433.", "Flug R. Smith"]
    )
    def test_a_word_for_the_year_alone_stays(self, text):
        assert strip_dates(text) == text

    @pytest.mark.parametrize(
        "text", ["EDDS 2026 Maier", "Cessna 2000 Mayfield", "EDDS 2026 Augustin"]
    )
    def test_a_year_before_a_word_stays(self, text):
        assert strip_dates(text) == text
        assert find_date_tokens(text, skip_near_jan_first=True) == []

    @pytest.mark.parametrize(
        "weekday",
        [
            "lördag",
            "lørdag",
            "fredag",
            "tirsdag",
            "lauantai",
            "sunnuntai",
            "суббота",
            "субботу",
            "воскресенье",
            # Their endings, and the words made of them (regression)
            "lördagen",
            "lördags",
            "lördagar",
            "lördagsflyg",
            "lørdagene",
            "søndagstur",
            "lauantaina",
            "lauantain",
            "lauantailento",
            "keskiviikkona",
            "keskiviikon",
            "пятницы",
            "субботний",
            "воскресный",
            # Regressions: a genitive after an ending, the days, and the
            # adjective in its cases
            "lördagens",
            "lördagarnas",
            "Søndagens",
            "субботам",
            "субботнего",
            "воскресном",
            # Regressions: a part of the day right after it, and the other
            # cases of Russian
            "lördagkväll",
            "fredagmorgon",
            "lørdagaften",
            "torsdagkveld",
            "пятнице",
            "субботе",
            "субботой",
            "воскресенью",
            "понедельником",
            "четверги",
            # Regressions: the other cases of the days
            "понедельников",
            "пятниц",
            "субботами",
            "воскресеньях",
        ],
    )
    def test_their_weekdays(self, weekday):
        assert find_weekday_tokens(f"Flyg {weekday} EDDS") == [weekday]
        assert strip_dates(f"EDDS {weekday}") == "EDDS"

    @pytest.mark.parametrize(
        "unit",
        [
            "2026 ",
            "2026 Q",
            "2026-Su",
            "2026 Jan/",
            "2026-Mai-",
            "lördags",
            "2026, ",
            "Aug2026",
            "2026 Aug 16-",
            "lördagens ",
        ],
    )
    def test_a_long_run_of_years_is_linear(self, unit):
        ratio = growth(strip_dates, lambda size: unit * (size // len(unit)), 1_000)
        assert ratio < LINEAR_GROWTH


class TestGapsInCoveredFamilies:
    """Spellings of dates and times the patterns covered in other forms
    only: the site published them and the check passed (regression)."""

    @pytest.mark.parametrize(
        "text",
        [
            "2026-0816",
            "2026_0816",
            "2026 0816",
            "2026/1608",
            "1608-2026",
            "0816 2026",
            "2026-0816 1430",
            "2026-0816T1430",
            "Aug. '26",
            "Sept. '26",
            "Okt. '26",
            "16 Aug. '26",
            "16 Aug '26",
            "16. Okt. '26",
            "vecka 33 2026",
            "v. 33 2026",
            "2026 v. 33",
        ],
    )
    def test_the_check_reports_the_dates(self, text):
        assert find_date_tokens(text, skip_near_jan_first=True) == [
            text.partition(" 1430")[0].partition("T1430")[0]
        ]
        assert strip_dates(f"strip {text}") == "strip"

    @pytest.mark.parametrize(
        "text",
        [
            "2026.0816",
            "1608.2026",
            "vecka 33",
            "veckan 33",
            "vecka33",
            "uge 33",
            "uke 33",
            "viikko 33",
            "viikolla 33",
            "vko 33",
            "Vko 33",
            "vko. 33",
            "33. uge",
            "33. viikko",
        ],
    )
    def test_the_check_reports_the_parts(self, text):
        assert find_partial_date_tokens(f"strip {text}") == [text]
        assert strip_dates(f"strip {text}") == "strip"

    @pytest.mark.parametrize(
        "text",
        [
            "kl. 1430",
            "kl 1430",
            "kl. 14.30",
            "kl 9.30",
            "Kl. 14:30",
            "klo 14.30",
            "klockan 14.30",
            "um 14.30",
            "um 1430",
            "um 14:30",
            "um 14 Uhr",
            "um 14.30 Uhr",
            "kl. 14.30-15.45",
        ],
    )
    def test_a_word_of_the_clock_makes_a_time(self, text):
        """The word goes with the time ("kl. 14:30" left "kl")."""
        assert find_time_tokens(f"strip {text}") == [text]
        assert strip_dates(f"strip {text}") == "strip"

    @pytest.mark.parametrize(
        "text",
        [
            "2026-0101",
            "2026-0103",
            "0101-2026",
            "0101 2026",
            "2026.0101",
            "vecka 1",
            "v. 1 2026",
            "2026 v. 01",
        ],
    )
    def test_january_first_passes_the_check(self, text):
        assert find_date_tokens(text, skip_near_jan_first=True) == []
        assert find_partial_date_tokens(text) == []
        assert strip_dates(f"strip {text}") != f"strip {text}"

    @pytest.mark.parametrize(
        "text",
        [
            "2026 0930 ft",
            "2026-1399",
            # A range of years, as in a copyright notice
            "2010-2012",
            # A registration, the color of a style, a version
            "N2026 1012",
            "N1012 2026",
            # A glider of a register that gives four digits (regression)
            "D-1012 2026",
            "D-1012-2026",
            "HB-0815_2026",
            "OE-1230/2026",
            "ASK 21 D-3112 2026 Windenstart",
            "1899-0816AB",
            "firmware 2024.1012",
            "v. 33",
            "v.12.2026",
            "Duke 33",
            "Flüge 33",
            "Dec. '80s",
            "Fuel 14.30",
            "um 14.30 Euro",
            "um 12.50 €",
            "um 1430 ft",
            "um 1.30 gestiegen",
            "KL 1430",
            "Kl. 10",
            "Album 1430",
            # Moscow Vnukovo by its IATA code, before a runway or a leg
            "EFHK to VKO 06",
            "VKO 12",
            "UUWW-VKO 2 legs",
        ],
    )
    def test_what_stays(self, text):
        assert strip_dates(f"strip {text}") == f"strip {text}"
        assert find_date_tokens(text) == []
        assert find_partial_date_tokens(text) == []
        assert find_time_tokens(text) == []

    @pytest.mark.parametrize(
        ("text", "times"),
        [
            ("2026 1430Z", ["1430Z"]),
            ("2026 1012Z", ["1012Z"]),
            ("2026-08-16_1430", ["1430"]),
            ("16 Aug 2026 1012", ["1012"]),
            ("01 Jan 2026 1012", ["1012"]),
        ],
    )
    def test_a_time_after_a_year_is_a_time(self, text, times):
        assert find_time_tokens(text) == times
        assert "2026 1012" not in find_date_tokens(text)

    @pytest.mark.parametrize(
        "text",
        [
            # A code or a word before the hyphen, no nationality mark
            "EDAQ-1608 2026",
            "Flug-1608 2026",
            "ID-1608 2026",
            "2-1608 2026",
            "D 1608 2026",
            # The mark says nothing of the digits after the year
            "D-1012 2026 1608",
        ],
    )
    def test_a_day_after_anything_but_a_nationality_mark_is_a_date(self, text):
        assert len(find_date_tokens(text)) == 1

    def test_a_time_after_january_first_leaves_the_year(self):
        """The parser reads the year of a flight from it."""
        text = "01 Jan 2026 1012"
        assert without_spans(text, stray_date_spans(text)) == "01 Jan 2026"

    @pytest.mark.parametrize("month", ["VII/2026", "Q3 2026", "08/2026"])
    def test_a_time_after_a_month_leaves_nothing_of_it(self, month):
        assert strip_dates(f"strip {month} 1012") == "strip"

    @pytest.mark.parametrize("unit", ["2026-0816 ", "1608 2026 ", "kl 14.30 ", "um "])
    def test_a_long_run_of_them_is_linear(self, unit):
        ratio = growth(strip_dates, lambda size: unit * (size // len(unit)), 1_000)
        assert ratio < LINEAR_GROWTH


class TestTimesAsPilotsWriteThem:
    """The groups of flight plans and weather reports, and four digits after
    a word of a flight, passed the check and were published (regression)."""

    @pytest.mark.parametrize(
        "text",
        [
            "161430ZAUG26",
            "161430ZAUG2026",
            "161430zaug26",
            "161430LAUG26",
            "161430AUG",
            "311430ZMAI26",
            "281430Z AUG 26",
            "281430Z_OCT_2026",
        ],
    )
    def test_a_date_time_group(self, text):
        assert text in find_date_tokens(text, skip_near_jan_first=True)
        assert strip_dates(f"strip {text}") == "strip"

    def test_a_date_time_group_of_january_first(self):
        """It passes the check at midnight only, as it holds the time."""
        assert find_date_tokens("010000ZJAN26", skip_near_jan_first=True) == []
        text = "011430ZJAN26"
        assert find_date_tokens(text, skip_near_jan_first=True) == [text]

    @pytest.mark.parametrize(
        "text", ["161430ZEBRA", "1614300AUG", "991430ZAUG26", "N161430ZAUG26"]
    )
    def test_no_date_time_group(self, text):
        assert find_date_tokens(text) == []

    def test_the_hours_of_a_forecast(self):
        text = (
            "TAF EDDS 281100Z 2812/2918 24008KT TEMPO 2814/2818 BKN020 "
            "PROB30 2820/2824 4000 FM281400 VRB02KT"
        )
        assert find_time_tokens(text) == [
            "281100Z",
            "2812/2918",
            "2814/2818",
            "2820/2824",
            "FM281400",
        ]
        assert without_spans(text, stray_date_spans(text)) == (
            "TAF EDDS 24008KT TEMPO BKN020 PROB30 4000 VRB02KT"
        )

    @pytest.mark.parametrize(
        ("text", "times"),
        [
            ("14h30m00s", ["14h30m00s"]),
            ("14h 30m", ["14h 30m"]),
            ("14Uhr30", ["14Uhr30"]),
            ("14 Uhr 30", ["14 Uhr 30"]),
            ("Takeoff 1430, landing 1545", ["1430", "1545"]),
            ("take-off at 1430", ["1430"]),
            ("T/O 1430", ["1430"]),
            ("ETD 1430", ["1430"]),
            ("ETA: 1545", ["1545"]),
            ("EOBT1430", ["1430"]),
            ("STD 1430-1500", ["1430-1500"]),
            ("off block 1430", ["1430"]),
            ("dep EDDS 1430 arr EDDP 1545", ["1430", "1545"]),
            ("landed at EDDS 1430", ["1430"]),
            ("Abflug 14.30", ["14.30"]),
            ("Landung_1430", ["1430"]),
            ("Startzeit 1430", ["1430"]),
            # In the evening, which no year of a flight log is
            ("Landing 1945", ["1945"]),
            ("Landing 2045", ["2045"]),
            # What follows is no height and no size
            ("Landing 1545 X", ["1545"]),
            ("Landing 1545-1600", ["1545-1600"]),
            ("Landing 1545-EDDS", ["1545"]),
            # No year follows the abbreviations of a flight plan
            ("ETA 2026", ["2026"]),
        ],
    )
    def test_the_times(self, text, times):
        assert find_time_tokens(text) == times
        left = strip_dates(f"strip {text}") or ""
        assert not any(c.isdigit() for c in left)
        assert find_time_tokens(left) == []

    @pytest.mark.parametrize("after", ["GND 121.8", "AAL 123", "AAL123"])
    def test_a_time_before_a_frequency_or_a_flight_number(self, after):
        assert find_time_tokens(f"Landing 1430 {after}") == ["1430"]

    @pytest.mark.parametrize(
        "text",
        [
            "Landing 2026",
            "Landing 1450 ft",
            "landing 1450ft",
            "Landing 1450-1500 ft",
            "Landing 1200 metres",
            # Without the unit, a height is known by what it is above
            "Landing 1500 AMSL",
            "Landing_1500_AMSL",
            "Arrival 1500 MSL, departure 1200 AGL",
            "Landing 1500 asl",
            "Landing 1500 AAL",
            "Landing 1500 GND",
            "Departure 1218 kHz",
            "Landing 1800 x 30 m",
            "Landing 1800 \u00d7 30 m",
            "Landing 1200-ft strip",
            "Landing 1200-m strip",
            "Landung 1450 Fuß",
            "Landing 1450 €",
            "Landing 1450'",
            "Landing 7000",
            "Vor Landung 0711 123456",
            "Landing distance 1450",
            "altimeter STD 1013",
            "Departments 1430",
            "3 Std 1430",
            "elevation 1000/2000 ft",
            "FM1430",
            "14 Uhrzeit",
        ],
    )
    def test_what_stays(self, text):
        assert find_time_tokens(text) == []
        assert strip_dates(text) == text

    @pytest.mark.parametrize(
        "unit",
        [
            "161430Z",
            "161430ZAUG26 ",
            "takeoff ",
            "dep EDDS at ",
            "dep    ",
            "ETD 1430-",
            "TAF EDDS ",
            "1612/1718 ",
            "14h30m00s ",
            "14 Uhr 30 ",
        ],
    )
    def test_a_long_run_of_them_is_linear(self, unit):
        ratio = growth(strip_dates, lambda size: unit * (size // len(unit)), 1_000)
        assert ratio < LINEAR_GROWTH

    @pytest.mark.parametrize(
        ("start", "unit", "end"),
        [("&", "amp;", "x"), ("%", "25", "x"), ("", "<a", ">" * 20_000)],
    )
    def test_a_name_encoded_over_and_over_is_given_up(self, start, unit, end):
        """A pass for each time over took minutes, and then the stack."""
        assert strip_dates("Home " + start + unit * 20_000 + end) is None


class TestMonthsAndSeasonsOfTrips:
    """A month or a season with a word between it and the year, or in one word
    with it, passed the check without a word and was published (regression)."""

    @pytest.mark.parametrize(
        ("text", "part"),
        [
            ("EDDS Augusttour 2026", "Augusttour"),
            ("EDDS Augusttour", "Augusttour"),
            ("EDDS SEPTEMBERFLUG", "SEPTEMBERFLUG"),
            ("EDDS_Märzausflug_2026", "Märzausflug"),
            ("EDDS Juniflüge", "Juniflüge"),
            ("EDDS Sommertour 2026", "Sommertour"),
            ("EDDS Frühlingsflug Italien 2026", "Frühlingsflug"),
            ("2026 Sommertour", "Sommertour"),
            ("EDDS Summer tour 2026", "Summer"),
            ("EDDS Herbst-Tour Italien 2026", "Herbst"),
            ("EDDS Q3 trip 2026", "Q3"),
            ("EDDS 3rd quarter 2026", "3rd quarter 2026"),
            ("EDDS second half of 2026", "second half of 2026"),
            ("EDDS 3. Quartal 2026", "3. Quartal 2026"),
            ("EDDS 2026 Quartal 3", "2026 Quartal 3"),
        ],
    )
    def test_the_check_reports_and_the_site_loses_them(self, text, part):
        assert find_partial_date_tokens(text) == [part]
        assert part not in (strip_dates(text) or "")
        assert find_possible_date_tokens(text) == []
        left = without_spans(text, stray_date_spans(text))
        assert find_partial_date_tokens(left) == []

    @pytest.mark.parametrize("text", ["Wintertour 2026", "first quarter 2026"])
    def test_those_of_the_winter_do_not_pass_the_check(self, text):
        assert find_partial_date_tokens(text) != []
        assert strip_dates(f"strip {text}") == "strip"

    def test_those_of_january_pass_the_check(self):
        text = "Januarflug 2026"
        assert find_partial_date_tokens(text) == []
        assert find_possible_date_tokens(text) == []
        assert strip_dates(f"strip {text}") == "strip"

    @pytest.mark.parametrize(
        "holiday", ["Osterfliegen", "Pfingstcamp", "Adventsflug", "Christmasflight"]
    )
    def test_the_trips_of_a_holiday(self, holiday):
        assert find_holiday_tokens(holiday) == [holiday]

    @pytest.mark.parametrize(
        ("text", "found"),
        [
            ("EDDS August tour 2026", ["August tour 2026"]),
            ("EDDS August tour", ["August tour"]),
            ("September trip to Italy 2026", ["September trip to Italy 2026"]),
            ("Juli Rundflug 2026", ["Juli Rundflug 2026"]),
            ("Oktober-Ausflug 2026", ["Oktober-Ausflug 2026"]),
            ("Aug tour 2026", ["Aug tour 2026"]),
            ("2026 trip in September", ["2026 trip in September"]),
            ("Summer in Italy 2026", ["Summer in Italy 2026"]),
            # The rewrite moves the date after it, and not the month
            ("August tour 2026-01-01", ["August tour 2026"]),
            # A name and a place are not told from a month and a season
            ("April Smith 2026", ["April Smith 2026"]),
            ("Winter Haven 2026", ["Winter Haven 2026"]),
            # Nor a glider and a year from a country, a day and a year
            ("D-1012 2026", ["1012 2026"]),
            ("EDDS OE-1608-2026", ["1608-2026"]),
            ("1_HB-0815_2026", ["0815_2026"]),
            ("D-1608/2026", ["1608/2026"]),
            ("D-1608.2026", ["1608.2026"]),
            # The date the obfuscator writes, but the glider after it
            ("HB-0101 2026", []),
            ("HB-0101 2026 D-1012 2026", ["1012 2026"]),
        ],
    )
    def test_what_may_be_a_date_is_only_reported(self, text, found):
        assert find_possible_date_tokens(text) == found
        assert find_partial_date_tokens(text) == []
        assert (strip_dates(text) or "").startswith(text.removesuffix(" 2026-01-01"))

    @pytest.mark.parametrize(
        "text",
        [
            "Flugplatz Juli",
            "April Smith",
            "Augustin 2026",
            "Augustusburg 2026",
            "Marchfeld 2026",
            "Marsflug 2026",
            "Winterberg 2026",
            "Osterholz 2026",
            "Summer camp",
            "Sommertour",
            "Sommertour 2000 km",
            "you may fly in 2026",
            "August elevation 1950 ft",
            "August with a lot of words 2026",
        ],
    )
    def test_what_stays(self, text):
        assert strip_dates(text) == text
        assert find_partial_date_tokens(text) == []
        assert find_possible_date_tokens(text) == []

    def test_a_date_is_not_reported_twice(self):
        text = "16 August 2026 tour 2026"
        assert find_possible_date_tokens(text) == []

    @pytest.mark.parametrize(
        "unit",
        [
            "August ",
            "2026 a ",
            "August a 2026 ",
            "Augusttour ",
            "Sommer tour ",
            "Aug  ",
        ],
    )
    @pytest.mark.parametrize("scan", [strip_dates, find_possible_date_tokens])
    def test_a_long_run_of_them_is_linear(self, scan, unit):
        ratio = growth(scan, lambda size: unit * (size // len(unit)), 1_000)
        assert ratio < LINEAR_GROWTH


class TestWhatStandsNextToADate:
    """A shape that is found alone is found next to a time or a word as well."""

    # What may follow a date in a name: a time after any joint, and a word
    AFTER = (
        *(
            joint + time
            for joint in (" ", "_", "-", ", ")
            for time in ("1430", "14-30", "14:30", "143015")
        ),
        *(joint + word for joint in (" ", "_", "-") for word in ("EDDS", "Alps")),
    )

    @pytest.mark.parametrize(
        "date",
        [
            # A new shape belongs in this list
            "16 Aug 2026",
            "16 Aug 26",
            "16AUG26",
            "16 Aug",
            "Aug 16",
            "16.08.26",
            "16.08.2026",
            "16.08.",
            "16.08",
            "16/08",
            "16-08",
            "16_08",
            "16-8",
            "16.VIII.2026",
            "16-VIII",
            "16.VIII.",
            "20260816",
            "16082026",
            "260816",
            "160826",
            "1608-2026",
            "2026-0816",
            "2026-W33",
            "16 8 26",
            "16. 8. 26",
            "16. 8.",
            "2026.228",
            "2026-228",
            "2026228",
            "KW33/26",
            "KW33",
            "KW-33",
            "KW 33",
            "Week 33",
            "33. KW",
            "2026-08-16",
            "DOF/260816",
            "08/2026",
            "08-2026",
            "08_2026",
            "08.2026",
            "2026/08",
            "2026.08",
            "2026-08",
            "2026_08",
            "VIII/2026",
            "Q3/26",
            "Q3 2026",
            "3Q26",
            "Sommer 2026",
            "Summer 2026",
            "H2 2026",
            "2026-Q3",
            "2026 Sommer",
            "Winter 2025-26",
            "Aug 2026",
            "August 2026",
            "Aug '26",
            "2026 Aug",
            "August 16",
            "Sat 16",
            "2026年8月16日",
            "8月16日",
            "3rd quarter 2026",
        ],
    )
    def test_a_part_of_a_date_next_to_a_time_or_a_word(self, date):
        missed = [
            text
            for before in ("", "1_DEHYL_", "Flug ")
            for after in self.AFTER
            if not find_date_tokens(
                text := before + date + after, skip_near_jan_first=True
            )
            and not find_partial_date_tokens(text)
        ]
        # The number of a file in the directory of a year, see below
        assert [text for text in missed if "2026/08_" not in text] == []
        assert strip_dates(f"Flug {date}_1430") == "Flug"
        assert strip_dates(f"Flug {date}-Alps") == "Flug -Alps"

    @pytest.mark.parametrize(
        "date",
        [
            "16-08",
            "08-2026",
            "08_2026",
            "2026.08",
            "2026_08",
            "2026.228",
            "2026228",
            "16 8 26",
            "Q3 2026",
            "3Q26",
            "2026-Q3",
            "2026 Sommer",
            "3rd quarter 2026",
        ],
    )
    def test_a_part_of_a_date_after_a_code_and_a_hyphen(self, date):
        assert find_partial_date_tokens(f"EDDS-{date}") == [date]
        assert find_partial_date_tokens(f"EDDS-{date}-EDDP") == [date]

    @pytest.mark.parametrize(
        "text",
        [
            # The tenth file in the directory of a year
            "2025/10_DEHYL_DA40",
            # A row of numbers, a runway, a code
            "Row 10-12-200",
            "Row 12 16 8 26",
            "Runway 08/26-L",
            "Lot 08-2026-B",
            "Lot 08-2026-17",
        ],
    )
    def test_what_stays(self, text):
        assert find_date_tokens(text, skip_near_jan_first=True) == []
        assert find_partial_date_tokens(text) == []

    @pytest.mark.parametrize(
        "text",
        ["01-01-EDDS", "01-2026-EDDS", "2026-01-EDDS", "KW01_EDDS", "260101-EDDS"],
    )
    def test_january_first_passes_the_check(self, text):
        assert find_day_tokens(text) == []

    @pytest.mark.parametrize(
        "unit", ["16-08-", "KW33_", "2026-08-", "16 8 26 ", "14-30_"]
    )
    def test_a_long_run_of_them_is_linear(self, unit):
        ratio = growth(
            find_partial_date_tokens, lambda size: unit * (size // len(unit)), 1_000
        )
        assert ratio < LINEAR_GROWTH


class TestFindDayTokens:
    @pytest.mark.parametrize(
        ("text", "token"),
        [
            ("2026-08-16", "2026-08-16"),
            ("KW33", "KW33"),
            ("Sunday", "Sunday"),
            ("Christmas", "Christmas"),
            ("Trip 14:30", "14:30"),
            ("260101_1430", "1430"),
            ("flight 1786890600", "1786890600"),
        ],
    )
    def test_every_finder_is_asked(self, text, token, monkeypatch):
        # The Unix time is one of a flight only once it is past
        monkeypatch.setattr("flown.date_tokens._is_past_epoch", lambda value: True)
        assert token in find_day_tokens(text)

    def test_midnight_only_when_asked(self):
        assert find_day_tokens("Moved to 00:00:00 UTC", skip_midnight=True) == []
        assert find_day_tokens("Moved to 00:00:00 UTC") != []


class TestTheNamesLeftByAPass:
    """What one pass of strip_dates leaves is stripped again, a bounded
    number of times."""

    @pytest.mark.parametrize("unit", ["Aug2", "2Aug", "Aug16", "Sommer2026"])
    def test_a_name_that_shows_a_date_whenever_one_goes_is_linear(self, unit):
        """Only the last "Aug2" of "Aug2Aug2" is a date, and the one before
        it once that is gone: a pass for every date took quadratic time,
        10 s for 4,000 characters (regression)."""
        ratio = growth(strip_dates, lambda size: unit * (size // len(unit)), 300)
        assert ratio < LINEAR_GROWTH

    def test_a_few_such_dates_all_go(self):
        assert strip_dates("EDDS Aug2Aug2Aug2") == "EDDS"

    def test_a_name_still_changing_after_the_last_pass_is_none(self):
        """Taking more of it out would take the passes again: none of it is
        published."""
        text = "EDDS " + "Aug2" * (MOST_PASSES + 1)
        assert strip_dates(text) is None

    def test_the_passes_stop_where_nothing_changes(self):
        text = "EDDS " + "Aug2" * MOST_PASSES
        assert strip_dates(text) == "EDDS"
