"""Follow CI for a released commit; keep a failure's evidence; prune settled failures."""

import json
import subprocess
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from scripts.shipping import store
from scripts.shipping.repo import Repo, StopRelease

WORKFLOW = "test.yml"
_FIELDS = "databaseId,status,conclusion,headSha,createdAt,event"
_APPEAR_SECONDS = 5 * 60
_DEADLINE_SECONDS = 60 * 60
_MAX_FAILED_POLLS = 10
_KIND = "ci"
_OWN_EVENTS = {"push", "workflow_dispatch"}


class CI:
    def __init__(
        self,
        repo: Repo,
        *,
        say: Callable[[str], None] = print,
        poll_s: float = 30,
        appear_s: float = _APPEAR_SECONDS,
    ) -> None:
        self.repo, self.say, self.poll_s, self.appear_s = repo, say, poll_s, appear_s

    def gh(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["gh", *args], cwd=self.repo.root, capture_output=True, text=True, check=False
        )

    def runs(self, sha: str = "") -> list[dict[str, Any]]:
        """Runs on main, newest first. A commit filter needs the full SHA: a short
        one matches nothing and says so with an empty list."""
        filters = ["--commit", sha] if sha else ["--branch", "main"]
        args = ["run", "list", "--workflow", WORKFLOW, *filters, "--limit", "50"]
        done = self.gh(*args, "--json", _FIELDS)
        if done.returncode != 0:
            raise StopRelease(f"Couldn't list CI runs: {done.stderr.strip()}")
        found: list[dict[str, Any]] = json.loads(done.stdout)
        # A fork's pull request may come from a branch that is also called main
        return [run for run in found if run["event"] in _OWN_EVENTS]

    def _covering(self, sha: str) -> dict[str, Any] | None:
        """The run to follow: the commit's own, or a newer one that contains it when a
        later push cancelled the commit's own."""
        own = self.runs(sha)
        if own and own[0]["conclusion"] != "cancelled":
            return own[0]
        self.repo.fetch()
        for run in self.runs():
            if run["conclusion"] != "cancelled" and self.repo.is_ancestor(sha, run["headSha"]):
                return run
        return None

    def watch(self, sha: str) -> tuple[bool, str]:
        """Wait for CI on this commit. (green, one line about it)."""
        sha = self.repo.git("rev-parse", "--verify", f"{sha}^{{commit}}").strip()
        started = last_seen = time.monotonic()
        followed = failures = 0
        while time.monotonic() - started < _DEADLINE_SECONDS:
            try:
                run = self._covering(sha)
                failures = 0
            except StopRelease:  # one failed call to GitHub is not CI's result
                failures += 1
                if failures >= _MAX_FAILED_POLLS:
                    raise
                time.sleep(self.poll_s)
                continue
            if run is not None:
                last_seen = time.monotonic()
                if run["databaseId"] != followed:
                    followed = run["databaseId"]
                    other = "" if run["headSha"] == sha else f" (of the newer {run['headSha'][:8]})"
                    self.say(f"Following CI run {followed}{other}")
                if run["status"] == "completed":
                    return self._finished(run, sha)
            elif time.monotonic() - last_seen > self.appear_s:
                return False, f"no CI run covers {sha[:8]}"
            time.sleep(self.poll_s)
        return False, f"CI for {sha[:8]} still not finished after an hour"

    def _finished(self, run: dict[str, Any], sha: str) -> tuple[bool, str]:
        number = run["databaseId"]
        if run["conclusion"] == "success":
            return True, f"green (run {number})"
        where = self.save_evidence(run)
        return False, f"{run['conclusion']} for {sha[:8]} (run {number}); {where}"

    def save_evidence(self, run: dict[str, Any]) -> str:
        """Logs, traces and screenshots of a failed run, before a rerun or a prune loses them."""
        number = str(run["databaseId"])
        record = store.Record(_KIND, number)
        folder = store.folder("evidence", number)
        if record.data.get("evidence"):
            return f"evidence in {folder}"
        log = self.gh("run", "view", number, "--log-failed")
        jobs = self.gh("run", "view", number, "--json", "jobs")
        (folder / "failed.log").write_text(log.stdout)
        (folder / "jobs.json").write_text(jobs.stdout)
        listed = self.gh("api", f"repos/{{owner}}/{{repo}}/actions/runs/{number}/artifacts")
        if log.returncode != 0 or not log.stdout or jobs.returncode != 0 or listed.returncode != 0:
            return f"its evidence could NOT be saved: {(log.stderr or listed.stderr).strip()[:200]}"
        problem = self._save_traces(number, listed.stdout, folder)
        if problem:
            return problem
        record.set("sha", run["headSha"])
        record.set("created", run["createdAt"])
        record.set("evidence", str(folder))
        return f"evidence in {folder}"

    def _save_traces(self, number: str, listing: str, folder: Path) -> str:
        names = [a["name"] for a in json.loads(listing)["artifacts"] if "test-results" in a["name"]]
        if not names:  # lint or backend failed: there are no traces to save
            return ""
        download = ["run", "download", number, "--dir", str(folder / "traces")]
        for name in names:
            download += ["--name", name]
        done = self.gh(*download)
        return "" if done.returncode == 0 else f"its traces could NOT be saved: {done.stderr[:200]}"

    def set_cause(self, number: str, cause: str) -> None:
        run = next((r for r in self.runs() if str(r["databaseId"]) == number), None)
        if run is None or run["conclusion"] != "failure":
            raise StopRelease(f"Run {number} is not a failed run on main.")
        self.say(self.save_evidence(run))
        store.Record(_KIND, number).set("cause", cause)

    def prune(self) -> list[str]:
        """Delete failed runs that are settled: evidence saved, cause recorded, and a newer
        run that contains the same commit is green. Returns what still needs a person."""
        self.repo.fetch()
        runs = self.runs()
        green = [r for r in runs if r["conclusion"] == "success"]
        waiting: list[str] = []
        for run in (r for r in runs if r["conclusion"] == "failure"):
            number = str(run["databaseId"])
            saved = self.save_evidence(run)
            record = store.Record(_KIND, number).data
            if not record.get("evidence"):
                waiting.append(f"CI run {number}: {saved}")
            elif not record.get("cause"):
                waiting.append(
                    f"CI run {number} failed without a recorded cause ({saved}): "
                    f'ship.py cause {number} "<why>"'
                )
            elif any(self._settles(newer, run) for newer in green):
                self._delete(number)
        return waiting

    def _settles(self, newer: dict[str, Any], failed: dict[str, Any]) -> bool:
        return bool(newer["createdAt"] > failed["createdAt"]) and self.repo.is_ancestor(
            failed["headSha"], newer["headSha"]
        )

    def _delete(self, number: str) -> None:
        done = self.gh("run", "delete", number)
        if done.returncode != 0:
            raise StopRelease(f"Couldn't delete run {number}: {done.stderr.strip()}")
        store.Record(_KIND, number).set("deleted", store.now())
        self.say(f"Pruned failed run {number}")
