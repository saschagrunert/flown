// Sends a link preview page on to the map. previews.py writes this script into
// each of those pages and into 404.html, without the comments, and allows it
// there by its hash: loaded as a file of its own it could fail to arrive, and
// a copied link then stayed on the page. Such a link brings its view as a token
// (state/shareToken.ts), which goes along; without one the page's own link
// says where to.
(() => {
  // A host answers with 404.html at any address, and the map is one directory
  // up from the previews alone: elsewhere the page stays, with its link
  if (!/\/[fy]\/[^/]+$/.test(location.pathname)) return;
  const token = new URLSearchParams(location.search).get("c");
  location.replace(
    token ? `../?c=${encodeURIComponent(token)}` : document.links[0].href,
  );
})();
