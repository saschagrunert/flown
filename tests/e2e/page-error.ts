/**
 * What a test says about an uncaught error of the page (`pageErrors` in
 * fixtures.ts). The stack alone is not enough: it is an empty string for
 * something thrown that is no Error, for a DOMException and for some errors
 * of WebKit, and a WebKit stack never carries the message. Those failed
 * with an empty string in the report, and nothing that said what threw. On
 * its own, without Playwright, so a unit test can reach it.
 */
export function describePageError(error: Error): string {
  const summary = `${error.name || "Error"}: ${error.message || "(no message)"}`;
  const stack = error.stack ?? "";
  if (error.message && stack.includes(error.message)) return stack;
  return stack ? `${summary}\n${stack}` : summary;
}
