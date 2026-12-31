"""Size budgets of the stylesheets that ship with the generated site.

The JavaScript bundles have their budgets in build.js, which every production
build enforces. The stylesheets are minified by the Python side instead (see
``site_assets._copy_and_minify_css``), and failing a user's site generation
over a project policy would be the wrong place for it, so their budgets are a
test: it fails in CI on a regression and leaves ``flown`` itself alone.

The measurement goes through site_assets rather than minifying the sources
here, so that the budgets keep covering the files the site actually serves
however the generator produces them.

Raise a budget on purpose when a change needs the room, not to make the suite
pass. They are separate on purpose: only styles.css is on the critical path,
so room taken there is not the same as room taken in features.css or
wrapped.css.
"""

import gzip

import pytest

from flown.site_assets import CSS_FILES, STATIC_DIR, _copy_and_minify_css

# Bytes of each minified stylesheet as the generator writes it into a site.
#
# styles.css is what every visit loads before the map can be drawn. The others
# come with their lazy bundles, so they are the more forgiving: features.css
# with the replays, the profile, the cross-section and the tour, wrapped.css
# with Wrapped, the statistics panel and the flight list, search.css and
# local.css with the panels of the search and of Your flights, phone.css with
# the phone's bar and sheet, and extras.css with the airport popup's list of
# flights. How a budget is raised, and where the history of each is kept, is in
# doc/development/budgets.md.
STYLESHEET_BUDGET_BYTES = {
    "styles.css": 49 * 1024,
    "features.css": 24 * 1024,
    "wrapped.css": int(31.25 * 1024),
    "search.css": int(5.75 * 1024),
    "local.css": int(6.5 * 1024),
    "phone.css": int(9.5 * 1024),
    "extras.css": int(1.5 * 1024),
}

# The same sheets gzipped at level 9, as build.js measures the bundles: the
# raw budget rewards what saves bytes by compressing worse, and a visit
# downloads the compressed sheet. About 5 % of room over the size when a budget
# is set.
STYLESHEET_GZIP_BUDGET_BYTES = {
    "styles.css": int(9.75 * 1024),
    "features.css": int(4.5 * 1024),
    "wrapped.css": int(5.875 * 1024),
    "search.css": int(1.375 * 1024),
    "local.css": int(1.625 * 1024),
    "phone.css": int(2.375 * 1024),
    "extras.css": int(0.625 * 1024),
}


@pytest.fixture(scope="module")
def minified_stylesheets(tmp_path_factory):
    out = tmp_path_factory.mktemp("site")
    _copy_and_minify_css(out, STATIC_DIR)
    return {name: (out / name).read_bytes() for name in CSS_FILES}


@pytest.fixture(scope="module")
def stylesheet_sizes(minified_stylesheets):
    return {name: len(css) for name, css in minified_stylesheets.items()}


def test_every_stylesheet_has_a_budget():
    """A new stylesheet is measured rather than quietly shipping unbounded."""
    assert set(CSS_FILES) == set(STYLESHEET_BUDGET_BYTES)
    assert set(CSS_FILES) == set(STYLESHEET_GZIP_BUDGET_BYTES)


@pytest.mark.parametrize("name", CSS_FILES)
def test_stylesheet_is_within_budget(name, stylesheet_sizes):
    size = stylesheet_sizes[name]
    budget = STYLESHEET_BUDGET_BYTES[name]

    assert size <= budget, (
        f"{name} minifies to {size:,} bytes, over the {budget:,} byte "
        f"budget in {__file__}"
    )


@pytest.mark.parametrize("name", CSS_FILES)
def test_stylesheet_is_within_gzip_budget(name, minified_stylesheets):
    size = len(gzip.compress(minified_stylesheets[name], compresslevel=9))
    budget = STYLESHEET_GZIP_BUDGET_BYTES[name]

    assert size <= budget, (
        f"{name} gzips to {size:,} bytes, over the {budget:,} byte budget in {__file__}"
    )
