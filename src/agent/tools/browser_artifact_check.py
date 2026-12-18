"""Loads an artifact on the browser worker the way the chat shows it, and tests it.

Runs on the worker thread (BrowserWorker._do_artifact_check). The page is the
built artifact frame (src/artifact/frame.ts, the same bundle the chat's
sandboxed iframe runs) served from static/assets at a made-up origin, in a
throwaway context where every other request is aborted: the artifact cannot
reach the network or the app. The frame gets the artifact's HTML through its
own mp:init message, reports script errors as mp:error, and the probe then
clicks each tab and checks that something on the page changed.
"""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING, TypedDict, cast
from urllib.parse import urlparse

from src.utils.assets import collect_entry_css

if TYPE_CHECKING:
    from playwright.sync_api import Browser, Route

STATIC_DIR = Path(__file__).resolve().parents[3] / "static"
_FRAME_ENTRY = "src/artifact/frame.ts"
_ORIGIN = "https://artifact-check.invalid"

# The chat waits for mp:rendered too; a page this slow is reported as such
RENDER_TIMEOUT_MS = 5000
# Timers and first paints after the load events
SETTLE_MS = 300
TAB_SETTLE_MS = 120
MAX_TABS = 12
MAX_ERRORS = 5
# About a wide chat column
VIEWPORT_WIDTH_PX = 900
VIEWPORT_HEIGHT_PX = 1000

_LOAD_JS = """
([html, timeoutMs]) => new Promise((resolve) => {
  window.__checkErrors = [];
  addEventListener('message', (event) => {
    const data = event.data;
    if (data && data.type === 'mp:error') window.__checkErrors.push(String(data.message));
    if (data && data.type === 'mp:rendered') resolve(true);
  });
  window.postMessage({ type: 'mp:init', html, theme: 'light', state: null }, '*');
  setTimeout(() => resolve(false), timeoutMs);
})
"""

# Tabs: role=tab, or buttons/links/list items marked as tabs by class or data.
# A tab works when, after its click, the page's text or anything outside its
# own tab strip (panels shown, hidden, restyled) is different.
_PROBE_JS = """
async ([maxTabs, settleMs]) => {
  const shown = (el) => el.getClientRects().length > 0;
  // A strip of like buttons (filter pills, view switches): three or more
  // sibling buttons sharing a class, one of them already marked as the
  // chosen one (quiz answers, which start unmarked, are not tabs)
  const STATE = /^(active|selected|current|is-active|on)$/i;
  const chosen = (el) =>
    [...el.classList].some((c) => STATE.test(c)) ||
    el.getAttribute('aria-pressed') === 'true' ||
    el.getAttribute('aria-selected') === 'true';
  const grouped = (el) => {
    if (!el.matches('button') || !el.parentElement) return false;
    const own = [...el.classList].filter((c) => !STATE.test(c));
    const like = [...el.parentElement.children].filter(
      (sib) => sib.matches('button') && own.some((c) => sib.classList.contains(c))
    );
    return like.length >= 3 && like.some(chosen);
  };
  const tabLike = (el) =>
    el.matches('[role=tab], [data-tab]') ||
    /(^|[-_ ])tab/i.test(el.className) ||
    (/(^|[-_ ])tabs?($|[-_ ])/i.test(el.parentElement?.className || '') && el.matches('button, a, li')) ||
    grouped(el);
  // A link to a section that is already shown scrolls; it is not a tab
  const scrolls = (href) => href.length > 1 && document.getElementById(href.slice(1))?.getClientRects().length > 0;
  const clickable = (el) => {
    if (!el.matches('a[href]')) return true;
    const href = el.getAttribute('href');
    return href.startsWith('javascript:') || (href.startsWith('#') && !scrolls(href));
  };
  const selected = (el) =>
    el.getAttribute('aria-selected') === 'true' || /(^|[-_ ])(active|selected|current)($|[-_ ])/i.test(el.className);
  const state = (strip) => {
    const parts = [document.body.innerText];
    for (const el of document.body.querySelectorAll('*')) {
      if (strip.contains(el) || el.contains(strip)) continue;
      parts.push(`${el.className}|${el.hidden}|${el.getAttribute('style')}|${el.getAttribute('aria-hidden')}`);
    }
    return parts.join('\\n');
  };
  const label = (el) => (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 40);
  const tabs = [...document.body.querySelectorAll('button, a, li, [role=tab], [data-tab]')]
    .filter((el) => tabLike(el) && clickable(el) && shown(el))
    .slice(0, maxTabs);
  const settle = () => new Promise((resolve) => setTimeout(resolve, settleMs));
  // Whether clicking `tab` changes the page now
  const changes = async (tab) => {
    const strip = tab.closest('[role=tablist]') || tab.parentElement || tab;
    const before = state(strip);
    tab.click();
    await settle();
    return state(strip) !== before;
  };
  const dead = [];
  for (const [i, tab] of tabs.entries()) {
    if (selected(tab) || (await changes(tab))) continue;
    // Its view may simply be the one showing (a first tab not marked
    // active): only a tab that changes nothing after another one is dead
    const other = tabs[(i + 1) % tabs.length];
    if (other === tab) continue;
    other.click();
    await settle();
    if (!(await changes(tab))) dead.push(label(tab));
  }
  return { tabs: tabs.length, dead };
}
"""


class _Probe(TypedDict):
    tabs: int
    dead: list[str]


class ArtifactFindings(TypedDict):
    """What loading an artifact showed."""

    rendered: bool
    errors: list[str]
    tabs: int
    dead: list[str]
    requests_blocked: int
    ms: int


def frame_page(static_dir: Path) -> str | None:
    """The artifact frame's HTML from the build, or None when it is not built."""
    try:
        manifest = json.loads((static_dir / "assets" / ".vite" / "manifest.json").read_text())
    except OSError, ValueError:
        return None
    entry = manifest.get(_FRAME_ENTRY, {})
    if not entry.get("file"):
        return None
    css = "".join(
        f'<link rel="stylesheet" href="/static/assets/{name}">'
        for name in collect_entry_css(manifest, _FRAME_ENTRY)
    )
    return (
        '<!DOCTYPE html><html lang="en" data-theme="light"><head><meta charset="UTF-8">'
        f'{css}<script type="module" src="/static/assets/{entry["file"]}"></script>'
        "</head><body></body></html>"
    )


def _serve(static_dir: Path, page_html: str, counts: dict[str, int]) -> Callable[[Route], None]:
    """The context's route handler: the frame and its assets, nothing else."""
    assets = (static_dir / "assets").resolve()

    def handle(route: Route) -> None:
        url = urlparse(route.request.url)
        if f"{url.scheme}://{url.netloc}" != _ORIGIN:
            counts["blocked"] += 1
            route.abort()
            return
        if url.path == "/":
            route.fulfill(body=page_html, content_type="text/html")
            return
        name = url.path.removeprefix("/static/assets/")
        path = (assets / name).resolve()
        if name != url.path and path.is_relative_to(assets) and path.is_file():
            route.fulfill(path=str(path))
        else:
            route.abort()

    return handle


def run_artifact_check(
    browser: Browser, html: str, static_dir: Path = STATIC_DIR
) -> ArtifactFindings:
    """Load `html` in the frame and probe it: errors, tabs, dead tabs."""
    page_html = frame_page(static_dir)
    if page_html is None:
        raise FileNotFoundError("The artifact frame is not built")
    started = time.monotonic()
    counts = {"blocked": 0}
    context = browser.new_context(
        viewport={"width": VIEWPORT_WIDTH_PX, "height": VIEWPORT_HEIGHT_PX}, service_workers="block"
    )
    try:
        context.route("**/*", _serve(static_dir, page_html, counts))
        page = context.new_page()
        page.set_default_timeout(RENDER_TIMEOUT_MS)
        crashes: list[str] = []
        page.on("pageerror", lambda error: crashes.append(str(error)))
        page.goto(f"{_ORIGIN}/")
        rendered = bool(page.evaluate(_LOAD_JS, [html, RENDER_TIMEOUT_MS]))
        page.wait_for_timeout(SETTLE_MS)
        probe = _Probe(tabs=0, dead=[])
        if rendered:
            probe = cast("_Probe", page.evaluate(_PROBE_JS, [MAX_TABS, TAB_SETTLE_MS]))
        reported = cast("list[str]", page.evaluate("window.__checkErrors"))
    finally:
        context.close()
    # The frame reports uncaught errors itself; a crash it missed still counts
    errors = list(dict.fromkeys([*reported, *(c for c in crashes if c not in str(reported))]))
    return {
        "rendered": rendered,
        "errors": errors[:MAX_ERRORS],
        "tabs": probe["tabs"],
        "dead": probe["dead"],
        "requests_blocked": counts["blocked"],
        "ms": round((time.monotonic() - started) * 1000),
    }
