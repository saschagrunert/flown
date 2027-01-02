/**
 * What says for as long as the page shows a visitor's flights that they are
 * theirs, with the way back to the site's. A return visit opens on them, and
 * nothing said so but the ring round a button of the toolbar, which a phone
 * has in its More sheet. It stands where the count of a selection does, and
 * gives way to that and to what takes the map (local.css).
 */
import type { MapApp } from "../mapApp";
import { askReopen, LOCAL_FLIGHTS_KEY } from "../state/localFlags";
import { storeFlag } from "../utils/storedFlag";
import { localPanel, toggleLocalFlights } from "./localFlights";

export const LOCAL_CUE_ID = "local-cue";

/** @param showSite - The page again, which starts on the site's flights */
export function showLocalCue(app: MapApp, showSite: () => void): void {
  const cue = document.createElement("div");
  cue.id = LOCAL_CUE_ID;
  const back = document.createElement("button");
  back.type = "button";
  back.className = "btn-surface";
  back.textContent = "Show the site's";
  back.title = "Show the site's flights; yours are kept in this browser";
  back.setAttribute("aria-label", back.title);
  back.addEventListener("click", () => {
    const panel = localPanel();
    // The reload would lose a drop that is being kept or built: the panel
    // says what runs, and has the same way back
    if (panel?.busy) {
      if (!panel.isOpen()) toggleLocalFlights(app);
      return;
    }
    // As the panel's own way back, which opens it there with the way to
    // the visitor's flights
    storeFlag(LOCAL_FLIGHTS_KEY, false);
    askReopen();
    showSite();
  });
  cue.append(new Text("Your flights"), back);
  const chip = document.getElementById("selection-chip");
  if (chip) chip.before(cue);
  else document.body.append(cue);
  app.signal.addEventListener("abort", () => cue.remove(), { once: true });
}
