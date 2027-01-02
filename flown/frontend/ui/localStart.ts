/**
 * The start of a page that shows a visitor's flights: the configuration it
 * starts with, read from the dataset in the browser before there is an app
 * (localStartConfig), and what follows once there is one (reopenAfterSwitch):
 * the panel reopened (ui/localFlights.ts), the share controls held, and the
 * other tabs heard. `startApp` in mapApp.ts calls both.
 */

import type { MapApp, MapConfig } from "../mapApp";
import {
  listFiles,
  readDatasetFile,
  readInfo,
  type LocalInfo,
  type StoredFile,
} from "../services/localStore";
import {
  keyedToPage,
  LOCAL_FLIGHTS_KEY,
  SHARE_UNAVAILABLE_MESSAGE,
  takeReopen,
} from "../state/localFlags";
import { setUnavailable } from "../utils/buttonState";
import { logError } from "../utils/logger";
import { storedFlag, storeFlag } from "../utils/storedFlag";
import { showToast } from "../utils/toast";
import {
  BUILT_KEY,
  EMPTIED_KEY,
  forgetLocalState,
  framed,
  LOCAL_DATA_DIR,
  REBUILT_ADDRESS_KEY,
  REMOVED_KEY,
  showable,
  siteBuild,
  STOPPED_KEY,
  upToDate,
} from "./localDataset";
import { showLocalCue } from "./localCue";
import {
  LOCAL_BUTTON_ID,
  localPanel,
  toggleLocalFlights,
} from "./localFlights";
import {
  BUILD_AGAIN_LABEL,
  BUILDING_MESSAGE,
  degradedMessage,
  holdsFlights,
  LINK_OPENED_SITE_MESSAGE,
  REBUILDING_MESSAGE,
  shownMessage,
} from "./localMessages";

/** The controls that copy a link to the site (ui/uiToggles.ts, shareLink) */
const SHARE_CONTROL_IDS = ["share-btn", "selection-link-btn"];

/** How often a tab told its files are gone checks whether its drop is done */
const IDLE_CHECK_MS = 1000;

/** Set in a tab once its start said so: once a tab, not at every reload */
const DEGRADED_SAID_KEY = keyedToPage("flown-local-degraded-said");

function decode(bytes: ArrayBuffer): string {
  return new TextDecoder().decode(bytes);
}

/** Whether the start said in this tab already what the dataset lacks */
function saidThisTab(): boolean {
  try {
    if (sessionStorage.getItem(DEGRADED_SAID_KEY) === "1") return true;
    sessionStorage.setItem(DEGRADED_SAID_KEY, "1");
  } catch {
    // Said at every start, then
  }
  return false;
}

/**
 * Whether the address holds a link: any parameter but debug, which the page
 * keeps (urlState.ts). The page writes no state there while it shows the
 * visitor's flights (ui/stateManager.ts), so a state in it is of the site's,
 * in a tab that showed the visitor's flights before as well.
 */
function linked(): boolean {
  for (const key of new URLSearchParams(location.search).keys()) {
    if (key !== "debug") return true;
  }
  return false;
}

/**
 * Whether the address is the one the tab left as it built the visitor's
 * flights again (REBUILT_ADDRESS_KEY), which is taken: once a reload
 */
function leftAsRebuilt(): boolean {
  try {
    const left = sessionStorage.getItem(REBUILT_ADDRESS_KEY);
    sessionStorage.removeItem(REBUILT_ADDRESS_KEY);
    return left === location.search;
  } catch {
    return false;
  }
}

/**
 * Set by a start whose dataset is not of the files kept or of this deploy,
 * to what the panel says as it builds them again
 */
let staleAtStart: string | null = null;
/** The app the page started (reopenAfterSwitch), whose save a reload drops */
let started: MapApp | null = null;
/** Set by a start on a link of the site's flights, with the flag set */
let linkedAway = false;

/**
 * The configuration of a page that starts from the dataset in the
 * browser, or null when there is none (the flag is then cleared, and the
 * page starts from the site's flights as it would without it).
 *
 * Two starts go to the site's flights and keep the flag. One with a state
 * in its address (linked): a link someone copied, from before the share
 * token or from an address bar, is of the site's flights (as mapApp.ts
 * takes a shared link), and would pick its year, aircraft and ids out of
 * the visitor's. And one whose dataset another deploy of
 * the site built, which may write the year files in another format: the
 * panel opens and builds the files again (reopenAfterSwitch), rather than
 * the visitor finding the site's flights without a word.
 */
export async function localStartConfig(
  config: MapConfig,
  // The page's address without a query, as the panel reloads: the state in
  // it is of the dataset the page goes from. And without the save of that
  // state as the page goes, which put it back for the dataset built (the
  // app's from the start: a year file read while it starts may reload)
  reload: () => void = () => {
    (started ?? window.mapApp)?.stateManager?.cancelSave();
    location.replace(location.pathname);
  },
): Promise<MapConfig | null> {
  // The flag is kept for the visitor's next visit to the site itself
  if (framed()) return null;
  const rebuilt = leftAsRebuilt();
  if (linked()) {
    if (!rebuilt) {
      linkedAway = true;
      return null;
    }
    // Reloaded as it built them: the state is of the site's flights, which
    // the page saved as well, and goes from a start on the visitor's (with
    // ?debug, if the address had it)
    const debug = new URLSearchParams(location.search).get("debug");
    history.replaceState(
      null,
      "",
      location.pathname +
        (debug === null ? "" : "?debug=" + encodeURIComponent(debug)),
    );
  }
  const giveUp = (): null => {
    storeFlag(LOCAL_FLIGHTS_KEY, false);
    return null;
  };
  let info: LocalInfo | null;
  let files: StoredFile[];
  try {
    [info, files] = await Promise.all([readInfo(), listFiles()]);
  } catch (error) {
    logError("Could not read the flights kept in this browser:", error);
    return giveUp();
  }
  if (!holdsFlights(files)) {
    // Removed in another tab, which may have shown them on and saved its
    // view of them again
    forgetLocalState();
    return giveUp();
  }
  if (!info) {
    // The dataset went with a file removed, and the build of the rest
    // failed or was stopped: built again as the panel opens
    staleAtStart = BUILDING_MESSAGE;
    return null;
  }
  // Of other files than the ones kept (a file removed while the rebuild
  // failed) as well: built again as the panel opens. Unless the build of
  // files added failed or was stopped by the visitor, whose flights it went
  // on without: the page opens on them as it showed them then, and Show my
  // flights builds the rest
  const stopped = storedFlag(STOPPED_KEY) && showable(info, files, config);
  if (!stopped && !upToDate(info, files, config)) {
    // Said to be an update of the site only where another deploy built
    // it; otherwise a stopped build of a drop left it behind
    staleAtStart =
      info.build === siteBuild(config) ? BUILDING_MESSAGE : REBUILDING_MESSAGE;
    return null;
  }
  const prefix = `${LOCAL_DATA_DIR}/`;
  const bytesOf = async (url: string): Promise<ArrayBuffer> => {
    const path = url.startsWith(prefix) ? url.slice(prefix.length) : url;
    const [bytes, now] = await Promise.all([readDatasetFile(path), readInfo()]);
    // Built again since the page started, which says so with a toast and
    // goes on (LocalFlights.build): a year file of the new dataset is of
    // other flights than the page's metadata, so the page goes to it
    // whole rather than mix the two
    if (now?.builtAt !== info.builtAt) {
      reload();
      return new Promise<never>(() => {});
    }
    if (!bytes) throw new Error(`Not in this browser: ${url}`);
    return bytes;
  };
  return {
    ...config,
    bounds: info.bounds,
    dataDir: LOCAL_DATA_DIR,
    dataSource: {
      fetchJson: async (url): Promise<unknown> =>
        JSON.parse(decode(await bytesOf(url))),
      fetchBytes: bytesOf,
    },
    localFlights: info,
  };
}

/**
 * The controls that copy a link say they cannot while the page shows the
 * visitor's flights, as an unavailable control does (dimmed, its title
 * saying why): a link would open the site's flights (ui/uiToggles.ts)
 */
function holdShareControls(): void {
  for (const id of SHARE_CONTROL_IDS) {
    const control = document.getElementById(id);
    if (control) setUnavailable(control, true, SHARE_UNAVAILABLE_MESSAGE);
  }
}

/**
 * After the start: the panel reopened after a reload that switched the
 * flights, if it was asked for, or opened to build the files again for a
 * dataset another deploy made (localStartConfig)
 */
export function reopenAfterSwitch(
  app: MapApp,
  // The page's address without the link's state: the visitor's flights
  showMine: () => void = () => location.replace(location.pathname),
  // The same, after another tab removed them: the site's, as the start
  // then finds none (localStartConfig)
  showSite: () => void = showMine,
): void {
  started = app;
  // Started on the site's flights, with nothing to reopen (localStartConfig)
  if (framed()) return;
  if (app.config.localFlights) {
    holdShareControls();
    showLocalCue(app, showSite);
    // Another tab's Remove all, or its removal of the last file: this one
    // would save its view of the flights gone at every pan, under a key
    // nothing removes once the page starts on the site's again
    const leave = (): void => {
      forgetLocalState(app);
      showSite();
    };
    // The last file removed there while a drop here is kept or built: that
    // build shows the files dropped, rather than a reload losing them (a
    // Remove all cancels the drop, see clear). Once it is done, without
    // files kept (the drop kept none, or it was a build of no drop), the
    // flights shown are gone all the same
    const leaveOnceIdle = async (): Promise<void> => {
      while (localPanel()?.busy) {
        await new Promise((resolve) => setTimeout(resolve, IDLE_CHECK_MS));
        if (app.signal.aborted) return;
      }
      try {
        if (holdsFlights(await listFiles())) return;
      } catch {
        return;
      }
      if (!app.signal.aborted) leave();
    };
    window.addEventListener(
      "storage",
      (event) => {
        if (
          (event.key !== REMOVED_KEY && event.key !== EMPTIED_KEY) ||
          !event.newValue
        ) {
          return;
        }
        if (event.key === EMPTIED_KEY && localPanel()?.busy) {
          void leaveOnceIdle();
          return;
        }
        leave();
      },
      { signal: app.signal },
    );
  }
  if (linkedAway) {
    linkedAway = false;
    // Said, with the way back: the flag is kept, but a visitor who
    // followed a link of their own (an old bookmark) lost sight of theirs
    showToast(LINK_OPENED_SITE_MESSAGE, "info", {
      label: "Show my flights",
      run: showMine,
    });
  }
  const degraded = app.config.localFlights?.degraded;
  if (degraded?.length && !saidThisTab()) {
    // The connection may be back: the visitor is offered the build that
    // gets what this one could not, once a tab; not while the map is held
    // (Wrapped), which keeps the panel closed, and the toast stays
    showToast(degradedMessage(degraded), "info", {
      label: BUILD_AGAIN_LABEL,
      run: () => {
        if (app.mapHeld) return false;
        const panel = localPanel();
        if (panel?.app !== app || !panel.isOpen()) toggleLocalFlights(app);
        void localPanel()?.buildAgainNow();
        return true;
      },
    });
  }
  if (staleAtStart) {
    const message = staleAtStart;
    staleAtStart = null;
    // The site's flights write their state in the address, which a reload
    // as they show takes for the page's own (localStartConfig)
    window.addEventListener(
      "pagehide",
      () => {
        try {
          sessionStorage.setItem(REBUILT_ADDRESS_KEY, location.search);
        } catch {
          // A reload then opens on the site's flights, as a link's would
        }
      },
      { signal: app.signal },
    );
    takeReopen();
    toggleLocalFlights(app);
    void localPanel()?.rebuild(message);
  } else if (takeReopen()) toggleLocalFlights(app);
  else if (app.config.localFlights) {
    // The button says the page shows the visitor's flights
    document.getElementById(LOCAL_BUTTON_ID)?.classList.add("active");
    if (storedFlag(BUILT_KEY)) {
      storeFlag(BUILT_KEY, false);
      showToast(shownMessage(app.config.localFlights));
    }
  }
}
