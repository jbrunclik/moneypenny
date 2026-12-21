"""In-memory fake integration backends for eval cases.

Evals run without integration credentials, so the tools most prone to
failure (Sep 2026: Todoist errored in 36% of the turns using it, Garmin 14%)
had no coverage. A case opts in with ``integrations:``; the fake replaces the
tool's HTTP/client seam (not the tool), so the real tool code - argument
handling, formatting, error envelopes, not-connected messaging - is what the
agent exercises.

Fixture shape (YAML):

    integrations:
      todoist:
        projects: [{id: p1, name: Work}]
        sections: [{id: s1, project_id: p1, name: Active}]
        tasks: [{id: t1, content: "...", project_id: p1, due: {date: 2026-09-30}}]
      garmin:
        state: connected          # or: disconnected (expired) / not_connected
        data: {get_hrv_data: {...}, get_training_readiness: [...], ...}
        workouts: [<raw workout, as get_workout_by_id returns it>]
        activity_stream:          # optional: the 1 s stream get_activity_details serves,
          - {minutes: 10, watts: 100, hr_from: 110, hr_to: 125}   # built block by block
      calendar: {state, calendars, events}   # evals/fake_calendar.py

``actions`` on each fake records every mutating call, shown to the judge.
"""

from __future__ import annotations

import contextlib
import copy
import re
from collections.abc import Iterator
from datetime import date, timedelta
from typing import Any
from unittest.mock import patch

from src.utils.clock import local_today

# Mirrors the real API's rejection of a malformed filter (error_code 55)
_INVALID_FILTER_ERROR = (
    'Todoist API error (400): {"error":"The search query is incorrect",'
    '"error_code":55,"error_tag":"INVALID_SEARCH_QUERY","http_code":400}'
)

_ATOM_PATTERNS = [
    r"today",
    r"tomorrow",
    r"overdue",
    r"no (due )?date",
    r"(next )?\d+ days",
    r"p[1-4]",
    r"#[^&|!()]+",
    r"@[^&|!()\s]+",
    r"search:\s*.+",
    r"assigned to:\s*.+",
    r"(due )?(before|after):\s*.+",
    r"\d{4}-\d{2}-\d{2}",
    r"recurring",
    r"no labels",
]


class FakeTodoist:
    """Just enough of the Todoist REST/Sync API for the tool's actions."""

    def __init__(self, fixture: dict[str, Any]) -> None:
        self.projects: list[dict[str, Any]] = copy.deepcopy(fixture.get("projects") or [])
        self.sections: list[dict[str, Any]] = copy.deepcopy(fixture.get("sections") or [])
        self.tasks: list[dict[str, Any]] = copy.deepcopy(fixture.get("tasks") or [])
        for task in self.tasks:
            task.setdefault("checked", False)
            task.setdefault("priority", 1)
            task.setdefault("labels", [])
            task.setdefault("description", "")
            for key in ("section_id", "parent_id", "responsible_uid", "due"):
                task.setdefault(key, None)
            if isinstance(task["due"], dict):
                task["due"]["date"] = str(task["due"].get("date"))
        self.actions: list[str] = []
        self._next = 1000

    # -- filter language -------------------------------------------------
    def _atom_ok(self, atom: str) -> bool:
        atom = atom.strip().strip("()").strip()
        return any(re.fullmatch(p, atom, re.IGNORECASE) for p in _ATOM_PATTERNS)

    def _validate(self, query: str) -> None:
        atoms = [a for a in re.split(r"[&|]", query.replace("!", "")) if a.strip()]
        if not atoms or not all(self._atom_ok(a) for a in atoms):
            raise Exception(_INVALID_FILTER_ERROR)

    def _matches_atom(self, task: dict[str, Any], atom: str) -> bool:
        atom = atom.strip().strip("()").strip().lower()
        negate = atom.startswith("!")
        atom = atom.lstrip("!").strip()
        due = (task.get("due") or {}).get("date")
        today = local_today()
        due_d = date.fromisoformat(due[:10]) if due else None
        result: bool
        if atom == "today":
            result = due_d == today
        elif atom == "tomorrow":
            result = due_d == today + timedelta(days=1)
        elif atom == "overdue":
            result = bool(due_d and due_d < today)
        elif re.fullmatch(r"no (due )?date", atom):
            result = due_d is None
        elif m := re.fullmatch(r"(?:next )?(\d+) days", atom):
            result = bool(due_d and today <= due_d <= today + timedelta(days=int(m.group(1))))
        elif m := re.fullmatch(r"p([1-4])", atom):
            # Filter p1 = API priority 4 (Todoist inverts them)
            result = task.get("priority") == 5 - int(m.group(1))
        elif atom.startswith("#"):
            name = atom[1:].strip()
            project = next((p for p in self.projects if p["id"] == task.get("project_id")), None)
            result = bool(project and project["name"].lower() == name)
        elif atom.startswith("@"):
            result = atom[1:] in [label.lower() for label in task.get("labels") or []]
        elif atom.startswith("search:"):
            result = atom.split(":", 1)[1].strip() in task["content"].lower()
        else:
            result = True  # accepted but not modeled
        return result != negate

    def _filter(self, query: str) -> list[dict[str, Any]]:
        self._validate(query)
        open_tasks = [t for t in self.tasks if not t.get("checked")]
        return [
            t
            for t in open_tasks
            if any(
                all(self._matches_atom(t, a) for a in part.split("&") if a.strip())
                for part in query.split("|")
            )
        ]

    # -- API seams -------------------------------------------------------
    def _new_id(self, prefix: str) -> str:
        self._next += 1
        return f"{prefix}{self._next}"

    def _find(self, items: list[dict[str, Any]], item_id: str) -> dict[str, Any]:
        for item in items:
            if item["id"] == item_id:
                return item
        raise Exception(
            'Todoist API error (404): {"error":"Task not found","error_tag":"NOT_FOUND"}'
        )

    def api_request(
        self,
        method: str,
        endpoint: str,
        token: str,
        data: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> Any:
        data = data or {}
        params = params or {}
        parts = endpoint.strip("/").split("/")
        kind = parts[0]
        store = {"tasks": self.tasks, "projects": self.projects, "sections": self.sections}[kind]
        if method == "GET":
            return self._get(endpoint, parts, store, params)
        if method == "POST":
            if len(parts) == 1:
                return self._create(kind, store, data)
            return self._post_to_item(kind, parts, store, data)
        if method == "DELETE":
            target = self._find(store, parts[1])
            store.remove(target)
            self.actions.append(
                f"deleted {kind[:-1]} {target.get('content') or target.get('name')!r}"
            )
            return None
        raise ValueError(f"unsupported {method} {endpoint}")

    def _get(
        self,
        endpoint: str,
        parts: list[str],
        store: list[dict[str, Any]],
        params: dict[str, Any],
    ) -> Any:
        if endpoint == "/tasks/filter":
            return copy.deepcopy(self._filter(params.get("query", "")))
        if endpoint == "/tasks/completed/by_completion_date":
            return copy.deepcopy(self._completed(params))
        if len(parts) == 1:
            items = [t for t in store if not t.get("checked")]
            if params.get("project_id"):
                items = [t for t in items if t.get("project_id") == params["project_id"]]
            return copy.deepcopy(items)
        if len(parts) == 3 and parts[2] == "collaborators":
            return []
        return copy.deepcopy(self._find(store, parts[1]))

    def _completed(self, params: dict[str, Any]) -> list[dict[str, Any]]:
        """Checked tasks completed in [since, until); a fixture task without
        completed_at counts as done at 10:00 UTC on its due date."""
        done = []
        for task in self.tasks:
            if not task.get("checked"):
                continue
            due = (task.get("due") or {}).get("date")
            at = task.get("completed_at") or (f"{due[:10]}T10:00:00Z" if due else None)
            in_range = bool(at) and params.get("since", "") <= str(at) < params.get("until", "~")
            in_project = (
                not params.get("project_id") or task.get("project_id") == params["project_id"]
            )
            if in_range and in_project:
                done.append({**task, "completed_at": at})
        return done

    def _create(self, kind: str, store: list[dict[str, Any]], data: dict[str, Any]) -> Any:
        item: dict[str, Any] = {"id": self._new_id(kind[0]), **data}
        if kind == "tasks":
            due = data.get("due_date") or data.get("due_string")
            item.update(
                {
                    "checked": False,
                    "priority": data.get("priority", 1),
                    "labels": data.get("labels") or [],
                    "due": {"date": str(due), "string": str(due)} if due else None,
                    "section_id": data.get("section_id"),
                    "parent_id": None,
                    "responsible_uid": None,
                }
            )
        store.append(item)
        self.actions.append(
            f"created {kind[:-1]} {item.get('content') or item.get('name')!r} {data}"
        )
        return copy.deepcopy(item)

    def _post_to_item(
        self, kind: str, parts: list[str], store: list[dict[str, Any]], data: dict[str, Any]
    ) -> Any:
        """Close, reopen or update one existing item."""
        target = self._find(store, parts[1])
        if len(parts) == 3 and parts[2] == "close":
            target["checked"] = True
            self.actions.append(f"completed task {target['content']!r}")
            return None
        if len(parts) == 3 and parts[2] == "reopen":
            target["checked"] = False
            self.actions.append(f"reopened task {target['content']!r}")
            return None
        target.update(data)
        self.actions.append(f"updated {kind[:-1]} {parts[1]} {data}")
        return copy.deepcopy(target)

    def sync_request(self, token: str, commands: list[dict[str, Any]]) -> dict[str, Any]:
        for cmd in commands:
            self.actions.append(f"sync {cmd.get('type')} {cmd.get('args')}")
        return {"sync_status": {cmd.get("uuid", ""): "ok" for cmd in commands}}


class FakeGarmin:
    """Garmin client whose API methods return fixture data by method name.

    Saved workouts are stateful: ``get_workouts`` / ``get_workout_by_id`` read
    the fixture's ``workouts`` and ``update_workout`` saves the new payload,
    recording what changed in ``actions`` (so required_actions can check that
    a sports turn saved the workout, and the judge sees the change).
    """

    def __init__(
        self,
        data: dict[str, Any],
        workouts: list[dict[str, Any]] | None = None,
        ignores_rest: bool = False,
    ) -> None:
        self._data = dict(data)
        if blocks := self._data.pop("activity_stream", None):
            self._data["get_activity_details"] = activity_stream(blocks)
        self._ignores_rest = ignores_rest
        self._workouts: dict[str, dict[str, Any]] = {
            str(w["workoutId"]): copy.deepcopy(w) for w in workouts or []
        }
        self.calls: list[str] = []
        self.actions: list[str] = []
        self._next_step_id = 100_000

    def get_workouts(self, *args: Any, **kwargs: Any) -> list[dict[str, Any]]:
        self.calls.append("get_workouts")
        return copy.deepcopy(list(self._workouts.values()))

    def get_workout_by_id(self, workout_id: Any) -> dict[str, Any]:
        self.calls.append("get_workout_by_id")
        if str(workout_id) not in self._workouts:
            raise Exception(f"404 workout {workout_id} not found")
        return copy.deepcopy(self._workouts[str(workout_id)])

    def update_workout(self, workout_id: Any, payload: dict[str, Any]) -> None:
        self.calls.append("update_workout")
        before = self.get_workout_by_id(workout_id)
        saved = copy.deepcopy(payload)
        if self._ignores_rest:
            self._keep_rests(before, saved)
        self._renumber(saved)
        self._workouts[str(workout_id)] = saved
        changes = _workout_changes(before, saved)
        self.actions.append(
            f"updated workout {payload.get('workoutName')!r}: {'; '.join(changes) or 'no change'}"
        )

    @staticmethod
    def _keep_rests(before: dict[str, Any], saved: dict[str, Any]) -> None:
        """Store the save with the rests it had, as if Garmin dropped the change."""

        def rests(workout: dict[str, Any]) -> list[dict[str, Any]]:
            return [
                step
                for segment in workout.get("workoutSegments") or []
                for block in segment.get("workoutSteps") or []
                for step in block.get("workoutSteps") or []
                if (step.get("stepType") or {}).get("stepTypeKey") == "rest"
            ]

        for old, new in zip(rests(before), rests(saved), strict=False):
            new["endConditionValue"] = old["endConditionValue"]

    def _renumber(self, workout: dict[str, Any]) -> None:
        """Give every step a fresh stepId, as Garmin does on each save."""

        def visit(step: dict[str, Any]) -> None:
            self._next_step_id += 1
            step["stepId"] = self._next_step_id
            for child in step.get("workoutSteps") or []:
                visit(child)

        for segment in workout.get("workoutSegments") or []:
            for step in segment.get("workoutSteps") or []:
                visit(step)

    def __getattr__(self, name: str) -> Any:
        if name.startswith("_"):
            raise AttributeError(name)

        def call(*args: Any, **kwargs: Any) -> Any:
            self.calls.append(name)
            if name not in self._data:
                raise Exception(f"no data for {name}")
            return copy.deepcopy(self._data[name])

        return call


def activity_stream(blocks: list[dict[str, Any]]) -> dict[str, Any]:
    """An activity-details payload at one row a second from steady blocks.

    Each block holds `watts` (with a +-4 W wobble) for `minutes`, HR rising
    linearly from `hr_from` to `hr_to`; `pause_minutes` stops the clock first.
    """
    keys = ["directTimestamp", "directPower", "directHeartRate", "directBikeCadence"]
    rows, clock_s = [], 0
    for block in blocks:
        clock_s += int(block.get("pause_minutes", 0) * 60)
        length = int(block["minutes"] * 60)
        for i in range(length):
            heart = block["hr_from"] + (block["hr_to"] - block["hr_from"]) * i / length
            watts = block["watts"] + (4 if (i // 15) % 2 else -4)
            rows.append({"metrics": [1.8e12 + clock_s * 1000, watts, round(heart), 90]})
            clock_s += 1
    descriptors = [{"metricsIndex": i, "key": key} for i, key in enumerate(keys)]
    return {"metricDescriptors": descriptors, "activityDetailMetrics": rows}


def _workout_steps(raw: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Exercise steps keyed by position (block.step): ids change on every save."""
    from src.agent.tools.garmin_workout_edits import slim_workout

    return (
        {
            f"{b}.{s}": step
            for b, block in enumerate(slim_workout(raw)["blocks"])
            for s, step in enumerate(block["steps"])
            if step.get("kind") == "exercise"
        }
        | {
            f"{b}.sets": {"sets": block.get("sets")}
            for b, block in enumerate(slim_workout(raw)["blocks"])
        }
        | {
            f"{b}.{s}": {"rest_s": step.get("rest_s"), "exercise": f"rest after block {b + 1}"}
            for b, block in enumerate(slim_workout(raw)["blocks"])
            for s, step in enumerate(block["steps"])
            if step.get("kind") == "rest"
        }
    )


def _workout_changes(before: dict[str, Any], after: dict[str, Any]) -> list[str]:
    """One line per changed field (exercise, reps, weight, sets, rest)."""
    old, new = _workout_steps(before), _workout_steps(after)
    changes: list[str] = []
    for key in sorted(old.keys() | new.keys()):
        a, b = old.get(key) or {}, new.get(key) or {}
        label = b.get("exercise") or a.get("exercise") or f"block {key.split('.')[0]}"
        changes.extend(
            f"{label} {name} {a.get(name)}->{b.get(name)}"
            for name in ("exercise", "reps", "weight_kg", "sets", "rest_s")
            if a.get(name) != b.get(name)
        )
    return changes


def _unconnected(spec: dict[str, Any]) -> frozenset[str]:
    """The integrations a case's ``integrations:`` block leaves unconnected."""
    from src.agent.tools.integration_status import INTEGRATION_TOOLS

    connected = {"todoist"} if "todoist" in spec else set()
    for key, integration in (("calendar", "google_calendar"), ("garmin", "garmin")):
        if key in spec and (spec[key] or {}).get("state") != "not_connected":
            connected.add(integration)
    return frozenset(INTEGRATION_TOOLS) - connected


@contextlib.contextmanager
def fake_integrations(
    spec: dict[str, Any], web: dict[str, Any] | str | None = None
) -> Iterator[dict[str, Any]]:
    """Install the fakes a case asks for; yields {name: fake} for reporting.

    Web is canned unless ``web == "live"``: no ``web:`` block means searches
    find nothing (evals/fake_web.py).
    """
    from evals.fake_calendar import fake_calendar
    from evals.fake_web import canned_web

    fakes: dict[str, Any] = {}
    with contextlib.ExitStack() as stack:
        web_fake = stack.enter_context(canned_web(web))
        if web_fake is not None:
            fakes["web"] = web_fake
        # Per-user tool sets: the eval user holds no tokens, so declare what the
        # case connected (a disconnected integration stays bound, as in prod)
        stack.enter_context(
            patch(
                "src.agent.tools.integration_status.unconnected_integrations",
                lambda user_id: _unconnected(spec),
            )
        )
        if "todoist" in spec:
            todo = FakeTodoist(spec["todoist"] or {})
            fakes["todoist"] = todo
            stack.enter_context(
                patch("src.agent.tools.todoist_client.get_todoist_token", lambda: "fake")
            )
            stack.enter_context(
                patch("src.agent.tools.todoist_client.todoist_api_request", todo.api_request)
            )
            stack.enter_context(
                patch("src.agent.tools.todoist_client.todoist_sync_request", todo.sync_request)
            )
        if "calendar" in spec:
            fakes["calendar"] = stack.enter_context(fake_calendar(spec["calendar"] or {}))
        if "garmin" in spec:
            g = spec["garmin"] or {}
            state = g.get("state", "connected")
            client = (
                FakeGarmin(
                    g.get("data") or {}, g.get("workouts"), bool(spec.get("garmin_ignores_rest"))
                )
                if state == "connected"
                else None
            )
            fakes["garmin"] = client
            for module in ("src.agent.tools.garmin", "src.agent.tools.garmin_workout"):
                stack.enter_context(patch(f"{module}.get_garmin_client", lambda c=client: c))
            stack.enter_context(
                patch("src.agent.tools.garmin._persist_refreshed_tokens", lambda g: None)
            )
            if state != "connected":
                stack.enter_context(
                    patch(
                        "src.agent.tools.integration_status._was_connected",
                        lambda integration, s=state: s == "disconnected",
                    )
                )
        yield fakes


def recorded_actions(fakes: dict[str, Any]) -> dict[str, list[str]]:
    """Each fake's recorded mutations, by fake name (for required_actions)."""
    return {name: list(getattr(fake, "actions", None) or []) for name, fake in fakes.items()}


def describe_recorded(actions: dict[str, list[str]]) -> str:
    """Recorded mutations as the judge's "integration changes" text."""
    lines = [a for recorded in actions.values() for a in recorded]
    return "\n".join(lines) if lines else "none"
