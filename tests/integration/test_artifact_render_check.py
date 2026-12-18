"""Live test: an artifact loaded in the app's frame bundle on headless Chromium.

Skips where Playwright/Chromium is not installed or the frontend is not built
(the check runs the built frame, as the chat does).
"""

import time
from collections.abc import Iterator
from typing import Any

import pytest

from src.agent.tools.browser import is_browser_available
from src.agent.tools.browser_artifact_check import STATIC_DIR, frame_page, run_artifact_check

pytestmark = [
    pytest.mark.skipif(not is_browser_available(), reason="Chromium unavailable"),
    pytest.mark.skipif(frame_page(STATIC_DIR) is None, reason="Frontend not built"),
]

_TABS = """
<div class="tabs">
  <button class="tab active" data-tab="a">Plan</button>
  <button class="tab" data-tab="b">Shopping</button>
  <button class="tab" data-tab="c">Notes</button>
</div>
<section id="a">Monday: squats</section>
<section id="b" hidden>Eggs, oats</section>
<section id="c" hidden>Sleep more</section>
<script>
  document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    %s
  }));
</script>
"""
_SWITCH = (
    "document.querySelectorAll('section').forEach((s) => { s.hidden = s.id !== tab.dataset.tab; });"
)


@pytest.fixture
def browser() -> Iterator[Any]:
    from playwright.sync_api import sync_playwright

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        yield browser
        browser.close()


def test_working_tabs_and_no_errors(browser: Any) -> None:
    found = run_artifact_check(browser, _TABS % _SWITCH, STATIC_DIR)

    assert found["rendered"] is True
    assert found["errors"] == []
    assert found["tabs"] == 3
    assert found["dead"] == []


def test_tabs_that_change_nothing_are_named(browser: Any) -> None:
    # The buttons light up, but no panel is ever shown or hidden
    found = run_artifact_check(browser, _TABS % "", STATIC_DIR)

    assert sorted(found["dead"]) == ["Notes", "Shopping"]


def test_script_errors_are_reported(browser: Any) -> None:
    html = "<p>Hi</p><script>document.getElementById('missing').textContent = 'x';</script>"

    found = run_artifact_check(browser, html, STATIC_DIR)

    assert found["rendered"] is True
    assert len(found["errors"]) == 1
    assert "null" in found["errors"][0]


def test_the_page_cannot_reach_the_network(browser: Any) -> None:
    html = (
        '<img src="https://example.com/x.png"><script src="https://example.com/lib.js"></script>'
        "<script>fetch('https://example.com/a').catch(() => {}); document.title = 'ran';</script>"
    )

    found = run_artifact_check(browser, html, STATIC_DIR)

    assert found["rendered"] is True
    assert found["requests_blocked"] >= 2


def test_links_that_scroll_to_a_shown_section_are_not_tabs(browser: Any) -> None:
    html = (
        '<nav class="tabs"><a class="tab" href="#one">One</a><a class="tab" href="#two">Two</a></nav>'
        '<h2 id="one">One</h2><p>x</p><h2 id="two">Two</h2><script>window.ok = 1;</script>'
    )

    found = run_artifact_check(browser, html, STATIC_DIR)

    assert found["tabs"] == 0
    assert found["dead"] == []


def test_the_worker_runs_it_end_to_end() -> None:
    from src.agent.tools.artifact_check import check_artifact

    note = check_artifact(_TABS % _SWITCH)

    assert note == "Loaded in a browser: no script errors, and each tab changes the view."


def test_a_first_tab_not_marked_active_is_not_dead(browser: Any) -> None:
    # Its panel shows from the start, so the first click changes nothing
    html = (_TABS % _SWITCH).replace('class="tab active"', 'class="tab"')

    found = run_artifact_check(browser, html, STATIC_DIR)

    assert found["dead"] == []


_PILLS = """
<div class="filters">
  <button class="pill active" data-topic="all">All</button>
  <button class="pill" data-topic="sleep">Sleep</button>
  <button class="pill" data-topic="food">Food</button>
</div>
<button class="secondary" id="reset">Reset</button>
<ul><li data-t="sleep">Lights out at ten</li><li data-t="food">More fibre</li></ul>
<script>
  document.querySelectorAll('.pill').forEach((pill) => pill.addEventListener('click', () => {
    %s
  }));
</script>
"""
_FILTER = (
    "document.querySelectorAll('li').forEach((li) => {"
    " li.hidden = pill.dataset.topic !== 'all' && li.dataset.t !== pill.dataset.topic; });"
)


def test_a_group_of_like_buttons_counts_as_tabs(browser: Any) -> None:
    found = run_artifact_check(browser, _PILLS % _FILTER, STATIC_DIR)

    assert found["tabs"] == 3
    assert found["dead"] == []


def test_filter_pills_that_filter_nothing_are_named(browser: Any) -> None:
    found = run_artifact_check(browser, _PILLS % "", STATIC_DIR)

    assert sorted(found["dead"]) == ["Food", "Sleep"]


def test_quiz_answers_are_not_tabs(browser: Any) -> None:
    # Like buttons, none chosen yet; a click only marks the answer itself
    html = (
        '<div class="q"><button class="opt">A</button><button class="opt">B</button>'
        '<button class="opt">C</button></div>'
        "<script>document.querySelectorAll('.opt').forEach((b) => b.onclick = () => b.classList.add('picked'));</script>"
    )

    found = run_artifact_check(browser, html, STATIC_DIR)

    assert found["tabs"] == 0


def test_a_page_that_hangs_while_loading_is_cut_off(browser: Any) -> None:
    started = time.monotonic()

    found = run_artifact_check(browser, "<p>x</p><script>while (true) {}</script>", STATIC_DIR)

    assert found["rendered"] is False
    assert time.monotonic() - started < 10


def test_a_tab_that_hangs_the_page_is_cut_off(browser: Any) -> None:
    html = (_TABS % _SWITCH).replace(
        "document.querySelectorAll('.tab').forEach((t)", "while (true) {} ; [].forEach((t)"
    )
    started = time.monotonic()

    found = run_artifact_check(browser, html, STATIC_DIR)

    assert found["rendered"] is True
    assert found["probe_finished"] is False
    assert time.monotonic() - started < 12


def test_a_page_with_thousands_of_buttons_stays_within_budget(browser: Any) -> None:
    buttons = "".join(f'<button class="b{i % 7} x">{i}</button>' for i in range(5000))
    html = f'<div class="row">{buttons}</div><script>window.ok = 1;</script>'
    started = time.monotonic()

    found = run_artifact_check(browser, html, STATIC_DIR)

    assert found["rendered"] is True
    assert time.monotonic() - started < 12
