"""Constants used throughout Flown."""

# === Unit Conversions ===
METERS_TO_FEET = 3.28084
FEET_TO_METERS = 1.0 / METERS_TO_FEET

# 1 NM = exactly 1.852 km by definition
KM_TO_NAUTICAL_MILES = 1.0 / 1.852

# Time conversion
SECONDS_PER_HOUR = 3600

# === Groundspeed Calculations ===
# Above this a groundspeed is a position or clock glitch rather than a
# measurement: faster than any piston or turboprop aircraft with a good
# tailwind, and than most light jets. Such a speed counts as unknown.
MAX_GROUNDSPEED_KNOTS = 600
# A longer final interval is a break in the log, not a timed segment.
MAX_FINAL_SEGMENT_SECONDS = 600
# The same in kilometres a second, how far two timed fixes may be apart
MAX_KM_PER_SECOND = MAX_GROUNDSPEED_KNOTS / KM_TO_NAUTICAL_MILES / SECONDS_PER_HOUR
# Faster than this up or down is no light aircraft but a logger that lost
# its fix
MAX_VERTICAL_FT_PER_SECOND = 60.0
MIN_SEGMENT_TIME_SECONDS = 0.1  # Avoid division by very small time differences
SPEED_WINDOW_SECONDS = 120  # 2 minute rolling average window for speed calculation

# === Timestamps ===
# How far a timestamp may be from the median of its track before it counts
# as a clock error. Generous for a flight, which is over within a day, and
# even for a logger left running for days; far below the errors it catches
# (a clock at its default date, a GPS week rollover of almost 20 years). The
# parser drops such a stamp, and the obfuscator moves it on its own.
MAX_TIMESTAMP_DISTANCE_SECONDS = 7 * 24 * 3600
# A logger that knows the date before the time writes 00:00:00 until its clock
# is set. Such a start of a track is told by the gap after it: longer than
# this, and than this many of the usual intervals of the track. What follows
# would carry the time of day of the flight, counted from that midnight.
STALE_MIDNIGHT_GAP_SECONDS = 10 * 60
STALE_MIDNIGHT_GAP_INTERVALS = 20
# The clock may tick from midnight on, which takes no longer than a cold start
# of the GPS. A first point of its own has to be in the first second of the
# day, but several may start with one that a logger wrote a few seconds later.
STALE_MIDNIGHT_RUN_SECONDS = 15 * 60
STALE_MIDNIGHT_START_SECONDS = 60

# === Altitude Gain ===
# A climb counts toward the altitude gain of a path only once the altitude has
# risen this far above the lowest point since the last descent, and a descent
# ends it only once the altitude has fallen this far below the highest point.
# GPS and barometric altitudes wander by a few meters from fix to fix; summing
# every small rise would turn a level cruise into thousands of feet of climb.
ALTITUDE_GAIN_HYSTERESIS_FT = 50.0

# === Validation Ranges ===
LAT_MIN = -90.0
LAT_MAX = 90.0
LON_MIN = -180.0
LON_MAX = 180.0
ALT_MIN_M = -1000.0  # Below sea level limit
ALT_MAX_M = 50000.0  # Upper atmosphere limit

# === Airport Detection ===
AIRPORT_DISTANCE_THRESHOLD_KM = 1.5  # Distance threshold for deduplicating airports
AIRPORT_GRID_SIZE_DEGREES = (
    0.018  # Grid cell size in degrees (~2km at equator) for spatial indexing
)

# === Path Sampling ===
PATH_SAMPLE_MAX_SIZE = 50  # Maximum sample size for path analysis
PATH_SAMPLE_MIN_SIZE = 5  # Minimum sample size for path analysis

# How far from the coordinates of its airport a flight may start or end: the
# ends of the flights in data/ lie within 1.3 km of them. Further out, the
# recording was cut short or the name is wrong
AIRPORT_MAX_FLOWN_KM = 10.0

# === Mid-Flight Detection ===
# Heights are above the field elevation when the airport database knows it
# (see airports.reference_altitude), above sea level otherwise
MID_FLIGHT_MIN_ALTITUDE_M = 400  # Minimum height to consider mid-flight start
MID_FLIGHT_MAX_VARIATION_M = 100  # Maximum altitude variation for stable flight

# === Landing Detection ===
# Groundspeed below which a touchdown ends in a full stop, and a flight at
# a field without an elevation is on the ground (airports._level_and_slow)
LANDING_STOP_KNOTS = 25.0
LANDING_MAX_ALTITUDE_M = 600  # Maximum height for valid landing endpoint
LANDING_FALLBACK_ALTITUDE_M = 1000  # Fallback height threshold for short paths

# === XML/KML Namespaces ===
KML_NAMESPACE = "http://www.opengis.net/kml/2.2"
GX_NAMESPACE = "http://www.google.com/kml/ext/2.2"

KML_NAMESPACES = {"kml": KML_NAMESPACE, "gx": GX_NAMESPACE}

# === ICAO Region Prefixes ===
# Valid first letters of ICAO airport codes by region.
# Excludes I (not assigned), J (not assigned for airports),
# Q (reserved for non-geographic use), X (not assigned).
ICAO_REGION_PREFIXES = "ABCDEFGHKLMNOPRSTUVWYZ"

# === Cache ===
# Where the caches go (see flown.cache), read once when that module is
# first imported: the command line sets it from --cache-dir before
CACHE_DIR_ENV = "FLOWN_CACHE_DIR"

# === Site ===
# The Python of this package, zipped, which the page fetches when a visitor
# drops flights on it and runs with Pyodide in a worker (see browser.py and
# frontend/services/localWorker.ts): the build of their flights in their
# browser is the one the site was built with
PYTHON_SOURCES_FILE = "flown-src.zip"
