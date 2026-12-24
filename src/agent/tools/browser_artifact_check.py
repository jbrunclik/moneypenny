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
from typing import TYPE_CHECKING, TypedDict
from urllib.parse import urlparse

from src.utils.assets import collect_entry_css

if TYPE_CHECKING:
    from playwright.sync_api import Browser, Page, Route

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
# Clicking up to 12 tabs, each up to three times, at TAB_SETTLE_MS apiece
PROBE_TIMEOUT_MS = 5000
MAX_CANDIDATES = 400
_POLL_MS = 50
# About a wide chat column
VIEWPORT_WIDTH_PX = 900
VIEWPORT_HEIGHT_PX = 1000


# Tabs: role=tab, or buttons/links/list items marked as tabs by class or data.
# A tab works when, after its click, the page's text or anything outside its
# own tab strip (panels shown, hidden, restyled) is different.
_PROBE_JS = """
async (maxTabs, settleMs) => {
  const MAX_CANDIDATES = __MAX_CANDIDATES__, MAX_SIBLINGS = 200, MAX_STATE_ELEMENTS = 3000;
  const shown = (el) => el.getClientRects().length > 0;
  // A strip of like buttons (filter pills, view switches): three or more
  // sibling buttons sharing a class, one of them already marked as the
  // chosen one (quiz answers, which start unmarked, are not tabs)
  const STATE = /^(active|selected|current|is-active|on)$/i;
  const chosen = (el) =>
    [...el.classList].some((c) => STATE.test(c)) ||
    el.getAttribute('aria-pressed') === 'true' ||
    el.getAttribute('aria-selected') === 'true';
  // Worked out once per parent, over its first siblings only
  const groups = new Map();
  const grouped = (el) => {
    const parent = el.parentElement;
    if (!el.matches('button') || !parent) return false;
    if (!groups.has(parent)) {
      const buttons = [...parent.children].slice(0, MAX_SIBLINGS).filter((sib) => sib.matches('button'));
      const counts = new Map();
      for (const button of buttons) {
        for (const c of button.classList) if (!STATE.test(c)) counts.set(c, (counts.get(c) || 0) + 1);
      }
      const anyChosen = buttons.some(chosen);
      groups.set(parent, new Set([...counts].filter(([, n]) => n >= 3 && anyChosen).map(([c]) => c)));
    }
    const shared = groups.get(parent);
    return [...el.classList].some((c) => shared.has(c));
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
    for (const el of [...document.body.querySelectorAll('*')].slice(0, MAX_STATE_ELEMENTS)) {
      if (strip.contains(el) || el.contains(strip)) continue;
      parts.push(`${el.className}|${el.hidden}|${el.getAttribute('style')}|${el.getAttribute('aria-hidden')}`);
    }
    return parts.join('\\n');
  };
  const label = (el) => (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 40);
  const tabs = [...document.body.querySelectorAll('button, a, li, [role=tab], [data-tab]')]
    .slice(0, MAX_CANDIDATES)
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

# Runs with nothing awaited from Python: a page that hangs (a script looping
# forever) cannot block the worker thread, which only waits on its own clock
# for the reports the page sends through __checkReport.
_LOAD_JS = """
([html, settleMs, maxTabs, tabSettleMs]) => {
  const report = window.__checkReport;
  const probe = __PROBE__;
  addEventListener('message', (event) => {
    const data = event.data;
    if (data && data.type === 'mp:error') report('error', String(data.message).slice(0, 300));
    if (data && data.type === 'mp:rendered') {
      report('rendered', null);
      setTimeout(() => probe(maxTabs, tabSettleMs).then(
        (found) => report('probe', found),
        (error) => report('error', String(error).slice(0, 300)),
      ), settleMs);
    }
  });
  window.postMessage({ type: 'mp:init', html, theme: 'light', state: null }, '*');
}
"""


class _Probe(TypedDict):
    tabs: int
    dead: list[str]


class ArtifactFindings(TypedDict):
    """What loading an artifact showed."""

    rendered: bool
    probe_finished: bool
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


def _load_script() -> str:
    probe = _PROBE_JS.replace("__MAX_CANDIDATES__", str(MAX_CANDIDATES))
    return _LOAD_JS.replace("__PROBE__", probe.strip())


def _wait(page: Page, done: Callable[[], bool], timeout_ms: int) -> bool:
    """Wait for `done` on the worker's clock (the page may be hung)."""
    deadline = time.monotonic() + timeout_ms / 1000
    while not done():
        if time.monotonic() >= deadline:
            return False
        # Served by Playwright, not the page; the page's reports arrive meanwhile
        page.wait_for_timeout(_POLL_MS)
    return True


def run_artifact_check(
    browser: Browser, html: str, static_dir: Path = STATIC_DIR
) -> ArtifactFindings:
    """Load `html` in the frame and probe it: errors, tabs, dead tabs."""
    page_html = frame_page(static_dir)
    if page_html is None:
        raise FileNotFoundError("The artifact frame is not built")
    started = time.monotonic()
    counts = {"blocked": 0}
    errors: list[str] = []
    rendered: list[bool] = []
    probes: list[_Probe] = []

    def receive(kind: str, payload: object) -> None:
        if kind == "error" and len(errors) < MAX_ERRORS * 4:
            errors.append(str(payload)[:300])
        elif kind == "rendered":
            rendered.append(True)
        elif kind == "probe" and isinstance(payload, dict) and not probes:
            dead = payload.get("dead")
            tabs = payload.get("tabs")
            probes.append(
                _Probe(
                    tabs=tabs if isinstance(tabs, int) else 0,
                    # cut: any dead tab fails the check; the next run shows what is left
                    dead=[str(d)[:40] for d in dead[:MAX_TABS]] if isinstance(dead, list) else [],
                )
            )

    context = browser.new_context(
        viewport={"width": VIEWPORT_WIDTH_PX, "height": VIEWPORT_HEIGHT_PX}, service_workers="block"
    )
    try:
        context.route("**/*", _serve(static_dir, page_html, counts))
        page = context.new_page()
        page.set_default_timeout(RENDER_TIMEOUT_MS)
        page.on("pageerror", lambda error: errors.append(str(error)[:300]))
        page.expose_function("__checkReport", receive)
        page.goto(f"{_ORIGIN}/")
        # Returns at once: the frame takes the HTML in on its next task
        page.evaluate(_load_script(), [html, SETTLE_MS, MAX_TABS, TAB_SETTLE_MS])
        if _wait(page, lambda: bool(rendered), RENDER_TIMEOUT_MS):
            _wait(page, lambda: bool(probes), SETTLE_MS + PROBE_TIMEOUT_MS)
    finally:
        context.close()
    probe = probes[0] if probes else _Probe(tabs=0, dead=[])
    return {
        "rendered": bool(rendered),
        "probe_finished": bool(probes),
        # The frame's report and the page crash of one error both arrive
        # cut: the check fails on the first one; the next run shows what is left
        "errors": _distinct(errors)[:MAX_ERRORS],
        "tabs": probe["tabs"],
        "dead": probe["dead"],
        "requests_blocked": counts["blocked"],
        "ms": round((time.monotonic() - started) * 1000),
    }


def _distinct(errors: list[str]) -> list[str]:
    """Each error once: a crash the frame also reported is dropped."""
    kept: list[str] = []
    for error in errors:
        if not any(error in seen or seen in error for seen in kept):
            kept.append(error)
    return kept
