/**
 * What the panel of Your flights (ui/localFlights.ts) and the start of the
 * page (ui/localStart.ts) both ask about the dataset in the browser: which
 * build of the site made it, whether it is of the files kept, with or
 * without the ground, and what the site's own metadata adds to it; and the
 * keys in the browser's storage that the pages leave each other word under.
 */

import type { MapApp, MapConfig } from "../mapApp";
import {
  fileStamp,
  type LocalInfo,
  type StoredFile,
} from "../services/localStore";
import { siteData } from "../state/siteData";
import { keyedToPage, LOCAL_STATE_KEY } from "../state/localFlags";
import { storedFlag, storeFlag } from "../utils/storedFlag";

/** The data directory of the dataset: what the loader asks for under it */
export const LOCAL_DATA_DIR = "local";
/** Flags are optional. A stalled metadata request must not hold up a build. */
const FLAGS_TIMEOUT_MS = 10_000;

/** Set while the visitor asked for their flights without the ground */
export const NO_TERRAIN_KEY = keyedToPage("flown-local-no-terrain");
/**
 * The visitor's choice of the ground where the browser would not keep it
 * (its storage full or refused): for the page's lifetime, as storeFlag says
 */
let unkeptNoTerrain: boolean | undefined;

/** Whether the flights are asked for without the ground, in any tab */
export function noTerrain(): boolean {
  return unkeptNoTerrain ?? storedFlag(NO_TERRAIN_KEY);
}

/** Keep the choice of the ground, for every tab, or for this one alone */
export function keepNoTerrain(on: boolean): void {
  storeFlag(NO_TERRAIN_KEY, on);
  unkeptNoTerrain = storedFlag(NO_TERRAIN_KEY) === on ? undefined : on;
}

/**
 * Written by a Remove all, for the other tabs that show the flights it
 * removed (reopenAfterSwitch): they would save their view of them again
 */
export const REMOVED_KEY = keyedToPage("flown-local-removed");
/**
 * Written as the last KML or KMZ file is removed, for the same tabs. Not
 * REMOVED_KEY: a panel that hears it lets go of the drops it is keeping,
 * which that removal leaves to keep their files.
 */
export const EMPTIED_KEY = keyedToPage("flown-local-emptied");
/**
 * Set by Stop the build and by a build that failed, until the next build
 * starts: the next visit opens on the flights built before, rather than
 * building the files kept again on its own (localStartConfig)
 */
export const STOPPED_KEY = keyedToPage("flown-local-stopped");
/**
 * Set across the reload onto the flights just built where the panel stays
 * closed (showBuilt in ui/localFlights.ts): a toast says what is shown
 */
export const BUILT_KEY = keyedToPage("flown-local-built");
/**
 * What the panel said of a drop, across the same reload where it opens
 * again. It names files of the visitor: kept in the tab's own storage, and
 * only until the next panel reads it
 */
export const SAID_KEY = keyedToPage("flown-local-said");
/**
 * The address a tab left while it showed the site's flights to build the
 * visitor's again (staleAtStart): the state in it is the page's own, which
 * a reload finds there (localStartConfig), not a link
 */
export const REBUILT_ADDRESS_KEY = keyedToPage("flown-local-rebuilt");

/**
 * Whether another page frames this one. Your flights is the one state of
 * the site such a page could act on, with clicks it lures onto the frame
 * (a meta CSP sets no frame-ancestors, and GitHub Pages sends none): a
 * Remove all of the visitor's files, a build of them. So in a frame the
 * page starts on the site's flights, and the panel does not open.
 */
export function framed(): boolean {
  return window.parent !== window;
}

/** The build of the page's frontend, which a dataset of another is not read by */
const BUILD = typeof __BUILD__ === "string" ? __BUILD__ : undefined;

/**
 * The build of the site: its frontend, and its generator, which covers the
 * Python that builds the dataset (MapConfig.generator). A deploy that
 * changes either builds the flights again, and fetches that Python anew.
 */
export function siteBuild(
  config: Pick<MapConfig, "generator">,
): string | undefined {
  return config.generator ? `${BUILD ?? ""}:${config.generator}` : BUILD;
}

/**
 * Whether the dataset was built from exactly the files kept, by this build
 * of the site (another's may write the year files in another format), and
 * with or without the ground as asked for now
 */
export function upToDate(
  info: LocalInfo | null,
  files: StoredFile[],
  config: Pick<MapConfig, "generator"> = window.MAP_CONFIG ?? {},
): boolean {
  return (
    !!info &&
    info.build === siteBuild(config) &&
    info.stamp === fileStamp(files) &&
    (info.terrain !== false) === !noTerrain()
  );
}

/**
 * Whether the dataset can still be shown though it lacks files kept since:
 * this deploy built it, which another may not read, and every file in it is
 * still kept, or the flights of one removed would come back
 */
export function showable(
  info: LocalInfo | null,
  files: StoredFile[],
  config: Pick<MapConfig, "generator"> = window.MAP_CONFIG ?? {},
): info is LocalInfo {
  return (
    !!info &&
    info.build === siteBuild(config) &&
    info.files.every((name) => files.some((file) => file.name === name))
  );
}

/**
 * Let go of the state saved for the visitor's flights (their view, year,
 * aircraft and selection, see ui/stateManager.ts): it is of the dataset
 * gone, whose next would open on it, with toasts for a year and flights
 * it has not, and Remove all lets everything of the files go, what the
 * panel said of them (SAID_KEY) as well. Without the save the `app` has
 * waiting, which would put it back; the start has no app
 */
export function forgetLocalState(app?: MapApp): void {
  app?.stateManager?.cancelSave();
  try {
    localStorage.removeItem(LOCAL_STATE_KEY);
    sessionStorage.removeItem(SAID_KEY);
  } catch {
    // Nothing was kept
  }
}

/**
 * The country codes the site has a flag for (its metadata.json): the build
 * in the worker has the package, not the flags, which the page serves.
 * Those the page loaded, where it shows the site's flights; fetched as the
 * site's build otherwise.
 */
export async function siteFlags(
  app: MapApp,
  config: MapConfig,
): Promise<string[] | undefined> {
  const loaded = app.config.localFlights
    ? undefined
    : siteData.metadata?.available_flags;
  if (loaded) return loaded;
  try {
    const build = siteBuild(config);
    const response = await fetch(
      `${config.dataDir}/metadata.json` +
        (build ? `?v=${encodeURIComponent(build)}` : ""),
      { signal: AbortSignal.timeout(FLAGS_TIMEOUT_MS) },
    );
    if (!response.ok) return undefined;
    const metadata = (await response.json()) as { available_flags?: unknown };
    const flags = metadata.available_flags;
    return Array.isArray(flags)
      ? flags.filter((flag): flag is string => typeof flag === "string")
      : undefined;
  } catch {
    // Codes instead of flags
    return undefined;
  }
}
