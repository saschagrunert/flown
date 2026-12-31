/**
 * UIToggles: image export, the html-to-image loader and link sharing.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  onTestFinished,
  vi,
} from "vitest";
import {
  COPY_FAILED_MESSAGE,
  EXPORT_FAILED_MESSAGE,
  EXPORT_UNAVAILABLE_MESSAGE,
  UIToggles,
} from "../../../../flown/frontend/ui/uiToggles";
import {
  CANVAS_HIDDEN_MESSAGE,
  EXPORT_SHARE_FRAME_MS,
  EXPORT_SHARE_WAIT_MS,
  MAX_CANVAS_PIXELS,
  dataUrlToBlob,
  exportPoster,
  exportScale,
  loadHtmlToImage,
  importFromVendor,
  resetHtmlToImageLoader,
  type HtmlToImage,
} from "../../../../flown/frontend/ui/mapExport";
import {
  loadExtras,
  resetExtrasLoader,
} from "../../../../flown/frontend/services/featureLoader";
import { logError } from "../../../../flown/frontend/utils/logger";
import {
  parseUrlParams,
  SHARE_TOKEN_PARAM,
} from "../../../../flown/frontend/state/urlState";
import { unpackShareToken } from "../../../../flown/frontend/state/shareToken";
import { SHARE_UNAVAILABLE_MESSAGE } from "../../../../flown/frontend/state/localFlags";
import { EXPORT_BUSY_MESSAGE } from "../../../../flown/frontend/ui/actions";
import type { SavedState } from "../../../../flown/frontend/types";
import { MAP_COMPLETE_TIMEOUT_MS } from "../../../../flown/frontend/utils/mapHelpers";
import { MAP_SOURCES } from "../../../../flown/frontend/utils/constants";
import {
  asMapApp,
  createMockApp,
  el,
  mountElements,
  setDevicePixelRatio,
  type MockApp,
} from "../../testHelpers";

type AnyMock = ReturnType<typeof vi.fn>;

const DOM: Record<string, string> = {
  "export-btn": "button",
  "share-btn": "button",
  "replay-btn": "button",
  "stats-btn": "button",
  map: "div",
};

/** What the map's canvas reads as while it is captured */
const STILL_URL = "data:image/png;base64,c3RpbGw=";

/** The toast on screen, other than the one of an export on its way */
function toast(): HTMLElement | null {
  const shown = document.querySelectorAll<HTMLElement>(".toast-notification");
  return (
    [...shown].find((t) => t.dataset["message"] !== EXPORT_BUSY_MESSAGE) ?? null
  );
}

/** The toast an export shows while it runs, if it is on screen */
function busyToast(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `.toast-notification[data-message="${EXPORT_BUSY_MESSAGE}"]`,
  );
}

/** Let the export's promise chain settle without running the toast timer */
async function finishExport(): Promise<void> {
  await vi.advanceTimersByTimeAsync(500);
}

function setInnerWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    value: width,
    configurable: true,
    writable: true,
  });
}

function defineNavigatorProperty(name: string, value: unknown): void {
  Object.defineProperty(navigator, name, { value, configurable: true });
}

function deleteNavigatorProperty(name: string): void {
  Reflect.deleteProperty(navigator, name);
}

vi.mock("../../../../flown/frontend/utils/logger", () => ({
  logDebug: vi.fn(),
  logError: vi.fn(),
}));

// The extras bundle's stylesheet, the phone's sheet's, which jsdom never loads
vi.mock("../../../../flown/frontend/services/stylesheet", () => ({
  loadStylesheet: vi.fn(() => Promise.resolve()),
}));

/** The import of the extras bundle, as the app makes it */
const importExtras = () => import("../../../../flown/frontend/extras");

describe("UIToggles export and share", () => {
  let uiToggles: UIToggles;
  let app: MockApp;
  let unmount: () => void;

  // The export comes with the extras bundle (ui/mapExport.ts), here before
  // the first export as on a phone that fetched it ahead of the tap
  beforeAll(async () => {
    expect(await loadExtras()).not.toBeNull();
  });

  beforeEach(() => {
    unmount = mountElements(DOM);
    Object.defineProperty(el("map"), "offsetWidth", {
      value: 800,
      configurable: true,
    });
    Object.defineProperty(el("map"), "offsetHeight", {
      value: 600,
      configurable: true,
    });
    app = createMockApp();
    // jsdom has neither a canvas to read nor images to decode, and the
    // capture takes a still of the map's canvas first (withMapStill)
    vi.spyOn(app.map!.getCanvas(), "toDataURL").mockReturnValue(STILL_URL);
    HTMLImageElement.prototype.decode = vi.fn(() => Promise.resolve());
    uiToggles = new UIToggles(asMapApp(app));
  });

  afterEach(() => {
    unmount();
    delete (HTMLImageElement.prototype as { decode?: unknown }).decode;
    resetHtmlToImageLoader();
    // Without media queries the phone layout goes by the width alone
    Reflect.deleteProperty(window, "matchMedia");
    setInnerWidth(1024);
    setDevicePixelRatio(1);
    deleteNavigatorProperty("share");
    deleteNavigatorProperty("canShare");
    deleteNavigatorProperty("clipboard");
    vi.useRealTimers();
    // A test that set a link leaves none behind, failed or not
    window.history.replaceState(null, "", "/");
  });

  describe("loadHtmlToImage", () => {
    const lib: HtmlToImage = { toJpeg: vi.fn() };

    it("imports the library on the first call, and once for all callers", async () => {
      const importer = vi.fn(() => Promise.resolve(lib));
      resetHtmlToImageLoader(importer);
      expect(importer).not.toHaveBeenCalled();

      const first = loadHtmlToImage();
      const second = loadHtmlToImage();

      expect(first).toBe(second);
      await expect(first).resolves.toBe(lib);
      await expect(loadHtmlToImage()).resolves.toBe(lib);
      expect(importer.mock.calls).toEqual([[0]]);
    });

    it("resolves null when the import fails, and says why", async () => {
      const failure = new Error("offline");
      resetHtmlToImageLoader(() => Promise.reject(failure));

      await expect(loadHtmlToImage()).resolves.toBeNull();

      expect(logError).toHaveBeenCalledWith(
        "Could not load html-to-image:",
        failure,
      );
    });

    it("tries again after a failure, under a URL the browser has not failed on", async () => {
      const importer = vi
        .fn<(failedImports: number) => Promise<HtmlToImage>>()
        .mockRejectedValueOnce(new Error("offline"))
        .mockRejectedValueOnce(new Error("still offline"))
        .mockResolvedValue(lib);
      resetHtmlToImageLoader(importer);

      await expect(loadHtmlToImage()).resolves.toBeNull();
      await expect(loadHtmlToImage()).resolves.toBeNull();
      await expect(loadHtmlToImage()).resolves.toBe(lib);

      expect(importer.mock.calls).toEqual([[0], [1], [2]]);
    });

    it("gives up on an import that never answers", async () => {
      vi.useFakeTimers();
      resetHtmlToImageLoader(() => new Promise(() => {}));

      const loading = loadHtmlToImage();
      await vi.advanceTimersByTimeAsync(30_000);

      await expect(loading).resolves.toBeNull();
      expect(logError).toHaveBeenCalledWith(
        "Could not load html-to-image:",
        new Error("Timed out loading html-to-image"),
      );
    });

    it("imports the package by default, which the build points at vendor/", async () => {
      resetHtmlToImageLoader();

      const library = await loadHtmlToImage();

      expect(library!.toJpeg).toBeTypeOf("function");
    });

    it("names the vendored module itself on a retry", async () => {
      // There is no vendor/ next to the sources, so this fails, and says
      // what it asked for; the e2e suite checks the retry against a site
      const failure = await importFromVendor(1).catch((e: unknown) => e);

      expect(String(failure)).toContain("/vendor/html-to-image.mjs");
    });
  });

  describe("dataUrlToBlob", () => {
    it("decodes base64 data URLs", async () => {
      const blob = dataUrlToBlob("data:image/jpeg;base64,aGVsbG8=");

      expect(blob.type).toBe("image/jpeg");
      expect(blob.size).toBe(5);
      expect(await blob.text()).toBe("hello");
    });

    it("decodes plain data URLs", async () => {
      const blob = dataUrlToBlob("data:text/plain,hello%20world");

      expect(blob.type).toBe("text/plain");
      expect(await blob.text()).toBe("hello world");
    });

    it("falls back to a generic type without a header", () => {
      const blob = dataUrlToBlob("no-comma");

      expect(blob.type).toBe("application/octet-stream");
    });
  });

  describe("exportScale", () => {
    it("uses 2x on desktop whatever the pixel density", () => {
      setInnerWidth(1280);
      setDevicePixelRatio(1);
      expect(exportScale(1280, 800)).toBe(2);
    });

    it("follows a phone's pixel density up to 3x", () => {
      setInnerWidth(390);
      setDevicePixelRatio(2.625);
      expect(exportScale(390, 844)).toBe(2.625);

      setDevicePixelRatio(4);
      expect(exportScale(390, 844)).toBe(3);

      setDevicePixelRatio(0);
      expect(exportScale(390, 844)).toBe(1);
    });

    it("keeps the canvas within the iOS pixel limit", () => {
      setInnerWidth(1280);
      const scale = exportScale(3000, 3000);

      expect(scale).toBeLessThan(2);
      expect(3000 * scale * (3000 * scale)).toBeCloseTo(MAX_CANVAS_PIXELS, 0);
    });

    it("tolerates a map that has no size yet", () => {
      setInnerWidth(1280);
      expect(exportScale(0, 0)).toBe(2);
    });
  });

  describe("exportMap", () => {
    /** What the page reads of a canvas: the black it filled it with */
    const getImageData = vi.fn<() => { data: number[] }>();
    let clickSpy: AnyMock;
    let createObjectURL: AnyMock;
    let revokeObjectURL: AnyMock;

    beforeEach(() => {
      vi.useFakeTimers();
      getImageData.mockReturnValue({ data: [0, 0, 0, 255, 0, 0, 0, 255] });
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
        fillRect: vi.fn(),
        getImageData,
      } as unknown as CanvasRenderingContext2D);
      clickSpy = vi
        .spyOn(HTMLAnchorElement.prototype, "click")
        .mockImplementation(() => {});
      createObjectURL = vi.fn(() => "blob:mock-url");
      revokeObjectURL = vi.fn();
      Object.defineProperty(URL, "createObjectURL", {
        value: createObjectURL,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(URL, "revokeObjectURL", {
        value: revokeObjectURL,
        configurable: true,
        writable: true,
      });
    });

    afterEach(() => {
      Reflect.deleteProperty(URL, "createObjectURL");
      Reflect.deleteProperty(URL, "revokeObjectURL");
    });

    function installHtmlToImage(
      toJpeg: AnyMock = vi
        .fn()
        .mockResolvedValue("data:image/jpeg;base64,aGVsbG8="),
    ): AnyMock {
      resetHtmlToImageLoader(() =>
        Promise.resolve({ toJpeg } as unknown as HtmlToImage),
      );
      return toJpeg;
    }

    function clickedLink(): HTMLAnchorElement {
      const link = clickSpy.mock.contexts[0] as HTMLAnchorElement | undefined;
      if (!link) throw new Error("No download link was clicked");
      return link;
    }

    it("does nothing if the export button is missing", async () => {
      el("export-btn").remove();
      const toJpeg = installHtmlToImage();

      uiToggles.exportMap();
      await finishExport();

      expect(toJpeg).not.toHaveBeenCalled();
    });

    it("does nothing if the map container is missing", async () => {
      el("map").remove();
      const toJpeg = installHtmlToImage();
      const btn = el("export-btn") as HTMLButtonElement;

      uiToggles.exportMap();
      await finishExport();

      expect(btn.getAttribute("aria-disabled")).not.toBe("true");
      expect(toJpeg).not.toHaveBeenCalled();
    });

    it("marks the button unavailable while exporting and leaves the other controls alone", () => {
      installHtmlToImage();
      const btn = el("export-btn") as HTMLButtonElement;

      uiToggles.exportMap();

      expect(btn.getAttribute("aria-disabled")).toBe("true");
      expect(btn.textContent).toBe("Exporting…");
      // Only #map is captured and the controls are its siblings, so hiding
      // them would only make the page flicker
      expect(el("replay-btn").style.display).toBe("");
      expect(el("share-btn").style.display).toBe("");
      expect(el("stats-btn").style.display).toBe("");
    });

    it("captures the map in the frame it asked for, without a timer", async () => {
      const toJpeg = installHtmlToImage();

      uiToggles.exportMap();
      await vi.advanceTimersByTimeAsync(0);

      expect(app.map!.triggerRepaint).toHaveBeenCalledTimes(1);
      expect(toJpeg).toHaveBeenCalledTimes(1);
    });

    it("captures the map from its own corner, wherever the page has it", async () => {
      // Beside the statistics panel the map starts a panel in, and its clone
      // kept that: empty on the left of the image and cut off on the right
      const toJpeg = installHtmlToImage();

      uiToggles.exportMap();
      await vi.advanceTimersByTimeAsync(0);

      expect(toJpeg).toHaveBeenCalledWith(
        el("map"),
        expect.objectContaining({ style: { inset: "0" } }),
      );
    });

    it("waits for the tiles and the heat on their way before it captures", async () => {
      // It captured the map with gaps, or the heat of the year before
      const toJpeg = installHtmlToImage();
      const map = app.map!;
      app.dataManager.heatRequests = 1;
      map.areTilesLoaded.mockReturnValue(false);

      uiToggles.exportMap();
      await vi.advanceTimersByTimeAsync(100);
      expect(toJpeg).not.toHaveBeenCalled();

      // Tiles in, the heat still on its way
      map.areTilesLoaded.mockReturnValue(true);
      map.emit("render");
      await vi.advanceTimersByTimeAsync(0);
      expect(toJpeg).not.toHaveBeenCalled();

      app.dataManager.heatRequests = 0;
      map.emit("render");
      await finishExport();
      expect(toJpeg).toHaveBeenCalledTimes(1);
    });

    it("waits for the heat sources the worker still parses", async () => {
      // The tiles in view are all there while the worker still cuts the
      // data of setData: the export took the heat of before
      const toJpeg = installHtmlToImage();
      const map = app.map!;
      let parsing: string[] = [MAP_SOURCES.heat, MAP_SOURCES.heatLines];
      map.isSourceLoaded.mockImplementation((id) => !parsing.includes(id));

      uiToggles.exportMap();
      await vi.advanceTimersByTimeAsync(100);
      expect(toJpeg).not.toHaveBeenCalled();

      parsing = [MAP_SOURCES.heatLines];
      map.emit("render");
      await vi.advanceTimersByTimeAsync(0);
      expect(toJpeg).not.toHaveBeenCalled();

      parsing = [];
      map.emit("render");
      await finishExport();
      expect(toJpeg).toHaveBeenCalledTimes(1);
    });

    /** A phone whose share sheet takes files; returns navigator.share */
    function shareSheet(): AnyMock {
      setInnerWidth(500);
      const share = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("share", share);
      defineNavigatorProperty(
        "canShare",
        vi.fn(() => true),
      );
      return share;
    }

    describe("Wrapped poster", () => {
      const fillText = vi.fn<CanvasRenderingContext2D["fillText"]>();
      beforeEach(() => {
        fillText.mockClear();
        app.selectedYear = "2026";
        el("map").innerHTML =
          '<div id="wrapped-year">2026</div><div id="wrapped-stats"><div class="stat-card"><span class="stat-label">Flights</span><span class="stat-value">37</span></div></div>';
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
          fillText,
          fillRect: vi.fn(),
          drawImage: vi.fn(),
          getImageData,
        } as unknown as CanvasRenderingContext2D);
        vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
          "data:image/jpeg;base64,aGVsbG8=",
        );
        vi.spyOn(HTMLImageElement.prototype, "width", "get").mockReturnValue(
          800,
        );
        vi.spyOn(HTMLImageElement.prototype, "height", "get").mockReturnValue(
          600,
        );
      });

      it("waits for tiles, heat requests and the worker before reading a frame", async () => {
        const map = app.map!;
        map.areTilesLoaded.mockReturnValue(false);
        const result = exportPoster(
          asMapApp(app),
          Date.now(),
          new AbortController().signal,
        );
        await vi.advanceTimersByTimeAsync(100);
        expect(map.triggerRepaint).not.toHaveBeenCalled();
        map.areTilesLoaded.mockReturnValue(true);
        app.dataManager.heatRequests = 1;
        map.emit("render");
        await vi.advanceTimersByTimeAsync(0);
        expect(map.triggerRepaint).not.toHaveBeenCalled();
        app.dataManager.heatRequests = 0;
        map.isSourceLoaded.mockImplementation(
          (id) => id !== MAP_SOURCES.heatLines,
        );
        map.emit("render");
        await vi.advanceTimersByTimeAsync(0);
        expect(map.triggerRepaint).not.toHaveBeenCalled();
        map.isSourceLoaded.mockReturnValue(true);
        map.emit("render");
        await result;
        expect(toast()?.textContent).toBe("Poster saved");
        expect(fillText.mock.calls.map((call) => call[0])).toContain("37");
        expect(clickedLink().download).toBe("flown_2026_poster.jpg");
      });

      it.each([
        ["all", "2026", "flown_2026_poster.jpg"],
        ["D-EAGJ", "2026 · D-EAGJ", "flown_2026_D-EAGJ_poster.jpg"],
        // A flight of the visitor's own can say anything
        ["../A b", "2026 · ../A b", "flown_2026_-A-b_poster.jpg"],
      ])(
        "names the aircraft the figures are of, in the title and the file: %s",
        async (aircraft, title, file) => {
          app.selectedAircraft = aircraft;
          await exportPoster(
            asMapApp(app),
            Date.now(),
            new AbortController().signal,
          );
          expect(fillText.mock.calls.map(([text]) => text)).toContain(title);
          expect(clickedLink().download).toBe(file);
        },
      );

      it("keeps the gap between a figure and its unit", async () => {
        document.querySelector("#wrapped-stats .stat-value")!.innerHTML =
          '36<span class="stat-unit">h</span> 37<span class="stat-unit">m</span>';
        await exportPoster(
          asMapApp(app),
          Date.now(),
          new AbortController().signal,
        );
        expect(fillText.mock.calls.map(([t]) => t)).toContain("36 h 37 m");
      });

      it("writes the metric value of a figure that has one", async () => {
        document
          .querySelector("#wrapped-stats .stat-card")!
          .insertAdjacentHTML(
            "beforeend",
            '<div class="stat-alt">26,361.1 km</div>',
          );
        await exportPoster(
          asMapApp(app),
          Date.now(),
          new AbortController().signal,
        );
        expect(fillText.mock.calls.map(([t]) => t)).toContain("26,361.1 km");
      });

      it.each([
        ["heat-legend", null],
        ["altitude-legend", "Colours: altitude, 0 ft to 9,800 ft"],
        ["airspeed-legend", "Colours: groundspeed, ≤ 8 kt to ≥ 144 kt"],
      ])(
        "says what the colours of the map stand for: %s",
        async (shown, text) => {
          // As in map_template.html; hidden by its style while Wrapped is open
          const legend = (id: string, title: string, ends: string[]) =>
            `<div id="${id}" class="color-legend" style="display:none"${id === shown ? "" : " hidden"}>` +
            `<div class="legend-title">${title}</div><div class="labels">` +
            `<span>${ends[0]}</span><span>median</span><span>${ends[1]}</span></div></div>`;
          el("map").insertAdjacentHTML(
            "beforeend",
            legend("altitude-legend", "Altitude", [
              "0 ft\n(0 m)",
              "9,800 ft\n(2,987 m)",
            ]) +
              legend("airspeed-legend", "Groundspeed", [
                "≤ <span>8 kt\n(15 km/h)</span>",
                "≥ <span>144 kt\n(267 km/h)</span>",
              ]) +
              legend("heat-legend", "Time spent", ["Less", "More"]),
          );
          await exportPoster(
            asMapApp(app),
            Date.now(),
            new AbortController().signal,
          );
          expect(
            fillText.mock.calls
              .map(([t]) => t)
              .filter((t) => t.startsWith("Colours")),
          ).toEqual(text ? [text] : []);
        },
      );

      it.each([
        ["all", "2026 · Flights from EDAQ"],
        ["D-EAGJ", "2026 · D-EAGJ · Flights from EDAQ"],
      ])(
        "is shared under its own title, not the one of a flight still selected: %s",
        async (aircraft, title) => {
          const share = shareSheet();
          const pageTitle = document.title;
          document.title = "EDAQ → EDVM · D-EHYL · Flights from EDAQ";
          onTestFinished(() => {
            document.title = pageTitle;
          });
          app.pathSelection.siteTitle = "Flights from EDAQ";
          app.selectedAircraft = aircraft;
          await exportPoster(
            asMapApp(app),
            Date.now(),
            new AbortController().signal,
          );
          expect(share).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ title }),
          );
        },
      );

      it("counts time spent loading extras against the phone share deadline", async () => {
        const share = shareSheet();
        app.map!.areTilesLoaded.mockReturnValue(false);
        const tapped = Date.now();
        await vi.advanceTimersByTimeAsync(300);
        const result = exportPoster(
          asMapApp(app),
          tapped,
          new AbortController().signal,
        );
        await vi.advanceTimersByTimeAsync(
          EXPORT_SHARE_WAIT_MS - EXPORT_SHARE_FRAME_MS - 301,
        );
        expect(app.map!.triggerRepaint).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await result;
        expect(share).toHaveBeenCalledTimes(1);
        expect(toast()?.textContent).toBe("Poster shared");
      });

      it("saves no poster where the browser hides the pixels, and says why", async () => {
        getImageData.mockReturnValue({ data: [201, 14, 96, 77] });

        await exportPoster(
          asMapApp(app),
          Date.now(),
          new AbortController().signal,
        );

        expect(clickSpy).not.toHaveBeenCalled();
        expect(toast()?.textContent).toBe(CANVAS_HIDDEN_MESSAGE);
      });

      it("says nothing when the visitor closes the share sheet", async () => {
        const abort = new Error("cancelled");
        abort.name = "AbortError";
        const share = shareSheet();
        share.mockRejectedValue(abort);

        await exportPoster(
          asMapApp(app),
          Date.now(),
          new AbortController().signal,
        );

        expect(share).toHaveBeenCalledTimes(1);
        expect(clickSpy).not.toHaveBeenCalled();
        expect(toast()).toBeNull();
      });

      it("cancels a pending capture when the cards change", async () => {
        app.map!.areTilesLoaded.mockReturnValue(false);
        const controller = new AbortController();
        const result = exportPoster(
          asMapApp(app),
          Date.now(),
          controller.signal,
        );
        controller.abort();
        await result;
        expect(app.map!.triggerRepaint).not.toHaveBeenCalled();
        expect(clickSpy).not.toHaveBeenCalled();
      });
    });

    it("waits no longer than the share sheet allows on a phone", async () => {
      // navigator.share needs the tap on Export to be recent
      const share = shareSheet();
      const toJpeg = installHtmlToImage();
      app.map!.areTilesLoaded.mockReturnValue(false);

      uiToggles.exportMap();
      const mapWait = EXPORT_SHARE_WAIT_MS - EXPORT_SHARE_FRAME_MS;
      await vi.advanceTimersByTimeAsync(mapWait - 1);
      expect(toJpeg).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(toJpeg).toHaveBeenCalledTimes(1);
      expect(share).toHaveBeenCalledTimes(1);
    });

    it("waits for the map within one deadline from the tap, the library's load counted", async () => {
      // Two seconds for the map after the library outlasted the tap's
      // activation: the share threw NotAllowedError and the image was
      // downloaded instead
      const share = shareSheet();
      const toJpeg = vi
        .fn()
        .mockResolvedValue("data:image/jpeg;base64,aGVsbG8=");
      resetHtmlToImageLoader(
        () =>
          new Promise((resolve) => setTimeout(() => resolve({ toJpeg }), 300)),
      );
      app.map!.areTilesLoaded.mockReturnValue(false);

      uiToggles.exportMap();
      await vi.advanceTimersByTimeAsync(
        EXPORT_SHARE_WAIT_MS - EXPORT_SHARE_FRAME_MS,
      );

      expect(toJpeg).toHaveBeenCalledTimes(1);
      expect(share).toHaveBeenCalledTimes(1);
    });

    it("still takes the image when the frame of the still comes late", async () => {
      // Given up on at the share sheet's deadline, the frame failed the
      // export: one that comes late makes the image, downloaded where the
      // share sheet no longer opens
      const share = shareSheet();
      share.mockRejectedValue(new DOMException("late", "NotAllowedError"));
      const toJpeg = installHtmlToImage();
      const map = app.map!;
      map.triggerRepaint.mockImplementation(() => {
        setTimeout(() => map.emit("render"), 2 * EXPORT_SHARE_WAIT_MS);
      });

      uiToggles.exportMap();
      await vi.advanceTimersByTimeAsync(2 * EXPORT_SHARE_WAIT_MS);
      await finishExport();

      expect(toJpeg).toHaveBeenCalledTimes(1);
      expect(share).toHaveBeenCalledTimes(1);
      expect(clickedLink().download).toBe("flown_all.jpg");
      expect(toast()?.textContent).not.toBe(EXPORT_FAILED_MESSAGE);
    });

    it("waits for the frame as long as ever on the way to a download", async () => {
      const toJpeg = installHtmlToImage();
      const map = app.map!;
      map.triggerRepaint.mockImplementation(() => {
        setTimeout(() => map.emit("render"), 2500);
      });

      uiToggles.exportMap();
      await vi.advanceTimersByTimeAsync(2500);
      await finishExport();

      expect(toJpeg).toHaveBeenCalledTimes(1);
      expect(clickedLink().download).toBe("flown_all.jpg");
    });

    it("captures what there is once the map has taken too long", async () => {
      const toJpeg = installHtmlToImage();
      app.map!.areTilesLoaded.mockReturnValue(false);

      uiToggles.exportMap();
      await vi.advanceTimersByTimeAsync(MAP_COMPLETE_TIMEOUT_MS - 1);
      expect(toJpeg).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(toJpeg).toHaveBeenCalledTimes(1);
    });

    it("captures a still of the map in place of its WebGL canvas", async () => {
      // html-to-image copies DOM, and a WebGL canvas copies blank
      const canvas = app.map!.getCanvas();
      const seen: { canvas: boolean; still: string | undefined }[] = [];
      const toJpeg = installHtmlToImage(
        vi.fn((node: HTMLElement) => {
          seen.push({
            canvas: node.contains(canvas),
            still: node.querySelector("img")?.src,
          });
          return Promise.resolve("data:image/jpeg;base64,aGVsbG8=");
        }),
      );

      uiToggles.exportMap();
      await finishExport();

      expect(toJpeg).toHaveBeenCalledTimes(1);
      expect(canvas.toDataURL).toHaveBeenCalledWith("image/png");
      expect(seen).toEqual([{ canvas: false, still: STILL_URL }]);
      // The canvas is back once the image is taken
      expect(el("map").contains(canvas)).toBe(true);
      expect(el("map").querySelector("img")).toBeNull();
    });

    it.each([
      ["clamped as it was", false, "resolves"],
      ["expanded as it was", true, "resolves"],
      ["clamped as it was after a failure", false, "rejects"],
    ])(
      "captures the whole credit and leaves it %s",
      async (_, expanded, outcome) => {
        // A phone clamps it to two lines, which cut the credit of the
        // satellite imagery off in the picture
        const credit = document.createElement("details");
        credit.className = "maplibregl-ctrl-attrib";
        credit.classList.toggle("is-expanded", expanded);
        el("map").append(credit);
        const seen: boolean[] = [];
        installHtmlToImage(
          vi.fn(() => {
            seen.push(credit.classList.contains("is-expanded"));
            return outcome === "resolves"
              ? Promise.resolve("data:image/jpeg;base64,aGVsbG8=")
              : Promise.reject(new Error("tainted"));
          }),
        );

        uiToggles.exportMap();
        await finishExport();

        expect(seen).toEqual([true]);
        expect(credit.classList.contains("is-expanded")).toBe(expanded);
      },
    );

    it("puts the canvas back when the capture fails", async () => {
      const canvas = app.map!.getCanvas();
      installHtmlToImage(vi.fn().mockRejectedValue(new Error("tainted")));

      uiToggles.exportMap();
      await finishExport();

      expect(toast()?.textContent).toBe(EXPORT_FAILED_MESSAGE);
      expect(el("map").contains(canvas)).toBe(true);
      expect(el("map").querySelector("img")).toBeNull();
    });

    it("draws the map at the scale of the export on a 1x screen, then gives the ratio back", async () => {
      setDevicePixelRatio(1);
      const map = app.map!;
      const ratios: number[] = [];
      installHtmlToImage(
        vi.fn(() => {
          ratios.push(map.getPixelRatio());
          return Promise.resolve("data:image/jpeg;base64,aGVsbG8=");
        }),
      );

      uiToggles.exportMap();
      await finishExport();

      expect(ratios).toEqual([2]);
      expect(map.getPixelRatio()).toBe(1);
    });

    it("draws the map no larger than the export is allowed to be", async () => {
      setDevicePixelRatio(1);
      Object.defineProperty(el("map"), "offsetWidth", { value: 4000 });
      Object.defineProperty(el("map"), "offsetHeight", { value: 3000 });
      installHtmlToImage();

      uiToggles.exportMap();
      await finishExport();

      const ratio = vi.mocked(app.map!.setPixelRatio).mock.calls[0]![0] ?? 0;
      expect(ratio).toBeGreaterThan(1);
      expect(4000 * ratio * (3000 * ratio)).toBeLessThanOrEqual(
        MAX_CANVAS_PIXELS + 1,
      );
    });

    it("gives the ratio back when the capture fails", async () => {
      setDevicePixelRatio(1);
      installHtmlToImage(vi.fn().mockRejectedValue(new Error("tainted")));
      const btn = el("export-btn") as HTMLButtonElement;

      uiToggles.exportMap();
      await finishExport();

      expect(app.map!.getPixelRatio()).toBe(1);
      expect(toast()?.textContent).toBe(EXPORT_FAILED_MESSAGE);
      expect(btn.getAttribute("aria-disabled")).not.toBe("true");
    });

    it("reports a canvas that cannot be read, and takes no picture", async () => {
      const toJpeg = installHtmlToImage();
      vi.mocked(app.map!.getCanvas().toDataURL).mockImplementation(() => {
        throw new Error("context lost");
      });

      uiToggles.exportMap();
      await finishExport();

      expect(toast()?.textContent).toBe(EXPORT_FAILED_MESSAGE);
      expect(toJpeg).not.toHaveBeenCalled();
      expect(el("map").contains(app.map!.getCanvas())).toBe(true);
    });

    it("saves no image where the browser hides the pixels, and says why", async () => {
      // Firefox's resistFingerprinting: the export was nothing but stripes
      getImageData.mockReturnValue({ data: [201, 14, 96, 77] });
      const toJpeg = installHtmlToImage();

      uiToggles.exportMap();
      await finishExport();

      expect(toJpeg).not.toHaveBeenCalled();
      expect(clickSpy).not.toHaveBeenCalled();
      expect(toast()?.textContent).toBe(CANVAS_HIDDEN_MESSAGE);
      expect(toast()?.classList.contains("toast-error")).toBe(true);
    });

    it("exports where the browser adds a faint noise to what is read", async () => {
      getImageData.mockReturnValue({ data: [1, 0, 2, 254] });
      installHtmlToImage();

      uiToggles.exportMap();
      await finishExport();

      expect(toast()?.textContent).toBe("Map exported");
    });

    it("captures the page as it is when there is no map", async () => {
      app.map = null;
      const toJpeg = installHtmlToImage();

      uiToggles.exportMap();
      await finishExport();

      expect(toJpeg).toHaveBeenCalledWith(el("map"), expect.anything());
      expect(toast()?.textContent).toBe("Map exported");
    });

    it("changes only the label so the button keeps its icon", async () => {
      installHtmlToImage();
      const btn = el("export-btn") as HTMLButtonElement;
      btn.innerHTML =
        '<svg class="icon"></svg><span class="control-label">Export image</span>';

      uiToggles.exportMap();
      const label = btn.querySelector(".control-label");
      expect(label?.textContent).toBe("Exporting…");
      expect(btn.querySelector("svg.icon")).not.toBeNull();

      await finishExport();

      expect(label?.textContent).toBe("Export image");
      expect(btn.querySelector("svg.icon")).not.toBeNull();
    });

    it("ignores a second click while an export is running, and says why", async () => {
      const toJpeg = installHtmlToImage();

      uiToggles.exportMap();
      busyToast()!.remove();
      uiToggles.exportMap();
      expect(busyToast()).not.toBeNull();
      await finishExport();

      expect(toJpeg).toHaveBeenCalledTimes(1);
    });

    it("says it is on its way, by its toast and the button's name, until it is over", async () => {
      installHtmlToImage();
      const btn = el("export-btn") as HTMLButtonElement;
      btn.setAttribute("aria-label", "Export image of the map");
      const refreshSheet = vi.fn();
      app.mobileBar = { refreshSheet } as unknown as MockApp["mobileBar"];

      uiToggles.exportMap();

      // On a phone the More sheet closed on the tap, and the button is hidden
      expect(busyToast()).not.toBeNull();
      expect(btn.getAttribute("aria-label")).toBe(EXPORT_BUSY_MESSAGE);
      expect(refreshSheet).toHaveBeenCalledTimes(1);

      await finishExport();

      expect(toast()?.textContent).toBe("Map exported");
      expect(btn.getAttribute("aria-label")).toBe("Export image of the map");
      expect(refreshSheet).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1000);
      expect(busyToast()).toBeNull();
    });

    it("exports at 2x on desktop, downloads a blob and shows a success toast", async () => {
      const toJpeg = installHtmlToImage();
      const btn = el("export-btn") as HTMLButtonElement;

      uiToggles.exportMap();
      await finishExport();

      expect(toJpeg).toHaveBeenCalledWith(
        el("map"),
        expect.objectContaining({ pixelRatio: 2, quality: 0.95 }),
      );
      expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
      const link = clickedLink();
      expect(link.href).toBe("blob:mock-url");
      // The year shown, never the time of the export
      expect(link.download).toBe(`flown_${app.store.get("selectedYear")}.jpg`);
      expect(link.isConnected).toBe(false);
      expect(toast()?.textContent).toBe("Map exported");
      // The object URL is released after the download had time to start
      expect(revokeObjectURL).not.toHaveBeenCalled();
      vi.advanceTimersByTime(10000);
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-url");
      expect(btn.getAttribute("aria-disabled")).not.toBe("true");
      expect(btn.textContent).toBe("Export image");
    });

    it("exports at the pixel density of a phone", async () => {
      setInnerWidth(500);
      setDevicePixelRatio(3);
      const toJpeg = installHtmlToImage();

      uiToggles.exportMap();
      await finishExport();

      // A fixed 1x left a 3x phone with an image a third of its resolution
      expect(toJpeg).toHaveBeenCalledWith(
        el("map"),
        expect.objectContaining({ pixelRatio: 3 }),
      );
    });

    it("falls back to the data URL when object URLs are unavailable", async () => {
      Object.defineProperty(URL, "createObjectURL", {
        value: undefined,
        configurable: true,
        writable: true,
      });
      installHtmlToImage();

      uiToggles.exportMap();
      await finishExport();

      expect(toast()?.textContent).toBe("Map exported");
      expect(clickedLink().href).toBe("data:image/jpeg;base64,aGVsbG8=");
    });

    it("shares the image on mobile when file sharing is supported", async () => {
      const pageTitle = document.title;
      document.title = "EDAQ → EDVM · D-EHYL · Flown";
      onTestFinished(() => {
        document.title = pageTitle;
      });
      setInnerWidth(500);
      const share = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("share", share);
      defineNavigatorProperty(
        "canShare",
        vi.fn(() => true),
      );
      installHtmlToImage();

      uiToggles.exportMap();
      await finishExport();

      // Under the title of the page, which names the flight it shows selected
      expect(share).toHaveBeenCalledWith({
        files: [expect.any(File)],
        title: "EDAQ → EDVM · D-EHYL · Flown",
      });
      const shared = (share.mock.calls[0]![0] as { files: File[] }).files[0]!;
      expect(shared.name).toMatch(/^flown_.*\.jpg$/);
      expect(shared.type).toBe("image/jpeg");
      expect(clickSpy).not.toHaveBeenCalled();
      expect(toast()?.textContent).toBe("Map shared");
    });

    it("downloads instead of sharing when the files cannot be shared", async () => {
      setInnerWidth(500);
      const share = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("share", share);
      defineNavigatorProperty(
        "canShare",
        vi.fn(() => false),
      );
      installHtmlToImage();

      uiToggles.exportMap();
      await finishExport();

      expect(share).not.toHaveBeenCalled();
      expect(clickSpy).toHaveBeenCalledTimes(1);
    });

    it("does not share on desktop even when supported", async () => {
      setInnerWidth(1200);
      const share = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("share", share);
      defineNavigatorProperty(
        "canShare",
        vi.fn(() => true),
      );
      installHtmlToImage();

      uiToggles.exportMap();
      await finishExport();

      expect(share).not.toHaveBeenCalled();
      expect(clickSpy).toHaveBeenCalledTimes(1);
    });

    it("falls back to a download when sharing fails", async () => {
      setInnerWidth(500);
      defineNavigatorProperty(
        "share",
        vi.fn().mockRejectedValue(new Error("boom")),
      );
      defineNavigatorProperty(
        "canShare",
        vi.fn(() => true),
      );
      installHtmlToImage();

      uiToggles.exportMap();
      await finishExport();

      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(toast()?.textContent).toBe("Map exported");
    });

    it("shows no toast when the user cancels sharing", async () => {
      setInnerWidth(500);
      const abort = new Error("cancelled");
      abort.name = "AbortError";
      defineNavigatorProperty("share", vi.fn().mockRejectedValue(abort));
      defineNavigatorProperty(
        "canShare",
        vi.fn(() => true),
      );
      installHtmlToImage();
      const btn = el("export-btn") as HTMLButtonElement;

      uiToggles.exportMap();
      await finishExport();

      expect(clickSpy).not.toHaveBeenCalled();
      expect(toast()).toBeNull();
      expect(btn.getAttribute("aria-disabled")).not.toBe("true");
    });

    it("shows an error toast and re-enables the button when html-to-image is unavailable", async () => {
      resetHtmlToImageLoader(() => Promise.reject(new Error("offline")));
      const btn = el("export-btn") as HTMLButtonElement;

      uiToggles.exportMap();
      await finishExport();

      expect(toast()?.textContent).toBe(EXPORT_UNAVAILABLE_MESSAGE);
      expect(toast()?.classList.contains("toast-error")).toBe(true);
      expect(btn.getAttribute("aria-disabled")).not.toBe("true");
      expect(btn.textContent).toBe("Export image");
      expect(clickSpy).not.toHaveBeenCalled();
    });

    it("says so and re-enables the button when the export's code cannot be fetched", async () => {
      resetExtrasLoader(() => Promise.reject(new Error("offline")));
      const toJpeg = installHtmlToImage();
      const btn = el("export-btn") as HTMLButtonElement;

      try {
        uiToggles.exportMap();
        await finishExport();

        expect(toast()?.textContent).toBe(EXPORT_UNAVAILABLE_MESSAGE);
        expect(btn.getAttribute("aria-disabled")).not.toBe("true");
        expect(btn.textContent).toBe("Export image");
        expect(toJpeg).not.toHaveBeenCalled();
      } finally {
        resetExtrasLoader(importExtras);
        await loadExtras();
      }
    });

    it("re-enables the button and shows a toast on html-to-image failure", async () => {
      installHtmlToImage(vi.fn().mockRejectedValue(new Error("Export failed")));
      const btn = el("export-btn") as HTMLButtonElement;

      uiToggles.exportMap();
      await finishExport();

      expect(toast()?.textContent).toBe(EXPORT_FAILED_MESSAGE);
      expect(toast()?.classList.contains("toast-error")).toBe(true);
      expect(btn.getAttribute("aria-disabled")).not.toBe("true");
      expect(btn.textContent).toBe("Export image");
    });
  });

  describe("shareLink", () => {
    it("says a link cannot carry the flights a visitor dropped, and copies nothing", async () => {
      const share = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("share", share);
      const writeText = vi.fn().mockResolvedValue(undefined);
      // The link to come, before the code that packs it is there
      const write = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("clipboard", { writeText, write });
      app.config.localFlights = {
        years: [2025],
        flights: 1,
        airports: 1,
        bounds: [
          [49, 7],
          [51, 9],
        ],
        files: ["a.kml"],
        stamp: "a.kml\u00001\u00001",
        build: undefined,
        builtAt: 1,
      };

      await uiToggles.shareLink();

      expect(toast()?.textContent).toBe(SHARE_UNAVAILABLE_MESSAGE);
      expect(toast()?.classList.contains("toast-error")).toBe(false);
      expect(share).not.toHaveBeenCalled();
      expect(writeText).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect(app.stateManager.flush).not.toHaveBeenCalled();
    });

    it("flushes the pending state so the URL is current, then uses the share sheet", async () => {
      setInnerWidth(390);
      const share = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("share", share);

      await uiToggles.shareLink();

      expect(app.stateManager.flush).toHaveBeenCalledTimes(1);
      expect(share).toHaveBeenCalledWith({
        url: window.location.href,
        title: document.title,
      });
      expect(toast()).toBeNull();
    });

    it("stays silent when the user cancels the share sheet", async () => {
      const abort = new Error("cancelled");
      abort.name = "AbortError";
      setInnerWidth(390);
      defineNavigatorProperty("share", vi.fn().mockRejectedValue(abort));
      const writeText = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("clipboard", { writeText });

      await uiToggles.shareLink();

      expect(writeText).not.toHaveBeenCalled();
      expect(toast()).toBeNull();
    });

    it("copies the link on a desktop that has a share sheet too", async () => {
      // The control says "Copy link"; desktop Safari and Chrome opened their
      // share sheet instead
      setInnerWidth(1280);
      Object.defineProperty(window, "matchMedia", {
        value: vi.fn(() => ({ matches: false })),
        configurable: true,
        writable: true,
      });
      const share = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("share", share);
      const writeText = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("clipboard", { writeText });

      await uiToggles.shareLink();

      expect(share).not.toHaveBeenCalled();
      expect(writeText).toHaveBeenCalledWith(window.location.href);
      expect(toast()?.textContent).toBe("Link copied");
    });

    it("copies the link on a tablet, whose control says Copy link", async () => {
      // A finger for a pointer, but the columns' layout: the share sheet
      // opened there instead of copying (regression)
      setInnerWidth(1024);
      Object.defineProperty(window, "matchMedia", {
        value: vi.fn((query: string) => ({
          matches: query.includes("coarse") || query.includes("hover: none"),
        })),
        configurable: true,
        writable: true,
      });
      const share = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("share", share);
      const writeText = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("clipboard", { writeText });

      await uiToggles.shareLink();

      expect(share).not.toHaveBeenCalled();
      expect(writeText).toHaveBeenCalledWith(window.location.href);
    });

    it("falls back to the clipboard when sharing fails", async () => {
      setInnerWidth(390);
      defineNavigatorProperty(
        "share",
        vi.fn().mockRejectedValue(new Error("boom")),
      );
      const writeText = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("clipboard", { writeText });

      await uiToggles.shareLink();

      expect(writeText).toHaveBeenCalledWith(window.location.href);
      expect(toast()?.textContent).toBe("Link copied");
    });

    it("copies the link to the clipboard without native sharing", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("clipboard", { writeText });

      await uiToggles.shareLink();

      expect(writeText).toHaveBeenCalledWith(window.location.href);
      expect(toast()?.textContent).toBe("Link copied");
    });

    /** The link a copied link resolves to (state/shareToken.ts) */
    const resolvedLink = (copied: string): URLSearchParams => {
      const url = new URL(copied);
      expect([...url.searchParams.keys()]).toEqual([SHARE_TOKEN_PARAM]);
      return unpackShareToken(url.searchParams.get(SHARE_TOKEN_PARAM)!)!;
    };

    it("packs the whole view into one token", async () => {
      window.history.replaceState(null, "", "/?debug=true&y=2025");
      const writeText = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("clipboard", { writeText });
      app.isolateSelection = false;
      app.stateManager.flush.mockReturnValue({
        schemaVersion: 4,
        selectedYear: "2025",
        selectedPathIds: [365, 69],
        center: { lat: 50, lng: 8 },
        zoom: 10,
        bearing: -40,
        pitch: 30,
      });

      await uiToggles.shareLink();

      const copied = writeText.mock.calls[0]![0] as string;
      const url = new URL(copied);
      expect(url.origin + url.pathname).toBe(window.location.origin + "/");
      expect(copied.length).toBeLessThan(
        window.location.origin.length + "/?c=".length + 30,
      );
      // The view, without debug and without the intro of share mode
      expect(resolvedLink(copied).toString()).toBe(
        "y=2025&p=1x%2Ca5&sv=4&lat=50.000000&lng=8.000000&z=10.00&b=-40&t=30",
      );
    });

    describe("with the page whose link preview shows the view", () => {
      /** Copy the link of a view, with flight 365 in the data */
      const copied = async (state: Partial<SavedState>): Promise<URL> => {
        window.history.replaceState(null, "", "/flights/?y=2025");
        const writeText = vi.fn().mockResolvedValue(undefined);
        defineNavigatorProperty("clipboard", { writeText });
        app.isolateSelection = false;
        app.currentData = {
          path_info: [{ id: 365, year: 2025 }],
          path_segments: [],
        };
        app.stateManager.flush.mockReturnValue({
          schemaVersion: 4,
          selectedYear: "2025",
          ...state,
        });
        await uiToggles.shareLink();
        return new URL(writeText.mock.calls[0]![0] as string);
      };

      it("is the flight's for one selected, with the view in the token", async () => {
        const url = await copied({ selectedPathIds: [365], zoom: 10 });
        expect(url.pathname).toBe("/flights/f/a5.html");
        const link = resolvedLink(url.href);
        expect(link.get("p")).toBe("a5");
        expect(link.get("z")).toBe("10.00");
      });

      it("is the year's with nothing selected", async () => {
        const url = await copied({ zoom: 10 });
        expect(url.pathname).toBe("/flights/y/2025.html");
        expect(resolvedLink(url.href).get("z")).toBe("10.00");
      });

      it.each<[string, Partial<SavedState>]>([
        ["all years", { selectedYear: "all" }],
        ["several flights", { selectedPathIds: [365, 69] }],
        ["a flight the data lacks", { selectedPathIds: [69] }],
      ])("is the map's own for %s", async (_view, state) => {
        const url = await copied(state);
        expect(url.pathname).toBe("/flights/");
        resolvedLink(url.href);
      });

      it("is the map's own for one aircraft, whose flights no page shows", async () => {
        app.selectedAircraft = "D-EXYZ";
        const url = await copied({ selectedAircraft: "D-EXYZ" });
        expect(url.pathname).toBe("/flights/");
        expect(resolvedLink(url.href).get("a")).toBe("D-EXYZ");
      });

      it("is not used without a token, which is all it passes on", async () => {
        const url = await copied({
          selectedPathIds: [365],
          // More than the token holds of an aircraft
          selectedAircraft: "x".repeat(300),
        });
        expect(url.pathname).toBe("/flights/");
        expect(url.searchParams.get("p")).toBe("a5");
      });
    });

    it("hands the clipboard the link with its token to come, in the moment of the press", async () => {
      // The token's code still on its way: the clipboard takes a promise of
      // the text, which Safari only takes in the task of the press
      let arrive!: () => void;
      resetExtrasLoader(
        () =>
          new Promise((resolve, reject) => {
            arrive = () => void importExtras().then(resolve, reject);
          }),
      );
      const items: { data: Record<string, Promise<Blob>> }[] = [];
      vi.stubGlobal(
        "ClipboardItem",
        class {
          constructor(readonly data: Record<string, Promise<Blob>>) {
            items.push(this);
          }
        },
      );
      const control = document.createElement("button");
      control.dataset["action"] = "shareLink";
      document.body.append(control);
      // As the browser's, done once it has the text
      const write = vi.fn(async ([item]: typeof items) => {
        await item!.data["text/plain"];
      });
      const writeText = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("clipboard", { write, writeText });
      window.history.replaceState(null, "", "/?y=2025");
      app.isolateSelection = false;
      app.stateManager.flush.mockReturnValue({
        schemaVersion: 4,
        selectedYear: "2025",
      });

      try {
        const done = uiToggles.shareLink();
        // Within the press, before the code has come
        expect(write).toHaveBeenCalledTimes(1);
        // The control says so once that takes a moment
        await vi.waitFor(() =>
          expect(control.getAttribute("aria-busy")).toBe("true"),
        );
        arrive();
        await done;
        expect(control.hasAttribute("aria-busy")).toBe(false);

        const text = await (await items[0]!.data["text/plain"]!).text();
        expect(resolvedLink(text).get("y")).toBe("2025");
        expect(writeText).not.toHaveBeenCalled();
        expect(toast()?.textContent).toBe("Link copied");
      } finally {
        control.remove();
        vi.unstubAllGlobals();
        resetExtrasLoader(importExtras);
        await loadExtras();
      }
    });

    it("copies the long link while the token's code is on its way, and fetches it", async () => {
      // The clipboard takes the link only in the moment of the press, which
      // waiting for the extras bundle would outlast in Safari
      const importer = vi.fn(() => new Promise<never>(() => {}));
      resetExtrasLoader(importer);
      window.history.replaceState(null, "", "/?y=2025");
      const writeText = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("clipboard", { writeText });
      app.isolateSelection = false;
      app.stateManager.flush.mockReturnValue({
        schemaVersion: 4,
        selectedYear: "2025",
      });

      try {
        await uiToggles.shareLink();

        expect(writeText).toHaveBeenCalledWith(window.location.href);
        expect(importer).toHaveBeenCalledTimes(1);
      } finally {
        resetExtrasLoader(importExtras);
        await loadExtras();
      }
    });

    /** The state a save in share mode writes, which the flush returns */
    const sharedState = (panels: boolean): SavedState => ({
      schemaVersion: 4,
      selectedYear: "2025",
      selectedPathIds: [365],
      isolateSelection: true,
      statsPanelVisible: panels,
      flightListVisible: panels,
    });

    it("marks a link copied in share mode to play the intro of its flights", async () => {
      window.history.replaceState(null, "", "/?y=2025&p=a5&sv=4");
      const writeText = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("clipboard", { writeText });

      await uiToggles.shareLink();
      app.isolateSelection = true;
      app.stateManager.flush.mockReturnValue(sharedState(false));
      await uiToggles.shareLink();

      expect(writeText.mock.calls[0]![0]).toBe(window.location.href);
      const copied = writeText.mock.calls[1]![0] as string;
      const url = new URL(copied);
      expect(url.origin + url.pathname).toBe(window.location.origin + "/");
      const link = resolvedLink(copied);
      expect(link.get("p")).toBe("a5");
      expect(link.get("i")).toBe("1");
      // The address bar never carries it
      expect(window.location.search).toBe("?y=2025&p=a5&sv=4");
    });

    it.each([true, false])(
      "leaves the statistics the sender has open out of a link to flights (share mode: %s)",
      async (isolateSelection) => {
        window.history.replaceState(null, "", "/?y=2025&p=a5&sv=4");
        const writeText = vi.fn().mockResolvedValue(undefined);
        defineNavigatorProperty("clipboard", { writeText });
        app.isolateSelection = isolateSelection;
        app.stateManager.flush.mockReturnValue({
          ...sharedState(true),
          isolateSelection,
          altitudeVisible: true,
        });

        await uiToggles.shareLink();

        const link = resolvedLink(writeText.mock.calls[0]![0] as string);
        const shared = parseUrlParams(link)!;
        expect(shared.statsPanelVisible).toBe(false);
        expect(link.has("l")).toBe(false);
        // The layers, share mode and its flights are what the link is for
        expect(shared.altitudeVisible).toBe(true);
        expect(shared.isolateSelection).toBe(isolateSelection);
        expect(shared.selectedPathIds).toEqual([365]);
      },
    );

    it("keeps the statistics in a link without flights, which may be to show them", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("clipboard", { writeText });
      app.isolateSelection = false;
      app.stateManager.flush.mockReturnValue({
        ...sharedState(true),
        isolateSelection: false,
        selectedPathIds: [],
      });

      await uiToggles.shareLink();

      const link = resolvedLink(writeText.mock.calls[0]![0] as string);
      expect(parseUrlParams(link)!.statsPanelVisible).toBe(true);
      expect(link.get("l")).toBe("1");
    });

    describe("on the start view", () => {
      /** The centre and zoom of the link copied of `state` */
      const viewOf = async (
        state: Partial<SavedState>,
      ): Promise<(string | null)[]> => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        defineNavigatorProperty("clipboard", { writeText });
        app.isolateSelection = !!state.isolateSelection;
        app.stateManager.flush.mockReturnValue({
          schemaVersion: 4,
          selectedYear: "2025",
          selectedPathIds: [365],
          center: { lat: 50, lng: 8 },
          zoom: 7,
          ...state,
        });
        await uiToggles.shareLink();
        const link = resolvedLink(writeText.mock.calls[0]![0] as string);
        return ["lat", "lng", "z"].map((key) => link.get(key));
      };
      const start = ["50.000000", "8.000000", "7.00"];

      it("leaves the view out of a link to flights, which opens on them (regression)", async () => {
        app.isStartView.mockReturnValue(true);

        expect(await viewOf({})).toEqual([null, null, null]);
        // The map's own zoom, one below the link's
        expect(app.isStartView).toHaveBeenCalledWith({
          center: { lat: 50, lng: 8 },
          zoom: 6,
          bearing: 0,
          pitch: 0,
        });
      });

      it.each<[string, Partial<SavedState>]>([
        ["nothing selected", { selectedPathIds: [] }],
        ["share mode, whose intro starts from it", { isolateSelection: true }],
        [
          "a cross-section",
          { crossSectionLine: "51.50000,12.10000,51.60000,12.30000" },
        ],
      ])("keeps it with %s", async (_case, state) => {
        app.isStartView.mockReturnValue(true);

        expect(await viewOf(state)).toEqual(start);
      });

      it("keeps a view the sender moved to", async () => {
        app.isStartView.mockReturnValue(false);

        expect(await viewOf({})).toEqual(start);
      });
    });

    it("copies the long link in share mode where the token has no room", async () => {
      window.history.replaceState(null, "", "/?debug=true&y=2025&p=a5&sv=4");
      const writeText = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("clipboard", { writeText });
      app.isolateSelection = true;
      // More than the 255 bytes the token holds of an aircraft
      app.stateManager.flush.mockReturnValue({
        ...sharedState(false),
        selectedAircraft: "x".repeat(300),
      });

      await uiToggles.shareLink();

      const url = new URL(writeText.mock.calls[0]![0] as string);
      expect(url.origin + url.pathname).toBe(window.location.origin + "/");
      expect(url.searchParams.has(SHARE_TOKEN_PARAM)).toBe(false);
      expect(url.searchParams.get("a")).toBe("x".repeat(300));
      expect(url.searchParams.get("p")).toBe("a5");
      expect(url.searchParams.get("i")).toBe("1");
      // Nor debugging for whoever opens it
      expect(url.searchParams.has("debug")).toBe(false);
    });

    it("copies the long link of a selection the address has no room for", async () => {
      // StateManager.updateUrl left it out there
      window.history.replaceState(null, "", "/?y=2025");
      const writeText = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("clipboard", { writeText });
      app.isolateSelection = false;
      app.stateManager.flush.mockReturnValue({
        ...sharedState(false),
        isolateSelection: false,
        selectedPathIds: [365, 69],
        selectedAircraft: "x".repeat(300),
      });

      await uiToggles.shareLink();

      expect(writeText.mock.calls[0]![0]).toContain("&p=a5,1x&sv=4");
    });

    it("hands on the long link without debug or the fragment", async () => {
      window.history.replaceState(null, "", "/?debug=true&y=2025#top");
      const writeText = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("clipboard", { writeText });
      app.stateManager.flush.mockReturnValue({
        ...sharedState(false),
        selectedAircraft: "x".repeat(300),
      });

      await uiToggles.shareLink();

      const url = new URL(writeText.mock.calls[0]![0] as string);
      expect(url.searchParams.has(SHARE_TOKEN_PARAM)).toBe(false);
      expect(url.searchParams.has("debug")).toBe(false);
      expect(url.searchParams.get("y")).toBe("2025");
      expect(url.hash).toBe("");
    });

    it("marks the link of the share sheet in share mode as well", async () => {
      window.history.replaceState(null, "", "/?y=2025&p=a5&sv=4");
      setInnerWidth(390);
      const share = vi.fn().mockResolvedValue(undefined);
      defineNavigatorProperty("share", share);
      app.isolateSelection = true;
      app.stateManager.flush.mockReturnValue(sharedState(false));

      await uiToggles.shareLink();

      const { url } = share.mock.calls[0]![0] as { url: string };
      expect(resolvedLink(url).get("i")).toBe("1");
    });

    it("shows an error toast with the link to copy by hand when the clipboard is unavailable", async () => {
      await uiToggles.shareLink();

      expect(toast()?.dataset["message"]).toBe(COPY_FAILED_MESSAGE);
      const link = toast()?.querySelector<HTMLInputElement>(".toast-link");
      expect(link?.value).toBe(window.location.href);
      expect(link?.readOnly).toBe(true);
      expect(link?.getAttribute("aria-label")).toBe("Link");
      expect(toast()?.classList.contains("toast-error")).toBe(true);
      // After the message and Dismiss, so it wraps onto a line of its own
      expect(toast()?.lastElementChild).toBe(link);
    });

    it("selects the whole link when its field takes the focus", async () => {
      await uiToggles.shareLink();

      const link = toast()!.querySelector<HTMLInputElement>(".toast-link")!;
      link.focus();

      expect(document.activeElement).toBe(link);
      expect(link.selectionStart).toBe(0);
      expect(link.selectionEnd).toBe(link.value.length);
    });

    it("selects the whole link again as a click or a tap lets go", async () => {
      await uiToggles.shareLink();

      const link = toast()!.querySelector<HTMLInputElement>(".toast-link")!;
      link.focus();
      // The caret a click places, which undoes the selection of the focus
      link.setSelectionRange(3, 3);
      const up = new Event("pointerup", { cancelable: true });
      link.dispatchEvent(up);

      expect(up.defaultPrevented).toBe(true);
      expect(link.selectionStart).toBe(0);
      expect(link.selectionEnd).toBe(link.value.length);
    });

    it("replaces the toast of an earlier failure, and reads out no link", async () => {
      vi.useFakeTimers();
      try {
        await uiToggles.shareLink();
        window.history.replaceState(null, "", "/?y=2024");
        await uiToggles.shareLink();
        vi.advanceTimersByTime(1000);
      } finally {
        vi.useRealTimers();
      }

      const toasts = document.querySelectorAll(".toast-notification");
      expect(toasts).toHaveLength(1);
      expect(
        toasts[0]!.querySelector<HTMLInputElement>(".toast-link")?.value,
      ).toBe(window.location.href);
      const alert = document.body.querySelector("[role=alert]");
      expect(alert).not.toBeNull();
      expect(alert!.textContent).not.toContain("http");
    });

    it("hands the long link to copy by hand when the clipboard refuses the one to come", async () => {
      // The token's code still on its way, which may never come
      resetExtrasLoader(() => new Promise<never>(() => {}));
      vi.stubGlobal(
        "ClipboardItem",
        class {
          constructor(readonly data: Record<string, Promise<Blob>>) {}
        },
      );
      const write = vi.fn().mockRejectedValue(new Error("denied"));
      defineNavigatorProperty("clipboard", { write });
      window.history.replaceState(null, "", "/?y=2025");
      app.isolateSelection = false;
      app.stateManager.flush.mockReturnValue({
        schemaVersion: 4,
        selectedYear: "2025",
      });

      try {
        await uiToggles.shareLink();

        expect(write).toHaveBeenCalledTimes(1);
        expect(
          toast()?.querySelector<HTMLInputElement>(".toast-link")?.value,
        ).toBe(window.location.href);
      } finally {
        vi.unstubAllGlobals();
        resetExtrasLoader(importExtras);
        await loadExtras();
      }
    });
  });
});
