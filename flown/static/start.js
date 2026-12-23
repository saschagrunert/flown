// What the page says when the app never starts: map_template.html loads this
// ahead of the app's module, as a script of its own, since it runs where the
// module does not. A copy of this file is published as it is. When it does not
// arrive itself, the stylesheet has a word of its own (#stall-hint).
(() => {
  // A browser runs no module script of a page opened as a file. The
  // stylesheet shows #serve-hint then, unless a map is there after all.
  if (location.protocol === "file:") {
    document.body.classList.add("from-file");
    return;
  }
  // Like reportInitFailure in mapApp.ts, whose code is what is missing
  const fail = (message) => {
    // The first says what went wrong, and the app may have said it itself
    if (document.body.dataset.startFailure) return;
    document.body.dataset.startFailure = message;
    for (const control of document.querySelectorAll("[data-action]")) {
      control.setAttribute("aria-disabled", "true");
      control.title = message;
    }
    const notice = document.createElement("div");
    notice.className = "init-error";
    notice.setAttribute("role", "alert");
    const text = document.createElement("p");
    text.textContent = message;
    const reload = document.createElement("button");
    reload.type = "button";
    reload.className = "btn-surface control-btn";
    reload.textContent = "Reload";
    reload.addEventListener("click", () => location.reload());
    notice.append(text, reload);
    document.getElementById("map").replaceChildren(notice);
  };
  const notLoaded = () =>
    fail("The map could not be loaded. Check the connection.");
  // map_config.js did not load, and without it the module does nothing. Its
  // error event was before this script ran.
  if (!window.MAP_CONFIG) notLoaded();
  // The module or one it imports (shared.bundle.js, MapLibre) did not load
  document
    .querySelector('script[type="module"]')
    ?.addEventListener("error", notLoaded);
  // All of it came and did not run: a browser that cannot read it, or files
  // of two releases out of a cache. That is an error of the window and not of
  // the script element, where an error of any other script is one as well, so
  // it is told by what startApp in mapApp.ts leaves on the window at once. The
  // module has had its turn by this event.
  document.addEventListener("DOMContentLoaded", () => {
    if (!("mapApp" in window)) {
      fail("The map could not start. Reload the page, or update the browser.");
    }
  });
})();
