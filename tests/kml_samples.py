"""Small KML files of every kind, for the tests of the build."""

TRACK_KML = """<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
  <Document><Placemark><name>EDAQ - EDDC</name><gx:Track>
    <when>{year}-03-15T10:00:00Z</when><gx:coord>12.05 51.55 110</gx:coord>
    <when>{year}-03-15T10:10:00Z</when><gx:coord>12.5 51.4 800</gx:coord>
    <when>{year}-03-15T10:20:00Z</when><gx:coord>13.76 51.13 230</gx:coord>
  </gx:Track></Placemark></Document></kml>
"""

# A track without any date: its year cannot be determined
UNDATED_KML = """<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark>
  <name>somewhere</name><LineString><coordinates>
    -3.70,40.41,700 -3.60,40.50,900 -3.50,40.60,1200
  </coordinates></LineString></Placemark></Document></kml>
"""

# A dated flight and an undated track in Spain in one file: the flight is
# exported, the track left out
PARTLY_DATED_KML = """<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
  <Document><Placemark><name>EDAQ - EDDC</name>
  <TimeStamp><when>{year}-03-15</when></TimeStamp><LineString><coordinates>
    12.05,51.55,110 12.5,51.4,800 13.76,51.13,230
  </coordinates></LineString></Placemark><Placemark>
  <name>somewhere</name><LineString><coordinates>
    -3.70,40.41,700 -3.60,40.50,900 -3.50,40.60,1200
  </coordinates></LineString></Placemark></Document></kml>
"""

# A line whose altitudes are above the ground, not above sea level: its
# points count, but it is no flight path
CLAMPED_KML = """<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark>
  <name>EDAQ - EDDC</name><TimeStamp><when>{year}-03-15</when></TimeStamp>
  <LineString><altitudeMode>relativeToGround</altitudeMode><coordinates>
    12.05,51.55,0 12.5,51.4,700 13.76,51.13,0
  </coordinates></LineString></Placemark></Document></kml>
"""

# A dated recording that never left its spot
PARKED_KML = """<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
  <Document><Placemark><name>EDAQ</name><gx:Track>
    <when>{year}-03-15T10:00:00Z</when><gx:coord>12.05 51.55 110</gx:coord>
    <when>{year}-03-15T10:10:00Z</when><gx:coord>12.05 51.55 111</gx:coord>
  </gx:Track></Placemark></Document></kml>
"""

# A waypoint file: places marked on the map, no flight
WAYPOINTS_KML = """<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
  <Placemark><name>EDAQ</name><Point><coordinates>12.05,51.55,110</coordinates></Point></Placemark>
  <Placemark><name>EDDC</name><Point><coordinates>13.76,51.13,230</coordinates></Point></Placemark>
</Document></kml>
"""

# A line of which only one point is valid: the other is off the globe
ONE_POINT_LINE_KML = """<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark>
  <name>EDAQ - EDDC</name><TimeStamp><when>{year}-03-15</when></TimeStamp>
  <LineString><coordinates>12.05,51.55,110 512.5,151.4,300</coordinates></LineString>
</Placemark></Document></kml>
"""

# A route plan: a line without altitudes
ROUTE_PLAN_KML = """<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark>
  <name>EDAQ - EDDC</name><TimeStamp><when>{year}-03-15</when></TimeStamp>
  <LineString><coordinates>12.05,51.55 12.5,51.4 13.76,51.13</coordinates></LineString>
</Placemark></Document></kml>
"""


def write_kml(path, year=2025, template=TRACK_KML):
    """Write ``template`` for a flight of ``year`` to ``path``."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(template.format(year=year), encoding="utf-8")
    return str(path)
