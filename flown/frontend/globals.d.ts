/**
 * Global type declarations
 */

import type { MapApp, MapConfig } from "./mapApp";

declare global {
  /**
   * The source hash of the build (build.js defines it); none in tests and
   * in the sources, see versioned in services/lazyImport.ts
   */
  var __BUILD__: string | undefined;

  /** Android's Back, for what is open on the page (watchBack) */
  interface CloseWatcher {
    onclose: (() => void) | null;
    destroy(): void;
  }

  interface Window {
    /**
     * There from the moment the app's module starts it (startApp), without a
     * value until the app is made; start.js asks for the key
     */
    mapApp?: MapApp | undefined;

    /** Not in every browser, nor in TypeScript's own types */
    CloseWatcher?: new () => CloseWatcher;

    // Map configuration
    MAP_CONFIG?: MapConfig;
  }
}

export {};
