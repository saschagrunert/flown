/**
 * What the e2e fixture reports for an uncaught error of the page
 * (tests/e2e/page-error.ts)
 */
import { describe, it, expect } from "vitest";
import { describePageError } from "../../e2e/page-error";

/** An error as Playwright hands it over: the three fields, any of them empty */
function pageError(name: string, message: string, stack?: string): Error {
  const error = new Error(message);
  error.name = name;
  if (stack === undefined) delete error.stack;
  else error.stack = stack;
  return error;
}

describe("describePageError", () => {
  it("keeps a stack that carries the message as it is", () => {
    const stack = "TypeError: no map\n    at draw (map.js:1:2)";
    expect(describePageError(pageError("TypeError", "no map", stack))).toBe(
      stack,
    );
  });

  it("puts the name and the message above a stack without them, as WebKit's", () => {
    expect(
      describePageError(pageError("TypeError", "no map", "draw@map.js:1:2")),
    ).toBe("TypeError: no map\ndraw@map.js:1:2");
  });

  it.each([
    ["an empty stack", "AbortError", "aborted", "", "AbortError: aborted"],
    ["no stack", "AbortError", "aborted", undefined, "AbortError: aborted"],
    ["a thrown string", "", "a string", "", "Error: a string"],
    ["nothing at all", "", "", "", "Error: (no message)"],
  ])("names the error with %s", (_case, name, message, stack, expected) => {
    expect(describePageError(pageError(name, message, stack))).toBe(expected);
  });
});
