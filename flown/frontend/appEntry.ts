/**
 * Entry point of the first visit (mapApp.bundle.js).
 *
 * The app itself is mapApp.ts, which starts itself once the page has set
 * its configuration. Every lazy entry point imports it as well, so all of
 * it lands in shared.bundle.js (see features.ts), and this bundle only
 * imports that chunk. It is a module of its own rather than mapApp.ts
 * because an entry point re-exports everything its module exports: the
 * page loads the bundle as a plain module script and nothing imports from
 * it, so those names would be bytes of the first visit for nothing.
 */
import "./mapApp";
