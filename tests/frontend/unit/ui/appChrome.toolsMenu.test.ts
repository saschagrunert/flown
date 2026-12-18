/**
 * The Tools popover, a <details>, closes as a tool is picked, on a press
 * outside it and on Escape (setupButtonSync in ui/appChrome.ts)
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupButtonSync } from "../../../../flown/frontend/ui/appChrome";
import { asMapApp, createMockApp } from "../../testHelpers";

let controller: AbortController;
let menu: HTMLDetailsElement;
let summary: HTMLElement;
let tool: HTMLButtonElement;

beforeEach(() => {
  document.body.innerHTML =
    '<button id="outside"></button>' +
    '<details id="tools-menu" open><summary>Tools</summary>' +
    '<div class="control-row"><button id="cross-section-btn">' +
    '<span class="control-label">Cross-section</span></button></div>' +
    "</details>";
  menu = document.getElementById("tools-menu") as HTMLDetailsElement;
  summary = menu.querySelector("summary")!;
  tool = document.getElementById("cross-section-btn") as HTMLButtonElement;
  controller = new AbortController();
  setupButtonSync(asMapApp(createMockApp({ signal: controller.signal })));
});

afterEach(() => {
  controller.abort();
  document.body.replaceChildren();
});

describe("Tools menu", () => {
  it("closes as one of its tools is picked", () => {
    tool.querySelector("span")!.click();
    expect(menu.open).toBe(false);
  });

  it("closes on a press outside it, and stays open on one inside", () => {
    tool.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(menu.open).toBe(true);
    document
      .getElementById("outside")!
      .dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(menu.open).toBe(false);
  });

  it("closes on Escape and hands the focus back to its summary", () => {
    tool.focus();
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    tool.dispatchEvent(escape);
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(summary);
    // Taken, so a tool that runs does not end on the same press
    expect(escape.defaultPrevented).toBe(true);
  });

  it("closes on Escape from nowhere, before the page's handlers", () => {
    // A handler the page put on before the menu's, as the app's managers
    // are (initializeManagers): the menu captures the event first
    controller.abort();
    controller = new AbortController();
    let seen: boolean | undefined;
    document.addEventListener(
      "keydown",
      (event) => (seen = event.defaultPrevented),
      { signal: controller.signal },
    );
    setupButtonSync(asMapApp(createMockApp({ signal: controller.signal })));
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(escape);
    expect(menu.open).toBe(false);
    expect(seen).toBe(true);
    expect(document.activeElement).toBe(summary);
  });

  it("closes as the focus leaves it", () => {
    tool.focus();
    document.getElementById("outside")!.focus();
    expect(menu.open).toBe(false);
  });

  it("leaves an Escape from a field elsewhere to that field", () => {
    const outside = document.getElementById("outside")!;
    outside.focus();
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    outside.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(outside);
  });

  it("hands the focus to its summary when a tool keeps it", async () => {
    tool.focus();
    tool.click();
    await Promise.resolve();
    expect(document.activeElement).toBe(summary);
  });

  it("leaves the focus where a tool moved it", async () => {
    const panel = document.getElementById("outside")!;
    tool.addEventListener("click", () => panel.focus());
    tool.focus();
    tool.click();
    await Promise.resolve();
    expect(document.activeElement).toBe(panel);
  });

  it("leaves an Escape alone while it is closed", () => {
    menu.open = false;
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    summary.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
  });

  it("stops listening with the app", () => {
    controller.abort();
    tool.click();
    expect(menu.open).toBe(true);
  });
});
