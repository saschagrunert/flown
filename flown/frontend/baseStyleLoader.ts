/**
 * The base style, fetched and put under the flights
 *
 * MapApp hands over the map once its own layers are on it; from then on
 * this follows the network by itself. What it fetches and falls back to is
 * in baseStyle.ts.
 */
import type { Map as MapLibreMap, StyleSpecification } from "maplibre-gl";
import {
  BASE_STYLE_RETRY_MS,
  BASE_STYLE_UNAVAILABLE_MESSAGE,
  cartoStyleUrl,
} from "./baseStyle";
import { setBaseStyle } from "./mapLayers";
import { logError } from "./utils/logger";
import { onceStyled } from "./utils/mapHelpers";
import { dismissToast, showToast } from "./utils/toast";

/**
 * Fetch CARTO's style and put it under the flights, however late it
 * answers: nothing waits for it, so there is no time limit to give up at.
 * The app fetches it rather than the map, so that `signal`, the app's, can
 * abort the request and a failure is known to be this one. It is asked for
 * a second time after BASE_STYLE_RETRY_MS and whenever the browser comes
 * back online; until then the map stays on FALLBACK_STYLE.
 *
 * `setStyle` compares the new style with the one on the map and applies
 * the difference. `withDataLayers` puts the app's sources and layers into
 * the new style as they are, their data left out, so for them there is
 * none: the sources keep their data and their tiles, the layers their
 * filters, visibility and paint, and a `setData` that is on its way lands
 * as if nothing happened (see setBaseStyle). It carries over the layers
 * that are on the map, so they have to be there by now.
 */
export function followBaseStyle(
  map: MapLibreMap,
  apiKey: string | undefined,
  signal: AbortSignal,
): void {
  /** Where the request stands; "idle" before and between */
  let state: "idle" | "loading" | "loaded" = "idle";
  /** Whether the one timed retry has been spent */
  let retried = false;
  /** Whether the failure has been said, which happens once a page */
  let said = false;

  const load = async (): Promise<void> => {
    if (state !== "idle" || signal.aborted) return;
    state = "loading";
    try {
      const response = await fetch(cartoStyleUrl(apiKey), { signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const style = (await response.json()) as StyleSpecification | null;
      // An error answered as a success took every flight off the map
      if (!style?.sources || !Array.isArray(style.layers)) {
        throw new Error("Not a style");
      }
      // A map without its WebGL context has no layers to carry over, and
      // would keep this style in place of the one it is to restore: every
      // flight was gone until a reload
      await new Promise<void>((resolve) => onceStyled(map, resolve));
      // `destroy()` leaves the map as it is, also for an answer that was
      // already being read when the request was aborted
      if (signal.aborted) return;
      state = "loaded";
      setBaseStyle(map, style);
      dismissToast(BASE_STYLE_UNAVAILABLE_MESSAGE);
    } catch (error) {
      if (signal.aborted) return;
      state = "idle";
      const message = error instanceof Error ? error.message : String(error);
      logError(`Base map style failed to load: ${message}`);
      if (!said) {
        said = true;
        showToast(BASE_STYLE_UNAVAILABLE_MESSAGE, "info", {
          label: "Retry",
          run: retry,
        });
      }
      if (retried) return;
      retried = true;
      setTimeout(() => void load(), BASE_STYLE_RETRY_MS);
    }
  };

  /**
   * Ask again, as the browser comes back online or the Retry of the
   * failure is pressed: a new network is worth a full round, timed retry
   * and toast included, so a Retry that fails again says so rather than
   * leaving the map dark without a word
   */
  const retry = (): void => {
    retried = said = false;
    void load();
  };

  void load();
  window.addEventListener("online", retry, { signal });
}
