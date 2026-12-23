"""Deploy one commit and look at what production then runs.

The remote side is two small scripts sent over the configured connection. The
deploy itself is started detached and is started once: a dropped connection
says nothing about it, so reconnecting only waits for the same deploy.
"""

import shlex
import subprocess
from collections.abc import Callable
from dataclasses import dataclass

from scripts.shipping.config import Config
from scripts.shipping.repo import StopRelease

_ATTEMPTS = 3
_SSH_MARGIN_SECONDS = 60

# Runs `make update SHA=...` detached (once per ID) and waits for its exit code.
# `superseded`: production already runs this commit, or a newer one containing it.
_DEPLOY = """
cd {directory} || exit 90
sha={sha}; run=.deploy/ship-{run_id}; log={log}
mkdir -p .deploy
if [ ! -e "$run" ]; then
  healthy=$(cat .deploy/healthy-sha 2>/dev/null)
  if [ "$healthy" = "$(git rev-parse HEAD)" ] \\
      && git merge-base --is-ancestor "$sha" HEAD 2>/dev/null; then
    echo "superseded=$healthy"; exit 0
  fi
  find .deploy -name 'ship-*' -mtime +7 -exec rm -f {{}} +
  : > "$run"
  detach=$(command -v setsid || true)
  $detach nohup sh -c 'make update SHA="$1" > "$2" 2>&1; echo $? > "$3.exit"' \\
    ship "$sha" "$log" "$run" < /dev/null > /dev/null 2>&1 &
fi
waited=0
while [ ! -s "$run.exit" ] && [ "$waited" -lt {timeout} ]; do sleep 1; waited=$((waited + 1)); done
echo "exit=$(cat "$run.exit" 2>/dev/null || echo none)"
tail -n 30 "$log"
"""

_LOOK = """
cd {directory} || exit 90
look() {{
  echo "$1_head=$(git rev-parse HEAD)"
  echo "$1_healthy=$(cat .deploy/healthy-sha 2>/dev/null)"
  echo "$1_http=$(curl -s -o /dev/null -m 10 -w '%{{http_code}}' {health_url})"
  echo "$1_active=$(systemctl --user is-active {unit})"
}}
look first
sleep {recheck}
look second
journalctl --user -u {unit} --since '{minutes} min ago' --no-pager -o cat > .deploy/ship-journal 2>&1
echo "journal=$?"
echo "errors=$(grep -cE 'ERROR|CRITICAL|Traceback' .deploy/ship-journal)"
grep -E 'ERROR|CRITICAL|Traceback' .deploy/ship-journal | cut -c1-200 | sort | uniq -c | sort -rn | head -n 5
rm -f .deploy/ship-journal
"""


@dataclass(frozen=True)
class Live:
    sha: str
    errors: int
    samples: list[str]


def _remote(config: Config, script: str, timeout_s: float) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [*config.ssh, script], capture_output=True, text=True, check=False, timeout=timeout_s
    )


def _values(output: str) -> dict[str, str]:
    return dict(line.split("=", 1) for line in output.splitlines() if "=" in line)


def deploy(config: Config, sha: str, run_id: str, say: Callable[[str], None]) -> str:
    """Deploy exactly `sha`. Returns the commit production then runs: `sha`, or a
    newer one that already contained it."""
    script = _DEPLOY.format(
        directory=config.directory,  # unquoted: may start with ~
        sha=shlex.quote(sha),
        run_id=run_id,
        log=shlex.quote(config.log),
        timeout=config.timeout_seconds,
    )
    detail = ""
    for attempt in range(_ATTEMPTS):
        if attempt:
            say("  connection lost; reconnecting to the same deploy")
        try:
            done = _remote(config, script, config.timeout_seconds + _SSH_MARGIN_SECONDS)
        except subprocess.TimeoutExpired:
            continue
        values = _values(done.stdout)
        if "superseded" in values:
            return values["superseded"]
        code = values.get("exit")
        if code == "0":
            return sha
        if code is not None:
            raise StopRelease(
                f"The deploy failed ({'still running' if code == 'none' else f'exit {code}'}). "
                f"Don't start another before looking.\n{done.stdout[-3000:]}"
            )
        detail = (done.stderr or done.stdout).strip()[-500:]
        if done.returncode != 255:  # 255 is ssh itself; anything else came from the host
            break
    raise StopRelease(f"Couldn't follow the deploy, so its state is unknown. {detail}")


def look(config: Config, sha: str, minutes: int = 5) -> Live:
    """What production runs, twice: right after a reload the old workers still answer."""
    script = _LOOK.format(
        directory=config.directory,
        health_url=shlex.quote(config.health_url),
        unit=shlex.quote(config.unit),
        recheck=config.recheck_seconds,
        minutes=minutes,
    )
    try:
        done = _remote(config, script, config.recheck_seconds + _SSH_MARGIN_SECONDS)
    except subprocess.TimeoutExpired as e:
        raise StopRelease("Production did not answer the look after the deploy.") from e
    seen = _values(done.stdout)
    wrong = [
        f"{when} look: {key} is {seen.get(f'{when}_{key}', 'unknown')}, expected {expected}"
        for when in ("first", "second")
        for key, expected in (
            ("head", sha),
            ("healthy", sha),
            ("http", "200"),
            ("active", "active"),
        )
        if seen.get(f"{when}_{key}") != expected
    ]
    if seen.get("journal") != "0":
        wrong.append("the service's log could not be read")
    if wrong:
        raise StopRelease("Production is not right after the deploy: " + "; ".join(wrong))
    samples = [line.strip() for line in done.stdout.splitlines() if line[:1] == " "]
    return Live(sha, int(seen["errors"]), samples)
