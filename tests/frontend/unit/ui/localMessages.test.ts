/**
 * The steps a build of Your flights says it is at (countSteps), held to what
 * the worker and the build in Python say.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { countSteps } from "../../../../flown/frontend/ui/localMessages";
import {
  FETCHING_GROUND_MESSAGE,
  LOADING_PACKAGE_MESSAGE,
  LOADING_PARSER_MESSAGE,
  LOADING_RUNTIME_MESSAGE,
} from "../../../../flown/frontend/services/localWorker";

const LOADING = [
  LOADING_RUNTIME_MESSAGE,
  LOADING_PARSER_MESSAGE,
  LOADING_PACKAGE_MESSAGE,
];

/** What the build says of its phases, in their order (PHASES) */
function phases(): string[] {
  const source = readFileSync(
    join(__dirname, "../../../../flown/browser.py"),
    "utf8",
  );
  const table = /^PHASES = \{\n(.*?)^\}/ms.exec(source)![1]!;
  return [...table.matchAll(/": "([^"]+)",$/gm)].map((match) => match[1]!);
}

describe("countSteps", () => {
  it("numbers every message of the worker and of the build", () => {
    const said = phases();
    expect(said.length).toBeGreaterThan(3);
    const step = countSteps(false);
    const numbers = [...LOADING, ...said].map(
      (message) =>
        /^Step (\d) of 3: (.*)$/.exec(step(message))?.slice(1) ?? message,
    );
    expect(numbers).toEqual([
      ...LOADING.map((message) => ["1", message]),
      ...said.map((message, index) => [
        index === said.length - 1 ? "3" : "2",
        message,
      ]),
    ]);
  });

  it("goes on to the ground, and not back as the files are read again", () => {
    const step = countSteps(true);
    expect(step(LOADING_RUNTIME_MESSAGE)).toBe(
      "Step 1 of 4: " + LOADING_RUNTIME_MESSAGE,
    );
    expect(step("Reading your files…")).toBe(
      "Step 2 of 4: Reading your files…",
    );
    const ground = "Step 3 of 4: " + FETCHING_GROUND_MESSAGE;
    expect(step(FETCHING_GROUND_MESSAGE)).toBe(ground);
    expect(step("Reading your files…")).toBe(ground);
    expect(step("Writing your flights…")).toBe(
      "Step 4 of 4: Writing your flights…",
    );
  });

  it("leaves what is of no step as it is", () => {
    expect(countSteps(true)("Parsing 1 KML file(s)...")).toBe(
      "Parsing 1 KML file(s)...",
    );
  });
});
