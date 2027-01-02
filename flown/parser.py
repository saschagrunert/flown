"""KML file parsing for flight tracking data."""

import logging
import os
import re
import zipfile
import zlib
from bisect import bisect_left
from compression.zstd import ZstdError
from pathlib import Path
from typing import TYPE_CHECKING, Any

from lxml import etree

from .aircraft import parse_aircraft_from_filename
from .constants import (
    KML_NAMESPACE,
    KML_NAMESPACES,
    MAX_TIMESTAMP_DISTANCE_SECONDS,
    STALE_MIDNIGHT_GAP_SECONDS,
)
from .exceptions import KMLParseError
from .helpers import (
    leading_stamps_before_gap,
    parse_timestamp_epoch,
)
from .landings import name_airports, path_landings
from .logger import logger
from .parser_cache import (
    CachedParse,
    get_cache_key,
    load_cached_parse,
    save_to_cache,
)
from .parser_common import (
    NON_MSL_ALTITUDE_MODES,
    altitude_mode,
    extract_placemark_metadata,
    extract_year_from_timestamp,
    local_name,
    parse_coordinate_point,
    start_point,
)
from .parser_gx_track import process_gx_track, timed_path, timestamps_in_order
from .parser_standard import join_split_lines, process_standard_coordinates
from .validation import MAX_KML_FILE_SIZE

if TYPE_CHECKING:
    from .landings import FlightLandings
    from .parser_common import ContainerTimes
    from .types import FlightPath, FlightPathGroup, PathMetadata, PlacemarkMetadata

__all__ = [
    "ParseResult",
    "load_cached_entry",
    "parse_and_cache",
    "parse_size",
]

# What reading a damaged KMZ archive raises. ValueError: a member name that is
# no UTF-8 (UnicodeDecodeError) or an offset before the start of the file. The
# errors of the compressions are none of zipfile's (bzip2 has an OSError).
# zipfile takes lzma as optional, and so does this: a Python built without it,
# as one for the browser may be, cannot read such a member anyway.
_DAMAGED_ARCHIVE_ERRORS: tuple[type[Exception], ...] = (
    zipfile.BadZipFile,
    zipfile.LargeZipFile,
    EOFError,
    ValueError,
    zlib.error,
    ZstdError,
)
try:
    from lzma import LZMAError
except ImportError:  # pragma: no cover - every Python the tests run on has it
    pass
else:
    _DAMAGED_ARCHIVE_ERRORS += (LZMAError,)

# The share of the points of a line that need a timed Point of their own before
# the line takes their times (see _time_lines_by_points)
_MIN_TIMED_SHARE = 0.95

# What a parse returns: the flat coordinate list, the flight paths and the
# metadata of each path
type ParseResult = tuple[FlightPath, FlightPathGroup, list[PathMetadata]]


def _gx_coord_counts(root: etree._Element) -> tuple[int, int]:
    """The gx:coord elements in a gx:Track and those the track parser ignores.

    Both counts come from wildcard iterations, which run in C: an XPath
    that walked the ancestors of every coord took a tenth of a parse. A
    track inside another (no exporter writes one) is counted with the
    outer one, not a second time.
    """
    in_tracks = sum(
        1
        for track in root.iter("{*}Track")
        if next(track.iterancestors("{*}Track"), None) is None
        for _ in track.iter("{*}coord")
    )
    return in_tracks, sum(1 for _ in root.iter("{*}coord")) - in_tracks


# Archives inside a KMZ, which it is not unpacked into
_NESTED_ARCHIVE_SUFFIXES = (".kmz", ".zip")
# The document Google Earth writes at the root of the archive
_KMZ_DOCUMENT = "doc.kml"


def _is_macos_metadata(name: str) -> bool:
    """Whether a member is the resource fork macOS adds to a zip it makes.

    "__MACOSX/doc.kml" or "._doc.kml" holds a few bytes of Finder data
    under the name of a real file, not a KML document.
    """
    return name.startswith("__MACOSX/") or name.rpartition("/")[2].startswith("._")


def _kmz_documents(members: list[zipfile.ZipInfo]) -> list[zipfile.ZipInfo]:
    """The members of a KMZ archive that are KML documents."""
    return [
        info
        for info in members
        if info.filename.lower().endswith(".kml")
        and not info.is_dir()
        and not _is_macos_metadata(info.filename)
    ]


def _kmz_document(members: list[zipfile.ZipInfo]) -> zipfile.ZipInfo | None:
    """The KML document among the members: doc.kml at the root when there
    is one, the first other ``.kml`` otherwise."""
    documents = _kmz_documents(members)
    return next(
        (info for info in documents if info.filename.lower() == _KMZ_DOCUMENT),
        documents[0] if documents else None,
    )


def _kmz_members(archive: zipfile.ZipFile) -> list[zipfile.ZipInfo]:
    return [
        info for info in archive.infolist() if not _is_macos_metadata(info.filename)
    ]


def parse_size(kml_file: str) -> int:
    """The bytes of KML a parse of ``kml_file`` reads, 0 for a missing file.

    For a KML file its size. A KMZ archive compresses its document ten to
    twenty times, and the memory a parse takes follows the document, so
    for one this is the size the zip central directory records for the
    member ``_read_kmz`` picks, capped at ``MAX_KML_FILE_SIZE`` like the
    read. Nothing is decompressed. An archive whose directory cannot be
    read counts with its file size: the parse refuses it anyway.
    """
    try:
        size = os.path.getsize(kml_file)
    except OSError:
        return 0
    if not kml_file.lower().endswith(".kmz"):
        return size
    try:
        with zipfile.ZipFile(kml_file) as archive:
            document = _kmz_document(_kmz_members(archive))
    # NotImplementedError: a member that asks for a newer zip version than
    # zipfile knows, which one damaged byte of the directory is enough for
    except (
        zipfile.BadZipFile,
        zipfile.LargeZipFile,
        OSError,
        EOFError,
        ValueError,
        NotImplementedError,
    ):
        return size
    if document is None:
        return size
    return min(document.file_size, MAX_KML_FILE_SIZE)


def _read_kmz(kmz_file: str) -> bytes:
    """The KML document of a KMZ archive (see ``_kmz_document``).

    Google Earth writes the document as doc.kml, usually first; other
    members are images and models the track does not need. Any other KML
    document in it is not read, with a warning. The member is
    read only up to ``MAX_KML_FILE_SIZE``, whatever the archive claims,
    and an archive inside the archive is refused rather than unpacked.
    """
    try:
        with zipfile.ZipFile(kmz_file) as archive:
            members = _kmz_members(archive)
            nested = [
                info.filename
                for info in members
                if info.filename.lower().endswith(_NESTED_ARCHIVE_SUFFIXES)
            ]
            if nested:
                # Quoted, here and below: the archive picks the names of its
                # members, and one may hold control sequences of a terminal
                raise KMLParseError(
                    f"KMZ archive holds another archive ({nested[0]!r}); unzip it "
                    "and pass the KML file instead",
                    file_path=kmz_file,
                )
            document = _kmz_document(members)
            if document is None:
                raise KMLParseError(
                    "KMZ archive holds no .kml file", file_path=kmz_file
                )
            others = len(_kmz_documents(members)) - 1
            if others:
                # Only one is read: the flights of the others would be
                # missing without a word
                logger.warning(
                    "%s: the KMZ archive holds %d more KML file(s) than %r, "
                    "which are not read; unzip it and pass them as files",
                    Path(kmz_file).name,
                    others,
                    document.filename,
                )
            if document.file_size > MAX_KML_FILE_SIZE:
                raise KMLParseError(
                    f"The KML file in the archive is too large "
                    f"({document.file_size / 1024 / 1024:.1f} MB, max "
                    f"{MAX_KML_FILE_SIZE / 1024 / 1024:.0f} MB)",
                    file_path=kmz_file,
                )
            with archive.open(document) as member:
                data = member.read(MAX_KML_FILE_SIZE + 1)
    except _DAMAGED_ARCHIVE_ERRORS as e:
        raise KMLParseError(f"Not a valid KMZ archive: {e}", file_path=kmz_file) from e
    # A compression method zipfile does not know (such as Deflate64). Before
    # RuntimeError, which it is a kind of.
    except NotImplementedError as e:
        raise KMLParseError(
            f"The KMZ archive uses a compression this tool cannot read, unzip "
            f"it first: {e}",
            file_path=kmz_file,
        ) from e
    # zipfile raises RuntimeError for a member that needs a password
    except RuntimeError as e:
        raise KMLParseError(
            f"The KML file in the archive is encrypted, unzip it first: {e}",
            file_path=kmz_file,
        ) from e
    if len(data) > MAX_KML_FILE_SIZE:
        raise KMLParseError(
            "The KML file in the archive is larger than it claims", file_path=kmz_file
        )
    return data


def _refuse_entity_declarations(tree: etree._ElementTree, kml_file: str) -> None:
    """Refuse a document whose internal DTD subset declares entities.

    No KML exporter writes one. The parser resolves no entities, and
    libxml2 2.11 and later limit how far one can amplify, but a refusal
    here keeps a "billion laughs" document out whatever the libxml2 below
    lxml does.
    """
    # lxml-stubs knows neither internalDTD's type nor its entity iterator
    dtd: Any = tree.docinfo.internalDTD
    if dtd is not None and any(True for _ in dtd.iterentities()):
        raise KMLParseError(
            "Entity declarations are not allowed in a KML file", file_path=kml_file
        )


# The namespace of the gx: elements, which a file that uses them may not
# declare (see _repaired)
_GX_DECLARATION = b'xmlns:gx="http://www.google.com/kml/ext/2.2"'
# The start tag of the root, with the prefix of a writer that gives the KML
# namespace one (<kml:kml>)
_KML_START = re.compile(rb"<((?:[\w.-]+:)?kml)(?=[\s/>])")
# The elements a KML document starts with; some writers leave the <kml> out
_KML_ROOTS = frozenset({"kml", "Document", "Folder", "Placemark"})
# The byte order mark some Windows editors put before a UTF-8 document
_UTF8_BOM = b"\xef\xbb\xbf"
# The encoding of an XML declaration that names UTF-16, in single bytes. The
# white space before it from its first byte only, or a long run of it would
# take a time that grows with its square.
_UTF16_LABEL = re.compile(
    rb"(<\?xml[^>]*?)(?<!\s)\s+encoding\s*=\s*([\"'])utf-?16(?:le|be)?\2",
    re.IGNORECASE,
)
# The namespaces of KML: Google Earth's legacy ones (earth.google.com/kml/2.0
# to 2.2) and those of the OGC (opengis.net/kml/2.2 and 2.3)
_KML_NAMESPACE_PATTERN = re.compile(
    r"http://(?:earth\.google\.com|www\.opengis\.net)/kml/\d+\.\d+"
)


def _xml_parser(*, recover: bool = False) -> etree.XMLParser:
    """The parser of a document: no entities, no network, no comments.

    huge_tree lifts libxml2's 10 MB limit per text node, which a single
    long <coordinates> reaches well below the accepted file size. Entities
    stay unresolved and the amplification limit still applies. Comments
    and processing instructions are dropped while parsing, so the text
    around one is a single text again: elem.text stopped at a comment
    inside a <coordinates>, a <gx:coord>, a <when> or a <name> and lost the
    points or the words after it. ``recover`` reads what it can of a
    damaged document (see ``_parse_kml_tree``).
    """
    return etree.XMLParser(
        resolve_entities=False,
        no_network=True,
        huge_tree=True,
        remove_comments=True,
        remove_pis=True,
        recover=recover,
    )


def _repaired(data: bytes) -> bytes | None:
    """A document with the slips of some writers mended, None if it has none.

    White space before the XML declaration, which allows nothing before
    it (also after a UTF-8 byte order mark, which goes with it: UTF-8 is
    what a document without one is read as), a declaration that names
    UTF-16 in a document of single bytes, which cannot be that (a writer
    that built it as a string and saved that as UTF-8, which it is read
    as), and gx: elements without the declaration of their namespace.
    """
    repaired = data
    text = data.removeprefix(_UTF8_BOM)
    if text[:1].isspace() and text.lstrip().startswith(b"<?xml"):
        repaired = text.lstrip()
    if label := _UTF16_LABEL.match(repaired):
        repaired = label[1] + repaired[label.end() :]
    if b"<gx:" in repaired and b"xmlns:gx" not in repaired:
        repaired = _KML_START.sub(rb"<\1 " + _GX_DECLARATION, repaired, count=1)
    return repaired if repaired != data else None


def _parse_kml_tree(kml_file: str) -> tuple[etree._Element, KMLParseError | None]:
    """Parse a KML (or KMZ) file into its XML root element.

    A document that is no well-formed XML is read once more with the slips
    of some writers mended (see ``_repaired``), and then for what it holds
    up to where it is damaged: a logger whose battery ran out leaves a
    file cut off in the middle of its track. The second value is the error
    of such a damaged one (None for a sound one), which the caller raises
    when no path came of it.
    """
    damage: KMLParseError | None = None
    try:
        if kml_file.lower().endswith(".kmz"):
            data = _read_kmz(kml_file)
        else:
            # Read here rather than by etree.parse from the path: libxml2
            # reports a byte that is no UTF-8 (a Windows-1252 "ü" in a name)
            # in a file it reads as an OSError, and the damage recovery that
            # reads the same bytes inside a KMZ never ran. The name as
            # bytes: one that is not UTF-8 (unzipped from a Windows archive,
            # copied off an old FAT drive) holds surrogates.
            with open(os.fsencode(kml_file), "rb") as file:
                data = file.read()
            if data.startswith(b"PK\x03\x04"):
                raise KMLParseError(
                    "a KMZ archive named .kml, rename it to .kmz", file_path=kml_file
                )
        tree = etree.fromstring(data, _xml_parser()).getroottree()
    except etree.ParseError as e:
        # The message of lxml without the file it appends (see KMLParseError)
        damage = KMLParseError(
            f"XML parsing error: {e.msg}", file_path=kml_file, line_number=e.lineno
        )
        tree, mended = _parse_damaged(data)
        if tree is None:
            raise damage from e
        if mended:
            damage = None
    except OSError as e:
        raise KMLParseError(f"File I/O error: {e}", file_path=kml_file) from e

    _refuse_entity_declarations(tree, kml_file)
    root = tree.getroot()
    if logger.isEnabledFor(logging.DEBUG):
        logger.debug("\n  Root tag: %s", root.tag)
        logger.debug("Root attrib: %s", root.attrib)
        all_tags = {local_name(elem.tag) for elem in root.iter()}
        logger.debug("All unique tags in file: %s", sorted(all_tags))
    return root, damage


def _parse_damaged(data: bytes) -> tuple[etree._ElementTree | None, bool]:
    """The tree of a document that is no well-formed XML, and whether mended.

    Mended (see ``_repaired``), when that makes it well-formed: True. Else
    what libxml2 recovers of it, which holds what comes before the damage:
    False, and None for the tree when nothing is left of it.
    """
    repaired = _repaired(data)
    if repaired is not None:
        try:
            return etree.fromstring(repaired, _xml_parser()).getroottree(), True
        except etree.ParseError:
            pass
    # The mended document first, whose gx: elements are in their namespace,
    # then the file as it is, should mending have left nothing to recover
    for document in (repaired, data):
        if document is None:
            continue
        parser = _xml_parser(recover=True)
        try:
            root = etree.fromstring(document, parser)
        except etree.ParseError:  # pragma: no cover - recovering returns None
            root = None
        if root is not None:
            break
    else:
        return None, False
    # Cut off: the document ended with elements still open. Damage
    # anywhere else (content after the end, a stray "&" in a name) leaves
    # the last value whole, and libxml2 reads on past it.
    if any(
        error.type == etree.ErrorTypes.ERR_TAG_NOT_FINISHED
        for error in parser.error_log
    ):
        _drop_cut_value(root)
    return root.getroottree(), False


def _drop_cut_value(root: etree._Element) -> None:
    """Leave out the value a recovered document may hold only the start of.

    The last element read (the last child of the last child, and so on:
    the last to start) is where a cut-off file ends, in the middle of a
    value: "8.12" of "8.1234", 2 km off. A <coordinates> loses its last
    point, any other element (a <gx:coord>, a <when>, one cut in its name)
    goes as a whole. Only for a document that ended with elements still
    open (see ``_parse_damaged``): one cut off just after a value costs
    that point.
    """
    last = root
    while len(last):
        last = last[-1]
    if last is root:
        return
    if local_name(last.tag) == "coordinates":
        text = (last.text or "").rstrip()
        points = text.split()
        last.text = text[: len(text) - len(points[-1])] if points else text
        return
    parent = last.getparent()
    if parent is None:
        return
    parent.remove(last)
    if local_name(last.tag) != "coord":
        return
    # A track that pairs each <when> with its <gx:coord> keeps the <when>
    # of the dropped one, which would warn of counts that differ (see
    # parser_gx_track): it goes too
    whens = [child for child in parent if local_name(child.tag) == "when"]
    coords = sum(1 for child in parent if local_name(child.tag) == "coord")
    if len(whens) == coords + 1:
        parent.remove(whens[-1])


def _document_namespaces(root: etree._Element) -> dict[str, str]:
    """The namespaces to search a document with.

    Google Earth's legacy namespaces (http://earth.google.com/kml/2.x) hold
    the same elements as the OGC one and are used together with gx:Track.
    A root element in such a namespace takes the place of the ``kml`` prefix,
    a ``<kml>`` in any namespace and also another root (a ``<Document>``
    some writers start with) in one of KML's.

    The namespace comes from the tag as it is: etree.QName refuses the tag
    "kml:kml" that recovering a document leaves of a prefix it never
    declared, which is in no namespace.
    """
    tag = root.tag if isinstance(root.tag, str) else ""
    namespace = tag[1:].partition("}")[0] if tag.startswith("{") else ""
    if (
        namespace
        and namespace != KML_NAMESPACE
        and (local_name(tag) == "kml" or _KML_NAMESPACE_PATTERN.fullmatch(namespace))
    ):
        return {**KML_NAMESPACES, "kml": namespace}
    return KML_NAMESPACES


def _extract_kml_elements(
    root: etree._Element, kml_file: str
) -> tuple[list[etree._Element], list[etree._Element], list[etree._Element]]:
    """Extract coordinate elements, gx:Track elements and placemarks."""
    # Google Earth extensions, KML 2.3 and unprefixed geometry can all
    # occur in one file. Collect each kind in document order, even when
    # an earlier element of that kind used a different namespace.
    coord_elements = list(root.iter("{*}coordinates"))
    tracks = list(root.iter("{*}Track"))
    placemarks = list(root.iter("{*}Placemark"))

    logger.debug("Found %d coordinate elements", len(coord_elements))
    for i, elem in enumerate(coord_elements[:2]):
        logger.debug(
            "Element %d text preview: %s",
            i,
            str(elem.text)[:100] if elem.text else "None",
        )

    if tracks:
        track_gx_coords, loose_gx_coords = _gx_coord_counts(root)
        logger.debug(
            "Found %d gx:Track element(s) with %d gx:coord elements",
            len(tracks),
            track_gx_coords,
        )
        if loose_gx_coords:
            logger.warning(
                "%s: %d gx:coord element(s) outside of gx:Track were ignored",
                Path(kml_file).name,
                loose_gx_coords,
            )

    return coord_elements, tracks, placemarks


def _build_coord_metadata_map(
    placemarks: list[etree._Element],
    namespaces: dict[str, str],
    tracks_with_path: set[int],
) -> tuple[dict[int, PlacemarkMetadata], set[int]]:
    """Map coordinate elements to their placemark metadata.

    Also returns the ids of the LineString coordinates to skip: a placemark
    holding both a track and a LineString (a MultiGeometry) is one feature,
    and the LineString is the fallback geometry for viewers without gx
    support. Parsing both would count the flight twice. Only the tracks
    that made a path (``tracks_with_path``, see ``process_gx_track``) count,
    in whichever namespace: the <Track> of KML 2.3 is in that of OGC. One
    the parser leaves out, or one that yields no path (an empty
    <gx:Track/>, 2D gx:coords, a track clamped to the ground), leaves its
    flight to the LineString.
    """
    coord_to_metadata: dict[int, PlacemarkMetadata] = {}
    track_fallback_lines: set[int] = set()
    container_times: ContainerTimes = {}
    for placemark in placemarks:
        placemark_coords = list(placemark.iter("{*}coordinates"))
        if not placemark_coords:
            continue

        if any(id(track) in tracks_with_path for track in placemark.iter("{*}Track")):
            for coord_elem in placemark_coords:
                parent = coord_elem.getparent()
                if parent is not None and local_name(parent.tag) == "LineString":
                    track_fallback_lines.add(id(coord_elem))

        metadata = extract_placemark_metadata(placemark, namespaces, container_times)
        for coord_elem in placemark_coords:
            coord_to_metadata[id(coord_elem)] = metadata

    if track_fallback_lines:
        logger.debug(
            "Ignoring %d LineString(s) next to a gx:Track in the same placemark",
            len(track_fallback_lines),
        )
    return coord_to_metadata, track_fallback_lines


def _select_line_coordinates(
    coord_elements: list[etree._Element], kml_file: str
) -> tuple[list[etree._Element], set[int]]:
    """The <coordinates> that are parsed, and the lines without altitudes.

    Only a LineString (on its own or in a MultiGeometry) is a flight path. A
    Point is kept: it is counted, but a single position never forms a path.
    Everything else, the rings of a Polygon above all, is an area rather than
    a flight and is skipped. The second value holds the ids of the lines
    whose altitudes are not above sea level (see NON_MSL_ALTITUDE_MODES).
    """
    selected: list[etree._Element] = []
    unknown_altitude: set[int] = set()
    skipped = 0
    for elem in coord_elements:
        parent = elem.getparent()
        kind = local_name(parent.tag) if parent is not None else ""
        if parent is not None and kind == "LineString":
            mode = altitude_mode(parent)
            if mode in NON_MSL_ALTITUDE_MODES:
                logger.warning(
                    "%s: LineString with altitudeMode %s ignored: its altitudes "
                    "are not above sea level",
                    Path(kml_file).name,
                    mode,
                )
                unknown_altitude.add(id(elem))
        elif kind != "Point":
            # SkyDemon writes an empty <coordinates /> into its gx:Track
            if elem.text and elem.text.strip():
                skipped += 1
            continue
        selected.append(elem)
    if skipped:
        logger.warning(
            "%s: %d <coordinates> outside of a LineString or Point (such as a "
            "Polygon) ignored",
            Path(kml_file).name,
            skipped,
        )
    return selected, unknown_altitude


def _time_lines_by_points(
    path_groups: FlightPathGroup,
    path_metadata: list[PathMetadata],
    coord_elements: list[etree._Element],
    coord_to_metadata: dict[int, PlacemarkMetadata],
    kml_file: str,
) -> None:
    """Give the points of the lines the times of the Points at the same place.

    Flightradar24 and GPSBabel draw a flight as a line, which holds no
    times, and next to it a Point with a <TimeStamp> for every point of it.
    Taken in the order of the file, as an aircraft comes by a place twice,
    and only when nearly all points of a line have one: a few timed markers
    along a route are no recording. The times go through the checks of a
    gx:Track (see ``parser_gx_track.timed_path``).

    A line whose times have a long gap no more than
    ``STALE_MIDNIGHT_RUN_SECONDS`` after the first of them or before the last
    stays without: what stands apart there may be the midnight a logger writes
    until its clock is set, or the end of the day, and either may tick. A hop
    that short before or after a long stop, which cannot be told from them,
    costs the line its times as well. The obfuscator only warns of either
    among Points, and counted from the one or up to the other the flight
    would give its time of day away. The gap is looked for in the times
    in order, as the midnight need not be the first Point, and before
    ``timed_path`` drops one: in an obfuscated file, where the flight starts
    at midnight on January 1st, it takes neither for stale.
    """
    filename = Path(kml_file).name
    stamps: list[tuple[str, float]] = []
    places: dict[tuple[float, float], list[int]] = {}
    for elem in coord_elements:
        parent = elem.getparent()
        placemark = coord_to_metadata.get(id(elem))
        if parent is None or placemark is None or local_name(parent.tag) != "Point":
            continue
        when = placemark["timestamp"]
        ts = parse_timestamp_epoch(when)
        point = parse_coordinate_point(elem.text or "", filename)
        if when is None or ts is None or point is None:
            continue
        places.setdefault(point[:2], []).append(len(stamps))
        stamps.append((when, ts))

    first = 0
    for index, path in enumerate(path_groups):
        points: list[tuple[float, float, float | None, str]] = []
        timestamps: list[float | None] = []
        position = first
        for lat, lon, alt, _ in path:
            here = places.get((lat, lon), [])
            found = bisect_left(here, position)
            when, ts = "", None
            if found < len(here):
                position = here[found] + 1
                when, ts = stamps[here[found]]
            points.append((lat, lon, alt, when))
            timestamps.append(ts)
        if len(path) - timestamps.count(None) < _MIN_TIMED_SHARE * len(path):
            continue
        run = [
            ts
            for ts, kept in zip(
                timestamps, timestamps_in_order(timestamps), strict=True
            )
            if kept and ts is not None
        ]
        # The end read backwards, as the clock may tick there as well
        if any(
            leading_stamps_before_gap(ends, STALE_MIDNIGHT_GAP_SECONDS)
            for ends in (run, [-ts for ts in reversed(run)])
        ):
            continue
        timed, whens = timed_path(points, timestamps, filename, [])
        # The same time for all is no time of theirs but one of their Folder
        if len(whens) < _MIN_TIMED_SHARE * len(path) or whens[0] == whens[-1]:
            continue
        # The next line may start at the point where this one ended
        first = position - 1
        path_groups[index] = timed
        # The first point may have been a stale fix far off, which is gone now
        path_metadata[index]["start_point"] = start_point(timed[0])
        path_metadata[index]["timestamp"] = whens[0]
        path_metadata[index]["end_timestamp"] = whens[-1]
        path_metadata[index]["year"] = extract_year_from_timestamp(whens[0])
        path_metadata[index].pop("span_share", None)
        logger.debug("Gave a line the times of %d Points in %s", len(whens), filename)

    # The lines were joined while they had no times, which ends a flight at
    # every touch-and-go of one drawn a line for every two positions
    if first:
        joined = join_split_lines(path_groups, path_metadata, timed=True)
        path_groups[:], path_metadata[:] = joined


def _date_lines_by_points(
    path_metadata: list[PathMetadata],
    coord_elements: list[etree._Element],
    coord_to_metadata: dict[int, PlacemarkMetadata],
) -> None:
    """Give the lines without a year the one of the file's dated Points.

    Some exports draw the flight as a line without times and put its times
    on Point placemarks next to it: Flightradar24 a "Trail" of positions,
    each with a <TimeStamp>, SkyDemon a "Log Start: 04 Feb 2025 10:35 Z"
    marker. Only when all of those Points fall into one year, or have times
    within ``MAX_TIMESTAMP_DISTANCE_SECONDS`` of each other (a flight across
    New Year): then the year of the earliest, as a track goes by its start.
    """
    if all(metadata.get("year") is not None for metadata in path_metadata):
        return
    dated = [
        (placemark["timestamp"], year)
        for elem in coord_elements
        if (parent := elem.getparent()) is not None
        and local_name(parent.tag) == "Point"
        and (placemark := coord_to_metadata.get(id(elem))) is not None
        and (year := placemark["year"]) is not None
    ]
    years = {year for _, year in dated}
    if len(years) > 1:
        timed = sorted(
            (time, year)
            for timestamp, year in dated
            if (time := parse_timestamp_epoch(timestamp)) is not None
        )
        if len(timed) < len(dated) or (
            timed[-1][0] - timed[0][0] > MAX_TIMESTAMP_DISTANCE_SECONDS
        ):
            return
        years = {timed[0][1]}
    if len(years) != 1:
        return
    (year,) = years
    for metadata in path_metadata:
        if metadata.get("year") is None:
            metadata["year"] = year
            logger.debug("Dated a line without times by its Points: %d", year)


def _date_paths_by_name(path_metadata: list[PathMetadata]) -> None:
    """Give the paths still without a year the one of a date in their name.

    Last of all, as the forms it reads ("16.08.2026", see
    ``date_tokens.dated_name``) are those of other numbers as well.
    """
    for metadata in path_metadata:
        year = metadata.pop("name_year", None)
        if year is not None and metadata.get("year") is None:
            metadata["year"] = year


def _drop_untimed_lines(
    path_groups: FlightPathGroup,
    path_metadata: list[PathMetadata],
    track_paths: FlightPathGroup,
    kml_file: str,
) -> None:
    """Leave out the lines without a time in a file whose tracks have times.

    Such a line is no recording but a drawing next to one: the planned
    route ("EDAQ - EDDP" as a few points), which otherwise became a flight
    of its own, with its own airports, in the year of the file's markers
    (see ``_date_lines_by_points``). A line whose placemark has a time
    stays, and so does one with the time of the Folder it is in, unless a
    timed track is in there too: that time is the track's then.
    """
    inherited = [metadata.pop("time_beside_track", False) for metadata in path_metadata]
    if not any(point.ts is not None for path in track_paths for point in path):
        return
    kept = [
        index
        for index, (path, metadata) in enumerate(
            zip(path_groups, path_metadata, strict=True)
        )
        if (metadata.get("timestamp") is not None and not inherited[index])
        or any(point.ts is not None for point in path)
    ]
    dropped = len(path_groups) - len(kept)
    if not dropped:
        return
    logger.warning(
        "%s: %d line(s) without times next to a timed track ignored (a "
        "planned route, not a recording)",
        Path(kml_file).name,
        dropped,
    )
    path_groups[:] = [path_groups[index] for index in kept]
    path_metadata[:] = [path_metadata[index] for index in kept]


def _log_parse_result(
    kml_file: str,
    coordinates: FlightPath,
    path_groups: FlightPathGroup,
    cached: bool,
) -> None:
    suffix = " (cached)" if cached else ""
    logger.debug(
        "✓ Loaded %d points from %s%s", len(coordinates), Path(kml_file).name, suffix
    )
    if path_groups:
        total_alt_points = sum(len(path) for path in path_groups)
        logger.debug(
            "  (%d points have altitude data in %d path(s))",
            total_alt_points,
            len(path_groups),
        )


class _WarningRecorder(logging.Handler):
    """Collects what a parse logs at WARNING and above, for the cache."""

    def __init__(self) -> None:
        super().__init__(logging.WARNING)
        self.warnings: list[tuple[int, str]] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.warnings.append((record.levelno, record.getMessage()))


def load_cached_entry(kml_file: str) -> tuple[CachedParse | None, Path | None]:
    """The cached parse of a KML file (None on a miss) and its entry.

    The entry is where ``parse_and_cache`` stores a fresh parse, which saves
    hashing the file a second time; None when there is no cache. A hit logs
    the warnings of the parse that was cached again.
    """
    cache_path, cache_valid = get_cache_key(kml_file)
    if not (cache_valid and cache_path):
        return None, cache_path
    cached = load_cached_parse(cache_path)
    if cached is None:
        return None, cache_path
    _log_parse_result(kml_file, cached.coordinates, cached.path_groups, cached=True)
    for level, message in cached.warnings:
        logger.log(level, "%s", message)
    return cached, cache_path


def parse_and_cache(
    kml_file: str,
    cache_path: Path | None = None,
) -> tuple[ParseResult, list[FlightLandings | None]]:
    """Parse a KML file and store the result in the cache entry ``cache_path``.

    The cache is not looked up (see ``load_cached_entry``). The warnings of
    the parse are stored with the result, and so are the landings of its
    paths (see ``landings.path_landings``), which are returned with it.
    """
    recorder = _WarningRecorder()
    logger.addHandler(recorder)
    try:
        result = _parse_kml(kml_file)
    finally:
        logger.removeHandler(recorder)
    landings = path_landings(result[1])
    for metadata, found in zip(result[2], landings, strict=True):
        name_airports(metadata, found)
    if cache_path:
        save_to_cache(cache_path, *result, recorder.warnings, landings=landings)
    return result, landings


def _parse_kml(kml_file: str) -> ParseResult:
    coordinates: FlightPath = []
    path_groups: FlightPathGroup = []
    path_metadata: list[PathMetadata] = []

    root, damage = _parse_kml_tree(kml_file)
    namespaces = _document_namespaces(root)

    coord_elements, tracks, placemarks = _extract_kml_elements(root, kml_file)
    # The tracks first, which tell the LineStrings that only stand in for
    # one (see _build_coord_metadata_map), into lists of their own: their
    # points and paths still come after those of the LineStrings
    track_coordinates: FlightPath = []
    track_paths: FlightPathGroup = []
    track_metadata: list[PathMetadata] = []
    # Once per file: it logs its complaints about the name on every call
    aircraft_info = parse_aircraft_from_filename(Path(kml_file).name)
    tracks_with_path = process_gx_track(
        tracks,
        namespaces,
        kml_file,
        track_coordinates,
        track_paths,
        track_metadata,
        aircraft_info,
    )
    coord_to_metadata, track_fallback_lines = _build_coord_metadata_map(
        placemarks, namespaces, tracks_with_path
    )
    if track_fallback_lines:
        coord_elements = [
            elem for elem in coord_elements if id(elem) not in track_fallback_lines
        ]
    coord_elements, unknown_altitude = _select_line_coordinates(
        coord_elements, kml_file
    )

    process_standard_coordinates(
        coord_elements,
        coord_to_metadata,
        kml_file,
        coordinates,
        path_groups,
        path_metadata,
        aircraft_info,
        unknown_altitude,
    )
    _drop_untimed_lines(path_groups, path_metadata, track_paths, kml_file)
    if not track_paths:
        _time_lines_by_points(
            path_groups, path_metadata, coord_elements, coord_to_metadata, kml_file
        )
    _date_lines_by_points(path_metadata, coord_elements, coord_to_metadata)

    coordinates.extend(track_coordinates)
    path_groups.extend(track_paths)
    path_metadata.extend(track_metadata)
    for metadata in track_metadata:
        metadata.pop("time_beside_track", None)
    _date_paths_by_name(path_metadata)

    if damage is not None:
        if not path_groups:
            raise damage
        # Loud: what the file held after the damage may be missing
        logger.warning(
            "%s: damaged, the points after it may be missing (%s)",
            Path(kml_file).name,
            damage,
        )

    _log_parse_result(kml_file, coordinates, path_groups, cached=False)

    if not coordinates:
        # A GPX file named .kml, or the login page an app saved in its place
        kind = local_name(root.tag).rpartition(":")[2]
        if kind not in _KML_ROOTS:
            raise KMLParseError(
                f"not a KML file: its root element is <{kind}>", file_path=kml_file
            )
        # One line with the file name: the files of a run are parsed in
        # parallel, so the lines of several warnings would interleave
        logger.warning(
            "%s: No valid coordinates found (unexpected structure or coordinate "
            "format; run with --debug for details)",
            Path(kml_file).name,
        )

    return coordinates, path_groups, path_metadata
