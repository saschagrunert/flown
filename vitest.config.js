import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { tightenMarkup } from "./scripts/build-helpers.js";

export default defineConfig({
  // The popups as a minified build ships them (the markup plugin of
  // build.js), so the tests see the markup the site does
  plugins: [
    {
      name: "markup",
      enforce: "pre",
      transform(code, id) {
        return /[\\/]utils[\\/]htmlGenerators\.ts$/.test(id)
          ? { code: tightenMarkup(code, id), map: null }
          : undefined;
      },
    },
  ],
  test: {
    environment: "jsdom",
    // Every file has its own modules and its own window, which only its own
    // tests share: a test that fails in some orders was left something by
    // another of the same file. vmThreads gives it both in a worker that has
    // loaded jsdom already, which otherwise dominated the run. Only what
    // belongs to the process outlives a file: process.env, files on disk.
    pool: "vmThreads",
    // Every spy, stubbed global and stubbed variable is put back before the
    // next test, so no file has to remember an afterEach for it and a spy
    // cannot leak into the tests after the one that made it
    restoreMocks: true,
    unstubGlobals: true,
    unstubEnvs: true,
    setupFiles: ["tests/frontend/setup.ts"],
    include: [
      "tests/frontend/unit/**/*.test.ts",
      "tests/frontend/contract/**/*.test.ts",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      // The build scripts as well, as pytest measures scripts/*.py: a script
      // only CI runs still shows when its tests stop reaching it. build.js
      // itself builds as it is imported, so its helpers live in scripts/.
      include: ["flown/frontend/**/*.ts", "scripts/*.js"],
      clean: true,
      // One to three points below what the suite reaches, so a real
      // regression fails the build while a new defensive branch does not.
      // Codecov reports the coverage of the changed lines as well, as a
      // status no pull request has to pass (and none for Dependabot's,
      // whose runs upload nothing).
      thresholds: {
        lines: 98,
        branches: 92,
        functions: 97,
        statements: 97,
      },
    },
    alias: {
      "maplibre-gl": fileURLToPath(
        new URL("./tests/mocks/maplibre-gl.ts", import.meta.url),
      ),
    },
  },
});
