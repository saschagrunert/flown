"""Tests for the build in the browser (flown.browser)."""

import ast
import hashlib
import json
import os
import re
import subprocess
import sys
import types
import zipfile
from pathlib import Path
from typing import ClassVar
from urllib.error import HTTPError

import pytest

import flown.airport_lookup as lookup_module
import flown.parser as parser_module
import flown.validation as validation_module
from flown import browser
from flown.exceptions import InvalidInputError
from flown.logger import logger
from flown.terrain_pixels import _decode_planes, decode_cached_tile
from tests.tiles import terrarium_png

KML = """<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
  <Document><Placemark><name>EDAQ - EDDC</name><gx:Track>
    <when>2025-03-15T10:00:00Z</when><gx:coord>12.05 51.55 110</gx:coord>
    <when>2025-03-15T10:10:00Z</when><gx:coord>12.5 51.4 800</gx:coord>
    <when>2025-03-15T10:20:00Z</when><gx:coord>13.76 51.13 230</gx:coord>
  </gx:Track></Placemark></Document></kml>
"""


class _Buffer:
    """A JsProxy of an ArrayBuffer, as far as ``to_py`` goes."""

    def __init__(self, body: bytes) -> None:
        self._body = body

    def to_py(self):
        return memoryview(self._body)


class FakeXhr:
    """The worker's synchronous XMLHttpRequest, scripted per URL.

    ``answers`` maps a URL to ``(status, body)``, to an exception ``send``
    raises (the browser's network error), or to nothing: a request that
    never gets an answer, which the browser reports as status 0.
    """

    answers: ClassVar[dict[str, tuple[int, bytes] | Exception | None]] = {}
    sent: ClassVar[list[str]] = []
    timeouts: ClassVar[list[int]] = []

    @classmethod
    def new(cls):
        return cls()

    def __init__(self) -> None:
        self.status = 0
        self.response: _Buffer | None = None
        self.responseURL = ""
        self.responseType = ""
        self.timeout = 0
        self.url = ""

    def open(self, method, url, asynchronous):
        assert method == "GET"
        assert asynchronous is False
        self.url = url

    def send(self):
        type(self).sent.append(self.url)
        type(self).timeouts.append(self.timeout)
        answer = self.answers.get(self.url)
        if isinstance(answer, Exception):
            raise answer
        if answer is None:
            return
        self.status, body = answer
        self.response = _Buffer(body)
        self.responseURL = self.url


@pytest.fixture
def js(monkeypatch):
    """A ``js`` module as Pyodide has, with the fake request."""
    FakeXhr.answers = {}
    FakeXhr.sent = []
    FakeXhr.timeouts = []
    module = types.ModuleType("js")
    module.XMLHttpRequest = FakeXhr  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "js", module)
    return FakeXhr


def elevations(path, indices):
    """The elevations ``decode_cached_tile`` reads of the tile at ``path``."""
    values = decode_cached_tile(path, indices)
    assert values is not None, f"{path.name} is unusable"
    return values.tolist()


def template_of(node):
    """The text of a string in the sources, an f-string's with %s for its values."""
    if isinstance(node, ast.Constant):
        return node.value if isinstance(node.value, str) else None
    if isinstance(node, ast.JoinedStr):
        return "".join(
            str(part.value) if isinstance(part, ast.Constant) else "%s"
            for part in node.values
        )
    return None


def warning_templates():
    """The template of every warning the package logs, with its module."""
    for source in Path(browser.__file__).parent.glob("*.py"):
        for node in ast.walk(ast.parse(source.read_text(encoding="utf-8"))):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr == "warning"
                and isinstance(node.func.value, ast.Name)
                and node.func.value.id == "logger"
                and node.args
                and isinstance(node.args[0], ast.Constant)
            ):
                yield source.stem, node.args[0].value


# What only someone at a terminal, or who writes KML files, makes sense of
JARGON = re.compile(r"--|\(s\)|gx:|LineString|altitudeMode|clampTo|<\w|N_REGISTRATION")


def placemark(geometry):
    return KML[: KML.index("<gx:Track>")] + geometry + "</Placemark></Document></kml>"


# Files that hold no flight, and one with the reason the page gives for each
NO_FLIGHTS = {
    "area.kml": (
        placemark(
            "<Polygon><outerBoundaryIs><LinearRing><coordinates>12,51,0 13,51,0 "
            "13,52,0 12,51,0</coordinates></LinearRing></outerBoundaryIs></Polygon>"
        ),
        "it holds no track, only an area or nothing at all",
    ),
    "field.kml": (
        placemark("<Point><coordinates>12,51,100</coordinates></Point>"),
        "it holds places, not a recorded flight",
    ),
    "plan.kml": (
        placemark("<LineString><coordinates>12,51 13,52</coordinates></LineString>"),
        "its line has no heights above sea level, as in a route plan",
    ),
    "undated.kml": (
        re.sub("<when>.*?</when>", "", KML),
        (
            "it holds no date, so its year is unknown (a planned route has none: "
            "export the track log)"
        ),
    ),
    "track.kml": (
        '<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk/></gpx>',
        "it is a gpx file named as a KML file",
    ),
    "archive.kml": (
        "PK\x03\x04",
        "it is a KMZ archive named .kml: rename it to .kmz",
    ),
    "notes.kml": ("not xml", "it is no KML file, or a damaged one"),
    "damaged.kmz": ("not a zip", "it is no KMZ file, or a damaged one"),
}


def build_twice(inputs, site, tiles=None, **options):
    """``browser.build`` as the worker runs it: again with the tiles it asked for.

    ``tiles`` answers a tile's name with the bytes the worker got for it,
    None for one it could not fetch.
    """
    outcome = browser.build(str(inputs), str(site), **options)
    if "tiles" not in outcome:
        return outcome
    fetched = Path(f"{site}-tiles")
    fetched.mkdir()
    for tile in outcome["tiles"]:
        assert tile["url"].startswith("https://s3.amazonaws.com/")
        data = tiles(tile["name"]) if tiles else None
        if data is not None:
            (fetched / f"{tile['name']}.png").write_bytes(data)
    again = browser.build(str(inputs), str(site), tiles_dir=str(fetched), **options)
    assert "tiles" not in again, "asked for tiles twice"
    return again


class TestXhrGet:
    def test_answers_with_the_status_the_body_and_the_final_url(self, js):
        js.answers["https://host/a.csv"] = (200, b"id,ident\n")

        assert browser.xhr_get("https://host/a.csv") == (
            200,
            b"id,ident\n",
            "https://host/a.csv",
        )
        assert js.sent == ["https://host/a.csv"]

    def test_a_request_the_browser_refuses_is_an_os_error(self, js):
        js.answers["https://host/x"] = RuntimeError("NetworkError")

        with pytest.raises(OSError, match="NetworkError"):
            browser.xhr_get("https://host/x")

    def test_no_answer_at_all_is_an_os_error(self, js):
        with pytest.raises(OSError, match="no response"):
            browser.xhr_get("https://host/never")

    def test_gives_the_request_a_timeout(self, js):
        """A host that stalls must not hold the build for good."""
        js.answers["https://host/a"] = (200, b"")
        js.answers["https://host/b"] = (200, b"")

        browser.xhr_get("https://host/a")
        browser.xhr_get("https://host/b", 2.5)

        assert js.timeouts == [int(browser.DATABASE_TIMEOUT_SECONDS * 1000), 2500]

    def test_an_error_status_is_answered_as_such(self, js):
        js.answers["https://host/gone"] = (404, b"")

        assert browser.xhr_get("https://host/gone") == (404, b"", "https://host/gone")


class TestUrlopen:
    def test_reads_like_a_response_of_urlopen(self, js):
        js.answers["https://host/a.csv"] = (200, b"id,ident\n1,EDDF\n")

        with browser._xhr_urlopen("https://host/a.csv", timeout=5, context=None) as r:
            assert js.timeouts == [5000]
            assert r.url == "https://host/a.csv"
            assert r.headers.get("Content-Length") == "16"
            assert r.read(3) == b"id,"
            assert r.read() == b"ident\n1,EDDF\n"
            assert r.read() == b""

    def test_an_error_status_raises_as_urlopen_does(self, js):
        js.answers["https://host/a.csv"] = (503, b"")

        with pytest.raises(HTTPError) as failure:
            browser._xhr_urlopen("https://host/a.csv")
        assert failure.value.code == 503
        failure.value.close()

    def test_install_routes_the_airport_download(self, js):
        browser.install_network()

        assert lookup_module.urlopen is browser._xhr_urlopen  # type: ignore[attr-defined,comparison-overlap]


class TestInputFiles:
    def test_flights_in_name_order_and_the_aircraft_next_to_them(self, tmp_path):
        for name in ("b.kml", "a.KMZ", "notes.txt", "aircraft.json", "c.kml"):
            (tmp_path / name).write_text("x")
        (tmp_path / "sub").mkdir()

        kml_files, aircraft = browser.input_files(tmp_path)

        assert [Path(f).name for f in kml_files] == ["a.KMZ", "b.kml", "c.kml"]
        assert aircraft == [tmp_path / "aircraft.json"]

    def test_in_the_order_of_the_numbers_the_names_start_with(self, tmp_path):
        # As the site build takes them: 10 after 2, which the list, Replay
        # and the share intro play in
        for name in ["10_DEAGJ_DA20.kml", "2_DEAGJ_DA20.kml", "1_DEHYL_DA40.kml"]:
            (tmp_path / name).write_text("x")

        kml_files, _ = browser.input_files(tmp_path)

        assert [Path(f).name for f in kml_files] == [
            "1_DEHYL_DA40.kml",
            "2_DEAGJ_DA20.kml",
            "10_DEAGJ_DA20.kml",
        ]

    def test_without_an_aircraft_file(self, tmp_path):
        (tmp_path / "a.kml").write_text("x")

        assert browser.input_files(tmp_path) == ([str(tmp_path / "a.kml")], [])

    def test_leaves_the_apple_double_files_out(self, tmp_path):
        """As the site build does (validation.list_kml_files)."""
        for name in ("1_DEAGJ_DA20.kml", "._1_DEAGJ_DA20.kml"):
            (tmp_path / name).write_text("x")

        kml_files, _ = browser.input_files(tmp_path)

        assert [Path(f).name for f in kml_files] == ["1_DEAGJ_DA20.kml"]

    def test_every_aircraft_file_the_page_numbered_the_last_first(self, tmp_path):
        """The first wins in merge_aircraft_data: the one the page kept last."""
        for name in (
            "aircraft-10.json",
            "aircraft-2.json",
            "aircraft.json",
            "aircraft-0.json",
            "my-aircraft.json",
        ):
            (tmp_path / name).write_text("{}")

        _, aircraft = browser.input_files(tmp_path)

        assert [path.name for path in aircraft] == [
            "aircraft-10.json",
            "aircraft-2.json",
            "aircraft.json",
        ]


class TestBuild:
    def test_writes_the_data_files_and_answers_with_the_extent(self, tmp_path, js):
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")
        out = tmp_path / "site"
        lines = []

        outcome = browser.build(
            str(inputs),
            str(out),
            report=lambda level, message: lines.append((level, message)),
            terrain=False,
        )

        assert outcome["years"] == [2025]
        assert outcome["flights"] == 1
        assert outcome["airports"] == 2
        assert "center" not in outcome
        assert outcome["bounds"] == [[51.13, 12.05], [51.55, 13.76]]
        metadata = json.loads((out / "metadata.json").read_text())
        assert metadata["available_years"] == [2025]
        assert (out / "airports.json").is_file()
        assert (out / "2025" / "data.json").is_file()
        # The page is not written: the browser has it
        assert not (out / "index.html").exists()
        # The steps, not the lines of the command line
        assert lines[0] == ("info", "Reading your files…")
        assert lines[-1] == ("info", "Writing your flights…")
        assert {message for _, message in lines} <= set(browser.PHASES.values())
        assert outcome["skipped"] == []
        assert outcome["warnings"] == []
        assert outcome["degraded"] == []
        # Nothing of the build is left on the logger
        assert not any(isinstance(h, browser._Relay) for h in logger.handlers)

    def test_the_tiles_missing_are_asked_of_the_worker_and_a_miss_is_taken(
        self, tmp_path, js, monkeypatch
    ):
        """The worker fetches them; without them the build goes on without
        the ground, as it does offline."""
        terrain = tmp_path / "cache" / "terrain"
        monkeypatch.setattr("flown.terrain_fetch.TERRAIN_CACHE_DIR", terrain)
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")

        lines = []

        asked = browser.build(
            str(inputs),
            str(tmp_path / "site"),
            report=lambda _level, message: lines.append(message),
            terrain=True,
        )

        # Nothing of a step after the one of the tiles, which the page counts
        # (countSteps in ui/localMessages.ts) and would not go back to
        assert lines == ["Reading your files…", "Finding the airports…"]
        # Asked of the worker, every one once, and none fetched here
        names = [tile["name"] for tile in asked["tiles"]]
        assert "10-546-340" in names
        assert len(set(names)) == len(names)
        assert all(
            tile["url"]
            == "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/"
            + tile["name"].replace("-", "/")
            + ".png"
            for tile in asked["tiles"]
        )
        assert not any("terrarium" in url for url in js.sent)
        assert not (tmp_path / "site").exists() or not list(
            (tmp_path / "site").glob("*/data.json")
        )

        outcome = build_twice(inputs, tmp_path / "again", terrain=True)

        assert outcome["years"] == [2025]
        assert not any("terrarium" in url for url in js.sent)
        data = json.loads((tmp_path / "again" / "2025" / "data.json").read_text())
        assert data["segments"]["ground"] == [None]
        # Which the page offers to build again once the connection is back
        assert outcome["degraded"] == ["terrain"]
        assert outcome["warnings"] == [
            (
                "The ground under some of your flights could not be fetched: the 3D "
                "view draws it as a straight line between their airfields"
            )
        ]

    def test_the_tiles_the_worker_fetched_are_kept_with_its_pixels(
        self, tmp_path, js, monkeypatch
    ):
        """Checked as a download is; the pixels it decoded spare the decode."""
        terrain = tmp_path / "cache" / "terrain"
        monkeypatch.setattr("flown.terrain_fetch.TERRAIN_CACHE_DIR", terrain)
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")
        png = terrarium_png(lambda x, y: 250.0)
        asked = browser.build(str(inputs), str(tmp_path / "site"), terrain=True)
        fetched = tmp_path / "fetched"
        fetched.mkdir()
        names = [tile["name"] for tile in asked["tiles"]]
        first, *rest = names
        for name in names:
            (fetched / f"{name}.png").write_bytes(png)
        # The first with pixels the worker decoded, of a ground the PNG has
        # not: kept as they are, and sampled from
        planes = bytes([128]) * 65536 + bytes([10]) * 65536 + bytes(65536)
        (fetched / f"{first}.planes").write_bytes(planes)
        # Neither is a tile
        (fetched / "10-1-1.png").write_bytes(b"not a PNG")
        (fetched / "notes.txt").write_text("not a tile", encoding="utf-8")

        outcome = browser.build(
            str(inputs), str(tmp_path / "site"), terrain=True, tiles_dir=str(fetched)
        )

        assert outcome["degraded"] == []
        # Let go of as they are taken, the one that is no tile too
        assert [path.name for path in fetched.iterdir()] == ["notes.txt"]
        # Their pixels alone: the cache is read into the page's memory at
        # every start, where the PNGs took as much room again
        assert sorted(path.stem for path in terrain.glob("*.pixels")) == sorted(names)
        assert list(terrain.glob("*.png")) == []
        assert elevations(terrain / f"{first}.png", [0]) == [10.0]
        if rest:
            kept = elevations(terrain / f"{rest[0]}.png", [0])
            assert kept == [250.0]

        # The next build asks for none of them, and samples the same ground
        again = browser.build(str(inputs), str(tmp_path / "again"), terrain=True)
        assert "tiles" not in again
        assert again["degraded"] == []
        assert (tmp_path / "again" / "2025" / "data.json").read_bytes() == (
            tmp_path / "site" / "2025" / "data.json"
        ).read_bytes()

    def test_the_fixture_the_browser_decodes_has_these_planes(self):
        """The e2e suite has a browser decode the same tile as the worker
        does (local-flights.spec.ts) and checks its planes by this digest:
        what the worker hands in is what this package decodes."""
        fixtures = Path(__file__).parent / "fixtures" / "terrarium"
        expected = json.loads((fixtures / "tile.json").read_text())["planes_sha256"]
        planes = _decode_planes((fixtures / "tile.png").read_bytes())
        assert hashlib.sha256(planes).hexdigest() == expected

    def test_planes_of_another_size_are_decoded_here(self, tmp_path):
        """Pixels the worker got wrong are not kept as the tile's."""
        tiles = browser._PageTiles(wanting=False)
        tiles.cache_dir = tmp_path / "terrain"
        fetched = tmp_path / "fetched"
        fetched.mkdir()
        (fetched / "10-2-3.png").write_bytes(terrarium_png(lambda x, y: 75.0))
        (fetched / "10-2-3.planes").write_bytes(b"short")

        assert browser._take_tiles(tiles, fetched) == 1
        assert not (tiles.cache_dir / "10-2-3.pixels").exists()
        assert elevations(tiles.cache_dir / "10-2-3.png", [5]) == [75.0]

    def test_an_empty_directory_is_refused(self, tmp_path, js):
        (tmp_path / "input").mkdir()

        with pytest.raises(InvalidInputError, match="No valid KML files"):
            browser.build(str(tmp_path / "input"), str(tmp_path / "site"))

    def test_needs_no_minifier(self, tmp_path):
        """Pyodide has lxml, and neither minify-html nor rcssmin: a build
        that imported one of them would fail there before it starts."""
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")
        # No js module outside Pyodide either: a request that always fails
        # stands in, and the build goes on without the airport database
        script = (
            "import sys, types\n"
            "sys.modules['minify_html'] = None\n"
            "sys.modules['rcssmin'] = None\n"
            "class Request:\n"
            "    new = classmethod(lambda cls: cls())\n"
            "    def open(self, *args): pass\n"
            "    def send(self): raise RuntimeError('offline')\n"
            "sys.modules['js'] = types.SimpleNamespace(XMLHttpRequest=Request)\n"
            "from flown import browser\n"
            f"print(browser.build({str(inputs)!r}, {str(tmp_path / 'site')!r}, "
            "terrain=False)['years'])\n"
        )
        result = subprocess.run(  # noqa: S603
            [sys.executable, "-c", script],
            capture_output=True,
            text=True,
            check=False,
            env={**os.environ, "FLOWN_CACHE_DIR": str(tmp_path / "cache")},
        )
        assert result.returncode == 0, result.stderr
        assert result.stdout.strip().endswith("[2025]")

    def test_a_file_that_makes_no_flight_is_left_out_and_named(self, tmp_path, js):
        """The rest are shown, and the panel says which file and why."""
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")
        (inputs / "notes.kml").write_text("not xml", encoding="utf-8")
        (inputs / "empty.kml").write_bytes(b"")
        (inputs / "plan.kml").write_text(
            KML.replace(" 110<", "<").replace(" 800<", "<").replace(" 230<", "<"),
            encoding="utf-8",
        )

        outcome = browser.build(str(inputs), str(tmp_path / "site"), terrain=False)

        assert outcome["flights"] == 1
        assert [entry["file"] for entry in outcome["skipped"]] == [
            "empty.kml",
            "notes.kml",
            "plan.kml",
        ]
        assert all(entry["reason"] for entry in outcome["skipped"])
        assert outcome["skipped"][0]["reason"] == "File is empty: empty.kml"
        assert "route plan" in outcome["skipped"][2]["reason"]
        # Named by the file alone, not the directory the worker wrote it to
        assert not any(str(inputs) in entry["reason"] for entry in outcome["skipped"])

    def test_a_file_left_out_is_named_once_in_plain_words(self, tmp_path, js):
        """The reason under its name, and no warning that says it again."""
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")
        for name, (text, _) in NO_FLIGHTS.items():
            (inputs / name).write_text(text, encoding="utf-8")

        outcome = browser.build(str(inputs), str(tmp_path / "site"), terrain=False)

        assert {entry["file"]: entry["reason"] for entry in outcome["skipped"]} == {
            name: reason for name, (_, reason) in NO_FLIGHTS.items()
        }
        assert not any(
            name in warning for name in NO_FLIGHTS for warning in outcome["warnings"]
        ), outcome["warnings"]

        # With no flight left, all of them in one message
        (inputs / "1_DEAGJ_DA20.kml").unlink()
        with pytest.raises(InvalidInputError) as failed:
            browser.build(str(inputs), str(tmp_path / "none"), terrain=False)
        assert not JARGON.search(str(failed.value))
        assert "damaged.kmz: it is no KMZ file, or a damaged one" in str(failed.value)

    def test_a_kmz_left_out_still_says_it_holds_more_files(
        self, tmp_path, js, monkeypatch
    ):
        """The flight is in the file not read, which the reason cannot say."""
        cache = tmp_path / "cache" / "kml"
        cache.mkdir(parents=True, mode=0o700)
        monkeypatch.setattr("flown.parser_cache.KML_CACHE_DIR", cache)
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")
        places, reason = NO_FLIGHTS["field.kml"]
        with zipfile.ZipFile(inputs / "trip.kmz", "w") as archive:
            archive.writestr("doc.kml", places)
            archive.writestr("flight.kml", KML)

        # The second time the warning comes from the cache of the parse
        for site in ("one", "two"):
            outcome = browser.build(str(inputs), str(tmp_path / site), terrain=False)

            assert outcome["skipped"] == [{"file": "trip.kmz", "reason": reason}]
            assert [w for w in outcome["warnings"] if "trip.kmz" in w] == [
                (
                    "trip.kmz holds more KML files than 'doc.kml', the only one "
                    "read; unzip it and add them one by one"
                )
            ]

    def test_a_file_built_before_warns_in_the_same_words(
        self, tmp_path, js, monkeypatch
    ):
        """Its parse comes from the cache, which holds the warnings as logged."""
        cache = tmp_path / "cache" / "kml"
        cache.mkdir(parents=True, mode=0o700)
        monkeypatch.setattr("flown.parser_cache.KML_CACHE_DIR", cache)
        inputs = tmp_path / "input"
        inputs.mkdir()
        route = "<LineString><coordinates>12,51 13,52</coordinates></LineString>"
        (inputs / "1_ANNA_DA20.kml").write_text(
            KML.replace("</Document>", f"<Placemark>{route}</Placemark></Document>"),
            encoding="utf-8",
        )

        first, second = (
            browser.build(str(inputs), str(tmp_path / site), terrain=False)
            for site in ("one", "two")
        )

        assert list(cache.iterdir())
        assert (
            "1_ANNA_DA20.kml: a line without heights, such as a planned route, was "
            "left out"
        ) in first["warnings"]
        assert second["warnings"] == first["warnings"]
        assert not any(map(JARGON.search, first["warnings"]))

    def test_no_file_with_a_flight_fails_with_the_reasons(self, tmp_path, js):
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "notes.kml").write_text("not xml", encoding="utf-8")

        with pytest.raises(InvalidInputError) as failed:
            browser.build(str(inputs), str(tmp_path / "site"), terrain=False)
        assert str(failed.value).startswith(
            "No file holds a flight to export (notes.kml: "
        )
        assert "see above" not in str(failed.value)

    def test_no_file_with_a_flight_names_the_invalid_ones_too(self, tmp_path, js):
        """One message for every file: those the validation refused as well."""
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "empty.kml").write_bytes(b"")
        (inputs / "notes.kml").write_text("not xml", encoding="utf-8")

        with pytest.raises(InvalidInputError) as failed:
            browser.build(str(inputs), str(tmp_path / "site"), terrain=False)
        assert "empty.kml: " in str(failed.value)
        assert "notes.kml: " in str(failed.value)
        # The page says it: by the file alone, as a file skipped is named,
        # not with the directory the worker wrote it to
        assert "File is empty: empty.kml" in str(failed.value)
        assert str(inputs) not in str(failed.value)

    def test_the_warnings_are_handed_back(self, tmp_path, js):
        """For the panel to show once the build is done."""
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "export.kml").write_text(KML, encoding="utf-8")

        outcome = browser.build(str(inputs), str(tmp_path / "site"), terrain=False)

        assert (
            "No aircraft in the name of export.kml: rename a file like "
            "1_DEHYL_DA40.kml to give its flights one"
        ) in outcome["warnings"]
        assert not any(str(inputs) in warning for warning in outcome["warnings"])

    def test_offline_the_databases_missing_are_said_once_in_plain_words(
        self, tmp_path, js, monkeypatch
    ):
        """No download URL, no landings said twice, no runways beside them."""
        monkeypatch.setattr(lookup_module, "CACHE_FILE", tmp_path / "airports.csv")
        monkeypatch.setattr(
            lookup_module, "RUNWAYS_CACHE_FILE", tmp_path / "runways.csv"
        )
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")

        outcome = browser.build(str(inputs), str(tmp_path / "site"), terrain=False)

        assert any(url.endswith("airports.csv") for url in js.sent)
        assert outcome["degraded"] == ["airports"]
        assert outcome["warnings"] == [
            (
                "The airport names could not be fetched: the airports keep the names "
                "your files give them, and no landings are counted"
            )
        ]

    def test_the_flags_are_those_of_the_page(self, tmp_path, js):
        """The package in the page has no flags of its own to look at."""
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")

        browser.build(str(inputs), str(tmp_path / "one"), terrain=False, flags=["de"])
        browser.build(str(inputs), str(tmp_path / "two"), terrain=False, flags=["fr"])

        def flags(site):
            return json.loads((tmp_path / site / "metadata.json").read_text()).get(
                "available_flags"
            )

        assert flags("one") == ["de"]
        assert not flags("two")

    def test_the_parses_of_removed_files_leave_the_cache(
        self, tmp_path, js, monkeypatch
    ):
        """Their tracks, with the real dates, are not kept for a month."""
        cache = tmp_path / "cache" / "kml"
        cache.mkdir(parents=True, mode=0o700)
        monkeypatch.setattr("flown.parser_cache.KML_CACHE_DIR", cache)
        inputs = tmp_path / "input"
        inputs.mkdir()
        kml = inputs / "1_DEAGJ_DA20.kml"
        kml.write_text(KML, encoding="utf-8")
        removed = inputs / "2_DEAGJ_DA20.kml"
        removed.write_text(KML.replace("2025-", "2024-"), encoding="utf-8")
        browser.build(str(inputs), str(tmp_path / "one"), terrain=False)
        assert len(list(cache.iterdir())) == 2

        removed.unlink()
        browser.build(str(inputs), str(tmp_path / "two"), terrain=False)

        assert len(list(cache.iterdir())) == 1

    def test_the_parses_of_removed_files_leave_the_cache_of_a_failed_build(
        self, tmp_path, js, monkeypatch
    ):
        """No file left makes a flight: the removed one's parse goes still."""
        cache = tmp_path / "cache" / "kml"
        cache.mkdir(parents=True, mode=0o700)
        monkeypatch.setattr("flown.parser_cache.KML_CACHE_DIR", cache)
        inputs = tmp_path / "input"
        inputs.mkdir()
        kml = inputs / "1_DEAGJ_DA20.kml"
        kml.write_text(KML, encoding="utf-8")
        browser.build(str(inputs), str(tmp_path / "one"), terrain=False)
        assert len(list(cache.iterdir())) == 1

        kml.unlink()
        (inputs / "2_DEAGJ_DA20.kml").write_text("not a KML", encoding="utf-8")
        with pytest.raises(InvalidInputError):
            browser.build(str(inputs), str(tmp_path / "two"), terrain=False)

        assert list(cache.iterdir()) == []

    def test_the_tiles_no_flight_asks_for_leave_the_cache(
        self, tmp_path, js, monkeypatch
    ):
        """They show roughly where a removed flight went."""
        terrain = tmp_path / "cache" / "terrain"
        terrain.mkdir(parents=True)
        monkeypatch.setattr("flown.terrain_fetch.TERRAIN_CACHE_DIR", terrain)
        monkeypatch.setattr("flown.terrain_fetch.time.sleep", lambda _: None)
        far = terrain / "10-1-1.png"
        far.write_bytes(terrarium_png(lambda x, y: 250.0))
        # The one under the departure, EDAQ
        under = terrain / "10-546-340.png"
        under.write_bytes(terrarium_png(lambda x, y: 250.0))
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")

        # Asking the worker for the others builds nothing, and prunes nothing
        assert "tiles" in browser.build(str(inputs), str(tmp_path / "ask"))
        assert far.exists()
        build_twice(inputs, tmp_path / "one", terrain=True)
        assert not far.exists()
        # Its pixels, without the PNG once they are kept
        kept = terrain / "10-546-340.pixels"
        assert kept.exists()
        assert not under.exists()

        # A build that fails before the ground keeps them for the next
        (inputs / "1_DEAGJ_DA20.kml").write_text("not a KML", encoding="utf-8")
        with pytest.raises(InvalidInputError):
            browser.build(str(inputs), str(tmp_path / "bad"), terrain=True)
        assert kept.exists()

        # Without the ground no flight asks for any
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")
        browser.build(str(inputs), str(tmp_path / "two"), terrain=False)
        assert list(terrain.iterdir()) == []

    def test_every_phase_is_a_line_the_build_logs(self):
        """A line reworded would drop its step from the panel without a word."""
        logged = set()
        for source in Path(browser.__file__).parent.glob("*.py"):
            for node in ast.walk(ast.parse(source.read_text(encoding="utf-8"))):
                if (
                    isinstance(node, ast.Call)
                    and isinstance(node.func, ast.Attribute)
                    and node.func.attr == "info"
                    and isinstance(node.func.value, ast.Name)
                    and node.func.value.id == "logger"
                    and node.args
                    and isinstance(node.args[0], ast.Constant)
                ):
                    logged.add(node.args[0].value)

        assert set(browser.PHASES) <= logged
        # In the order a build takes them
        assert list(browser.PHASES.values()) == [
            "Reading your files…",
            "Fetching the airport names…",
            "Reading your files…",
            "Finding the airports…",
            "Writing your flights…",
        ]

    def test_every_degraded_and_unsaid_warning_is_a_line_the_build_logs(self):
        """A line reworded would say the command line's way out again."""
        logged = {template for _, template in warning_templates()}

        assert set(browser.DEGRADED) <= logged
        assert set(browser.REWORDED) <= logged
        assert logged >= browser.UNSAID

    def test_every_reason_reworded_is_one_the_build_gives(self):
        sources = "parser", "pipeline"
        given = {
            template_of(node)
            for stem in sources
            for node in ast.walk(
                ast.parse(
                    (Path(browser.__file__).parent / f"{stem}.py").read_text(
                        encoding="utf-8"
                    )
                )
            )
        }

        assert set(browser.REASONS) <= given

    def test_no_warning_of_a_file_reaches_the_page_in_the_words_of_the_terminal(self):
        """Every one that is written that way has words of its own here."""
        said = {*browser.DEGRADED, *browser.REWORDED, *browser.UNSAID}
        for module, template in warning_templates():
            # Those of a build in the page: it has no command line and, in
            # one thread, no worker processes
            if module.startswith(
                ("aircraft", "airports", "duplicates", "parser", "path_content")
            ) or (module == "pipeline" and "worker process" not in template):
                assert template in said or not JARGON.search(template), template

        for words in (
            *(words for _, words in browser.DEGRADED.values()),
            *browser.REWORDED.values(),
            *browser.REASONS.values(),
        ):
            assert not JARGON.search(words), words

    def test_what_a_build_went_without_is_said_in_the_page_s_words(self):
        """Offline: the airports and the ground, once each and in plain words.

        Not the downloads that failed, with their URLs, nor the landings not
        counted, nor the runways, which say nothing more without the
        airports and seemed to say that some landings were counted.
        """
        airports, runways, terrain = browser.DEGRADED
        with browser._relayed(None, "/input") as relay:
            logger.warning(
                "✗ Failed to download the %s: %s",
                "airport database",
                "https://davidmegginson.github.io/ourairports-data/airports.csv: "
                "no response",
            )
            logger.warning(airports, "FLOWN_REQUIRE_AIRPORT_DB")
            logger.warning("✗ Failed to download the %s: %s", "runways", "offline")
            logger.warning(runways)
            for unsaid in sorted(browser.UNSAID):
                logger.warning(unsaid)
            logger.warning(terrain, 5, 5, "offline?", 2)

        assert relay.outcome() == {
            "warnings": [browser.DEGRADED[airports][1], browser.DEGRADED[terrain][1]],
            "degraded": ["airports", "terrain"],
        }
        assert not any(
            "FLOWN_" in warning or "offline?" in warning or "http" in warning
            for warning in relay.outcome()["warnings"]
        )

    def test_nothing_of_a_visitor_s_files_is_said_to_be_published(
        self, tmp_path, js, caplog
    ):
        """The page promises that they never leave the browser. A file
        downloaded twice, "(1)", was one easy way to be told otherwise."""
        inputs = tmp_path / "input"
        inputs.mkdir()
        for name in ("1_DEAGJ_DA20 (1).kml", "2_ANNA_DA40.kml", "3_DEAGJ_FRI16.kml"):
            (inputs / name).write_text(KML, encoding="utf-8")

        outcome = browser.build(str(inputs), str(tmp_path / "site"), terrain=False)

        assert set(outcome["warnings"]) >= {
            (
                "'DA20 (1)' in 1_DEAGJ_DA20 (1).kml is no aircraft type (DA40, "
                "C172), so the flight has none"
            ),
            (
                "ANNA in 2_ANNA_DA40.kml starts with no ICAO nationality mark "
                "(D-EHYL, OE-AKI, N12345), so the flight has no registration"
            ),
            (
                "'FRI16' in 3_DEAGJ_FRI16.kml names a day, a week or an hour, so "
                "the flight has no aircraft type"
            ),
        }
        assert "would publish" in caplog.text
        assert not any("publish" in warning for warning in outcome["warnings"])

    def test_the_warnings_past_the_most_are_counted(self):
        """The panel says how many it leaves out; what the build went
        without is said whenever it comes, after every file's warnings."""
        _, _, terrain = browser.DEGRADED
        with browser._relayed(None, "/input") as relay:
            for number in range(browser.MAX_WARNINGS + 3):
                logger.warning("/input/%d.kml names no aircraft", number)
            # Said again: counted once
            logger.warning("/input/%d.kml names no aircraft", browser.MAX_WARNINGS)
            logger.warning(terrain, 5, 5, "offline?", 2)

        warnings = relay.outcome()["warnings"]
        assert warnings[: browser.MAX_WARNINGS] == [
            f"{number}.kml names no aircraft" for number in range(browser.MAX_WARNINGS)
        ]
        assert warnings[browser.MAX_WARNINGS :] == [
            browser.DEGRADED[terrain][1],
            "3 more warnings not shown",
        ]
        assert relay.outcome()["degraded"] == ["terrain"]

    def test_the_runways_alone_missing_are_said_as_such(self):
        """Not as the airport names, which the build has."""
        _, runways, _ = browser.DEGRADED
        with browser._relayed(None, "/input") as relay:
            logger.warning(runways)

        assert relay.outcome() == {
            "warnings": [browser.DEGRADED[runways][1]],
            "degraded": ["runways"],
        }

    def test_a_build_tries_again_what_the_last_could_not_fetch(
        self, tmp_path, js, monkeypatch
    ):
        """The worker keeps its process, and the cache its failure marker."""
        tried = []

        def retry(download):
            tried.append(download)

        monkeypatch.setattr("flown.airport_lookup.retry_missing_databases", retry)
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")

        browser.build(str(inputs), str(tmp_path / "site"), terrain=False)
        browser.build(str(inputs), str(tmp_path / "again"), terrain=False, retry=True)

        # Downloaded again only where asked: a slow line waits for the timeout
        assert tried == [False, True]

    def test_kmz_files_that_unpack_past_the_most_it_reads_are_refused(
        self, tmp_path, js, monkeypatch
    ):
        """The page counts a KMZ as it is kept, compressed; the memory of a
        build follows the documents inside."""
        monkeypatch.setattr(browser, "MAX_INPUT_BYTES", 30_000)
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")
        padded = KML.replace("<Document>", "<Document>" + " " * 20_000)
        for name in ("2_DEAGJ_DA20.kmz", "3_DEAGJ_DA20.kmz"):
            with zipfile.ZipFile(inputs / name, "w", zipfile.ZIP_DEFLATED) as kmz:
                kmz.writestr("doc.kml", padded)
            assert (inputs / name).stat().st_size < 2_000

        with pytest.raises(InvalidInputError, match="once the KMZ files") as error:
            browser.build(str(inputs), str(tmp_path / "site"), terrain=False)

        message = str(error.value)
        assert "2_DEAGJ_DA20.kmz" in message
        assert "3_DEAGJ_DA20.kmz" in message
        assert str(inputs) not in message

        # Within it, they build
        monkeypatch.setattr(browser, "MAX_INPUT_BYTES", 100_000)
        outcome = browser.build(str(inputs), str(tmp_path / "site"), terrain=False)
        assert outcome["flights"] >= 1

    def test_files_refused_for_their_size_let_the_removed_ones_go(
        self, tmp_path, js, monkeypatch
    ):
        """The parse of a file removed leaves the cache, whatever the build
        refuses."""
        cache = tmp_path / "cache" / "kml"
        cache.mkdir(parents=True, mode=0o700)
        monkeypatch.setattr("flown.parser_cache.KML_CACHE_DIR", cache)
        inputs = tmp_path / "input"
        inputs.mkdir()
        kml = inputs / "1_DEAGJ_DA20.kml"
        kml.write_text(KML, encoding="utf-8")
        browser.build(str(inputs), str(tmp_path / "one"), terrain=False)
        assert len(list(cache.iterdir())) == 1

        kml.unlink()
        (inputs / "2_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")
        monkeypatch.setattr(browser, "MAX_INPUT_BYTES", 1024 * 1024 + 1)
        monkeypatch.setattr("flown.parser.parse_size", lambda path: 2 * 1024 * 1024 + 1)
        with pytest.raises(InvalidInputError, match="come to 3 MB of KML"):
            browser.build(str(inputs), str(tmp_path / "two"), terrain=False)

        assert list(cache.iterdir()) == []

    def test_a_kml_larger_than_the_page_reads_is_left_out(self, tmp_path, js):
        """The parse takes some twenty times its size; the site build's own
        limit is left as it was."""
        before = (
            validation_module.MAX_KML_FILE_SIZE,
            parser_module.__dict__["MAX_KML_FILE_SIZE"],
        )
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")
        (inputs / "2_DEAGJ_DA20.kml").write_bytes(
            KML.encode().replace(
                b"<Document>", b"<Document>" + b" " * browser.MAX_KML_BYTES
            )
        )

        outcome = browser.build(str(inputs), str(tmp_path / "site"), terrain=False)

        assert outcome["flights"] == 1
        assert [entry["file"] for entry in outcome["skipped"]] == ["2_DEAGJ_DA20.kml"]
        assert "max 32 MB" in outcome["skipped"][0]["reason"]
        after = (
            validation_module.MAX_KML_FILE_SIZE,
            parser_module.__dict__["MAX_KML_FILE_SIZE"],
        )
        assert after == before

    def test_running_out_of_memory_is_said_as_such(self, tmp_path, js, monkeypatch):
        """A failed year says so only as its cause: the page lets the runtime go."""

        def export(*_args, **_kwargs):
            raise RuntimeError("Failed to process year 2025") from MemoryError()

        monkeypatch.setattr("flown.pipeline.export_flight_data", export)
        inputs = tmp_path / "input"
        inputs.mkdir()
        (inputs / "1_DEAGJ_DA20.kml").write_text(KML, encoding="utf-8")

        with pytest.raises(MemoryError):
            browser.build(str(inputs), str(tmp_path / "site"), terrain=False)


class TestRetryMissingDatabases:
    def test_a_database_loaded_empty_is_downloaded_again(self):
        databases = lookup_module.databases
        databases.use({})
        databases.use_runways({})
        for database in (lookup_module._airports_csv(), lookup_module._runways_csv()):
            database.failed_marker.parent.mkdir(parents=True, exist_ok=True)
            database.failed_marker.touch()

        lookup_module.retry_missing_databases()

        assert databases.airports is None
        assert databases.runways is None
        assert not lookup_module._recent_download_failure()
        assert not lookup_module._recent_download_failure(lookup_module._runways_csv())

    def test_without_download_the_failed_download_holds_the_next_back(self):
        """Loaded again, to be said again to be missing, not downloaded."""
        databases = lookup_module.databases
        databases.use({})
        databases.use_runways({})
        marker = lookup_module._airports_csv().failed_marker
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.touch()

        lookup_module.retry_missing_databases(download=False)

        assert databases.airports is None
        assert databases.runways is None
        assert lookup_module._recent_download_failure()

    def test_databases_that_loaded_are_kept(self):
        databases = lookup_module.databases
        airports = lookup_module.load_airport_database()
        runways = lookup_module.load_runway_database()
        assert airports
        assert runways

        lookup_module.retry_missing_databases()

        assert databases.airports is airports
        assert databases.runways is runways
