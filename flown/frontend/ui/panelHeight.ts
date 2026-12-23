/**
 * The height of the panel at the bottom edge while a replay, the replay of
 * all flights or the hotspot tour runs, for the stylesheets
 */
import { afterResize } from "../utils/followHeight";

/** Custom property holding the replay panel's height, read by features.css */
export const REPLAY_PANEL_HEIGHT_VAR = "--replay-panel-h";

/**
 * Keep REPLAY_PANEL_HEIGHT_VAR, or `property`, at the height of a replay's
 * `panel` (or the hotspot tour's) while it shows: the toasts and the colour
 * legend stand on top of it, and it wraps anew as a phone turns or the
 * window resizes. Returns what stops that and takes the property off
 * again, which `signal` does as well: the app's, for a panel whose owner
 * has no destroy of its own.
 */
export function followPanelHeight(
  panel: HTMLElement,
  signal?: AbortSignal,
  property = REPLAY_PANEL_HEIGHT_VAR,
): () => void {
  const style = document.body.style;
  const measure = (): void =>
    style.setProperty(property, panel.offsetHeight + "px");
  measure();
  const unfollow = afterResize([panel], measure);
  const stop = (): void => {
    unfollow();
    style.removeProperty(property);
    signal?.removeEventListener("abort", stop);
  };
  signal?.addEventListener("abort", stop, { once: true });
  return stop;
}
