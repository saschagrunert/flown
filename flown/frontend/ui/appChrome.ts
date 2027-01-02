/**
 * App chrome - the controls around the map that follow the store
 *
 * MapApp sets these up once as it starts, and from then on they follow the
 * store on their own: the toggle buttons and the colour legends
 * (`setupButtonSync`), the statistics rail and its two triggers
 * (`setupStatsRail`), and the replay control, which has to say whether a
 * replay is available from the first paint, long before the feature bundle
 * that plays it is fetched (`followReplayAvailability`). The height of the
 * map's credit, which the legends and toasts stand on, is kept in a CSS
 * variable here as well (`followAttributionHeight`). What they follow is
 * the app's public state alone; their store subscriptions end with the
 * app's (MapApp.destroy unsubscribes them all). The page itself is scrolled
 * back after the phone's keyboard (`followKeyboard`), and one pinched larger
 * can be pinched back on the map (`followPageZoom`).
 */
import type { Map as MapLibreMap } from "maplibre-gl";
import type { MapApp } from "../mapApp";
import { followFlightOverview } from "./flightOverview";
import { TOGGLES } from "../state/toggles";
import { syncLegend, syncToggleButton } from "../utils/buttonState";
import { isAppleTouch, matchesMedia } from "../utils/device";
import { domCache } from "../utils/domCache";
import { followHeight } from "../utils/followHeight";
import { KEYED_FIELDS, slideMapBesideRail } from "../utils/mapHelpers";
import { prefersReducedMotion } from "../utils/motion";
import { updateReplayButtonState } from "./replayButton";

/**
 * The store drives the toggle buttons and the colour legends: initial
 * state and every change are reflected in aria-pressed, the active class
 * and the legend visibility, for the buttons that show their key alone
 * (`pressed` in state/toggles.ts). The heatmap's toggle and the altitude
 * scale also depend on whether a replay runs, so they follow the layers
 * (see ui/layerVisibility.ts).
 */
export function setupButtonSync(app: MapApp): void {
  followFlightOverview(app);
  const layers = document.getElementById("layers-disclosure");
  layers?.addEventListener(
    "click",
    () => {
      layers.setAttribute(
        "aria-expanded",
        String(layers.getAttribute("aria-expanded") !== "true"),
      );
    },
    { signal: app.signal },
  );
  // The Tools popover is a <details>, which closes only on its summary:
  // it closes too as one of its tools is picked, on a press outside and on
  // Escape, which hands the focus back to the summary
  const tools = document.getElementById(
    "tools-menu",
  ) as HTMLDetailsElement | null;
  if (tools) {
    const summary = tools.querySelector("summary");
    tools.addEventListener(
      "click",
      (event) => {
        if (!(event.target as Element).closest("button")) return;
        tools.open = false;
        // A tool switched off leaves the focus on its button, which the
        // closed menu hides, and the next Tab would start from the page;
        // one that opened moved it into its panel already
        queueMicrotask(() => {
          if (tools.contains(document.activeElement)) summary?.focus();
        });
      },
      { signal: app.signal },
    );
    // Closed as the focus leaves it (Tab, the search key), or an Escape
    // meant for what has it then would close a menu out of sight first
    tools.addEventListener(
      "focusout",
      (event) => {
        const to = event.relatedTarget;
        if (to instanceof Node && !tools.contains(to)) tools.open = false;
      },
      { signal: app.signal },
    );
    // On the document, as it is captured: WebKit does not focus a summary
    // that is clicked, and the page's own Escape handlers come after. Only
    // from the menu, or from nowhere; one from a field elsewhere is that
    // field's
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape" || !tools.open) return;
        const focused = document.activeElement;
        if (!tools.contains(focused) && focused !== document.body) return;
        // Taken: the menu is what it closes, not a tool that runs (see
        // isPageEscape)
        event.preventDefault();
        tools.open = false;
        summary?.focus();
      },
      { capture: true, signal: app.signal },
    );
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (!tools.contains(event.target as Node)) tools.open = false;
      },
      { signal: app.signal },
    );
  }
  for (const [shortcut, target] of [
    ["phone-brand", "search-btn"],
    ["phone-share", "share-btn"],
    ["phone-summary", "mobile-tab-stats"],
  ] as const) {
    document
      .getElementById(shortcut)
      ?.addEventListener(
        "click",
        () => document.getElementById(target)?.click(),
        { signal: app.signal },
      );
  }
  // The name the owner gave the site (--site-title), which the tab alone had
  const title = app.pathSelection.siteTitle;
  if (title && title !== "Flown") {
    for (const brand of document.querySelectorAll(".brand-name")) {
      const name = document.createElement("small");
      name.className = "site-title";
      name.textContent = title;
      // A line of its own under the search, or under the phone's brand
      const row = brand.closest(".control-row");
      if (row) row.after(name);
      else brand.append(name);
    }
    document
      .getElementById("phone-brand")
      ?.setAttribute(
        "aria-label",
        `Flown ${title}: search for an airport or place`,
      );
  }
  for (const toggle of TOGGLES) {
    if ("pressed" in toggle) {
      syncToggleButton(app.store, toggle.key, toggle.button);
    }
  }
  syncLegend(app.store, "airspeedVisible", "airspeed-legend");
}

/**
 * Open and close the statistics rail. The rail turns the left column into
 * a single row of icon-only buttons and takes the space beside the map,
 * which slides aside for it (see slideMapBesideRail).
 */
export function setupStatsRail(app: MapApp): void {
  const apply = (visible: boolean): void => {
    const rail = domCache.get("stats-rail");
    if (rail) {
      // The collapse button hides itself, so focus has to leave the rail
      // before it does; otherwise it falls back to <body>
      if (!visible) restoreFocusFromRail(rail, app.map);
      rail.hidden = !visible;
    }

    // The triggers are a disclosure for the rail, not a pressed toggle;
    // only the one that stays on screen carries the active treatment
    for (const id of ["stats-btn", "stats-collapse-btn", "phone-summary"]) {
      domCache.get(id)?.setAttribute("aria-expanded", String(visible));
    }
    domCache.get("stats-btn")?.classList.toggle("active", visible);

    slideMapBesideRail(
      document.getElementById("map"),
      visible,
      animate && !prefersReducedMotion(),
    );
  };

  // Opened with the page, the rail is simply there
  let animate = false;
  apply(app.statsPanelVisible);
  animate = true;
  app.store.subscribe("statsPanelVisible", apply);
}

/**
 * Keep the replay control showing whether replay is available. It has to
 * say so from the first paint, so the app owns it rather than the replay
 * manager, which is only fetched once someone opens replay.
 */
export function followReplayAvailability(app: MapApp): void {
  // A running replay owns the button (it is pressed); it is back in step
  // with the selection as the replay closes
  const refresh = (): void => {
    const hint = app.replayHint();
    if (!app.replayActive) updateReplayButtonState(hint);
    // The Replay beside the selection's count
    const chipReplay = domCache.get("selection-replay-btn");
    if (chipReplay) chipReplay.hidden = hint !== null || app.replayActive;
  };
  // The filters too: Replay plays the one selected flight they show
  // (MapApp.canReplay)
  app.store.subscribeKeys(
    [
      "selectedPathIds",
      "hasTimingData",
      "currentData",
      "selectedYear",
      "selectedAircraft",
      "replayActive",
    ],
    refresh,
  );
  refresh();
  // A press of the Replay control itself, so that a mode which holds it
  // (heldControls.ts) says why rather than a replay starting under it
  domCache
    .get("selection-replay-btn")
    ?.addEventListener("click", () => domCache.get("replay-btn")?.click(), {
      signal: app.signal,
    });
}

/**
 * Hand the keyboard's focus to the open rail: to its selected tab, or to
 * the panel while the tabs wait for their code (ui/flightList.ts).
 */
export function focusStatsRail(): void {
  const tabs = domCache.get("stats-rail-tabs");
  const target =
    tabs && !tabs.hidden
      ? tabs.querySelector<HTMLElement>('[aria-selected="true"]')
      : domCache.get("stats-panel");
  target?.focus();
}

/**
 * Hand focus to the first reachable statistics trigger when the rail that
 * holds it is about to be hidden. Without this the browser drops focus to
 * `<body>` and the next Tab restarts at the top of the document, ahead of
 * every focusable marker on the map.
 */
function restoreFocusFromRail(
  rail: HTMLElement,
  map: MapLibreMap | null,
): void {
  if (!rail.contains(document.activeElement)) return;
  // The mobile tab replaces the desktop button on small viewports
  for (const id of ["stats-btn", "mobile-tab-stats"]) {
    const trigger = domCache.get(id);
    if (!trigger || rail.contains(trigger)) continue;
    trigger.focus();
    if (document.activeElement === trigger) return;
  }
  // The map is the last resort: next to the controls in order. It is the
  // canvas that takes focus, the container around it does not.
  map?.getCanvas().focus();
}

/**
 * Keep --attribution-h at the height of the map's credit. The credit wraps
 * once a layer adds one of its own (see styles.css), and the legends, the
 * toasts and the phone's replay panel stand on top of it. A phone shows two
 * of its lines, and a tap on it beside its links all of them. It stops
 * with `signal`.
 */
export function followAttributionHeight(
  map: MapLibreMap,
  signal: AbortSignal,
): void {
  const credit = map
    .getContainer()
    .querySelector<HTMLElement>(".maplibregl-ctrl-attrib");
  if (!credit) return;
  credit.addEventListener(
    "click",
    (event) => {
      if (!(event.target as Element).closest("a")) {
        credit.classList.toggle("is-expanded");
      }
    },
    { signal },
  );
  // To the fraction of a pixel, which offsetHeight rounds
  followHeight(
    credit,
    "--attribution-h",
    signal,
    () => credit.getBoundingClientRect().height,
  );
}

/**
 * How long the keyboard of a phone takes to go after its field loses the
 * focus (ms)
 */
const KEYBOARD_CLOSE_MS = 300;

/**
 * Scroll the page back once the keyboard of a phone has gone. The page
 * never scrolls: the map and the controls over it fill the window. Safari
 * on iOS scrolls it all the same while its keyboard is up, to keep the
 * field in view, and since iOS 26 does not always undo that as the
 * keyboard goes: what is fixed to the bottom edge, the phone's bar first
 * of all, is left below the screen, whichever field the keyboard was for.
 * So as the focus leaves a field and as the visible part of the window
 * changes size, a page found scrolled is scrolled back, unless a field
 * that takes keys has the focus (the keyboard, or a select's picker, is
 * still up for it) or the page is pinched larger, which moves the visible
 * part of the window too. It stops with `signal`, the wait for the
 * keyboard as well.
 */
export function followKeyboard(signal: AbortSignal): void {
  const viewport = window.visualViewport;
  const settle = (): void => {
    if (
      signal.aborted ||
      document.activeElement?.matches(KEYED_FIELDS) ||
      (viewport && viewport.scale > 1)
    ) {
      return;
    }
    // Either may be the one scrolled; one that is not stays as it is
    document.documentElement.scrollTop = document.body.scrollTop = 0;
  };
  document.addEventListener(
    "focusout",
    () => setTimeout(settle, KEYBOARD_CLOSE_MS),
    { signal },
  );
  viewport?.addEventListener("resize", settle, { signal });
}

/**
 * Keep an iPhone from zooming the page into a field that takes the focus,
 * the search first of all, which left the page zoomed once the keyboard had
 * gone. It does so where the text is smaller than 16 px, and the 16 px of
 * the fields come out smaller in a page Safari shows below 100 %. A limit of
 * the page's scale rules it out. Safari lets a pinch past the limit, as
 * browsers on Android do not, whose pages stay without one. So does the app
 * on the home screen, which has no such setting and might hold a pinch to it.
 */
export function holdPageScale(): void {
  if (!isAppleTouch() || matchesMedia("(display-mode: standalone)")) return;
  const viewport = document.querySelector<HTMLMetaElement>(
    'meta[name="viewport"]',
  );
  if (viewport && !viewport.content.includes("maximum-scale")) {
    viewport.content += ", maximum-scale=1";
  }
}

/**
 * Leave the map's drags and pinches to the browser while the page itself is
 * pinched larger. A sheet or the statistics can be zoomed to read them, and
 * with those closed nothing but the map may be in view, whose own gestures
 * left no way to zoom the page back or to move to the bar. With them off the
 * canvas lets the browser pan and pinch (its `touch-action`), the tilt
 * included: it takes a pinch whose fingers are one above the other. The
 * class lets a drag go through to the page (styles.css). For a finger
 * alone: a trackpad zooms the page as well, and there the map goes on being
 * dragged. It stops with `signal`.
 */
export function followPageZoom(map: MapLibreMap, signal: AbortSignal): void {
  const viewport = window.visualViewport;
  let zoomed = false;
  viewport?.addEventListener(
    "resize",
    () => {
      // A pinch back may end a hair beside 1
      const now = viewport.scale > 1.01 && matchesMedia("(pointer: coarse)");
      // Any other resize leaves them, off while a cross-section is drawn
      if (now === zoomed) return;
      zoomed = now;
      document.body.classList.toggle("page-zoomed", now);
      const set = now ? "disable" : "enable";
      map.touchZoomRotate[set]();
      map.touchPitch[set]();
      // Nor does the end of the zoom give the drag back to the map while a
      // line is drawn: the end of that does (stopPlacing in
      // ui/crossSection.ts)
      if (now || !map.getContainer().classList.contains("is-drawing-section"))
        map.dragPan[set]();
    },
    { signal },
  );
}
