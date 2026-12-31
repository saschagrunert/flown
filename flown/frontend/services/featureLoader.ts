/**
 * Fetch the lazily loaded bundles and the stylesheets that go with them.
 *
 * Replay and Wrapped are a quarter of the frontend and most visits open
 * neither, so each is an entry point of its own that is imported the first
 * time it is used: features.ts (features.bundle.js) for replay, the relief,
 * the heat cloud and the selection ribbons of the 3D view, the satellite
 * imagery, the profile of the selected flights, the cross-section and
 * the hotspot tour, wrapped.ts (wrapped.bundle.js) for Wrapped and the
 * statistics panel, search.ts (search.bundle.js) for the search of
 * airports and places, phone.ts (phone.bundle.js) for the phone's bar and
 * its sheet, which a desktop does not fetch, extras.ts
 * (extras.bundle.js) for what no first visit needs: the tokens of shared
 * links, the export of the map as an image and the flight list of an
 * airport's popup, local.ts (local.bundle.js) for Your flights, the
 * files a visitor drops on the page, and story.ts (story.bundle.js) for
 * the pictures of Wrapped, which its dialog fetches when Story is
 * pressed. They are apart because opening one says nothing about the
 * others. Each gets one shared promise, and a
 * failure that resolves rather than throws so the caller can say something
 * useful.
 *
 * Their styles ride along in features.css, wrapped.css, search.css,
 * phone.css, extras.css and local.css for the same reason (the story's
 * view is the Wrapped dialog's, and styled by wrapped.css) (see the header of
 * static/styles.css); the phone's bar is drawn by styles.css, as the
 * columns give way to it there, and its sheet by phone.css. A bundle
 * and its stylesheet have to arrive before a panel is shown, so they are
 * fetched together and a failure of either is a failure of the load: a
 * Wrapped panel without its stylesheet is worse than the toast.
 *
 * A page opened before a deploy and a bundle first wanted after it do not
 * go together: the host serves the new bundle, which imports the old
 * shared.bundle.js the page already holds (see versioned in
 * services/lazyImport.ts). Each bundle exports the build it belongs to
 * (BUILD), and one of another build is not used: the page says the site
 * was updated and offers to reload, and the callers see the bundle as
 * unavailable, without the toast that says its code could not be loaded.
 * When the two builds' exports no longer match, as after most changes of
 * the code, the import itself fails before it can say its build. So a
 * failed load asks the server which build it has (servesAnotherBuild) and
 * is an ordinary failure only if that is the page's, or cannot be told.
 */
import { importWithRetry, timedImports, versioned } from "./lazyImport";
import { loadStylesheet } from "./stylesheet";
import { logError } from "../utils/logger";
import { RELOAD_ACTION, showToast } from "../utils/toast";
import type { FeatureModule } from "../features";
import type { WrappedModule } from "../wrapped";
import type { SearchModule } from "../search";
import type { ExtrasModule } from "../extras";
import type { PhoneModule } from "../phone";
import type { LocalModule } from "../local";
import type { StoryModule } from "../story";

/** Next to the page, like every other file the site ships */
export const FEATURES_CSS_URL = "./features.css";
export const WRAPPED_CSS_URL = "./wrapped.css";
export const SEARCH_CSS_URL = "./search.css";
export const LOCAL_CSS_URL = "./local.css";
export const EXTRAS_CSS_URL = "./extras.css";
export const PHONE_CSS_URL = "./phone.css";

/** A lazy bundle is a fraction of a year file, so it gets less time */
const LAZY_LOAD_TIMEOUT_MS = 30_000;

/** How long the server may take to say which build it has */
const BUILD_CHECK_TIMEOUT_MS = 5_000;

/** Said when a lazy bundle belongs to a newer deploy than the page */
export const SITE_UPDATED_MESSAGE =
  "The site was updated. Reload the page to use this.";

/** Set once a bundle turned out to be of another build */
let siteUpdated = false;

/**
 * Whether a lazy bundle turned out to be of another build than the page's,
 * so a bundle that is unavailable was not a failure to load it (see
 * loadLazyBundle in ui/lazyBundles.ts)
 */
export function wasSiteUpdated(): boolean {
  return siteUpdated;
}

/**
 * Say the site was updated, with the reload that puts it right. Shown
 * again for every use that finds it, a failure of the other bundle after
 * it included (loadLazyBundle): the same message replaces the one on
 * screen, so there is only ever one.
 */
export function noticeSiteUpdate(): null {
  siteUpdated = true;
  showToast(SITE_UPDATED_MESSAGE, "info", RELOAD_ACTION);
  return null;
}

/**
 * Whether the host has another build than the page's by now: the first line
 * of the app's entry, a file of a hundred bytes, names it (build.js). False
 * when that cannot be told, offline above all.
 */
async function servesAnotherBuild(): Promise<boolean> {
  if (typeof __BUILD__ !== "string") return false;
  try {
    const response = await fetch("./mapApp.bundle.js", {
      cache: "no-store",
      signal: AbortSignal.timeout(BUILD_CHECK_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const banner = /^\/\* flown build ([0-9a-f]+) \*\//;
    const build = banner.exec(await response.text())?.[1];
    return build !== undefined && build !== __BUILD__;
  } catch {
    return false;
  }
}

/** How a bundle is imported; the argument counts the imports that failed */
type Importer<T> = (failedImports: number) => Promise<T>;

/**
 * The imports of the bundles (see services/lazyImport.ts), by the build
 * they belong to. shared.bundle.js is imported under its one URL, so a
 * retried bundle shares the app's modules like the first attempt would.
 */
const importFeatures: Importer<FeatureModule> = (failedImports) =>
  importWithRetry(
    () => import("../features"),
    versioned("./features.bundle.js"),
    failedImports,
  );

const importWrapped: Importer<WrappedModule> = (failedImports) =>
  importWithRetry(
    () => import("../wrapped"),
    versioned("./wrapped.bundle.js"),
    failedImports,
  );

const importSearch: Importer<SearchModule> = (failedImports) =>
  importWithRetry(
    () => import("../search"),
    versioned("./search.bundle.js"),
    failedImports,
  );

const importExtras: Importer<ExtrasModule> = (failedImports) =>
  importWithRetry(
    () => import("../extras"),
    versioned("./extras.bundle.js"),
    failedImports,
  );
const importPhone: Importer<PhoneModule> = (failedImports) =>
  importWithRetry(
    () => import("../phone"),
    versioned("./phone.bundle.js"),
    failedImports,
  );
const importLocal: Importer<LocalModule> = (failedImports) =>
  importWithRetry(
    () => import("../local"),
    versioned("./local.bundle.js"),
    failedImports,
  );
const importStory: Importer<StoryModule> = (failedImports) =>
  importWithRetry(
    () => import("../story"),
    versioned("./story.bundle.js"),
    failedImports,
  );

/** One lazy bundle: its loader and what tests use to start it over */
interface LazyBundle<T> {
  load(): Promise<T | null>;
  /** The bundle, if it has arrived, without asking for it */
  loaded(): T | null;
  reset(importer: Importer<T>): void;
}

/**
 * A loader for one bundle and its stylesheet. Concurrent callers share one
 * request. A failure is not cached, here or (see services/lazyImport.ts)
 * by the browser, so the next attempt asks the server again.
 */
function lazyBundle<T extends { BUILD?: string | undefined }>(
  name: string,
  cssUrl: string | null,
  importer: Importer<T>,
): LazyBundle<T> {
  // An import cannot be aborted, so a stalled one is only given up on:
  // the caller gets its answer, and the next attempt waits on the same
  // import (timedImports counts a failure, not a timeout)
  const timed = (load: Importer<T>) =>
    timedImports(
      load,
      LAZY_LOAD_TIMEOUT_MS,
      `Timed out loading the ${name} bundle`,
    );
  let importBundle = timed(importer);
  let pending: Promise<T | null> | null = null;
  /** Set once the bundle and its stylesheet have both arrived */
  let loaded: T | null = null;
  /** Set once the bundle turned out to be of another build, which stays so */
  let stale = false;

  return {
    load() {
      if (loaded) return Promise.resolve(loaded);
      if (stale) return Promise.resolve(noticeSiteUpdate());
      if (pending) return pending;

      pending = Promise.all([importBundle(), cssUrl && loadStylesheet(cssUrl)])
        .then(([module]) => {
          // No build in the tests and the sources, where nothing is mixed
          if (typeof __BUILD__ === "string" && module.BUILD !== __BUILD__) {
            stale = true;
            return noticeSiteUpdate();
          }
          loaded = module;
          return module;
        })
        .catch(async (error: unknown) => {
          logError(`Could not load the ${name} bundle:`, error);
          stale = await servesAnotherBuild();
          return stale ? noticeSiteUpdate() : null;
        })
        .finally(() => {
          pending = null;
        });
      return pending;
    },
    loaded: () => loaded,
    reset(next) {
      pending = null;
      loaded = null;
      stale = false;
      siteUpdated = false;
      importBundle = timed(next);
    },
  };
}

const features = lazyBundle("feature", FEATURES_CSS_URL, importFeatures);
const wrapped = lazyBundle("Wrapped", WRAPPED_CSS_URL, importWrapped);
const search = lazyBundle("search", SEARCH_CSS_URL, importSearch);
const extras = lazyBundle("extras", EXTRAS_CSS_URL, importExtras);
const phone = lazyBundle("phone", PHONE_CSS_URL, importPhone);
const local = lazyBundle("Your flights", LOCAL_CSS_URL, importLocal);
const story = lazyBundle("story", null, importStory);

/** The feature bundle's exports, or null when it could not be loaded */
export function loadFeatures(): Promise<FeatureModule | null> {
  return features.load();
}

/**
 * The feature bundle's exports if it has arrived, for whatever wanted it,
 * or null: what lets go of what the bundle holds need not fetch it
 */
export function loadedFeatures(): FeatureModule | null {
  return features.loaded();
}

/** The Wrapped bundle's exports, or null when it could not be loaded */
export function loadWrapped(): Promise<WrappedModule | null> {
  return wrapped.load();
}

/** The search bundle's exports, or null when it could not be loaded */
export function loadSearch(): Promise<SearchModule | null> {
  return search.load();
}

/** The extras bundle's exports, or null when it could not be loaded */
export function loadExtras(): Promise<ExtrasModule | null> {
  return extras.load();
}

/** The phone bundle's exports, or null when it could not be loaded */
export function loadPhone(): Promise<PhoneModule | null> {
  return phone.load();
}

/** The Your flights bundle's exports, or null when it could not be loaded */
export function loadLocal(): Promise<LocalModule | null> {
  return local.load();
}

/** The story bundle's exports, or null when it could not be loaded */
export function loadStory(): Promise<StoryModule | null> {
  return story.load();
}

/** The extras bundle's exports if they have arrived, or null */
export function loadedExtras(): ExtrasModule | null {
  return extras.loaded();
}

/** Forget the cached request and replace the import (used by tests) */
export function resetFeatureLoader(importer: Importer<FeatureModule>): void {
  features.reset(importer);
}

/** Forget the cached request and replace the import (used by tests) */
export function resetWrappedLoader(importer: Importer<WrappedModule>): void {
  wrapped.reset(importer);
}

/** Forget the cached request and replace the import (used by tests) */
export function resetSearchLoader(importer: Importer<SearchModule>): void {
  search.reset(importer);
}

/** Forget the cached request and replace the import (used by tests) */
export function resetExtrasLoader(importer: Importer<ExtrasModule>): void {
  extras.reset(importer);
}

/** Forget the cached request and replace the import (used by tests) */
export function resetPhoneLoader(importer: Importer<PhoneModule>): void {
  phone.reset(importer);
}

export function resetLocalLoader(importer: Importer<LocalModule>): void {
  local.reset(importer);
}

/** Forget the cached request and replace the import (used by tests) */
export function resetStoryLoader(importer: Importer<StoryModule>): void {
  story.reset(importer);
}
