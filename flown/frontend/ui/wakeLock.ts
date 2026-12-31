/** Keeps the screen of a phone on while a replay plays */
let wanted = false;
let lock: Promise<WakeLockSentinel | void> | undefined;

/** Asked for again as the page shows again: the browser lets go of the lock
 * of a hidden one. One that is refused (a low battery) is done without. */
function ask(): void {
  if (wanted && !document.hidden) {
    lock = navigator.wakeLock?.request("screen").catch(() => {});
  }
}
document.addEventListener("visibilitychange", ask);

export function keepAwake(on: boolean): void {
  if (on === wanted) return;
  wanted = on;
  ask();
  if (!on) void lock?.then((held) => held?.release());
}
