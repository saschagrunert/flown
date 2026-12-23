/**
 * The replay control's resting state: whether the current selection could
 * be replayed, and why not.
 *
 * The app's own state answers that, so it lives in the main bundle: the
 * button has to explain itself from the first paint, long before anyone
 * opens replay and the feature bundle is fetched.
 */
import type { MapApp } from "../mapApp";
import { shownSelection } from "../calculations/datasetIndex";
import { segmentsForPathIds } from "../calculations/statistics";
import { setUnavailableFor } from "../utils/buttonState";
import { DAY_MAX_FLIGHTS } from "../utils/constants";
import { domCache } from "../utils/domCache";

/** Several selected flights play one after another (ui/replayManager.ts) */
export const REPLAY_BUTTON_LABEL = "Replay selected flights";
export const REPLAY_PRECONDITION_MESSAGE =
  "Pick flights with timing data to replay, under Flights in the statistics";
/**
 * Shared flights a filter hides, every one of them: share mode keeps them,
 * and the chip says "all hidden by the filter"
 */
export const REPLAY_HIDDEN_MESSAGE =
  "The shared flights are all hidden by the filter; change it to replay them";
/** More than a day of flights, such as all of an airport's (DAY_MAX_FLIGHTS) */
export const REPLAY_TOO_MANY_MESSAGE = `Select up to ${DAY_MAX_FLIGHTS} flights to replay them one after another; Replay all plays more`;

/**
 * Whether the current selection can be replayed: a flight with a segment
 * timed after its start among the selected flights the filter shows
 * (shownSelection). Replay runs from 0 to the latest segment time, so a
 * flight whose times are all 0 (a single timed segment, or points logged
 * at the same second) finished the moment it started and drew nothing.
 * More than one, up to DAY_MAX_FLIGHTS, play one after another, those
 * without times left out (ui/replayManager.ts). Share mode keeps the flights
 * a filter hides, which the map does not draw: they are neither played
 * nor counted.
 */
export function canReplay(app: MapApp): boolean {
  return shownSelection(app).size <= DAY_MAX_FLIGHTS && timedSelection(app);
}

/**
 * Whether a flight of the selection has times to replay (canReplay): more
 * than one, as the replay keeps it (ReplayManager.filterAndSortSegments)
 */
function timedSelection(app: MapApp): boolean {
  const segments = app.fullPathSegments;
  const shown = shownSelection(app);
  if (shown.size === 0 || !app.hasTimingData || !segments) return false;
  const firstTimes = new Map<number, number>();
  return segmentsForPathIds(segments, shown).some(
    ({ path_id, time, end_time }) => {
      if (time === undefined) return false;
      if (end_time !== undefined && end_time > time) return true;
      const first = firstTimes.get(path_id);
      if (first === undefined) firstTimes.set(path_id, time);
      return first !== undefined && time !== first;
    },
  );
}

/**
 * Why the selection cannot be replayed (see canReplay), null if it can:
 * no times at all before too many flights, which fewer would not mend.
 * Shared flights the filter hides all, which share mode keeps, are said
 * to be hidden, as the chip says, rather than to need picking.
 */
export function replayHint(app: MapApp): string | null {
  if (timedSelection(app)) {
    return canReplay(app) ? null : REPLAY_TOO_MANY_MESSAGE;
  }
  return app.selectedPathIds.size > 0 && shownSelection(app).size === 0
    ? REPLAY_HIDDEN_MESSAGE
    : REPLAY_PRECONDITION_MESSAGE;
}

/**
 * Show whether replay is available for the current selection.
 * @param hint - Why it is not, null where it is (replayHint)
 */
export function updateReplayButtonState(hint: string | null): void {
  const btn = domCache.get("replay-btn", HTMLButtonElement);
  if (!btn) return;

  // The button stays enabled so it can explain why replay is unavailable:
  // aria-disabled says so without taking it out of the tab order, which
  // the disabled attribute would, and the stylesheet dims it. A mode that
  // holds the button keeps its own title until it ends
  setUnavailableFor(btn, hint);
}
