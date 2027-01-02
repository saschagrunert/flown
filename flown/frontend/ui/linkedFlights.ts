/**
 * The flights of a link without a view, as the page of each flight makes it
 * (previews.py) and Copy link on the start view (UIToggles.shareLink): a
 * speck on the start view, so the map goes to them once their data is in.
 *
 * That may be long after the start: a first load that failed is made up for
 * by Retry or by the browser coming back online. Until the map is there the
 * address leaves the view out (StateManager.unframed). With the start view
 * in it, the link would pass for one with a view of its own, and a reload
 * would stay on that.
 */
import type { MapApp } from "../mapApp";

/**
 * Bring the flights of the link `app` opened on into view with the first
 * data. Not where the link has a view, or the line of a cross-section,
 * which brings one; nor for the last visit, which leaves its view out where
 * it was the start view, and comes back to that. The map stays with a
 * visitor who has moved it, or picked another year, aircraft or selection
 * since. Called with the map there and nothing loaded.
 * @returns To be called as the first load is over, loaded or not; where the
 * link has an intro (ui/shareIntro.ts) to play, with whether that frames
 * them, known once its code is there
 */
export function followLinkedFlights(
  app: MapApp,
): (intro?: Promise<boolean | undefined>) => void {
  const { map, stateManager } = app;
  if (
    !map ||
    !stateManager.linked ||
    app.savedState?.center ||
    app.crossSectionLine ||
    !app.selectedPathIds.size
  ) {
    return () => {};
  }
  stateManager.unframed = true;
  const start = map.getCenter();
  // Within a few centimetres: a tilt or a turn about the centre leaves it
  // off by the rounding (as StartView.isStartView allows for)
  const moved = (): boolean => {
    const { lng, lat } = map.getCenter();
    return Math.abs(lng - start.lng) + Math.abs(lat - start.lat) > 2e-6;
  };
  const over = new AbortController();
  const end = (): void => {
    if (over.signal.aborted) return;
    over.abort();
    map.off("movestart", onMove);
    map.off("moveend", onMove);
    stateManager.unframed = false;
    // The view goes into the address from here on
    if (!app.signal.aborted) stateManager.scheduleSave();
  };
  // The visitor's own move, a zoom about the centre included, or one of the
  // app's that went elsewhere, as the search's does
  const onMove = (event: { originalEvent?: unknown }): void => {
    if (event.originalEvent || moved()) end();
  };
  const frame = async (intro?: Promise<boolean | undefined>): Promise<void> => {
    if (over.signal.aborted) return;
    let framed: boolean | undefined;
    if (intro) {
      // What is picked while the code of the intro comes is the visitor's
      app.store.subscribeKeys(
        ["selectedYear", "selectedAircraft", "selectedPathIds"],
        end,
        { signal: over.signal },
      );
      framed = await intro;
      if (over.signal.aborted) return;
    }
    if (!framed && !moved()) await app.pathSelection.frameLinked();
    // The view at the end of the flight there, not one on the way
    if (map.isMoving()) void map.once("moveend", end);
    else end();
  };
  map.on("movestart", onMove);
  map.on("moveend", onMove);
  app.signal.addEventListener("abort", end, { signal: over.signal });

  return (intro) => {
    if (app.currentData) {
      void frame(intro);
      return;
    }
    // The load to come is published in one update with the year it is of,
    // and with what a Reset view cleared
    const { selectedYear } = app;
    let framing = false;
    app.store.subscribeKeys(
      ["currentData", "selectedYear", "selectedAircraft", "selectedPathIds"],
      () => {
        // Once: framing waits for its code, and a flight picked meanwhile
        // is the visitor's, not the link's
        if (!framing && app.currentData && app.selectedYear === selectedYear) {
          framing = true;
          void frame();
        } else end();
      },
      { signal: over.signal },
    );
  };
}
