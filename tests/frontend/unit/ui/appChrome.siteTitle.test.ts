/**
 * The name the owner gave the site (--site-title), by the brand
 * (setupButtonSync in ui/appChrome.ts)
 */
import { afterEach, describe, expect, it } from "vitest";
import { setupButtonSync } from "../../../../flown/frontend/ui/appChrome";
import { asMapApp, createMockApp } from "../../testHelpers";

const controller = new AbortController();
afterEach(() => {
  document.body.replaceChildren();
});

function start(siteTitle: string): void {
  document.body.innerHTML =
    '<div class="control-group"><div class="control-row">' +
    '<span class="brand-name">Flown</span></div></div>' +
    '<button id="phone-brand" aria-label="Flown search for an airport or place">' +
    '<span class="brand-name">Flown</span></button>';
  const app = createMockApp({ signal: controller.signal });
  Object.assign(app.pathSelection, { siteTitle });
  setupButtonSync(asMapApp(app));
}

describe("the site's title", () => {
  it("stands under the search of the columns and under the phone's brand", () => {
    start("Flights from EDAQ");
    expect(
      document.querySelector(".control-group > .site-title")!.textContent,
    ).toBe("Flights from EDAQ");
    const phone = document.getElementById("phone-brand")!;
    expect(phone.textContent).toBe("FlownFlights from EDAQ");
    expect(phone.getAttribute("aria-label")).toBe(
      "Flown Flights from EDAQ: search for an airport or place",
    );
  });

  it("is not there on a site without one of its own", () => {
    start("Flown");
    expect(document.querySelector(".site-title")).toBeNull();
    expect(
      document.getElementById("phone-brand")!.getAttribute("aria-label"),
    ).toBe("Flown search for an airport or place");
  });
});
