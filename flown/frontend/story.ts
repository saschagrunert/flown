/**
 * Entry point of the lazily loaded story bundle.
 *
 * Wrapped as a set of pictures in the format of a phone's stories: what
 * each says (features/story.ts), the canvases they are drawn on
 * (ui/storyArt.ts) and the view of the dialog that shows them and hands
 * them over (ui/storyViewer.ts). A year is turned into a story once, if at
 * all, and drawing it is as much code as a quarter of Wrapped, so the
 * Wrapped bundle fetches this one when Story is pressed
 * (WrappedManager.openStory). The view is styled by wrapped.css, which is
 * there before the button is.
 * Whatever it uses has to be the app's or its own, as for the search (see
 * search.ts): a module it shared with another lazy bundle alone would get
 * a chunk of its own, which the site does not publish. So the dialog hands
 * it what it knows of the year (StoryInput), and the few lines of
 * ui/mapExport.ts it needs are its own.
 *
 * The app is imported for the bundler's sake: see features.ts.
 */
import "./mapApp";
export { showStory } from "./ui/storyViewer";

/**
 * The build this bundle belongs to, which the app compares with its own
 * (services/featureLoader.ts): a page open over a deploy gets this file of
 * the new build, next to the old build's shared.bundle.js
 */
export const BUILD = typeof __BUILD__ === "string" ? __BUILD__ : undefined;

/** What the bundle hands the app: every export of this module */
export type StoryModule = typeof import("./story");
