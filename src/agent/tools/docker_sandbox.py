"""The code sandbox: one Docker container per session, over docker-py.

Replaced llm-sandbox on Nov 16 2026 (agent safety). Code runs as a
non-root user (10001) with no capabilities but KILL (the Stop kill runs as
root), a process cap, no network, a read-only root filesystem and
memory-backed /work, /output and /tmp - a full disk is a failed write inside
the sandbox, counted against its memory limit, never the host's disk (the
production host's ext4 cannot quota a container).

Docker's copy cannot see tmpfs nor write a read-only root, so files move
differently: the app writes code and incoming files into a per-session host
directory bind-mounted read-only at /staging (the sandbox user cannot write
it), an exec as the sandbox user copies them into /work, and files come out
through an exec ``cat``. During a fork bomb a new exec may fail to start;
the kill then falls back to ``docker kill`` and the session is dropped.
"""

from __future__ import annotations

import contextlib
import itertools
import os
import secrets
import shutil
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

from src.config import Config
from src.utils.logging import carry_request_id, get_logger

if TYPE_CHECKING:
    from collections.abc import Iterable

    from src.agent.tools.sandbox_rpc import ToolBridge

logger = get_logger(__name__)

SANDBOX_UID = 10001  # not a likely host uid: a host file it owns stays foreign
SANDBOX_USER = f"{SANDBOX_UID}:{SANDBOX_UID}"
STAGING_MOUNT = "/staging"
OWNER_PID_LABEL = "moneypenny.owner_pid"  # the reaper finds a dead worker's containers

# Seconds each step of a timed-out run's kill gets (the kill exec, then docker
# kill, then the exec ending): a wedged Docker otherwise held a turn ~3 min on
# docker-py's 60 s timeouts (review, Nov 16 2026)
KILL_GRACE_SECONDS = 5.0
# What close() waits for the container removal; the rest runs in the background
_CLOSE_WAIT_SECONDS = 0.25
# Each of stdout and stderr keeps this much; the rest is read and dropped, so a
# print loop cannot fill the app worker's memory in its 30 s
OUTPUT_CAP_BYTES = 1_000_000

# Kills the user's program inside a live session container without touching
# the container: /work must survive a Stop. Spares PID 1 (docker-init), its
# oldest child (the container's keep-alive command) and itself; everything
# else is user code - exec'd programs, their children (whatever their argv)
# and orphans re-parented to PID 1. No procps in the slim image, so scan
# /proc from Python (always present in the image).
_KILL_USER_CODE = (
    "import os\n"
    "me = os.getpid()\n"
    "procs = {}\n"
    "for p in filter(str.isdigit, os.listdir('/proc')):\n"
    "    try:\n"
    "        stat = open(f'/proc/{p}/stat').read().rsplit(')', 1)[1].split()\n"
    "        procs[int(p)] = (int(stat[1]), int(stat[19]))\n"
    "    except OSError:\n"
    "        pass\n"
    "init_children = [p for p, (ppid, _) in procs.items() if ppid == 1]\n"
    "keep = {1, me}\n"
    "if init_children:\n"
    "    keep.add(min(init_children, key=lambda p: procs[p][1]))\n"
    "for p in procs.keys() - keep:\n"
    "    try:\n"
    "        os.kill(p, 9)\n"
    "    except OSError:\n"
    "        pass\n"
)


_OUTPUT_DIR = "/output/"
_READ_TIMEOUT_SECONDS = 10
# $1 path, $2 byte limit, $3 seconds: a regular file (not a symlink, FIFO or
# device), within the limit, read under a timeout
_READ_OUTPUT = (
    'if [ -L "$1" ] || [ ! -f "$1" ]; then echo "not a regular file" >&2; exit 2; fi; '
    'size=$(stat -c %s "$1"); '
    'if [ "$size" -gt "$2" ]; then echo "too large: $size bytes" >&2; exit 3; fi; '
    'exec timeout "$3" head -c "$2" "$1"'
)


class SandboxTimeoutError(TimeoutError):
    """The code ran past its time limit and was killed."""


@dataclass
class ExecResult:
    """A finished run: what the program printed and how it ended."""

    exit_code: int
    stdout: str
    stderr: str


def sandbox_container_config(staging_dir: str) -> dict[str, Any]:
    """Every constraint the sandbox container runs under (docker-py run kwargs)."""
    owned = f"uid={SANDBOX_UID},gid={SANDBOX_UID},mode=0755"
    return {
        "user": SANDBOX_USER,
        "network_disabled": True,
        "mem_limit": Config.CODE_SANDBOX_MEMORY_LIMIT,
        "nano_cpus": int(Config.CODE_SANDBOX_CPU_LIMIT * 1_000_000_000),
        "pids_limit": Config.CODE_SANDBOX_PIDS_LIMIT,
        "cap_drop": ["ALL"],
        "cap_add": ["KILL"],
        "security_opt": ["no-new-privileges"],
        "read_only": True,
        "tmpfs": {
            "/work": f"size={Config.CODE_SANDBOX_WORK_MB}m,{owned}",
            "/output": f"size={Config.CODE_SANDBOX_OUTPUT_MB}m,{owned}",
            "/tmp": f"size={Config.CODE_SANDBOX_TMP_MB}m,mode=1777",  # noqa: S108 - the container's own /tmp
        },
        "volumes": {staging_dir: {"bind": STAGING_MOUNT, "mode": "ro"}},
        # An init (tini) as PID 1: without it SIGTERM is ignored and every
        # teardown waits the ~10 s docker-stop grace (measured)
        "init": True,
    }


def docker_client() -> Any:
    """A docker-py client from the environment (imported lazily: kept off startup;
    by name, since mypy resolves ``docker`` to the repo's docker/ directory)."""
    import importlib  # noqa: PLC0415 - lazy by design

    return importlib.import_module("docker").from_env()


class DockerSandbox:
    """One sandbox container and its staging directory."""

    def __init__(self, client: Any, image: str, staging_root: Path) -> None:
        self._client = client
        self._image = image
        self._names = itertools.count(1)
        self.container: Any = None
        self.staging_dir = staging_root / f"{os.getpid()}-{uuid.uuid4().hex[:12]}"
        self.alive = False

    def open(self) -> None:
        # 0711: the sandbox user (another uid) reads files whose names it is
        # given; other host users cannot list the staged code (review)
        self.staging_dir.mkdir(parents=True, mode=0o711)
        self.staging_dir.chmod(0o711)  # mkdir's mode is masked by the umask
        try:
            self.container = self._client.containers.run(
                self._image,
                ["tail", "-f", "/dev/null"],  # keep-alive (the kill spares it)
                detach=True,
                labels={OWNER_PID_LABEL: str(os.getpid())},
                **sandbox_container_config(str(self.staging_dir)),
            )
        except Exception:
            shutil.rmtree(self.staging_dir, ignore_errors=True)
            raise
        self.alive = True

    def close(self) -> None:
        """Remove the container (in the background past a short wait: a wedged
        Docker must not hold the turn) and the staging dir."""
        self.alive = False
        if self.container is not None:
            container = self.container
            _bounded(lambda: container.remove(force=True), _CLOSE_WAIT_SECONDS)
        shutil.rmtree(self.staging_dir, ignore_errors=True)

    def _stage(self, prefix: str, data: bytes, suffix: str = "") -> Path:
        token = secrets.token_hex(8)  # unguessable: the dir is not listable
        path = self.staging_dir / f"{prefix}-{next(self._names)}-{token}{suffix}"
        path.write_bytes(data)
        path.chmod(0o644)
        return path

    def run(self, code: str, timeout_s: float, bridge: ToolBridge | None = None) -> ExecResult:
        """Run a Python script as the sandbox user in /work.

        Output streams in and is capped (OUTPUT_CAP_BYTES per stream). Raises
        SandboxTimeoutError after ``timeout_s`` (the program is killed). With
        a ``bridge`` the script can call tools over its stdin/stdout
        (sandbox_rpc.py), and once it has made a call the limit becomes
        CODE_SANDBOX_TOOL_RUN_TIMEOUT_SECONDS.
        """
        script = self._stage("code", code.encode(), suffix=".py")
        output = _CappedOutput()
        outcome: list[int | Exception] = []
        api = self._client.api

        def _exec() -> None:
            try:
                exec_id = api.exec_create(
                    self.container.id,
                    ["python", f"{STAGING_MOUNT}/{script.name}"],
                    user=SANDBOX_USER,
                    workdir="/work",
                    stdin=bridge is not None,
                    environment=bridge.environment if bridge else None,
                )["Id"]
                if bridge is None:
                    for stdout, stderr in api.exec_start(exec_id, stream=True, demux=True):
                        output.add(stdout, stderr)
                else:
                    sock = api.exec_start(exec_id, socket=True)
                    try:
                        pump_frames(_frames(sock), _sender(sock), bridge, output)
                    finally:
                        _close_exec_socket(sock)
                exit_code = api.exec_inspect(exec_id)["ExitCode"]
                outcome.append(-1 if exit_code is None else int(exit_code))
            except Exception as exc:  # noqa: BLE001 - re-raised on the caller's thread
                outcome.append(exc)

        worker = threading.Thread(target=carry_request_id(_exec), daemon=True, name="sandbox-exec")
        try:
            worker.start()
            limit = _join_within(worker, timeout_s, bridge)
            if worker.is_alive():
                self._kill_within_grace()
                worker.join(KILL_GRACE_SECONDS)
                raise SandboxTimeoutError(f"timed out after {limit:g} s")
        finally:
            script.unlink(missing_ok=True)
        [result] = outcome
        if isinstance(result, Exception):
            raise result
        return ExecResult(exit_code=result, stdout=output.stdout(), stderr=output.stderr())

    def _kill_within_grace(self) -> None:
        """The timeout's kill, each step bounded: the kill exec, then docker kill."""
        if _bounded(self.kill_user_code, KILL_GRACE_SECONDS):
            return
        logger.warning("Sandbox kill exec hung - killing the container")
        self.alive = False
        container = self.container
        _bounded(container.kill, KILL_GRACE_SECONDS)

    def put_file(self, data: bytes, dest: str) -> None:
        """Copy bytes into the sandbox at ``dest`` (owned by the sandbox user)."""
        staged = self._stage("in", data)
        try:
            result = self.container.exec_run(
                [
                    "sh",
                    "-c",
                    'mkdir -p "$(dirname "$1")" && cp "$2" "$1"',
                    "sh",
                    dest,
                    f"{STAGING_MOUNT}/{staged.name}",
                ],
                user=SANDBOX_USER,
                demux=True,
            )
        finally:
            staged.unlink(missing_ok=True)
        if result.exit_code != 0:
            _, stderr = result.output
            raise OSError(f"copy into the sandbox failed: {(stderr or b'').decode()[:200]}")

    def read_file(self, path: str) -> bytes:
        """The bytes of a regular file directly in /output (FileNotFoundError otherwise).

        Output names come from stdout, which the user's code controls (review,
        Nov 16 2026): a path outside /output, a symlink, a FIFO or a device
        would stream into or block the app worker. Only a plain name, a regular
        file up to MAX_FILE_SIZE_BYTES, read under a time limit.
        """
        name = path.removeprefix(_OUTPUT_DIR)
        if path == name or not name or "/" in name or name in {".", ".."}:
            raise FileNotFoundError(f"{path}: not a file directly in {_OUTPUT_DIR}")
        limit = str(Config.MAX_FILE_SIZE_BYTES)
        result = self.container.exec_run(
            ["sh", "-c", _READ_OUTPUT, "sh", path, limit, str(_READ_TIMEOUT_SECONDS)],
            user=SANDBOX_USER,
            demux=True,
        )
        stdout, stderr = result.output
        if result.exit_code != 0:
            raise FileNotFoundError(f"{path}: {(stderr or b'').decode()[:200]}")
        return bytes(stdout or b"")

    def work_bytes(self) -> int | None:
        """How much /work holds (None when it cannot be measured)."""
        try:
            result = self.container.exec_run(["du", "-sb", "/work"], user=SANDBOX_USER)
            return int(result.output.split()[0]) if result.exit_code == 0 else None
        except Exception:  # noqa: BLE001 - telemetry never fails a run
            return None

    def kill_user_code(self) -> None:
        """SIGKILL the running program; ``docker kill`` when no exec can start."""
        try:
            # Isolated: HOME is /work and `python -c` puts the cwd first on
            # sys.path, so a planted /work/os.py or user site-package would
            # otherwise run as root (security review, Nov 16 2026)
            self.container.exec_run(
                ["python", "-I", "-S", "-c", _KILL_USER_CODE],
                user="root",
                workdir="/",
                environment={"HOME": "/root"},
            )
        except Exception:
            logger.warning("Sandbox kill exec failed - killing the container", exc_info=True)
            self.alive = False
            with contextlib.suppress(Exception):
                self.container.kill()


def _bounded(action: Callable[[], object], seconds: float) -> bool:
    """Run ``action`` on a daemon thread; whether it finished within ``seconds``
    (a failure counts as finished; it is logged)."""

    def _quietly() -> None:
        try:
            action()
        except Exception:
            logger.warning("Sandbox Docker call failed", exc_info=True)

    thread = threading.Thread(
        target=carry_request_id(_quietly), daemon=True, name="sandbox-docker-call"
    )
    thread.start()
    thread.join(seconds)
    return not thread.is_alive()


def _join_within(worker: threading.Thread, timeout_s: float, bridge: ToolBridge | None) -> float:
    """Wait for the run; the limit grows to the tool-run limit once the script
    makes its first tool call. Returns the limit that applied."""
    if bridge is None:
        worker.join(timeout_s)
        return timeout_s
    deadline = timeout_s
    clock = time.monotonic()
    while worker.is_alive():
        if bridge.calls:
            deadline = max(timeout_s, Config.CODE_SANDBOX_TOOL_RUN_TIMEOUT_SECONDS)
        left = deadline - (time.monotonic() - clock)
        if left <= 0:
            break
        worker.join(min(left, 0.25))  # poll: the limit can grow while the run waits
    return deadline


def _close_exec_socket(sock: object) -> None:
    """Close the exec's HTTP response, which closes the socket under it.
    Closing the socket alone left the response's finalizer flushing a closed
    file ("I/O operation on closed file" on garbage collection)."""
    response = getattr(sock, "_response", None)
    close = getattr(response if response is not None else sock, "close", None)
    if callable(close):
        with contextlib.suppress(Exception):
            close()


def _frames(sock: object) -> Iterable[tuple[int, bytes]]:
    """(stream, chunk) frames of a non-tty exec socket (1 stdout, 2 stderr)."""
    from docker.utils.socket import frames_iter  # noqa: PLC0415 - docker is imported lazily here

    frames: Iterable[tuple[int, bytes]] = frames_iter(sock, tty=False)
    return frames


def _sender(sock: object) -> Callable[[bytes], None]:
    """Write to the exec's stdin (docker-py hands back a read-only SocketIO
    over a Unix socket; the socket inside it takes writes)."""
    target = getattr(sock, "_sock", sock)
    send: Callable[[bytes], None] = getattr(target, "sendall")  # noqa: B009 - typed here
    return send


def pump_frames(
    frames: Iterable[tuple[int, bytes]],
    send: Callable[[bytes], None],
    bridge: ToolBridge,
    output: _CappedOutput,
) -> None:
    """Route a bridged run's output: each stdout line carrying the run's
    token is a tool request (answered on stdin), the rest is the script's
    output."""
    pending = b""
    for stream, chunk in frames:
        if stream != 1:
            output.add(None, chunk)
            continue
        pending += chunk
        *lines, pending = pending.split(b"\n")
        for raw in lines:
            line = raw.decode("utf-8", errors="replace")
            request = bridge.request_in(line)
            if request is None:
                output.add(raw + b"\n", None)
            else:
                send((bridge.answer(request) + "\n").encode())
    if pending:
        output.add(pending, None)


class _CappedOutput:
    """A run's stdout and stderr, each kept up to OUTPUT_CAP_BYTES."""

    def __init__(self) -> None:
        self._streams = (bytearray(), bytearray())
        self._dropped = [False, False]

    def add(self, stdout: bytes | None, stderr: bytes | None) -> None:
        for index, chunk in enumerate((stdout, stderr)):
            if not chunk:
                continue
            kept = self._streams[index]
            room = OUTPUT_CAP_BYTES - len(kept)
            # cut: build_execution_response cuts further and says so
            kept += chunk[: max(room, 0)]
            if len(chunk) > room:
                self._dropped[index] = True

    def _text(self, index: int) -> str:
        text = self._streams[index].decode("utf-8", errors="replace")
        if self._dropped[index]:
            text += f"\n[output past {OUTPUT_CAP_BYTES} bytes dropped]"
        return text

    def stdout(self) -> str:
        return self._text(0)

    def stderr(self) -> str:
        return self._text(1)


def reap_staging_dirs(staging_root: Path, pid_alive: Callable[[int], bool]) -> int:
    """Remove staging dirs (``<pid>-<id>``) whose owner process has died."""
    removed = 0
    if not staging_root.is_dir():
        return 0
    for entry in staging_root.iterdir():
        owner, _, rest = entry.name.partition("-")
        if not (entry.is_dir() and owner.isdigit() and rest) or pid_alive(int(owner)):
            continue
        shutil.rmtree(entry, ignore_errors=True)
        removed += 1
    return removed
