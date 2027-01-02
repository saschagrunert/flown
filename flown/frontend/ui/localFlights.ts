/**
 * Your flights: the panel that takes the KML files a visitor drops on the
 * page, builds them in the browser and shows them in place of the site's.
 *
 * The files go into the browser's storage (services/localStore.ts), a
 * worker running the site's own Python builds the data files of a site
 * from them (services/localBuild.ts), and those go into the storage too.
 * The page then reloads with a flag set (LOCAL_FLIGHTS_KEY), and starts
 * from that dataset instead of the site's (localStartConfig in
 * ui/localStart.ts, which mapApp.ts asks for at start): everything the map
 * does, the filters, the statistics, the replays and Wrapped, works on
 * those flights as it does on the site's, and nothing leaves the browser.
 * The panel says which flights are shown, and switches back to the site's
 * without losing the files; Remove all lets them go.
 *
 * The panel stands beside its button where that is in the left column. In a
 * wide window the button is in the bottom toolbar, and the panel opens at
 * the top centre; on a phone it spans the top of the map, as the search does
 * (local.css). Files dropped anywhere on the page land here as well
 * (ui/fileDropWatch.ts, which is in the app and brings this bundle in).
 */

import type { MapApp } from "../mapApp";
import { LocalBuilder, type InputFile } from "../services/localBuild";
import {
  CACHE_BUSY_MESSAGE,
  CACHE_GONE_MESSAGE,
  FILES_CHANGED_MESSAGE,
  clearAll,
  clearDataset,
  deleteCache,
  fileStamp,
  listFiles,
  putDataset,
  putFiles,
  readFileBytes,
  readInfo,
  removeFile,
  requestPersistence,
  unreadFileMessage,
  type LocalInfo,
  type StoredFile,
  type StoredFileWithBytes,
} from "../services/localStore";
import { setUnavailable } from "../utils/buttonState";
import { isPhoneLayout } from "../utils/device";
import { isRendered } from "../utils/domCache";
import { escapeHtml } from "../utils/escape";
import { formatFileSize } from "../utils/formatters";
import { icon } from "../utils/icons";
import { FIELDS, isPageEscape } from "../utils/mapHelpers";
import { logError } from "../utils/logger";
import { storedFlag, storeFlag } from "../utils/storedFlag";
import { dismissToast, showToast } from "../utils/toast";
import { askReopen, LOCAL_FLIGHTS_KEY } from "../state/localFlags";
import { trustedHtml } from "../utils/trustedHtml";
import { droppedOf } from "./fileDropWatch";
import { DROP_IN_WRAPPED_MESSAGE } from "./fileDrop";
import {
  BUILT_KEY,
  EMPTIED_KEY,
  forgetLocalState,
  framed,
  keepNoTerrain,
  NO_TERRAIN_KEY,
  noTerrain,
  REMOVED_KEY,
  SAID_KEY,
  showable,
  siteBuild,
  siteFlags,
  STOPPED_KEY,
  upToDate,
} from "./localDataset";
import { filesOf, keptAs, type Dropped } from "./localDrop";
import {
  ACCEPTED,
  AIRCRAFT_FILE,
  APPLE_DOUBLE,
  aircraftName,
  aircraftNumber,
  BUILD_AGAIN_LABEL,
  BUILDING_MESSAGE,
  BUILT_MESSAGE,
  BUSY_LABEL,
  CANCELLED_MESSAGE,
  CONFIRM_CLEAR_LABEL,
  CONFIRM_CLEAR_MESSAGE,
  CONFIRM_LAPSED_MESSAGE,
  countSteps,
  degradedMessage,
  duplicateMessage,
  FLIGHTS_REMOVED_MESSAGE,
  FRAMED_MESSAGE,
  holdsFlights,
  MAX_FILE_BYTES,
  MAX_KEPT_BYTES,
  NO_FILES_MESSAGE,
  NO_FLIGHTS_MESSAGE,
  oversizedMessage,
  READING_MESSAGE,
  READY_MESSAGE,
  REBUILDING_MESSAGE,
  REMOVED_MESSAGE,
  replacedMessage,
  shownMessage,
  STORAGE_FAILED_MESSAGE,
  storageMessage,
  SWITCH_FAILED_MESSAGE,
  tooLargeMessage,
  unreadableMessage,
  unsupportedMessage,
} from "./localMessages";

/**
 * The button: in the left column, or in the bottom toolbar of a wide window
 * (static/styles.css); the phone's More sheet has a row for it
 */
export const LOCAL_BUTTON_ID = "local-flights-btn";
/** The tab of the phone's bar whose sheet has that row (ui/mobileBar.ts) */
const MORE_TAB_ID = "mobile-tab-more";
export const LOCAL_PANEL_ID = "local-flights";
/** Pixels between the button and the panel beside it */
const PANEL_GAP_PX = 8;
/** How a file is named for its aircraft, which the hint links to */
const NAMING_DOCS_URL =
  "https://github.com/saschagrunert/flown/blob/main/doc/usage.md#kml-file-naming-convention";
/**
 * How long Remove all waits for its second press (CONFIRM_CLEAR_LABEL), at
 * the least, and on while the button has the focus (askToClear): time
 * enough to hear the question out and find the button again (WCAG 2.2.1)
 */
export const CONFIRM_CLEAR_MS = 15_000;
/** A later click this soon after the first is of a triple-click, at the
 * 500 ms double-click time of most systems */
const DOUBLE_CLICK_MS = 500;

/**
 * The panel's actions, by their data-local, with their labels; which are
 * shown the panel decides as it draws (draw), from the start
 */
const ACTIONS = {
  show: "Show my flights",
  before: "Show the flights built before",
  again: BUILD_AGAIN_LABEL,
  cancel: "Stop the build",
  site: "Show the site's flights",
  clear: "Remove all",
};
type Action = keyof typeof ACTIONS;

const PANEL_HTML =
  '<div class="local-flights-head">' +
  `<h2 class="local-flights-title" id="${LOCAL_PANEL_ID}-title">` +
  icon("upload", 16) +
  "Your flights</h2>" +
  '<button type="button" class="local-flights-close" ' +
  'title="Close" aria-label="Close your flights">' +
  icon("close", 16) +
  "</button></div>" +
  // First of all, as it is what somebody asks before they hand files over
  '<p class="local-flights-private">Your files stay in this browser: nothing is ' +
  "uploaded.</p>" +
  '<p class="local-flights-shown"></p>' +
  '<label class="local-flights-drop">' +
  icon("upload", 20) +
  '<span class="local-flights-drop-text">Drop KML or KMZ files here, or ' +
  "<span class='local-flights-choose'>choose files</span></span>" +
  '<span class="local-flights-drop-touch">Choose KML or KMZ files</span>' +
  // The types too: the iOS picker greys out a file by its type, which an
  // extension alone may not give it. Named by the label's text that is
  // shown, which a voice command says (WCAG 2.5.3)
  '<input type="file" multiple accept=".kml,.kmz,.json,' +
  "application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz," +
  'application/json"></label>' +
  '<p class="local-flights-hint">' +
  "Any KML or KMZ track works, and the year comes from the times in it. To " +
  "get the aircraft, name the file like 1_DEAGJ_DA20.kml " +
  `(<a href="${NAMING_DOCS_URL}" target="_blank" rel="noopener">how to ` +
  "name them</a>); an aircraft.json adds the model names. Folders work too, " +
  `up to ${MAX_KEPT_BYTES / 1024 / 1024} MB in all, ` +
  `${MAX_FILE_BYTES / 1024 / 1024} MB a file.</p>` +
  '<ul class="local-flights-files" aria-label="Your files"></ul>' +
  '<ul class="local-flights-warnings" aria-label="What the build said" hidden></ul>' +
  '<p class="local-flights-status" role="status"></p>' +
  '<p class="local-flights-status is-error" role="alert"></p>' +
  '<label class="local-flights-terrain"><input type="checkbox"> ' +
  "Leave out the ground heights (no elevation tiles from AWS)</label>" +
  '<div class="local-flights-actions">' +
  Object.entries(ACTIONS)
    .map(
      ([action, label]) =>
        `<button type="button" class="btn-surface" data-local="${action}">${label}</button>`,
    )
    .join("") +
  "</div>" +
  '<p class="local-flights-note" data-first>The first build is a large ' +
  "download and can take a minute or two.</p>" +
  '<p class="local-flights-note">The files and the map built from them are ' +
  "kept in this browser's storage, and the files never leave it. The build " +
  "fetches its Python runtime from a CDN and the airport names from " +
  "OurAirports. For the heights above the ground it fetches the elevation " +
  "tiles the flights cross from AWS, which tells AWS roughly where you " +
  "flew; with the ground left out, it fetches none.</p>";

export class LocalFlights {
  readonly panel: HTMLElement;
  private readonly shown: HTMLElement;
  private readonly list: HTMLElement;
  private readonly warnings: HTMLElement;
  private readonly status: HTMLElement;
  private readonly alert: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly terrainOff: HTMLInputElement;
  private readonly actions: Record<Action, HTMLButtonElement>;
  /** What the first build takes, said until there is a dataset */
  private readonly firstNote: HTMLElement;
  /** The name of the button while nothing builds (setBuilding) */
  private idleLabel = "";
  /** Which files of the last drop were left out, and why (keep) */
  private leftOut = "";
  /** A file went since the last dataset was kept (forgetRemoved) */
  private removed = false;
  /** What a build or a switch failed with last (sayFailed) */
  private failure = "";
  private files: StoredFile[] = [];
  private info: LocalInfo | null;
  private building = false;
  /** Set while the dataset a build made is being kept: too late to stop */
  private keeping = false;
  /** Whether the build on its way samples the ground, fetching its tiles */
  private buildsGround = false;
  private buildAgain = false;
  /** Whether the next build downloads again what the last could not */
  private retry = false;
  /**
   * Whether a build asked for since the last one ended goes on to show the
   * flights: a drop and Show my flights do, a removal or the ground asked
   * for otherwise only where the visitor's flights are shown already
   */
  private reveal = false;
  /** The wait for the second press of Remove all, while there is one */
  private confirming: ReturnType<typeof setTimeout> | undefined;
  /** When Remove all began to ask (Date.now()) */
  private askedAt = 0;
  /** Counts up as files go, so a build of files since removed is dropped */
  private generation = 0;
  /**
   * Counts the builds started, and each Remove all, which lets go of the
   * one running: a build let go of leaves the panel, and `building`, to
   * what came since
   */
  private run = 0;
  /**
   * The Remove all on its way (or forgetRemoved), settled either way: what
   * it clears takes a while (the cache waits on another tab), and files
   * kept or built meanwhile would go with it, or come back as the flights
   * it removed
   */
  private clearing: Promise<unknown> = Promise.resolve();
  private dropEpoch = 0;
  private pendingDrops = 0;
  /** How often a build was stopped (cancel) */
  private stops = 0;

  /** Whether files dropped here are being kept or built */
  get busy(): boolean {
    return this.pendingDrops > 0 || this.building;
  }
  /**
   * The drops being kept, one after the other: each checks what is kept
   * already against the cap (MAX_KEPT_BYTES), which two at once would
   * each pass alone
   */
  private adding: Promise<unknown> = Promise.resolve();
  /** A write already started, including any retry as ArrayBuffers. */
  private writing: Promise<void> | undefined;
  /** The last removal of a file, with the build of the rest it asks for */
  private removing: Promise<void> | undefined;
  private opener: HTMLElement | null = null;
  private readonly lifetime = new AbortController();

  constructor(
    readonly app: MapApp,
    private readonly builder = new LocalBuilder(),
    // The page's address without a query: the state in it (the year, the
    // selection) is of the flights it showed, which the next are not
    private readonly reload: () => void = () =>
      location.replace(location.pathname),
  ) {
    this.info = app.config.localFlights ?? null;
    const panel = document.createElement("div");
    panel.id = LOCAL_PANEL_ID;
    panel.className = "local-flights";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-labelledby", `${LOCAL_PANEL_ID}-title`);
    panel.hidden = true;
    panel.innerHTML = trustedHtml(PANEL_HTML);
    this.panel = panel;
    const part = <T extends HTMLElement>(name: string): T =>
      panel.querySelector<T>(`.${LOCAL_PANEL_ID}-${name}`)!;
    this.shown = part("shown");
    this.list = part("files");
    this.warnings = part("warnings");
    this.status = part('status[role="status"]');
    this.alert = part('status[role="alert"]');
    this.input = part("drop input");
    this.terrainOff = part("terrain input");
    this.terrainOff.checked = noTerrain();
    this.firstNote = part("note[data-first]");
    this.actions = Object.fromEntries(
      Object.keys(ACTIONS).map((action) => [
        action,
        panel.querySelector(`[data-local="${action}"]`),
      ]),
    ) as Record<Action, HTMLButtonElement>;
    // Ahead of the map, as the controls are (see locationSearch.ts)
    const home = document.getElementById("map")?.closest("main");
    if (home) home.before(panel);
    else document.body.append(panel);
    document
      .getElementById(LOCAL_BUTTON_ID)
      ?.setAttribute("aria-controls", LOCAL_PANEL_ID);

    const signal = this.lifetime.signal;
    const listen = { signal };
    part("close").addEventListener("click", () => this.close(), listen);
    this.input.addEventListener(
      "change",
      () => {
        // A copy: the list is live, and clearing the field empties it
        const picked = Array.from(this.input.files ?? []);
        this.input.value = "";
        if (picked.length) void this.add(picked);
      },
      listen,
    );
    this.terrainOff.addEventListener(
      "change",
      () => {
        keepNoTerrain(this.terrainOff.checked);
        this.clearAlert();
        this.groundAsked(true);
      },
      listen,
    );
    window.addEventListener(
      "storage",
      (event) => {
        if (event.key === NO_TERRAIN_KEY) this.groundAsked(false);
        if (event.key === REMOVED_KEY && event.newValue) {
          void this.clear("remote");
        }
      },
      listen,
    );
    const drop = part("drop");
    drop.addEventListener(
      "dragover",
      (event) => {
        event.preventDefault();
        drop.classList.add("is-over");
      },
      listen,
    );
    drop.addEventListener(
      "dragleave",
      () => drop.classList.remove("is-over"),
      listen,
    );
    drop.addEventListener(
      "drop",
      (event) => {
        // Taken here, which the window's drop sees and leaves alone
        // (ui/fileDropWatch.ts); it still goes up, so the sheet over the
        // map hides on it (ui/fileDrop.ts)
        event.preventDefault();
        drop.classList.remove("is-over");
        const files = event.dataTransfer && droppedOf(event.dataTransfer);
        if (files?.length) void this.add(files);
      },
      listen,
    );
    this.list.addEventListener(
      "click",
      (event) => {
        const button =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>("[data-remove]")
            : null;
        if (button) this.removing = this.remove(button.dataset["remove"]!);
      },
      listen,
    );
    const click = (action: Action, run: (event: MouseEvent) => void): void =>
      this.actions[action].addEventListener("click", run, listen);
    click("show", () => void this.show());
    click("before", () => {
      // Another tab's build may have cleared it: the start would build
      storeFlag(STOPPED_KEY, true);
      this.clearAlert();
      this.switchTo(true);
    });
    click("again", () => void this.buildAgainNow());
    click("cancel", () => this.cancel());
    click("site", () => {
      this.clearAlert();
      this.switchTo(false);
    });
    // Twice: once, and again while it asks (CONFIRM_CLEAR_LABEL), since
    // it lets go of everything, a long build among it, with no way back
    click("clear", (event) => {
      // Not the second click of a double-click, however slow, which is
      // one press, nor the clicks of a triple-click right after; a press
      // of its own after a pause, however quick the clicks, confirms
      if (
        this.confirming !== undefined &&
        (event.detail === 2 ||
          (event.detail > 2 && Date.now() - this.askedAt < DOUBLE_CLICK_MS))
      ) {
        return;
      }
      if (this.confirming === undefined) this.askToClear();
      else void this.clear();
    });
    // The page's Escape, after whatever is open inside it took its own
    // (doc/features.md, "Keyboard"): wherever the focus is, but not in a
    // text field of the page, whose Escape is its own. One from inside is
    // taken on the panel, ahead of a replay's listener on the document,
    // which was there first where files were dropped during the replay
    const escape = (besides: string) => (event: KeyboardEvent) => {
      if (this.isOpen() && isPageEscape(event, besides)) {
        event.preventDefault();
        this.close();
      }
    };
    panel.addEventListener("keydown", escape(""), listen);
    document.addEventListener("keydown", escape(FIELDS), listen);
    document.addEventListener(
      "pointerdown",
      (event) => {
        const target = event.target;
        if (
          !panel.hidden &&
          target instanceof Node &&
          !panel.contains(target) &&
          !(target instanceof Element && target.closest(`#${LOCAL_BUTTON_ID}`))
        ) {
          this.close(false);
        }
      },
      { capture: true, signal },
    );
    window.addEventListener("resize", () => this.place(), listen);
    const column = document.getElementById("left-buttons");
    // The column scrolls under a button it may have taken out of view
    column?.addEventListener("scroll", () => this.place(), {
      passive: true,
      signal,
    });
    // It slides beside the statistics rail as that opens: placed again at
    // the end of that, as the search is (see locationSearch.ts)
    column?.addEventListener(
      "transitionend",
      (event) => {
        if (event.target === column) this.place();
      },
      listen,
    );
    app.store.subscribe(
      "statsPanelVisible",
      () => requestAnimationFrame(() => this.place()),
      listen,
    );
    app.signal.addEventListener("abort", () => this.destroy(), listen);
    this.render();
    try {
      // What the page before said of the drop (switchTo)
      this.say(sessionStorage.getItem(SAID_KEY) ?? "", true);
      sessionStorage.removeItem(SAID_KEY);
    } catch {
      // Nothing was kept
    }
  }

  isOpen(): boolean {
    return !this.panel.hidden;
  }

  toggle(): void {
    if (this.isOpen()) this.close();
    else this.open();
  }

  open(): void {
    const focused = document.activeElement;
    this.opener =
      focused instanceof HTMLElement && focused !== document.body
        ? focused
        : null;
    this.panel.hidden = false;
    this.setButtonExpanded(true);
    this.place();
    this.panel.querySelector<HTMLElement>(".local-flights-close")?.focus();
    void this.refresh();
  }

  close(restoreFocus = true): void {
    if (this.panel.hidden) return;
    // Opened again, one press would remove everything
    this.stopAsking();
    const focused = this.panel.contains(document.activeElement);
    this.panel.hidden = true;
    this.setButtonExpanded(false);
    if (restoreFocus && focused) {
      // The first of them that is shown: on a phone the column with the
      // button is hidden, and so is an opener in it (a reopen, a drop)
      [
        this.opener,
        document.getElementById(LOCAL_BUTTON_ID),
        document.getElementById(MORE_TAB_ID),
        this.app.map?.getCanvas(),
      ]
        .find((element) => element?.isConnected && isRendered(element))
        ?.focus();
    }
  }

  destroy(): void {
    this.lifetime.abort();
    this.stopAsking();
    // A build on its way is let go of, as a stop lets go of one: nothing it
    // ends with is said, kept or shown, and none queued after it starts
    this.letGo();
    this.buildAgain = false;
    this.reveal = false;
    this.panel.hidden = true;
    this.panel.remove();
    this.setButtonExpanded(false);
    if (current === this) current = null;
  }

  /** Beside the button where it is shown, at the top otherwise */
  private place(): void {
    if (!this.isOpen()) return;
    const button = document.getElementById(LOCAL_BUTTON_ID);
    const box = button?.getBoundingClientRect();
    // Beside the left column there is room for the whole panel. The
    // bottom toolbar has no space below it, so open at the top instead.
    const anchored =
      !!box &&
      box.width > 0 &&
      box.top < window.innerHeight / 2 &&
      !button!.closest("[hidden]");
    this.panel.classList.toggle("is-anchored", anchored);
    if (anchored) {
      this.panel.style.setProperty(
        "--local-left",
        `${Math.round(box.right + PANEL_GAP_PX)}px`,
      );
      this.panel.style.setProperty("--local-top", `${Math.round(box.top)}px`);
    }
  }

  /**
   * A build starts or ends: said on the button too, and on the phone's More
   * tab, which are all there is to see of one once the panel closes
   */
  private setBuilding(building: boolean): void {
    if (building === this.building) return;
    this.building = building;
    const button = document.getElementById(LOCAL_BUTTON_ID);
    for (const host of [button, document.getElementById(MORE_TAB_ID)]) {
      host?.querySelector(".local-flights-busy")?.remove();
      if (!building || !host) continue;
      const busy = document.createElement("span");
      busy.className = "local-flights-busy";
      // The tab's name goes on with it; the button has a label of its own
      const text = document.createElement("span");
      text.className = "visually-hidden";
      text.textContent = BUSY_LABEL;
      busy.append(text);
      host.append(busy);
    }
    if (!button) return;
    if (building) this.idleLabel = button.getAttribute("aria-label") ?? "";
    const label = building ? BUSY_LABEL : this.idleLabel;
    button.setAttribute("aria-label", label);
    // Past the title a replay holds it with
    setUnavailable(button, false, label);
  }

  private setButtonExpanded(expanded: boolean): void {
    const button = document.getElementById(LOCAL_BUTTON_ID);
    button?.setAttribute("aria-expanded", String(expanded));
    button?.classList.toggle(
      "active",
      expanded || !!this.app.config.localFlights,
    );
  }

  /**
   * The files kept, read again, and whether the ground is asked for: another
   * tab may have changed them. A build passes its `run`: one stopped while
   * the files are read draws and says nothing, which would take away what
   * the stop said
   */
  private async refresh(run?: number): Promise<boolean> {
    this.terrainOff.checked = noTerrain();
    const clearing = this.clearing;
    const overtaken = (): boolean =>
      clearing !== this.clearing || (run !== undefined && run !== this.run);
    try {
      const kept = await Promise.all([listFiles(), readInfo()]);
      if (overtaken()) return false;
      [this.files, this.info] = kept;
    } catch (error) {
      logError("Could not read the files kept in this browser:", error);
      if (!overtaken()) this.say(STORAGE_FAILED_MESSAGE, true);
      return false;
    }
    this.render();
    return true;
  }

  private render(): void {
    // A control with the focus that the redraw removes or hides would drop
    // it to the page, and the next Tab would start there again
    const focused = document.activeElement;
    const had =
      focused instanceof HTMLElement && this.panel.contains(focused)
        ? focused
        : null;
    const removes = (): HTMLElement[] =>
      Array.from(this.list.querySelectorAll<HTMLElement>("[data-remove]"));
    const removeIndex = had ? removes().indexOf(had) : -1;
    this.draw();
    if (!had || (had.isConnected && !had.closest("[hidden]"))) return;
    const left = removes();
    // The Remove that took its place, an action still there (Stop the
    // build, for Show my flights), the files' field, Close
    [
      left[Math.min(removeIndex, left.length - 1)],
      ...Object.values(this.actions),
      this.input,
      this.panel.querySelector<HTMLElement>(".local-flights-close"),
    ]
      .find((control) => control && !control.closest("[hidden]"))
      ?.focus();
  }

  private draw(): void {
    const local = this.app.config.localFlights;
    this.shown.textContent = shownMessage(local);
    // The files the last build left out, marked with the reason
    const skipped = new Map(
      (this.info?.skipped ?? []).map((entry) => [entry.file, entry.reason]),
    );
    this.list.innerHTML = trustedHtml(
      this.files
        .map((file) => {
          const reason = skipped.get(file.name);
          const name = escapeHtml(file.name);
          return (
            `<li${reason ? ' class="is-skipped"' : ""}>` +
            `<span class="local-flights-name">${name}</span>` +
            `<span class="local-flights-size">${formatFileSize(file.size)}</span>` +
            `<button type="button" class="local-flights-remove" data-remove="${name}" ` +
            `title="Remove ${name}" aria-label="Remove ${name}">` +
            icon("close", 16) +
            "</button>" +
            (reason
              ? `<span class="local-flights-reason">Left out: ${escapeHtml(reason)}</span>`
              : "") +
            "</li>"
          );
        })
        .join(""),
    );
    const warnings = this.files.length ? (this.info?.warnings ?? []) : [];
    this.warnings.innerHTML = trustedHtml(
      warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join(""),
    );
    this.warnings.hidden = !warnings.length;
    this.firstNote.hidden = !!this.info;
    const any = this.files.length > 0;
    const flights = holdsFlights(this.files);
    const { show, before, again, cancel, site, clear } = this.actions;
    // Show my flights: the dataset is there and the page shows the site's,
    // or the visitor's are shown but not of the files kept (a build of a
    // drop was stopped) or not the latest (one built while the panel was
    // closed, said only by a toast); a changed set of files is built again
    // as it is shown
    show.hidden = !flights || this.showsKept() || this.building;
    // Files added to those flights did not get built (offline, or stopped):
    // the flights without them are still there, and Show my flights would
    // only try the build again
    before.hidden =
      this.building ||
      !storedFlag(STOPPED_KEY) ||
      upToDate(this.info, this.files) ||
      !showable(this.info, this.files) ||
      local?.builtAt === this.info.builtAt;
    // A dataset built without what could not be fetched (offline), which
    // a build tries again: offered, rather than built again at every
    // start, which offline would do over and over
    const degraded =
      upToDate(this.info, this.files) && !!this.info?.degraded?.length;
    again.hidden = !flights || !degraded || this.building;
    again.title = degraded ? degradedMessage(this.info?.degraded ?? []) : "";
    // Not once the build is done and its dataset is being kept, which a
    // stop would no longer keep from showing
    cancel.hidden = !this.building || this.keeping;
    site.hidden = !local;
    clear.hidden = !any && !local;
    if (clear.hidden) this.stopAsking();
    if (!this.building) this.say("");
  }

  /**
   * Whether the page shows the flights of the files kept: not the site's,
   * nor theirs of other files (a build of a drop was stopped) or not the
   * latest (one built while the panel was closed, said only by a toast)
   */
  private showsKept(): boolean {
    return (
      !!this.app.config.localFlights &&
      upToDate(this.info, this.files) &&
      this.app.config.localFlights.builtAt === this.info?.builtAt
    );
  }

  /**
   * Remove all asks to be pressed again: for CONFIRM_CLEAR_MS, and on for
   * as long as it has the focus then. Ended without the press, that is
   * said, as the question was.
   */
  private askToClear(): void {
    this.actions.clear.textContent = CONFIRM_CLEAR_LABEL;
    this.askedAt = Date.now();
    const wait = (): void => {
      this.confirming = setTimeout(() => {
        if (document.activeElement === this.actions.clear) wait();
        else this.stopAsking(true);
      }, CONFIRM_CLEAR_MS);
    };
    wait();
    this.say(CONFIRM_CLEAR_MESSAGE);
  }

  /** `lapsed`: it asked, and was not pressed again */
  private stopAsking(lapsed = false): void {
    if (this.confirming === undefined) return;
    clearTimeout(this.confirming);
    this.confirming = undefined;
    this.actions.clear.textContent = ACTIONS.clear;
    if (this.status.textContent === CONFIRM_CLEAR_MESSAGE) {
      this.say(lapsed ? CONFIRM_LAPSED_MESSAGE : "");
    }
  }

  /**
   * Stop the build on its way: the worker goes with it, and the next build
   * starts another. The files stay, and Show my flights builds them again.
   */
  private cancel(): void {
    if (!this.building || this.keeping) return;
    this.letGo();
    this.stops++;
    this.buildAgain = false;
    this.reveal = false;
    storeFlag(STOPPED_KEY, true);
    this.forgetRemoved();
    this.render();
    this.say(CANCELLED_MESSAGE);
  }

  /**
   * Let go of the build on its way: the worker goes with it, and nothing it
   * ends with is said, kept or shown (run)
   */
  private letGo(): void {
    this.builder.destroy();
    this.run++;
    this.setBuilding(false);
  }

  /**
   * A build that failed or was stopped leaves what the ones before it made:
   * where a file went since, its flights in the dataset, which no start
   * shows any more (showable), and its track with its real times in the
   * worker's cache. Both go, ahead of the next build (clearing), but for
   * the dataset under a page that shows it and has years yet to read: that
   * one goes with the next build or start.
   */
  private forgetRemoved(): void {
    const { info } = this;
    const lacksNone = (files: StoredFile[], built = info): boolean =>
      !built ||
      built.files.every((name) => files.some((file) => file.name === name));
    const stale = !lacksNone(this.files);
    if (!stale && !this.removed) return;
    this.removed = false;
    if (stale) this.info = null;
    this.builder.destroy();
    const dataset = stale && !this.app.config.localFlights;
    const previous = this.clearing;
    this.clearing = (async () => {
      await previous;
      for (const clear of [
        () => dataset && clearDataset(lacksNone),
        // Another tab may hold the cache: it goes once that tab closes
        deleteCache,
      ]) {
        try {
          await clear();
        } catch (error) {
          logError("Could not remove what was built of the files gone:", error);
        }
      }
    })();
  }

  /**
   * The ground asked for or not, in this tab (`here`) or another: built
   * again the way asked for, as a changed set of files is, and shown only
   * where the visitor's flights are shown already. A build on its way that
   * fetches the ground, and is asked not to, is let go of first, as a stop
   * lets go of one, before it asks AWS for more of its tiles; another
   * tab's choice builds again only for such a build.
   */
  private groundAsked(here: boolean): void {
    this.terrainOff.checked = noTerrain();
    if (
      this.terrainOff.checked &&
      this.building &&
      !this.keeping &&
      this.buildsGround
    ) {
      this.letGo();
      here = true;
    }
    if (here && holdsFlights(this.files))
      void this.build(BUILDING_MESSAGE, false);
  }

  /**
   * Say `message`: in the status, or as an error in the alert beside it,
   * two regions that stay in the panel and in the accessibility tree, so a
   * screen reader hears each as its text changes; an empty one takes no
   * room (local.css), and is never hidden, which took it out of the tree
   * and its next text often went unsaid. An error takes the place of the
   * status; the alert stays until the next thing the visitor does
   * (clearAlert), so a file refused is still said while the rest build.
   */
  private say(message: string, error = false): void {
    (error ? this.alert : this.status).textContent = message;
    if (error) this.status.textContent = "";
  }

  /**
   * Say an error of a build or of its flights, with a toast as well where it
   * is unseen, in a panel that is closed or held under Wrapped: one that
   * stays while the map is held, which holds the panel inert
   */
  private sayFailed(message: string): void {
    // And after it which files of the drop that started the build were left
    // out, which its own words would take away
    this.failure = this.leftOut
      ? message.replace(/[.!]?$/, ". ") + this.leftOut
      : message;
    this.say(this.failure, true);
    if (!this.isOpen() || this.app.mapHeld) {
      showToast(message, "error", {
        label: "Show",
        run: () => (this.app.mapHeld ? false : this.open()),
      });
    }
  }

  private clearAlert(): void {
    this.alert.textContent = "";
    this.leftOut = "";
  }

  /**
   * The alert, for the page after a reload to say again: of the drop, and
   * not what a build failed with, once one after it made the flights
   */
  private get saidOfDrop(): string {
    const said = this.alert.textContent;
    return said === this.failure ? this.leftOut : said;
  }

  /**
   * Keep the dropped files and build them; files kept already as they are
   * are only shown
   */
  async add(dropped: Dropped): Promise<void> {
    // Capture this before joining the queue. Remove all cancels older
    // drops, even one still reading a folder or waiting behind another.
    const { dropEpoch: epoch, stops } = this;
    const cancelled = (): boolean =>
      epoch !== this.dropEpoch || this.lifetime.signal.aborted;
    this.pendingDrops++;
    const kept = this.adding
      .then(() => this.keep(dropped, cancelled))
      .then((outcome) => {
        if (outcome !== "changed" || !this.building || cancelled())
          return outcome;
        // A drop while a build runs is kept, and built next: taken up here,
        // before that build can end (build)
        this.buildAgain = true;
        this.reveal = true;
        return false;
      })
      .finally(() => {
        if (epoch === this.dropEpoch) this.pendingDrops--;
      });
    this.adding = kept.catch(() => undefined);
    // Outside the queue, which the build waits on before it ends
    const outcome = await kept;
    if (cancelled()) return;
    if (outcome === "changed") {
      // Stopped as it was read, a drop is kept like the files before it
      if (stops === this.stops) await this.build();
      else this.say(CANCELLED_MESSAGE);
    } else if (outcome === "unchanged" && !this.showsKept()) {
      // A build on its way has them already, and shows them once done
      if (this.building) this.reveal = true;
      else await this.show(false);
    }
  }

  /**
   * Keep the dropped files: "changed" when there are any to build,
   * "unchanged" when every one is kept already as it is (dropped again with
   * its name, size and time: a folder dropped again after one flight was
   * added to it), false when nothing came of the drop
   */
  private async keep(
    dropped: Dropped,
    cancelled: () => boolean,
  ): Promise<"changed" | "unchanged" | false> {
    if (cancelled()) return false;
    this.clearAlert();
    const files: StoredFileWithBytes[] = [];
    const refused: string[] = [];
    const unreadable: string[] = [];
    const oversized: string[] = [];
    const duplicates = new Set<string>();
    const taken = new Map<string, File>();
    // The names of the drop seen, and of the files kept already as they are
    const seen = new Set<string>();
    let unchanged = 0;
    // A large tree takes a while; a build on its way says its own
    const folders = Array.from(dropped).some(
      (item) => "isDirectory" in item && item.isDirectory,
    );
    if (folders && !this.building) this.say(READING_MESSAGE);
    const found = await filesOf(dropped, unreadable);
    if (cancelled()) return false;
    if (folders && !this.building) this.say("");
    // Every build takes all the files kept, these among them
    let known: Map<string, StoredFile>;
    try {
      await this.clearing;
      const listed = await listFiles();
      if (cancelled()) return false;
      known = new Map(listed.map((kept) => [kept.name, kept]));
    } catch (error) {
      if (cancelled()) return false;
      logError("Could not read the files kept:", error);
      this.say(STORAGE_FAILED_MESSAGE, true);
      return false;
    }
    // By the name each is kept under: an aircraft.json numbered on from
    // those kept, unless it is one of them dropped again (keptAs)
    let aircraft = Math.max(0, ...[...known.keys()].map(aircraftNumber));
    for (const file of found) {
      // The AppleDouble files of macOS, which the site build leaves out too
      if (APPLE_DOUBLE.test(file.name)) continue;
      if (!ACCEPTED.test(file.name) && file.name !== AIRCRAFT_FILE)
        refused.push(file.name);
      else if (file.size > MAX_FILE_BYTES) oversized.push(file.name);
      else if (file.name === AIRCRAFT_FILE) {
        // One of those kept, of the same bytes, stays as it is
        if (await keptAs(file, known.keys())) unchanged++;
        else taken.set(aircraftName(++aircraft), file);
      } else if (seen.has(file.name)) duplicates.add(file.name);
      else {
        seen.add(file.name);
        const old = known.get(file.name);
        if (old?.size === file.size && old.modified === file.lastModified) {
          unchanged++;
        } else taken.set(file.name, file);
      }
    }
    if (cancelled()) return false;
    const problems = [
      ...(refused.length ? [unsupportedMessage(refused)] : []),
      ...(oversized.length ? [oversizedMessage(oversized)] : []),
      ...(duplicates.size ? [duplicateMessage([...duplicates])] : []),
    ];
    // Count each name once, at the new size for a replacement.
    let keptBytes = 0;
    for (const { name, size } of known.values()) {
      if (!taken.has(name)) keptBytes += size;
    }
    let droppedBytes = 0;
    for (const file of taken.values()) droppedBytes += file.size;
    if (taken.size && keptBytes + droppedBytes > MAX_KEPT_BYTES) {
      // With what else is wrong with the drop, which is made again
      problems.unshift(tooLargeMessage(keptBytes, droppedBytes));
      if (unreadable.length) problems.push(unreadableMessage(unreadable));
      this.say(problems.join(". "), true);
      return false;
    }
    const replaced: string[] = [];
    for (const [name, file] of taken) {
      if (cancelled()) return false;
      let bytes: Blob;
      try {
        // A copy is kept, not the File (StoredFileWithBytes), read one
        // file at a time
        bytes = new Blob([await file.arrayBuffer()]);
      } catch (error) {
        // A file in the cloud that is not on the device, or one changed
        // since it was picked
        logError(`Could not read ${file.name}:`, error);
        unreadable.push(file.name);
        continue;
      }
      const old = known.get(name);
      if (old && old.size !== file.size) replaced.push(name);
      files.push({
        name,
        size: file.size,
        bytes,
        added: Date.now(),
        modified: file.lastModified,
      });
    }
    if (cancelled()) return false;
    if (unreadable.length) problems.push(unreadableMessage(unreadable));
    this.leftOut = problems.join(". ");
    if (replaced.length) problems.push(replacedMessage(replaced));
    if (!files.length && !unchanged && !problems.length)
      problems.push(NO_FILES_MESSAGE);
    if (problems.length) this.say(problems.join(". "), true);
    if (!files.length) return unchanged ? "unchanged" : false;
    await this.clearing;
    if (cancelled()) return false;
    try {
      this.writing = putFiles(files);
      await this.writing;
      if (cancelled()) return false;
      void requestPersistence();
    } catch (error) {
      if (cancelled()) return false;
      logError("Could not keep the files:", error);
      this.say(storageMessage(error), true);
      return false;
    } finally {
      this.writing = undefined;
    }
    await this.refresh();
    return "changed";
  }

  private async remove(name: string): Promise<void> {
    this.clearAlert();
    // A build on its way of the file is dropped at once, and let go of,
    // unless it is being kept: it would go on to the end, asking AWS for
    // the tiles under the file's flights, before the rest built again
    const generation = ++this.generation;
    const stopped = this.building && !this.keeping;
    if (stopped) this.letGo();
    try {
      await removeFile(name);
    } catch (error) {
      logError("Could not remove the file:", error);
      this.say(STORAGE_FAILED_MESSAGE, true);
      // The file is still kept: the files a build dropped for it, or is
      // dropping, are built again, which takes up what it was asked for
      if (stopped || this.building || this.reveal) {
        await this.build(BUILDING_MESSAGE, false);
      }
      return;
    }
    this.removed = true;
    await this.refresh();
    if (!holdsFlights(this.files)) await this.clear("last");
    else if (!this.building && upToDate(this.info, this.files)) {
      await this.showKept(generation);
    } else await this.build(BUILDING_MESSAGE, false);
  }

  /**
   * The files kept are those of the dataset again, as the one added since
   * went: nothing to build. A drop that asked for the flights still gets
   * them, but not under a replay or with the panel closed (build).
   * `generation`: of the removal, which a later one, or a Remove all, takes
   * over from.
   */
  private async showKept(generation: number): Promise<void> {
    const overtaken = (): boolean =>
      generation !== this.generation ||
      this.building ||
      this.lifetime.signal.aborted;
    // A build that failed or was stopped may have cached the track of the
    // file gone, with its real times, which only the next build would take
    // out. All of the cache goes, as the page cannot tell its entries apart,
    // and ahead of the reload below, which ends what this page can do.
    this.builder.destroy();
    this.removed = false;
    try {
      await deleteCache();
    } catch (error) {
      // Another tab holds it: it goes once that tab closes
      logError("Could not remove the cache of the build:", error);
    }
    if (overtaken()) return;
    // The reload would lose a drop still being read. One that keeps files
    // builds them itself (add), and shows the flights then.
    while (this.reveal && this.pendingDrops) {
      await this.adding;
      if (overtaken()) return;
    }
    if (!(await this.refresh()) || overtaken()) return;
    if (!upToDate(this.info, this.files)) return;
    const reveal = this.reveal && this.isOpen() && !this.app.mapHeld;
    this.reveal = false;
    this.buildAgain = false;
    if (this.showsKept()) return;
    if (reveal) this.switchTo(true);
    else this.say(READY_MESSAGE);
  }

  /**
   * Show the flights of the files kept, built again when they changed.
   * `clear`: what the panel said goes (a drop of files kept already says
   * its own)
   */
  private async show(clear = true): Promise<void> {
    if (clear) this.clearAlert();
    await this.refresh();
    if (!holdsFlights(this.files)) {
      if (this.files.length) this.say(NO_FLIGHTS_MESSAGE);
      return;
    }
    if (upToDate(this.info, this.files)) this.switchTo(true);
    else await this.build();
  }

  /**
   * Build the files kept again, as asked (Build again): a dataset built
   * without what could not be fetched, which the build tries again
   */
  async buildAgainNow(): Promise<void> {
    this.clearAlert();
    await this.refresh();
    this.retry = true;
    await this.build();
  }

  /**
   * Build the files kept again: the dataset is of another deploy, or of
   * other files than those (a build of a drop that a reload ended). One that
   * fails (offline, or no file makes a flight any more) lets the flag go,
   * so the next visit opens on the site's flights rather than trying again
   * on every one; Show my flights tries again when asked to. Where the
   * dataset can be shown without the files added since, the flag stays and
   * the next visit opens on it (STOPPED_KEY). The build of a drop may be on
   * its way by then: it ends with a dataset of all the files, or as one
   * that failed or was stopped, and the flag stays for either.
   */
  async rebuild(message = REBUILDING_MESSAGE): Promise<void> {
    await this.refresh();
    let generation = this.generation;
    if (holdsFlights(this.files)) await this.build(message);
    // A file removed meanwhile let go of the build, and its removal builds
    // the rest (remove), or a Remove all let go of them all: what that
    // ends with decides, a stop or a failure of it as of this one
    while (generation !== this.generation) {
      generation = this.generation;
      await this.removing;
      await this.clearing;
    }
    // A page torn down meanwhile let go of the build, not of the flag
    if (this.lifetime.signal.aborted) return;
    if (
      !upToDate(this.info, this.files) &&
      !(
        (this.building || storedFlag(STOPPED_KEY)) &&
        showable(this.info, this.files)
      )
    ) {
      storeFlag(LOCAL_FLIGHTS_KEY, false);
    }
  }

  /**
   * `kind`: "all" for Remove all, "last" as the last KML or KMZ file went,
   * which leaves the aircraft files kept, and "remote" for another tab's
   * Remove all
   */
  private async clear(kind: "all" | "last" | "remote" = "all"): Promise<void> {
    this.stopAsking();
    this.clearAlert();
    dismissToast(READY_MESSAGE);
    this.generation++;
    this.buildAgain = false;
    this.reveal = false;
    this.letGo();
    // The end of what the removal says when it lets go of drops being
    // kept: their files do not show up, and another tab's Remove all gave
    // no reason why
    const cancelled =
      kind !== "last" && this.pendingDrops > 0
        ? ". Pending drops were cancelled."
        : "";
    if (kind !== "last") {
      this.dropEpoch++;
      this.pendingDrops = 0;
      this.adding = Promise.resolve();
    }
    const writing = this.writing;
    const previous = this.clearing;
    const clearing = (async () => {
      await previous;
      await writing?.catch(() => undefined);
      if (kind === "remote") return true;
      // Delete the parsed tracks before removing the source files.
      await deleteCache();
      if (kind === "last") return clearDataset(holdsFlights);
      await clearAll();
      return true;
    })();
    const settled = clearing.catch(() => undefined);
    this.clearing = settled;
    this.render();
    try {
      const cleared = await clearing;
      if (settled !== this.clearing) return;
      if (!cleared) {
        await this.build(BUILDING_MESSAGE, false);
        return;
      }
    } catch (error) {
      logError("Could not remove the files:", error);
      await this.refresh();
      if (settled !== this.clearing) return;
      const busy =
        error instanceof Error && error.message === CACHE_BUSY_MESSAGE;
      const message = busy ? CACHE_BUSY_MESSAGE : STORAGE_FAILED_MESSAGE;
      this.say(message + cancelled, true);
      return;
    }
    if (kind !== "all") {
      // Let pending drops keep their files after deleting the last one.
      do {
        if (kind === "last") await this.adding;
        if (!(await this.refresh()) || settled !== this.clearing) return;
      } while (kind === "last" && this.pendingDrops);
      if (kind === "remote" && this.files.length) {
        this.say(
          "Files remain in this browser. Use Remove all to delete them" +
            (cancelled || "."),
          true,
        );
        return;
      }
      if (holdsFlights(this.files)) return;
    } else {
      this.files = [];
      this.info = null;
    }
    if (kind !== "remote") {
      forgetLocalState(this.app);
      try {
        localStorage.setItem(
          kind === "all" ? REMOVED_KEY : EMPTIED_KEY,
          String(Date.now()),
        );
      } catch {
        // Other tabs let their saved view go as they start again.
      }
    }
    this.render();
    // As a drop that failed is: the files dropped are not kept
    if (kind === "remote" && cancelled) {
      this.say(REMOVED_MESSAGE + cancelled, true);
    } else {
      this.say(this.files.length ? FLIGHTS_REMOVED_MESSAGE : REMOVED_MESSAGE);
    }
    if (kind !== "remote" && this.app.config.localFlights) this.switchTo(false);
  }

  /**
   * Reload the page on the dataset, or back on the site's flights. Not
   * without the flag that says to show the dataset: the page would only
   * come back on the site's flights, without a word. `reopen`: with the
   * panel open again, and what it said of the drop, which goes with this
   * page; a toast says what is shown otherwise
   */
  private switchTo(local: boolean, reopen = true): void {
    storeFlag(LOCAL_FLIGHTS_KEY, local);
    if (local && !storedFlag(LOCAL_FLIGHTS_KEY)) {
      this.render();
      this.sayFailed(SWITCH_FAILED_MESSAGE);
      return;
    }
    if (reopen) {
      askReopen();
      try {
        sessionStorage.setItem(SAID_KEY, this.saidOfDrop);
      } catch {
        // The panel then opens without it
      }
    } else storeFlag(BUILT_KEY, true);
    this.reload();
  }

  /**
   * Show the dataset just built: the state of the last one goes. On a phone
   * the panel would come back over the flights it built, so it does only
   * where it has more to say: what the build left out or went without, or
   * an alert about the drop
   */
  private showBuilt(): void {
    forgetLocalState(this.app);
    const info = this.info;
    this.switchTo(
      true,
      !isPhoneLayout() ||
        !!this.saidOfDrop ||
        !!info?.skipped?.length ||
        !!info?.warnings?.length ||
        !!info?.degraded?.length,
    );
  }

  /**
   * Build the dataset of the files kept, and switch to it where `reveal`
   * asks for it or the visitor's flights are shown already; it says they
   * are ready otherwise, with the way to them
   */
  private async build(
    message = BUILDING_MESSAGE,
    reveal = true,
  ): Promise<void> {
    // After a Remove all on its way, which may leave nothing to build; and
    // none after the panel is torn down (destroy), by a drop it was keeping
    await this.clearing;
    if (this.lifetime.signal.aborted) return;
    if (reveal) this.reveal = true;
    if (this.building) {
      this.buildAgain = true;
      return;
    }
    this.setBuilding(true);
    // Its Show would reload the page in the middle of this build
    dismissToast(READY_MESSAGE);
    this.buildAgain = false;
    storeFlag(STOPPED_KEY, false);
    const run = ++this.run;
    this.say(message);
    this.render();
    const generation = this.generation;
    try {
      // What is built, whatever is kept by the time it is done; and with
      // the ground as asked for last, in this tab or another, which the
      // box may not show yet: without it, no tile is asked of AWS
      const refreshed = await this.refresh(run);
      if (run !== this.run) return;
      const built = this.files;
      if (!refreshed || !holdsFlights(built)) {
        // No worker for aircraft files alone, which would fetch the Python
        // runtime only to fail
        this.settle();
        if (refreshed) this.say(built.length ? NO_FLIGHTS_MESSAGE : "");
        return;
      }
      const terrain = !noTerrain();
      this.terrainOff.checked = !terrain;
      this.buildsGround = terrain;
      const config = window.MAP_CONFIG ?? this.app.config;
      // Asked for while the files are read
      const flags = siteFlags(this.app, config);
      const inputs: InputFile[] = [];
      for (const file of built) {
        // As Blobs, which the worker reads one at a time
        const bytes = await readFileBytes(file.name);
        if (!bytes) {
          const listed = await listFiles();
          throw new Error(
            listed.some(({ name }) => name === file.name)
              ? unreadFileMessage(file.name)
              : FILES_CHANGED_MESSAGE,
          );
        }
        inputs.push({ name: file.name, bytes });
      }
      const options = {
        flags: await flags,
        version: siteBuild(config),
        retry: this.retry,
      };
      this.retry = false;
      const steps = countSteps(terrain);
      // A file went while they were read, or all of them with the worker
      // and its cache (clear), or the build was stopped: no worker starts
      // again, with a cache of its own, for files no longer kept. And one
      // went while it built: what it made is of them, and a Remove all
      // would come back as the flights it removed.
      const outcome =
        generation !== this.generation || run !== this.run
          ? null
          : await this.builder.build(
              inputs,
              terrain,
              (line) => {
                if (generation === this.generation) {
                  this.say(steps(line.trim()) || message);
                }
              },
              options,
            );
      if (!outcome || generation !== this.generation) {
        // A Remove all, or the stop, said what it left
        if (run !== this.run) return;
        this.settle(generation !== this.generation);
        if (this.buildAgain) await this.build(BUILDING_MESSAGE, false);
        return;
      }
      const info: LocalInfo = {
        years: outcome.years,
        flights: outcome.flights,
        airports: outcome.airports,
        bounds: outcome.bounds,
        files: built.map((file) => file.name),
        stamp: fileStamp(built),
        build: siteBuild(config),
        builtAt: Date.now(),
        skipped: outcome.skipped ?? [],
        warnings: outcome.warnings ?? [],
        terrain,
        degraded: outcome.degraded ?? [],
      };
      this.keeping = true;
      this.render();
      try {
        await putDataset(outcome.files, info);
      } finally {
        this.keeping = false;
      }
      // A Remove all while it was kept said what it left
      if (run !== this.run) return;
      this.info = info;
      this.removed = false;
      // The reload would lose a drop still being read, which is built next
      // once it is kept (add)
      while (this.pendingDrops) {
        // With Stop back, which the keeping of the flights hid
        this.render();
        this.say(READING_MESSAGE);
        await this.adding;
        if (run !== this.run) return;
      }
      // And a file removed meanwhile builds again (buildAgain)
      if (this.buildAgain || generation !== this.generation) {
        this.settle(generation !== this.generation);
        if (this.buildAgain) await this.build(BUILDING_MESSAGE, false);
        return;
      }
      const reveal = this.reveal || !!this.app.config.localFlights;
      this.setBuilding(false);
      this.reveal = false;
      // The visitor moved on while it built (the first build takes a
      // while): the page is not reloaded under a replay, the tour or
      // Wrapped, or with the panel closed, but says it is ready. Nor for
      // a removal or the ground asked for while the site's flights show.
      if (reveal && this.isOpen() && !this.app.mapHeld) {
        this.say(BUILT_MESSAGE);
        this.showBuilt();
        return;
      }
      this.render();
      this.say(READY_MESSAGE);
      showToast(READY_MESSAGE, "info", {
        label: "Show",
        run: () => this.showBuilt(),
      });
    } catch (error) {
      // Let go of by a Remove all or the stop (the worker went with it),
      // which said what it left
      if (run !== this.run) return;
      // Another tab let go of the cache for its Remove all: the files went
      // with it, which the list then shows too, unless that tab could not
      // remove them (a third held them) or let go of it for one file alone
      // (showKept), and those kept are built again
      const reason = (error as Error | null)?.message;
      const gone = reason === CACHE_GONE_MESSAGE;
      const changed = reason === FILES_CHANGED_MESSAGE;
      if (gone || changed) {
        await this.refresh();
        if (run !== this.run) return;
        if (gone && this.files.length) this.buildAgain = true;
      }
      // As a stop does: the flights built before stay within reach
      storeFlag(STOPPED_KEY, true);
      if (!this.buildAgain && generation === this.generation)
        this.forgetRemoved();
      this.settle(generation !== this.generation);
      // Of files since removed: what it failed with is not of those kept
      if (
        generation === this.generation &&
        !((gone || changed) && this.buildAgain)
      ) {
        logError("The build of the flights failed:", error);
        const message =
          error instanceof DOMException
            ? storageMessage(error)
            : error instanceof Error
              ? error.message
              : String(error);
        this.sayFailed(message);
      }
      if (this.buildAgain) await this.build(BUILDING_MESSAGE, false);
    }
  }

  /**
   * A build ended without showing what it made. `removed`: of files since
   * removed, whose removal builds the rest next (remove)
   */
  private settle(removed = false): void {
    this.setBuilding(false);
    // Kept for the build asked for meanwhile, or on its way, which goes on
    if (!this.buildAgain && !removed) this.reveal = false;
    this.render();
  }
}

let current: LocalFlights | null = null;

/** The panel, once it was opened, for the start (ui/localStart.ts) */
export function localPanel(): LocalFlights | null {
  return current;
}

/** Open or close the panel; `dropped` files are added as it opens */
export function toggleLocalFlights(app: MapApp, dropped?: Dropped): void {
  if (framed()) {
    showToast(FRAMED_MESSAGE, "info");
    return;
  }
  // Wrapped's dialog would hold the panel inert under it, with what the
  // build says
  if (dropped && app.wrappedVisible) {
    showToast(DROP_IN_WRAPPED_MESSAGE, "info");
    return;
  }
  if (current?.app !== app) {
    current?.destroy();
    current = new LocalFlights(app);
  }
  if (dropped) {
    if (!current.isOpen()) current.open();
    void current.add(dropped);
    return;
  }
  if (!current.isOpen() && app.mapHeld) return;
  current.toggle();
}
