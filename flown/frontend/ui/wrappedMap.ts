/**
 * Wrapped's map - what the dialog fits it to, and the flights from its
 * list of destinations
 *
 * The dialog holds the map in a panel beside its cards, or below them
 * stacked, fitted to the flights the cards describe, north up and flat
 * (overviewBounds, WrappedManager.showWrapped). A pointer that rests on a
 * destination of the list flies it there, and back to that overview once
 * it has left the list (followDestinationHover).
 */
import type {
  FitBoundsOptions,
  LngLatBoundsLike,
  Map as MapLibreMap,
} from "maplibre-gl";
import type { MapApp } from "../mapApp";
import { datasetIndex } from "../calculations/datasetIndex";
import { segmentBounds, type Coordinate } from "../utils/geometry";
import { toBounds, toLngLat } from "../utils/mapHelpers";
import { prefersReducedMotion } from "../utils/motion";

/** Padding in pixels around the data when the dialog fits the map to it */
export const FIT_PADDING = 80;

/**
 * How long the pointer rests on a destination before the map flies there,
 * or off the list before it flies back: a pointer on its way through the
 * list does not send the map along every row it crosses
 */
const DESTINATION_HOVER_MS = 250;

/** The map zoom a destination is shown at */
const DESTINATION_ZOOM = 10;

/** What the dialog fits the map to while it is open, and how */
export interface WrappedOverview {
  bounds: LngLatBoundsLike;
  options: FitBoundsOptions;
}

/**
 * What the dialog fits the map to: the flights it describes. The exported
 * bounds cover the whole dataset, so a single year or aircraft used to be
 * shown as a speck in the middle of every flight ever made.
 */
export function overviewBounds(app: MapApp): LngLatBoundsLike {
  const { selectedYear, selectedAircraft, currentData } = app;
  if ((selectedYear === "all" && selectedAircraft === "all") || !currentData) {
    return toBounds(app.config.bounds);
  }
  const view = datasetIndex(currentData).filter(selectedYear, selectedAircraft);
  return toBounds(segmentBounds(view.segments()) ?? app.config.bounds);
}

/**
 * Fly the map to the destination the pointer comes to rest on, and back
 * to the overview once it has left the list: hovering "Furthest" shows
 * where that is. `airportAt` finds the airport of a row, `overview` says
 * where to fly back to, or null while the dialog is closed. Not for a
 * finger, whose tap passes over a row and leaves it at once, nor under
 * reduced motion. A view the user moved to is theirs: the map only flies
 * back from a destination, and a press or a wheel on the map drops a
 * flight still waiting. Returns what drops such a flight.
 */
export function followDestinationHover(
  app: MapApp,
  grid: HTMLElement,
  airportAt: (row: Element) => Coordinate | undefined,
  overview: () => WrappedOverview | null,
  signal: AbortSignal,
): () => void {
  let hovered: Element | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Whether the map is at a destination it flew to, not the user's view */
  let away = false;
  const cancel = (): void => {
    clearTimeout(timer);
    hovered = null;
  };
  const later = (
    fly: (map: MapLibreMap, to: WrappedOverview) => void,
  ): void => {
    clearTimeout(timer);
    if (!overview() || prefersReducedMotion()) return;
    timer = setTimeout(() => {
      const to = overview();
      if (app.map && to) fly(app.map, to);
    }, DESTINATION_HOVER_MS);
  };
  // The user takes the map over
  const container = app.map?.getContainer();
  for (const type of ["pointerdown", "wheel"]) {
    container?.addEventListener(
      type,
      () => {
        cancel();
        away = false;
      },
      { passive: true, signal },
    );
  }
  grid.addEventListener(
    "pointerover",
    (event) => {
      const row = (event.target as Element).closest(".destination");
      if (row === hovered || event.pointerType === "touch") return;
      hovered = row;
      // A heading, or a row without a place, ends the wait for the row the
      // pointer crossed before it
      clearTimeout(timer);
      const at = row && airportAt(row);
      if (at) {
        later((map) => {
          away = true;
          map.flyTo({ center: toLngLat(at), zoom: DESTINATION_ZOOM });
        });
      }
    },
    { signal },
  );
  grid.addEventListener(
    "pointerleave",
    (event) => {
      hovered = null;
      if (event.pointerType === "touch") return;
      if (!away) {
        // Nothing flown yet: nothing to fly back from
        clearTimeout(timer);
        return;
      }
      later((map, to) => {
        away = false;
        map.fitBounds(to.bounds, to.options);
      });
    },
    { signal },
  );
  return () => {
    cancel();
    away = false;
  };
}
