/**
 * How the year worker tells the page that long work goes on. The page
 * gives up on a worker that says nothing for half a minute
 * (services/yearDecoder.ts). A worker with the flights of a thousand files
 * can be busy with one answer for that long on a slow phone, and only one
 * that hangs is to be given up on.
 */

/** The least time between two signs of life */
const SIGN_EVERY_MS = 1000;

let report: (() => void) | null = null;
let last = 0;

/** Have the long loops of this thread call `fn` about once a second */
export function onSignOfLife(fn: () => void): void {
  report = fn;
}

/**
 * Called by the long loops every thousand steps or so. Does nothing on the
 * page, where the same loops run without a worker.
 */
export function signOfLife(): void {
  if (!report) return;
  const now = performance.now();
  if (now - last < SIGN_EVERY_MS) return;
  last = now;
  report();
}
