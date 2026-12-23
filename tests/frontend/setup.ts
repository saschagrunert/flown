/**
 * What every unit test starts from (vitest.config.js, setupFiles)
 */
import { afterEach, beforeEach } from "vitest";
import fc from "fast-check";

// The property tests (fast-check) as tests/conftest.py runs Hypothesis: CI
// replays the same examples on every run, from a fixed seed, so one drawn
// there by chance cannot fail a pull request that did not touch the code it
// found wrong, or hold back the flights of a push to main. The weekly
// properties job of test.yml draws new ones (FLOWN_HYPOTHESIS_EXPLORE=1),
// ten times as many for a test that sets no number of its own; a failure
// prints the seed and path that replay it. A local run draws new ones every
// time.
if (process.env["FLOWN_HYPOTHESIS_EXPLORE"] === "1") {
  fc.configureGlobal({ numRuns: 1000 });
} else if (process.env["CI"] || process.env["GITHUB_ACTIONS"]) {
  fc.configureGlobal({ seed: 20261016 });
}

// No media queries. jsdom has them since 31.1, but answers for a screen of
// its own that does not follow the window a test sizes, so utils/device.ts
// would not see the phone layout. A test that asks one stubs matchMedia.
Reflect.deleteProperty(window, "matchMedia");

// A mouse. jsdom's window has `ontouchstart`, which makes the page take the
// device for a touch screen (utils/device.ts): the tooltips would not open,
// and a flight a test picks would bring on the tip of the 3D view, with its
// timer and listeners (ui/mapOrientation.ts). A test that wants a finger
// sets it, or mocks isTouchDevice.
//
// No stored settings either: one jsdom serves every file of a worker
// (vmThreads), so what a test stored (the tip of the 3D view offered, a
// panel left open) was there for whichever file the shuffle ran next. Nor
// the marks the app leaves on the page: under the "flights-failed" of an
// earlier file the presses of the next were refused.
beforeEach(() => {
  for (const { attributes } of [document.documentElement, document.body]) {
    while (attributes.length) attributes.removeNamedItem(attributes[0]!.name);
  }
  delete (window as { ontouchstart?: unknown }).ontouchstart;
  localStorage.clear();
  sessionStorage.clear();
});

// A page that adds its text as nodes. `append` and the like take strings as
// well, but browser extensions wrap them for elements alone: one that read
// `element.nodeName.toLowerCase()` of each threw at a plain string, and the
// Layers and More sheets stayed shut in Safari on an iPhone.
for (const { prototype } of [
  Element,
  CharacterData,
  Document,
  DocumentFragment,
]) {
  const methods = prototype as unknown as Record<
    string,
    ((...nodes: unknown[]) => unknown) | undefined
  >;
  for (const name of [
    "append",
    "prepend",
    "before",
    "after",
    "replaceWith",
    "replaceChildren",
  ]) {
    const native = methods[name];
    if (!native) continue;
    methods[name] = function (this: unknown, ...nodes: unknown[]) {
      for (const node of nodes) {
        if (!(node instanceof Node)) {
          throw new TypeError(
            `${name}(${JSON.stringify(node)}): pass new Text(…), see tests/frontend/setup.ts`,
          );
        }
      }
      return native.apply(this, nodes);
    };
  }
}

// No toasts or live regions of the test before. The toasts stack in one
// container, so a test that read the first toast read an older one, and
// utils/toast.ts keeps the write still to come with each live region: a
// new region starts without one.
afterEach(() => {
  for (const id of ["toast-stack", "toast-status", "toast-alert"]) {
    document.getElementById(id)?.remove();
  }
});

// jsdom lays nothing out and lacks it
Element.prototype.scrollIntoView ??= () => {};
