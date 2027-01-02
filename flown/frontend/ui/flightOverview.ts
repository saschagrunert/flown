/** The totals on the map share the flight list's cached per-path figures. */
import type { MapApp } from "../mapApp";
import { datasetIndex, shownSelection } from "../calculations/datasetIndex";
import { flightTotals } from "../calculations/flightTotals";
import { NAUTICAL_MILES_TO_KM } from "../utils/constants";
import { formatNumber } from "../utils/formatters";
import { formatFlightTime } from "../utils/statsFormat";
import { pluralFlights } from "../utils/htmlGenerators";

export function followFlightOverview(app: MapApp): void {
  const summaries = document.querySelectorAll<HTMLElement>(".overview-data");
  if (!summaries.length) return;
  const refresh = (): void => {
    const data = app.currentData;
    const view =
      data && datasetIndex(data).filter(app.selectedYear, app.selectedAircraft);
    const selection = shownSelection(app);
    const paths =
      view &&
      (app.selectedPathIds.size
        ? view.paths.filter((path) => selection.has(path.id))
        : view.paths);
    for (const summary of summaries) summary.hidden = !paths?.length;
    if (!data || !paths?.length) return;
    const totals = flightTotals(data);
    let seconds = 0;
    let km = 0;
    let timed = 0;
    const airports = new Set<string>();
    for (const path of paths) {
      const flight = totals.get(path.id);
      seconds += flight?.seconds ?? 0;
      km += flight?.km ?? 0;
      if (flight?.seconds) timed++;
      if (path.start_airport) airports.add(path.start_airport);
      if (path.end_airport) airports.add(path.end_airport);
    }
    const distance = formatNumber(km / NAUTICAL_MILES_TO_KM) + " NM";
    // What the figures are of, which read as those of the whole site: the
    // year and the aircraft filtered by. The phone's pill has room for one of
    // them: the aircraft, which leaves out more and shows nowhere else there.
    // A selection has its chip.
    const year = app.selectedYear;
    const all = year === "all";
    const selected = app.selectedPathIds.size > 0;
    const aircraft =
      selected || app.selectedAircraft === "all" ? "" : app.selectedAircraft;
    // The flights of a link are not the visitor's selection
    const picked = app.stateManager?.received ? ", shared" : ", selected";
    const scope = selected ? picked : all ? ", all years" : " " + year;
    const phoneScope = aircraft || (all ? "" : year);
    // Beside a count of all the flights, the time of some of them says so
    const count =
      pluralFlights(paths.length) +
      (seconds && timed < paths.length
        ? ", " + formatNumber(timed) + " timed"
        : "");
    const fields =
      formatNumber(airports.size) +
      (airports.size === 1 ? " airport" : " airports");
    // The visitor's own are named, for the site's to be told from them
    const figure = app.config.localFlights
      ? "Your flights"
      : seconds
        ? "Flight time"
        : "Distance";
    for (const summary of summaries) {
      const phone = summary.parentElement?.id === "phone-summary";
      // On its own, as the plain columns leave it out (see styles.css)
      const plane = document.createElement("span");
      plane.className = "overview-aircraft";
      plane.textContent = aircraft && " · " + aircraft;
      summary
        .querySelector(".overview-label")!
        .replaceChildren(new Text(figure + scope), plane);
      summary.querySelector(".overview-time")!.textContent = seconds
        ? formatFlightTime(seconds)
        : distance;
      summary.querySelector(".overview-counts")!.textContent = [
        (phone && phoneScope ? phoneScope + ": " : "") + count,
        ...(!phone && seconds ? [distance] : []),
        fields,
      ].join(" · ");
    }
  };
  app.store.subscribeKeys(
    [
      "currentData",
      "selectedYear",
      "selectedAircraft",
      "selectedPathIds",
      "isolateSelection",
    ],
    refresh,
  );
  refresh();
}
