/**
 * Visible Map - How much of the map shows above the replay panel, which
 * covers the lower half of a phone. What the replay's cameras aim at is the
 * middle of that part, not of the map (see replayCamera.ts, chaseCamera.ts).
 */
import type { Map as MapLibreMap } from "maplibre-gl";
import { mapSize } from "../utils/mapHelpers";

/**
 * The least height above the panel that counts (px), twice the airplane's
 * icon: with less, in a window zoomed in to 400 %, the whole map counts
 */
const MIN_VISIBLE_PX = 64;

export class VisibleMap {
  /** Pixels between the top of the map and the panel, null until measured */
  private measured: number | null = null;
  /** Watches the panel, whose height moves what the cameras aim at */
  private readonly panelWatch: ResizeObserver | null = null;

  /**
   * The map or the panel changed size (a phone turned, a window resized):
   * the height between them is measured again when next asked, which
   * `onChange` may do, as a paused replay has no frame coming
   */
  private readonly onResize = (): void => {
    this.forget();
    this.onChange?.();
  };

  constructor(
    private readonly map: MapLibreMap,
    private readonly onChange?: () => void,
  ) {
    map.on("resize", this.onResize);
    const panel = document.getElementById("replay-controls");
    if (panel && typeof ResizeObserver !== "undefined") {
      this.panelWatch = new ResizeObserver(this.onResize);
      this.panelWatch.observe(panel);
    }
  }

  /**
   * The pixels between the top of the map and the panel. Measured once, and
   * again after a resize, not on every frame: it lays the page out.
   */
  height(): number {
    if (this.measured === null) {
      const top = this.map.getContainer().getBoundingClientRect().top;
      const panel =
        document.getElementById("replay-controls")?.getBoundingClientRect()
          .top ?? 0;
      const { height } = mapSize(this.map);
      this.measured =
        panel - top >= MIN_VISIBLE_PX ? Math.min(panel - top, height) : height;
    }
    return this.measured;
  }

  /** Measure again when next asked */
  forget(): void {
    this.measured = null;
  }

  stop(): void {
    this.map.off("resize", this.onResize);
    this.panelWatch?.disconnect();
  }
}
