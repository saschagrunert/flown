/**
 * Keep a custom property at the height of an element whose size changes
 * with its content and the window, for the stylesheets to stand others on.
 */

/**
 * Run `measure` a frame after one of `elements` changed its size, once
 * however often they did until then; not at all where there is no
 * ResizeObserver. Returns what stops that, the frame asked for already as
 * well.
 *
 * Not in the observer's callback: what is measured moves the legends and
 * the control columns (styles.css, features.css), which an observer
 * watches too (utils/scrollFade.ts), and WebKit reports a resize of that in
 * the same round as an error, "ResizeObserver loop completed".
 */
export function afterResize(
  elements: Iterable<Element>,
  measure: () => void,
): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  let frame = 0;
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(measure);
  });
  for (const element of elements) observer.observe(element);
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
  };
}

/**
 * Keep `property` of the root element at the height of `element`, until
 * `signal` aborts. Hidden, it has none, and the property stays at the last.
 * @param height - Its height in pixels, where a whole number is not enough
 */
export function followHeight(
  element: HTMLElement,
  property: string,
  signal: AbortSignal,
  height = (): number => element.offsetHeight,
): void {
  const stop = afterResize([element], () => {
    const px = height();
    if (px > 0) {
      document.documentElement.style.setProperty(property, `${px}px`);
    }
  });
  signal.addEventListener("abort", stop, { once: true });
}
