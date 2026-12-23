/**
 * Path hover - the flight under the pointer, and its values
 *
 * Paths are pixels of a layer and have no events of their own. One
 * `mousemove` handler per map asks what is rendered under the pointer, at
 * most once per frame, and moves one reused tooltip along. MapApp's click
 * dispatcher asks the same (hitTest), and on touch, where nothing hovers, a
 * tap shows the values in a popup instead. The layer manager says which
 * layers to look in and which runs of segments their features stand for
 * (DrawnRuns); this module finds the segment nearest to the pointer among
 * them.
 */
import type {
  LngLat,
  Map as MapLibreMap,
  MapGeoJSONFeature,
  MapMouseEvent,
  Point,
} from "maplibre-gl";
import { Popup } from "../utils/maplibre";
import type { MapApp } from "../mapApp";
import type {
  PathHit,
  PathHitResult,
  PathRunProperties,
  PathSegment,
} from "../types";
import { isTouchDevice } from "../utils/device";
import { frameCoalescer } from "../utils/frameCoalescer";
import { PICK_INTENT_MS } from "../utils/constants";
import { DEGREES_TO_RADIANS, focalLengthPx } from "../utils/geometry";
import {
  closeWhenBehindGlobe,
  isInMarker,
  isOnMarker,
  mapSize,
  toLngLat,
  unwrapLng,
  type LatLon,
  type LngLatTuple,
} from "../utils/mapHelpers";
import { flightCurves } from "../calculations/curves";
import { findNearestOnCurve, findNearestSegment } from "../features/layers";
import { trustedHtml } from "../utils/trustedHtml";

/** The look the hover tooltip and the tapped popup share (styles.css) */
const SEGMENT_DETAILS_CLASS = "segment-details";

/**
 * How far from the pointer a flight still counts as under it, in pixels to
 * each side. A finger covers more of the map than it aims at.
 */
const HIT_PADDING_PX = 5;
const TOUCH_HIT_PADDING_PX = 12;

/**
 * How much further above and below the pointer the map is asked for ribbons
 * over the relief, in pixels. Its query leaves the relief out (see
 * ui/ribbonPick.ts), so it finds a ribbon off by as much as the ground under
 * it is higher or lower than the ground at the pointer; how near they are is
 * told after. Hardly any further to the sides (see plumbSlant).
 */
const RELIEF_QUERY_PADDING_PX = 32;

/** Distance of the tooltip from the pointer, in pixels */
const TOOLTIP_OFFSET_PX = 10;

/** A run of segments of one path, which a feature of a layer stands for */
export interface HoverRun {
  /** Half-open index range of the run within its segment array */
  start: number;
  end: number;
  pathId: number;
}

/** How near a point of the map is to a ribbon of the 3D view as it is drawn */
export interface NearRibbon {
  /** In pixels, 0 on it */
  distance: number;
  /** How far in front of the camera it is there, in pixels */
  depth: number;
  /** The place on the ground under the part of it nearest to the point */
  at: LngLatTuple;
}

/** What the features of one layer stand for */
export interface RunsOnLayer {
  /**
   * The runs its features index by their `r`, and the generation `g` of
   * the features that do so still
   */
  table: { readonly runs: readonly HoverRun[]; readonly g: number };
  /** The segments the runs index into */
  segments: readonly PathSegment[];
  /** A selection's layer, which is on top: it wins a tie */
  selected: boolean;
  /**
   * Ribbons of the 3D view, drawn above their ground: how near `point` is
   * to the ribbon of `feature`, in the copy of the world of the longitude
   * `pointerLng` (see ui/ribbonPick.ts); null for lines
   */
  ribbon:
    | ((
        feature: MapGeoJSONFeature,
        point: Point,
        pointerLng: number,
      ) => NearRibbon | null)
    | null;
  /**
   * The only paths the layer shows, null for every one: a selection in
   * share mode filters the others out, which tiles cut before the filter
   * still have
   */
  only: ReadonlySet<number> | null;
}

/**
 * A button under the values of a tapped segment (see showTapped). Its label
 * is asked again whenever the owner says the state it reads changed
 * (refreshTapped), null for no button: one that kept the label it opened
 * with offered "Select flight" for a flight ticked in a list since, and
 * took it out.
 */
export interface TapAction {
  label(): string | null;
  run(): void;
}

/** The layers to look in, by id */
export interface DrawnRuns {
  layers: ReadonlyMap<string, RunsOnLayer>;
  /**
   * Whether finding nothing may be wrong: a write to a source has not been
   * drawn yet, or the ribbons are out of sight as they settle
   */
  stale: boolean;
}

/** What the hover asks of the layer manager */
export interface HoverPaths {
  /** The map once the path sources exist on it, null before */
  readyMap(): MapLibreMap | null;
  /** The layers drawn now, see DrawnRuns */
  drawnRuns(map: MapLibreMap): DrawnRuns;
  /** The popup of a segment's values, coloured as its runs */
  describe(segment: PathSegment): string;
  /**
   * Get ready for a flight about to be picked, once a pointer has rested
   * on it for PICK_INTENT_MS or a tap shows its values: the page fetches
   * the feature bundle then, which draws the profile of a picked flight
   * (MapApp.followFlightProfile), rather than with the click. Once it has
   * come, being told again costs nothing.
   */
  prepare?(): unknown;
}

/** The parts of the app the hover reads */
type HoverApp = Pick<MapApp, "map" | "wrappedVisible" | "reliefLevel">;

/** A position of the data in the copy of the world nearest to `pointerLng` */
function nearPointer(latLon: LatLon, pointerLng: number): LngLatTuple {
  const [lng, lat] = toLngLat(latLon);
  return [unwrapLng(lng, pointerLng), lat];
}

/**
 * Distance in pixels between a point of the map and a drawn segment, or a
 * piece of its curve.
 *
 * `project` answers for the longitude it is given and does not wrap it, so
 * a segment lands in the copy of the world its data names, however far from
 * the pointer that is. Each end is projected into the copy nearest to
 * `pointerLng`, the pointer's longitude as the map reports it, unwrapped:
 * that is the one drawn under the pointer, which near the antimeridian need
 * not be the copy the pointer itself is in.
 */
export function pixelDistance(
  map: MapLibreMap,
  point: Point,
  pointerLng: number,
  coords: readonly [LatLon, LatLon],
): number {
  const a = map.project(nearPointer(coords[0], pointerLng));
  const b = map.project(nearPointer(coords[1], pointerLng));
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  let t = 0;
  if (lengthSquared > 0) {
    t = ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared;
    t = Math.max(0, Math.min(1, t));
  }
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

/** How near a flight is to the pointer: a line has no depth */
type Nearness = Pick<NearRibbon, "distance" | "depth">;

/** A flight under the pointer, and how far from it in pixels */
interface Candidate extends Nearness {
  hit: PathHit;
  selected: boolean;
}

export class PathHover {
  private readonly app: HoverApp;
  private readonly paths: HoverPaths;
  private destroyed = false;

  /** The map the pointer handlers are registered on */
  private listeningTo: MapLibreMap | null = null;
  /** The last move of the pointer over the map; null once it is off it */
  private lastMove: MapMouseEvent | null = null;
  private readonly hoverFrame = frameCoalescer<void>(() => this.hover());
  private rehoverPending = false;
  /** The one tooltip, created on the first hover and reused from then on */
  private tooltip: Popup | null = null;
  /** The segment the tooltip describes, null while it is closed */
  private hovered: PathSegment | null = null;
  /** The popup a tap opened; a tap elsewhere replaces it */
  private touchPopup: Popup | null = null;
  /** The flight of that popup, whose tooltip it stands in for */
  private tappedPathId: number | null = null;
  /** The button under its values and what it does, if it has one */
  private tapButton: { button: HTMLButtonElement; action: TapAction } | null =
    null;
  /** The wait of a pointer resting on a flight, see HoverPaths.prepare */
  private intentTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Told the segment the tooltip comes to describe, and null as it closes:
   * the flight profile moves its cursor along (ui/flightProfile.ts)
   */
  onHover: ((segment: PathSegment | null) => void) | null = null;

  private readonly handleMouseMove = (e: MapMouseEvent): void => {
    // The overview of the Wrapped dialog is this map, but there to be
    // looked at: no frame is asked for that would find nothing to do
    if (this.app.wrappedVisible) {
      this.lastMove = null;
      return;
    }
    this.lastMove = e;
    // While a button drags the map, or it moves by itself, the flights pass
    // under a pointer that rests on them: every frame would walk the tiles
    // for a tooltip that is gone in the next. It closes until the map has
    // come to rest, and the look then is under the pointer of the last move.
    // (A synthetic event of the tests may come without its DOM event.)
    const map = this.app.map;
    if (map && (e.originalEvent?.buttons || map.isMoving())) {
      this.hoverFrame.cancel();
      this.hideTooltip();
      this.rehoverAtRest(map);
      return;
    }
    // A pointer moves many times per frame, and a query walks the tiles.
    // What the pointer is on is asked in the frame as well, once.
    this.hoverFrame.schedule();
  };

  /** Set while a look waits for the map to come to rest */
  private restPending = false;

  /** Look under the pointer of the last move once `map` comes to rest */
  private rehoverAtRest(map: MapLibreMap): void {
    if (this.restPending) return;
    this.restPending = true;
    map.once("moveend", () => {
      this.restPending = false;
      // A drag ends its move as the button is let go (or its glide after
      // that), so the pointer of the last move is where it rests now
      if (this.destroyed || !this.lastMove) return;
      this.hover(true);
    });
  }

  private readonly handleMouseOut = (): void => {
    this.lastMove = null;
    this.hideTooltip();
  };

  constructor(app: HoverApp, paths: HoverPaths) {
    this.app = app;
    this.paths = paths;
  }

  /** Follow the pointer over `map` */
  listen(map: MapLibreMap): void {
    this.listeningTo = map;
    map.on("mousemove", this.handleMouseMove);
    map.on("mouseout", this.handleMouseOut);
  }

  /** Stop following the pointer, and close what it opened */
  destroy(): void {
    this.destroyed = true;
    this.listeningTo?.off("mousemove", this.handleMouseMove);
    this.listeningTo?.off("mouseout", this.handleMouseOut);
    this.listeningTo = null;
    this.hoverFrame.cancel();
    this.lastMove = null;
    this.hideTooltip();
    this.closeTapped();
  }

  /**
   * The flight drawn at a point of the map, or null beside every flight.
   * Until a `setData` has landed the tiles still hold the data before it,
   * which may have flights where the new data has none, or none where the
   * new data has one: finding nothing then is "stale", neither a flight nor
   * the empty map, and a caller should leave things as they are.
   */
  hitTest(point: Point): PathHitResult {
    return this.look(point).result;
  }

  /**
   * Show the values of the segment a tap hit where the finger was, until
   * the next tap on the map closes them: a pointer that hovers has the
   * tooltip for that, and share mode holds them for a click as well (see
   * LayerManager.onPathClick). `action` is a button under the values, to
   * select the flight or take it out, which closes them. The hover's
   * tooltip of the same flight steps aside while they show: a mouse in
   * share mode had both, and the tooltip could cover the button.
   */
  showTapped(hit: PathHit, lngLat: LngLat, action?: TapAction): void {
    const map = this.app.map;
    if (!map) return;
    this.closeTapped();
    if (this.hovered?.path_id === hit.pathId) this.hideTooltip();
    this.paths.prepare?.();
    const popup = (this.touchPopup = new Popup({
      // Not the tooltip's class: that one takes no pointer events, and
      // this popup has a close button to press
      className: `${SEGMENT_DETAILS_CLASS} segment-popup`,
      // MapLibre would close it on every click on the map, also on one
      // the click dispatcher decides to ignore (a "stale" hit), and the
      // values would go while nothing else happens. The dispatcher closes
      // it when the click is one on the empty map.
      closeOnClick: false,
      maxWidth: "none",
      focusAfterOpen: false,
    }));
    // Before it opens: that is the moment it starts to follow the map
    closeWhenBehindGlobe(map, popup);
    popup
      .setLngLat(lngLat)
      .setHTML(trustedHtml(this.paths.describe(hit.segment)))
      .addTo(map);
    this.tappedPathId = hit.pathId;
    // Closed by its own button as well, which MapLibre does by itself
    popup.on("close", () => {
      if (this.touchPopup !== popup) return;
      this.touchPopup = null;
      this.tappedPathId = null;
      this.tapButton = null;
    });
    if (!action) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "segment-action";
    button.onclick = () => {
      popup.remove();
      action.run();
    };
    popup.getElement()?.querySelector(".popup-container")?.append(button);
    this.tapButton = { button, action };
    this.refreshTapped();
  }

  /**
   * Label the button under the values of a tap anew, or hide it, for the
   * state it reads now (see TapAction)
   */
  refreshTapped(): void {
    if (!this.tapButton) return;
    const { button, action } = this.tapButton;
    const label = action.label();
    button.hidden = label === null;
    if (label !== null) button.textContent = label;
  }

  /** Put away the values a tap left on the map */
  closeTapped(): void {
    this.touchPopup?.remove();
    this.touchPopup = null;
    this.tappedPathId = null;
    this.tapButton = null;
  }

  /** Put away the values a hover or a tap left on the map */
  closeSegmentPopup(): void {
    this.hideTooltip();
    this.closeTapped();
  }

  /**
   * Look under the resting pointer again once the map has drawn what was
   * just changed. Until then the tiles answer with the features of before,
   * and the tooltip would close although the flight is still there.
   */
  rehoverOnIdle(): void {
    const map = this.app.map;
    if (!map || !this.lastMove || this.rehoverPending) return;
    this.rehoverPending = true;
    map.once("idle", () => {
      this.rehoverPending = false;
      if (this.destroyed) return;
      // The colour range may have changed under the same segment
      this.hovered = null;
      this.hover(true);
    });
  }

  /** `hitTest`, and whether the tiles had any feature at the point at all */
  private look(point: Point): { result: PathHitResult; found: boolean } {
    const map = this.paths.readyMap();
    if (!map) return { result: null, found: false };
    const { layers, stale } = this.paths.drawnRuns(map);
    if (layers.size === 0) return { result: null, found: false };
    const nothing: PathHitResult = stale ? "stale" : null;

    const reach = isTouchDevice() ? TOUCH_HIT_PADDING_PX : HIT_PADDING_PX;
    const wide =
      map.getTerrain() !== null &&
      [...layers.values()].some((drawn) => drawn.ribbon);
    const rise = wide ? RELIEF_QUERY_PADDING_PX : 0;
    const padY = reach + rise;
    const padX = reach + Math.ceil(rise * Math.min(1, plumbSlant(map, point)));
    const features = map.queryRenderedFeatures(
      [
        [point.x - padX, point.y - padY],
        [point.x + padX, point.y + padY],
      ],
      { layers: [...layers.keys()] },
    );

    // World copies are drawn, and a point in one of them is 360 degrees
    // away from the segments, which would all be equally far. Both the
    // search in degrees and the ranking in pixels take the pointer as the
    // map reports it, unwrapped, and put each segment into the copy of the
    // world nearest to it (see findNearestSegment and pixelDistance).
    const pointer = map.unproject(point);
    const seen = new Set<HoverRun>();
    let found = false;
    let outdated = false;
    let best: Candidate | null = null;
    for (const feature of features) {
      const drawn = layers.get(feature.layer.id);
      if (!drawn) continue;
      const ribbon = drawn.ribbon?.(feature, point, pointer.lng);
      if (drawn.ribbon && !(ribbon && ribbon.distance <= reach)) continue;
      found = true;
      const run = runOf(feature, drawn);
      if (run === "outdated") {
        outdated = true;
        continue;
      }
      // A run crossing a tile border comes back once per tile. Left out by
      // the filter of share mode, but still in tiles cut before it: a selected
      // path's main runs are not, they are the same flight, and they bridge
      // the moment until the selection's tiles are there.
      if (!run || seen.has(run) || drawn.only?.has(run.pathId) === false) {
        continue;
      }
      if (ribbon) {
        // Every piece of a run is a feature of its own, at its own height
        const { selected } = drawn;
        if (isBetter({ ...ribbon, selected }, best)) {
          best = onRibbon(drawn, run, ribbon) ?? best;
        }
        continue;
      }
      seen.add(run);
      const candidate = this.nearest(map, point, pointer, drawn, run);
      // The 3D view zoomed in close draws lines, asked for as far around
      if (!candidate || (wide && candidate.distance > reach)) continue;
      if (isBetter(candidate, best)) best = candidate;
    }
    return {
      result: best?.hit ?? (outdated ? "stale" : nothing),
      found,
    };
  }

  /** The segment of the line `run` nearest to the pointer at `point`, if any */
  private nearest(
    map: MapLibreMap,
    point: Point,
    pointer: LngLat,
    drawn: RunsOnLayer,
    run: HoverRun,
  ): Candidate | null {
    // A line is drawn along its flight's curve, and its points belong to
    // the segment they lie on (see calculations/curves.ts); only the
    // flight under the pointer is smoothed for it
    const flight = flightCurves(drawn.segments, run.pathId);
    const onCurve =
      flight &&
      findNearestOnCurve(
        flight.curves,
        run.start - flight.from,
        run.end - flight.from,
        pointer.lat,
        pointer.lng,
      );
    const segment =
      flight && onCurve
        ? drawn.segments[onCurve.index + flight.from]
        : findNearestSegment(
            drawn.segments.slice(run.start, run.end),
            pointer.lat,
            pointer.lng,
          );
    if (!segment) return null;
    const distance = pixelDistance(
      map,
      point,
      pointer.lng,
      onCurve?.piece ?? segment.coords,
    );
    return {
      hit: { pathId: run.pathId, segment },
      distance,
      depth: 0,
      selected: drawn.selected,
    };
  }

  /**
   * Where the pointer of the last move is, for a look: none over a marker,
   * which lies on top of the flights. The map reports `mouseout` as the
   * pointer comes onto one, and goes on reporting its moves there: over a
   * marker there is no flight to show, but the point is kept. A zoom may
   * take the marker from under a pointer that rests, or bring one there, so
   * after the map has moved the document is asked what is under the pointer
   * now rather than the event what it was aimed at.
   */
  private pointerPoint(mapHasMoved: boolean): Point | undefined {
    const move = this.lastMove;
    if (!move) return undefined;
    const onMarker = mapHasMoved
      ? isInMarker(
          document.elementFromPoint?.(
            move.originalEvent.clientX,
            move.originalEvent.clientY,
          ),
        )
      : isOnMarker(move);
    return onMarker ? undefined : move.point;
  }

  /** Look under the pointer and show, move on or close the tooltip */
  private hover(mapHasMoved = false): void {
    const map = this.app.map;
    const point = this.pointerPoint(mapHasMoved);
    // Not over the overview of the Wrapped dialog either (a pointer that
    // rested on the map as the dialog opened gets here through the look on
    // idle): MapApp ignores clicks on it as well
    const looks =
      !!map &&
      !!point &&
      !this.destroyed &&
      !isTouchDevice() &&
      !this.app.wrappedVisible;
    const { result: hit, found } = looks
      ? this.look(point)
      : { result: null, found: false };
    // A look on idle decides, with tiles that can tell. Asked for from
    // here: the one a redraw asks for is skipped while the pointer is off
    // the map. Until then the tooltip stays only where the tiles of before
    // have a flight, which may well still be there; over nothing at all
    // there is nothing to go on showing.
    if (hit === "stale") {
      this.rehoverOnIdle();
      if (found) return;
    }
    // Over the flight whose values a tap or a click holds open, the
    // tooltip would only cover them
    if (
      !map ||
      !point ||
      !hit ||
      hit === "stale" ||
      hit.pathId === this.tappedPathId
    ) {
      this.hideTooltip();
      return;
    }
    this.showTooltip(map, point, hit.segment);
  }

  /** Show the values of `segment` at the pointer, at `point` */
  private showTooltip(
    map: MapLibreMap,
    point: Point,
    segment: PathSegment,
  ): void {
    const tooltip = (this.tooltip ??= new Popup({
      closeButton: false,
      closeOnClick: false,
      focusAfterOpen: false,
      className: `${SEGMENT_DETAILS_CLASS} segment-tooltip`,
      maxWidth: "none",
      offset: TOOLTIP_OFFSET_PX,
    }));
    if (segment !== this.hovered) {
      // The wait starts over on another flight, not on another segment.
      // Leaving the flight ends it (hideTooltip), and so does destroy.
      if (segment.path_id !== this.hovered?.path_id) {
        clearTimeout(this.intentTimer);
        this.intentTimer = setTimeout(
          () => this.paths.prepare?.(),
          PICK_INTENT_MS,
        );
      }
      this.hovered = segment;
      tooltip.setHTML(trustedHtml(this.paths.describe(segment)));
      this.onHover?.(segment);
    }
    if (!tooltip.isOpen()) {
      // A popup that tracks the pointer has no place until the pointer
      // moves again, and sits in the corner of the map until then. Opened
      // at a position first, it starts out where the pointer is.
      tooltip.setLngLat(map.unproject(point)).addTo(map).trackPointer();
    }
    map.getCanvas().style.cursor = "pointer";
  }

  private hideTooltip(): void {
    clearTimeout(this.intentTimer);
    this.hovered = null;
    if (!this.tooltip?.isOpen()) return;
    this.tooltip.remove();
    this.onHover?.(null);
    const canvas = this.app.map?.getCanvas();
    if (canvas) canvas.style.cursor = "";
  }
}

/**
 * How many pixels to the side of the map a plumb line at `point` leads for
 * each pixel up it. All of them run through the point right under the
 * camera, below the middle of a tilted map, so near the middle they stand
 * nearly upright on the screen. What the relief raises or lowers moves along
 * its own, and the map is asked no further to the sides than that: around a
 * busy field a square box brought back thousands of pieces for every move of
 * the pointer, three times what this one does, and most of the time of a
 * look went into them.
 */
function plumbSlant(map: MapLibreMap, point: Point): number {
  const { width, height } = mapSize(map);
  const { top = 0, right = 0, bottom = 0, left = 0 } = map.getPadding();
  const fov = map.getVerticalFieldOfView() * DEGREES_TO_RADIANS;
  const pitch = map.getPitch() * DEGREES_TO_RADIANS;
  const across = point.x - (width + left - right) / 2;
  const down =
    (height + top - bottom) / 2 +
    focalLengthPx(height, fov) * Math.tan(pitch) -
    point.y;
  // Right under the camera the map is seen from straight above, and nothing
  // moves whichever way: a pixel at least, for no division of 0 by 0
  return Math.abs(across) / Math.max(1, Math.abs(down));
}

/**
 * The run a feature stands for, if any. Tiles cut from the data before the
 * last `setData` still answer for a while, with indices into a table that
 * is gone: "outdated".
 */
function runOf(
  feature: MapGeoJSONFeature,
  drawn: RunsOnLayer,
): HoverRun | "outdated" | null {
  const { r, g } = feature.properties as Partial<PathRunProperties>;
  if (g !== drawn.table.g) return "outdated";
  return r === undefined ? null : (drawn.table.runs[r] ?? null);
}

/** The segment of `run` that `ribbon`, a piece of it, is drawn for */
function onRibbon(
  drawn: RunsOnLayer,
  run: HoverRun,
  { distance, depth, at: [lng, lat] }: NearRibbon,
): Candidate | null {
  const segment = findNearestSegment(
    drawn.segments.slice(run.start, run.end),
    lat,
    lng,
  );
  if (!segment) return null;
  return {
    hit: { pathId: run.pathId, segment },
    distance,
    depth,
    selected: drawn.selected,
  };
}

/**
 * Whether `a` is nearer to the pointer than `b`, or as near and in front of
 * it: of the ribbons the pointer is on, the nearest to the camera is seen
 */
export function isNearer(a: Nearness, b: Nearness | null): boolean {
  return (
    !b ||
    a.distance < b.distance ||
    (a.distance === b.distance && a.depth < b.depth)
  );
}

/**
 * Whether `candidate` is nearer than `best` (isNearer), or just as near and
 * on a selection's layer where `best` is not: the selection is drawn on top
 */
function isBetter(
  candidate: Omit<Candidate, "hit">,
  best: Candidate | null,
): boolean {
  return (
    isNearer(candidate, best) ||
    (!isNearer(best!, candidate) && candidate.selected && !best!.selected)
  );
}
