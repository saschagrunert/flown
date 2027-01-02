/**
 * The release of Pyodide the worker of Your flights loads from the CDN
 * against the npm package of the same release, which holds the same files.
 * The package is installed for this test alone: Dependabot bumps it, and
 * the failure names the version and the hashes that have to follow in
 * services/localWorker.ts.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PYODIDE_INTEGRITY,
  PYODIDE_URL,
} from "../../../../flown/frontend/services/localWorker";

const PACKAGE = resolve("node_modules/pyodide");

describe("the pinned Pyodide release", () => {
  it("is the one of the npm package", () => {
    const { version } = JSON.parse(
      readFileSync(join(PACKAGE, "package.json"), "utf8"),
    ) as { version: string };

    expect(PYODIDE_URL).toBe(
      `https://cdn.jsdelivr.net/pyodide/v${version}/full/`,
    );
  });

  it("has the hashes of its files", () => {
    const installed = Object.fromEntries(
      Object.keys(PYODIDE_INTEGRITY).map((file) => [
        file,
        `sha384-${createHash("sha384")
          .update(readFileSync(join(PACKAGE, file)))
          .digest("base64")}`,
      ]),
    );

    expect(PYODIDE_INTEGRITY).toEqual(installed);
  });
});
