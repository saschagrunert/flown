/**
 * The value of a replay's timeline as a screen reader says it. A reader
 * speaks every change of the slider that has its focus, and the clock of a
 * replay changes in nearly every frame.
 */

/** Milliseconds between two values of a slider that plays */
export const SPOKEN_GAP_MS = 15000;

/** When each slider was last written, and the time its clock last stood at */
const spoken = new WeakMap<HTMLElement, { at: number; time: number }>();

/**
 * Write what `slider` stands at, `text`, with its clock at `time`: at once
 * where the time was sought or stands still, or has gone back, as with Play
 * at the end, which starts over; and no more often than SPOKEN_GAP_MS while
 * it is `running` on
 */
export function speakValue(
  slider: HTMLElement,
  time: number,
  text: () => string,
  running: boolean,
): void {
  const at = performance.now();
  const last = spoken.get(slider);
  if (running && last && time >= last.time && at - last.at < SPOKEN_GAP_MS) {
    last.time = time;
    return;
  }
  spoken.set(slider, { at, time });
  slider.setAttribute("aria-valuetext", text());
}
