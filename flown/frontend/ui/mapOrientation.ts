/**
 * Map Orientation - the compass, the globe switch and the 3D switch
 *
 * The map turns and tilts by gesture (right drag or ctrl drag, two fingers
 * on touch, shift with the arrow keys), and these two controls are the way
 * back and the way to the other projection. They are the app's own buttons
 * rather than MapLibre's NavigationControl and GlobeControl: those sit in a
 * corner of the map, where the control columns and the legends already are,
 * they are 29 px squares in a light theme where every control here is 36 px
 * (44 px on touch) on the dark surface, and on a phone they would float over
 * the map while everything else lives in the bar and its sheets. What they
 * do is one call each, which is all this module has to carry.
 */
import type { Map as MapLibreMap } from "maplibre-gl";
import type { MapApp } from "../mapApp";
import { setUnavailable } from "../utils/buttonState";
import { HEAT_LINES } from "../utils/constants";
import { isTouchDevice } from "../utils/device";
import { domCache } from "../utils/domCache";
import { DEGREES_TO_RADIANS } from "../utils/geometry";
import {
  endGesture,
  hasLostContext,
  isReplayCameraMove,
  onMapReady,
  whenContextRestored,
} from "../utils/mapHelpers";
import { prefersReducedMotion } from "../utils/motion";
import { storedFlag, storeFlag } from "../utils/storedFlag";
import { dismissToast, showToast, TOAST_DURATION_MS } from "../utils/toast";
import { restingPitch, returnToView } from "./replayState";

/**
 * The tilt the 3D view turns a flatter map to, and what counts as flat
 * enough to need it: straight from above, a height takes no room.
 */
const THREE_D_PITCH = 50;
const THREE_D_MIN_PITCH = 20;

/**
 * The tilt past which a flat map tilted by hand offers the 3D view, once a
 * visit: tilting does not turn it on, as a tilt is also just a look at the
 * map (see onPitchEnd). On a touch screen a tilt is two fingers dragged up
 * or down side by side, which the map only takes while they stay level
 * and which tilts it by little, so a smaller tilt counts there.
 */
const THREE_D_HINT_PITCH = 30;
const THREE_D_HINT_TOUCH_PITCH = 15;
export const THREE_D_HINT_MESSAGE = "Turn on 3D to lift the flights";

/**
 * How long the tip (see listenForTip) stays when nothing takes it away:
 * twice an info toast's time, as it has a button to reach as well as a
 * line to read. It goes by itself, unlike the offer of a tilt: it comes
 * unasked, right after a pick or a zoom, just above the bar where the next
 * tap is.
 */
export const THREE_D_TIP_MS = 2 * TOAST_DURATION_MS;

/**
 * Where the browser remembers that it offered the 3D view, or that the
 * user switched 3D on, so the tip of a touch screen (see listenForTip)
 * comes once on a device rather than on every visit. For the device, not
 * for one map, like the flight profile's: it is about finding the switch.
 * Where the storage is unavailable, the tip comes once a visit.
 */
export const THREE_D_TIP_STORAGE_KEY = "flown-3d-tip";

/** Listen to the map's `type` events until `signal` aborts */
function listenUntil(
  map: MapLibreMap,
  type: "movestart" | "moveend" | "zoomstart",
  listener: (event: { originalEvent?: unknown }) => void,
  signal: AbortSignal,
): void {
  const subscription = map.on(type, listener);
  signal.addEventListener("abort", () => subscription.unsubscribe(), {
    once: true,
  });
}

/**
 * The compass in the control column, and the one that floats over the map
 * on a phone, where the columns are hidden. The floating one only shows
 * while there is something to reset.
 */
const COMPASS_ID = "compass-btn";
const FLOATING_COMPASS_ID = "compass-float-btn";

/** The furthest the needle lays back, in degrees (see syncCompass) */
const COMPASS_MAX_TILT = 60;

export class MapOrientation {
  private readonly app: MapApp;
  /** Set once the style has loaded, before which no projection can be set */
  private styled: MapLibreMap | null = null;
  private globeToastShown = false;
  /**
   * The 3D view was offered (offerThreeD), switched on or off by the user,
   * or on as the visit opened, in this visit
   */
  private threeDHinted: boolean;
  /**
   * What the last switch into the 3D view changed on its way (toggleThreeD):
   * the tilt it gave a flat map, as the pitch it found, and whether it
   * turned the altitude colours on
   */
  private threeDTiltedFrom: number | null = null;
  private threeDLit = false;
  private readonly unsubscribe: () => void;
  /**
   * Ends the listening for the moments of the tip (listenForTip), as it is
   * offered, the user switches 3D on or off or the map goes
   */
  private readonly tipMoments = new AbortController();
  /**
   * Ends what takes the tip's toast away by itself (letTipGo), as it goes,
   * 3D comes on or the map goes
   */
  private tipToast = new AbortController();
  /** Takes the tip's toast away now, if it is there (letTipGo) */
  private closeTip: (() => void) | null = null;

  private readonly onTurn = (): void => this.syncCompass();

  /**
   * A flat map tilted past THREE_D_HINT_PITCH (THREE_D_HINT_TOUCH_PITCH on
   * a touch screen) by the user: a gesture, which MapLibre passes its
   * `originalEvent` along with, and none of the app's own camera moves
   * (the 3D button, Reset view, a replay, Wrapped).
   */
  private readonly onPitchEnd = (event: { originalEvent?: unknown }): void => {
    const limit = isTouchDevice()
      ? THREE_D_HINT_TOUCH_PITCH
      : THREE_D_HINT_PITCH;
    if (event.originalEvent && (this.app.map?.getPitch() ?? 0) >= limit) {
      this.offerThreeD();
    }
  };

  /**
   * A marker that went behind the globe while it had focus. Hidden like the
   * others it would drop the focus to <body>, and the arrow keys that were
   * turning the globe would stop doing anything half way; so the stylesheet
   * leaves it, faded, until the map has taken the focus. A frame later:
   * MapLibre marks the markers in the frame after a move.
   */
  private readonly onMoveEnd = (event: object): void => {
    const map = this.app.map;
    if (!map || !this.app.globeVisible || isReplayCameraMove(event)) return;
    requestAnimationFrame(() => {
      if (document.activeElement?.closest(".maplibregl-marker-covered")) {
        map.getCanvas().focus();
      }
    });
  };

  constructor(app: MapApp) {
    this.app = app;
    // A link or the saved state that opened in 3D has shown it in this
    // visit; that is no switch found, so the device keeps its tip
    this.threeDHinted = app.threeDVisible;
    // On, the 3D view needs no offer on the screen. Only the user's own
    // switch uses the offer up (toggleThreeD): the hotspot tour turns it on
    // for its flight, and puts it back after.
    this.unsubscribe = app.store.subscribe("threeDVisible", (on) => {
      if (!on) return;
      // What a press changed on its way is the press's alone: turned on
      // another way (the tour, a link), the 3D view has nothing of it to
      // take back. The switch notes its own after.
      this.threeDTiltedFrom = null;
      this.threeDLit = false;
      this.tipToast.abort();
      dismissToast(THREE_D_HINT_MESSAGE);
    });
    if (
      isTouchDevice() &&
      !this.threeDHinted &&
      !storedFlag(THREE_D_TIP_STORAGE_KEY)
    ) {
      this.listenForTip();
    }
    const map = app.map;
    if (!map) return;

    // `rotate` and `pitch` fire for every frame of a gesture and of an
    // animation, the app's own included
    map.on("rotate", this.onTurn);
    map.on("pitch", this.onTurn);
    map.on("moveend", this.onMoveEnd);
    map.on("pitchend", this.onPitchEnd);
    this.syncCompass();

    app.store.subscribe("globeVisible", () => this.applyProjection());
    // The projection is part of the style, so it waits for one. `mapReady`
    // resolves in the turn the data layers are added in, before the map
    // has drawn a frame with them: a link to a globe opens as one.
    onMapReady(app, "The projection", (styled) => {
      this.styled = styled;
      this.applyProjection();
      // The style comes back with the projection of the moment of the loss
      whenContextRestored(styled, () => this.applyProjection(), app.signal);
    });
  }

  destroy(): void {
    this.unsubscribe();
    this.tipMoments.abort();
    this.tipToast.abort();
    const map = this.app.map;
    if (!map) return;
    map.off("rotate", this.onTurn);
    map.off("pitch", this.onTurn);
    map.off("moveend", this.onMoveEnd);
    map.off("pitchend", this.onPitchEnd);
  }

  /**
   * The tip: the offer of the 3D view on a touch screen without a tilt,
   * once on a device (THREE_D_TIP_STORAGE_KEY). A phone keeps the switch in
   * its Layers sheet, and the tilt that offers it is a gesture few make on
   * a touch screen, so the 3D view went unfound there. The tip comes at the
   * first moment of looking at the flights themselves, whichever comes
   * first, and never over the first view, which nobody has looked at yet:
   *
   * - A zoom in by hand that crosses to where the heat lines have come in
   *   (HEAT_LINES), where the flights are drawn as lines; not a zoom out,
   *   nor a pinch on a view among the lines already. Measured from where
   *   the map rested before the gesture to where it comes to rest after
   *   it, the glide of a pinch included, so the tip does not show while
   *   a pinch that turned into a pan still moves the map.
   * - One flight that comes into the selection, by whatever control: a
   *   flight tapped, picked from a list or ticked. Not the flights of an
   *   airport, whose popup the tip would cover: a click of a mouse on an
   *   airport selects them before it opens the popup (activateAirport; a
   *   tap only opens it), so the pick is weighed once that has run, and
   *   none counts with an airport's popup open, one flown to or ticked in
   *   it included, nor one ticked on the phone's statistics sheet. Nor the
   *   selection a link or the saved state brought, which is put back
   *   before this listens, nor what a load trims off it.
   *
   * Every device the map runs on can draw the 3D view, as the map itself
   * needs WebGL 2 (MapApp.setupMap). A mouse tilts with a right drag, and
   * keeps the offer of the tilt alone.
   */
  private listenForTip(): void {
    const app = this.app;
    const signal = this.tipMoments.signal;
    let before = app.selectedPathIds;
    app.store.subscribe(
      "selectedPathIds",
      (ids) => {
        let added = 0;
        for (const id of ids) if (!before.has(id)) added++;
        before = ids;
        if (added !== 1 || app.isInitializing) return;
        // Nor over the phone's statistics sheet, whose lists tick flights
        // too: the tip comes with a later pick on the map instead
        queueMicrotask(() => {
          if (
            !signal.aborted &&
            !app.airportManager.isPopupOpen() &&
            !(app.statsPanelVisible && app.mobileBar?.isVisible())
          ) {
            this.offerThreeD(true);
          }
        });
      },
      { signal },
    );
    const map = app.map;
    if (!map) return;
    let rest = map.getZoom();
    let byHand = false;
    listenUntil(
      map,
      "zoomstart",
      (event) => {
        if (event.originalEvent) byHand = true;
      },
      signal,
    );
    listenUntil(
      map,
      "moveend",
      () => {
        const from = rest;
        rest = map.getZoom();
        if (!byHand) return;
        byHand = false;
        const lines = HEAT_LINES.midZoom;
        if (!app.isInitializing && from < lines && rest >= lines) {
          this.offerThreeD(true);
        }
      },
      signal,
    );
  }

  /**
   * A sheet of the phone's bar has opened, which the tip would lie over:
   * its 3D button took the taps meant for the rows (see letTipGo)
   */
  dropTip(): void {
    this.closeTip?.();
  }

  /**
   * Take the tip's toast away after THREE_D_TIP_MS, or as soon as the map
   * is moved by hand or a sheet or the statistics open over it: the user
   * went on. The status region
   * has read it out all the same (showToast). Never from under the focus:
   * while it is on the toast's buttons, a keyboard or a screen reader is
   * at them, and the time starts again once the focus has left.
   */
  private letTipGo(toast: HTMLElement): void {
    const phase = new AbortController();
    this.tipToast = phase;
    const signal = phase.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const close = (): void => {
      if (toast.contains(document.activeElement)) return;
      phase.abort();
      dismissToast(THREE_D_HINT_MESSAGE);
    };
    this.closeTip = close;
    this.app.store.subscribe("statsPanelVisible", (open) => open && close(), {
      signal,
    });
    const wait = (): void => {
      clearTimeout(timer);
      timer = setTimeout(close, THREE_D_TIP_MS);
    };
    wait();
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        this.closeTip = null;
      },
      { once: true },
    );
    toast.addEventListener("focusin", () => clearTimeout(timer), { signal });
    toast.addEventListener(
      "focusout",
      (event) => {
        const to = event.relatedTarget;
        if (!(to instanceof Node && toast.contains(to))) wait();
      },
      { signal },
    );
    const map = this.app.map;
    if (!map) return;
    listenUntil(
      map,
      "movestart",
      (event) => {
        if (event.originalEvent) close();
      },
      signal,
    );
  }

  /**
   * Offer the 3D view, unless it was offered or switched on in this visit,
   * or something else holds the map: a replay or Replay all, Wrapped, or
   * the hotspot tour, which turns the 3D view on by itself. The offer is a
   * toast whose 3D button does what the switch does; as the `tip` it goes
   * by itself (letTipGo). Offered, it is not the device's tip any more.
   */
  private offerThreeD(tip = false): void {
    const app = this.app;
    if (
      this.threeDHinted ||
      app.threeDVisible ||
      app.replayActive ||
      app.wrappedVisible ||
      app.tourView
    ) {
      return;
    }
    this.threeDHinted = true;
    this.usedTip();
    const toast = showToast(THREE_D_HINT_MESSAGE, "info", {
      label: "3D",
      run: () => {
        if (!app.threeDVisible) this.toggleThreeD();
      },
    });
    if (tip) this.letTipGo(toast);
  }

  /** The device has had the tip, or found the switch without it */
  private usedTip(): void {
    storeFlag(THREE_D_TIP_STORAGE_KEY, true);
    this.tipMoments.abort();
  }

  /**
   * Tilt the map for a control, and turn it where it says so. On the way
   * back to the user's view (returnToView) the map still gets there, with
   * the new tilt, and is noted as on its way: ending that flight forgets it,
   * and left the map wherever it had come to.
   * @param stop - End a gesture first
   */
  private tiltTo(
    map: MapLibreMap,
    tilt: { bearing?: number; pitch: number },
    stop = true,
  ): void {
    const back = this.app.replayState.returningTo;
    if (stop) endGesture(map);
    // Shortened to nothing under reduced motion by the map itself, which is
    // there already then
    map.easeTo({ ...back, ...tilt });
    if (back && !prefersReducedMotion())
      returnToView(this.app, { ...back, ...tilt });
  }

  /**
   * Turn the map north up and lay it flat, the way every view starts. The
   * user asked for it, so the replay of every flight, which leaves the
   * compass usable, gives the map back like that as it closes. The ease says
   * nothing of that: it carries no DOM event, unlike a turn by hand.
   */
  resetNorth(): void {
    const { map, replayState: state } = this.app;
    if (!map) return;
    if (state.all) state.bearingBefore = state.pitchBefore = 0;
    // A move of the visitor's, which carries no DOM event either
    if (map.getBearing() || map.getPitch())
      this.app.stateManager.unread = false;
    this.tiltTo(map, { bearing: 0, pitch: 0 });
  }

  toggleGlobe(): void {
    const entering = !this.app.globeVisible;
    this.app.globeVisible = entering;
    if (entering && !this.globeToastShown) {
      this.globeToastShown = true;
      showToast("Drag to spin the globe");
    }
  }

  /**
   * Lift the flights to their altitude, or put them back on the ground.
   * Lifted, they only show on a tilted map, so a flatter one is tilted, and
   * laid back as they are put back (not one a link, the tour or the user
   * tilted before). The layers are left as they are: the heatmap lifts as the
   * cloud, the colour layers as ribbons. Only with all three off, where
   * nothing would be lifted, the altitude colours come on.
   */
  toggleThreeD(): void {
    const entering = !this.app.threeDVisible;
    this.app.threeDVisible = entering;
    // The switch is found, also to turn off the 3D view a link or the
    // tour turned on, and needs no offer any more
    this.threeDHinted = true;
    this.usedTip();
    this.threeDLit = false;
    const map = this.app.map;
    if (!entering) {
      // Back on the ground, a map the switch tilted lies back at the pitch
      // it found. The altitude colours stay, which colour the flat flights
      // as well.
      this.layBack(true);
      return;
    }
    this.threeDLit =
      !this.app.heatmapVisible &&
      !this.app.altitudeVisible &&
      !this.app.airspeedVisible;
    if (this.threeDLit) this.app.uiToggles.toggleAltitude();
    // Where the map is headed: pressed again while it lies back, it is
    // tilted again from where that ends, not from half way there
    const pitch = map ? restingPitch(this.app) : THREE_D_MIN_PITCH;
    if (pitch < THREE_D_MIN_PITCH) {
      this.tiltTo(map!, { pitch: THREE_D_PITCH });
      this.threeDTiltedFrom = pitch;
    }
  }

  /**
   * Take back what the last switch into the 3D view changed on its way
   * (toggleThreeD), whose code could not come (LayerManager.syncTerrain):
   * the altitude colours it turned on and the tilt it gave the map. Once.
   */
  undoThreeD(): void {
    if (this.threeDLit && this.app.altitudeVisible) {
      this.app.uiToggles.toggleAltitude();
    }
    this.threeDLit = false;
    this.layBack(false);
  }

  /**
   * A replay of every flight that closes leaves the tilt it gave the map
   * to the 3D view, which was switched on meanwhile: `pitch` is the one the
   * map had before both
   */
  tookTilt(pitch: number): void {
    this.threeDTiltedFrom = pitch;
  }

  /** The user tilted the map since: 3D switched off leaves it so */
  keepTilt(): void {
    this.threeDTiltedFrom = null;
  }

  /**
   * Lay the map back to the pitch the last switch into the 3D view found it
   * at, if it tilted it, ending a gesture first if `stop`. Once: the tilt is
   * forgotten either way. A replay or the hotspot tour holds the camera, and
   * gives it back as it found it; the replay of every flight, which leaves
   * the switch usable, lays it back as it closes.
   */
  private layBack(stop: boolean): void {
    const pitch = this.threeDTiltedFrom;
    this.threeDTiltedFrom = null;
    const { map, replayState: state } = this.app;
    const held = this.app.replayActive || this.app.tourView !== null;
    // Not over the tilt it found itself, on a map it had to tilt
    if (state.all) state.pitchBefore ??= pitch;
    if (pitch === null || !map || held) return;
    this.tiltTo(map, { pitch }, stop);
    // The view it flies back to has the pitch already
    if (state.returningTo) return;
    // Until the map gets there it rests at this pitch (restingPitch), for
    // the saved state and a press straight back into 3D. Registered after
    // the ease, whose start ends the move before it.
    state.layingBack = pitch;
    map.once("moveend", () => {
      state.layingBack = null;
    });
  }

  private applyProjection(): void {
    const map = this.styled;
    // The restore of a lost context calls this again
    if (!map || hasLostContext(map)) return;
    const type = this.app.globeVisible ? "globe" : "mercator";
    // A style names no projection until one is set, and means Mercator
    if ((map.getProjection()?.type ?? "mercator") === type) return;
    map.setProjection({ type });
  }

  /**
   * Point the needle north and lay it back with the map. The angles go on
   * the button and the stylesheet turns the icon by them: the icon itself
   * is drawn again whenever the chrome changes size, and would lose a
   * transform of its own.
   *
   * Laid back by the full tilt, 60 degrees, a 16 px needle is half as
   * tall and a smudge. So it also grows by the square root of what the
   * tilt takes, as MapLibre's own compass does: the tilt still shows, and
   * the needle stays readable. The map tilts further (MAP_MAX_PITCH), where
   * the needle would lie flat and grow out of its button, so it stops at
   * COMPASS_MAX_TILT.
   */
  private syncCompass(): void {
    const map = this.app.map;
    if (!map) return;
    const bearing = map.getBearing();
    const pitch = map.getPitch();
    const floating = domCache.get(FLOATING_COMPASS_ID);
    for (const button of [domCache.get(COMPASS_ID), floating]) {
      // At 0 the stylesheet draws the needle pointing up, so north is at
      // minus the bearing
      button?.style.setProperty("--compass-turn", `${-bearing}deg`);
      // Only a tilted map gets the 3D transform: even `rotateX(0deg)` has
      // the flat needle drawn a few pixels differently
      if (pitch > 0) {
        const tilt = Math.min(pitch, COMPASS_MAX_TILT);
        button?.style.setProperty("--compass-tilt", `rotateX(${tilt}deg)`);
        button?.style.setProperty(
          "--compass-grow",
          String(1 / Math.sqrt(Math.cos(tilt * DEGREES_TO_RADIANS))),
        );
      } else {
        button?.style.removeProperty("--compass-tilt");
        button?.style.removeProperty("--compass-grow");
      }
    }
    const upright = bearing === 0 && pitch === 0;
    // With nothing to reset the button in the column is shown unavailable,
    // like Share mode and Replay: still focusable, so a keyboard user who just
    // pressed it keeps their place
    const compass = domCache.get(COMPASS_ID);
    if (compass) setUnavailable(compass, upright);
    if (!floating) return;
    // The button hides once its own click has done its work. Focus would
    // fall back to <body> with it; the map is what it acted on.
    if (upright && document.activeElement === floating) map.getCanvas().focus();
    floating.hidden = upright;
  }
}
