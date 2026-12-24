"""A throwaway repository and a fake production host for the release tests.

The host is a second clone driven by the repo's real Makefile (`make update`),
with stub `npm`, `python`, `pip`, `docker` and `flock` in front: everything but
the git steps and their order is fake. Nothing here can reach production.
"""

import json
import os
import shutil
import subprocess
import textwrap
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).parents[3]

# Appended to the real Makefile (the last recipe wins): the checks are files
# the tests control, and each run leaves a line in checks.log
_CHECKS = """
lint:
\t@echo lint >> $(CHECK_LOG)
\t@test ! -e $(CHECK_FAILS)/lint
test:
\t@echo test >> $(CHECK_LOG)
\t@test ! -e $(CHECK_FAILS)/test
"""

_STUBS = {
    "npm": """
        echo "start $(date +%s.%N)" >> "$HOST_STATE/builds.log"
        case "$*" in *outDir*) mkdir -p ../static/assets.new; echo x > ../static/assets.new/app.js;; esac
        sleep "$(cat "$HOST_STATE/build-seconds" 2>/dev/null || echo 0)"
        echo "end $(date +%s.%N)" >> "$HOST_STATE/builds.log"
        """,
    "python": """
        case "$*" in
          *backup_databases*) echo backup >> "$HOST_STATE/backups.log";;
          *rehearse_migrations*)
            echo rehearsal >> "$HOST_STATE/backups.log"
            test ! -e "$HOST_STATE/bad-migration";;
          *deploy_health_gate*) test ! -e "$HOST_STATE/unhealthy";;
        esac
        """,
    "pip": "exit 0",
    "docker": "exit 0",
    "curl": 'test -e "$HOST_STATE/down" && printf 502 || printf 200',
    "systemctl": "echo active",
    "journalctl": 'cat "$HOST_STATE/journal" 2>/dev/null || true',
    "flock": 'shift 2; exec "$@"',
}


def git(repo: Path, *args: str) -> str:
    done = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)
    assert done.returncode == 0, f"git {args}: {done.stderr}"
    return done.stdout.strip()


def commit(repo: Path, message: str, **files: str) -> str:
    """Commit files given as path__with__slashes='content'."""
    for name, content in files.items():
        path = repo / name.replace("__", "/")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        git(repo, "add", str(path.relative_to(repo)))
    git(repo, "commit", "-qm", message)
    return git(repo, "rev-parse", "HEAD")


def push(repo: Path) -> None:
    git(repo, "push", "-q", "origin", "HEAD:main")


@dataclass
class World:
    origin: Path
    checkout: Path  # where the release starts
    other: Path  # another session's clone
    host: Path  # the fake production checkout
    state: Path  # what the stubs record and read
    env: dict[str, str]

    def deployed(self) -> str:
        return git(self.host, "rev-parse", "HEAD")

    def write_config(self, path: Path, *forbidden: str) -> Path:
        """Release settings whose "ssh" is a local shell that sees only the fake host."""
        shell = ["env", "-i", *(f"{k}={v}" for k, v in self.env.items()), "bash", "-c"]
        path.write_text(
            f"[production]\nssh = {json.dumps(shell)}\ndirectory = {json.dumps(str(self.host))}\n"
            f'unit = "app"\nhealth_url = "http://localhost/ready"\n'
            f"log = {json.dumps(str(self.state / 'deploy.log'))}\n"
            f"recheck_seconds = 0\ntimeout_seconds = 60\n"
            f"[scan]\nforbidden = {json.dumps(list(forbidden))}\n"
        )
        return path

    def update(self, sha: str = "") -> subprocess.CompletedProcess[str]:
        argv = ["make", "-s", "update", *([f"SHA={sha}"] if sha else [])]
        return subprocess.run(argv, cwd=self.host, env=self.env, capture_output=True, text=True)


def _clone(origin: Path, path: Path, name: str) -> Path:
    subprocess.run(["git", "clone", "-q", str(origin), str(path)], check=True)
    git(path, "config", "user.name", name)
    git(path, "config", "user.email", f"{name}@example.com")
    git(path, "config", "core.hooksPath", "/dev/null")
    git(path, "config", "commit.gpgsign", "false")
    return path


def copy_world(template: Path, tmp_path: Path) -> World:
    """A world of its own from the one `build_world` made in `template`.

    Building takes ~25 git processes; a copy takes none. The clones name their
    origin by absolute path, so that is the one thing to rewrite.
    """
    shutil.copytree(template, tmp_path, dirs_exist_ok=True, symlinks=True)
    for clone in ("checkout", "other", "host"):
        config = tmp_path / clone / ".git" / "config"
        text = config.read_text()
        assert str(template) in text, f"{clone} does not name its origin"
        config.write_text(text.replace(str(template), str(tmp_path)))
    return _world(tmp_path)


def _world(root: Path) -> World:
    home, state = root / "home", root / "host-state"
    return World(
        origin=root / "origin.git",
        checkout=root / "checkout",
        other=root / "other",
        host=root / "host",
        state=state,
        env={
            "HOME": str(home),
            "PATH": f"{home / '.local' / 'bin'}:{os.environ['PATH']}",
            "HOST_STATE": str(state),
            "GIT_CONFIG_GLOBAL": "/dev/null",
        },
    )


def build_world(tmp_path: Path) -> World:
    origin = tmp_path / "origin.git"
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(origin)], check=True)
    git(origin, "config", "core.hooksPath", "hooks")  # a global setting would hide its hooks
    checkout = _clone(origin, tmp_path / "checkout", "me")
    makefile = (REPO_ROOT / "Makefile").read_text() + _CHECKS
    commit(
        checkout,
        "chore: start",
        Makefile=makefile,
        src__agent__title="one\n",
        docs__guide="one\n",
        web__keep="",
        static__keep="",
        migrations__keep="",
        scripts__keep="",
    )
    (checkout / ".gitignore").write_text(".deploy/\n.deploy.lock\nstatic/assets*\n.venv\n")
    git(checkout, "add", ".gitignore")
    git(checkout, "commit", "-qm", "chore: ignore deploy state")
    push(checkout)
    git(checkout, "fetch", "-q")

    _clone(origin, tmp_path / "other", "someone")
    _clone(origin, tmp_path / "host", "host")

    stubs = tmp_path / "home" / ".local" / "bin"
    stubs.mkdir(parents=True)
    (tmp_path / "host-state").mkdir()
    for name, body in _STUBS.items():
        stub = stubs / name
        stub.write_text("#!/usr/bin/env bash\n" + textwrap.dedent(body).strip() + "\n")
        stub.chmod(0o755)
    return _world(tmp_path)
