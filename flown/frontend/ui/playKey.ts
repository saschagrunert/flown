/**
 * Whether `event` is a Space for the replay: with the focus on the map or
 * on nothing, as it is after a click there (on the map's own element after
 * one on the text of a popup). A button, a slider or a field has a use of
 * its own for it. Held down, it is one press; what it does by itself, a
 * scroll of the page, is prevented either way.
 */
export function isPlayKey(event: KeyboardEvent): boolean {
  const { target } = event;
  if (
    event.key !== " " ||
    event.defaultPrevented ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    !(
      target === document.body ||
      (target instanceof Element && target.matches("#map,.maplibregl-canvas"))
    )
  ) {
    return false;
  }
  event.preventDefault();
  return !event.repeat;
}
