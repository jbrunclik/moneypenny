"""What releases remember between runs, outside every checkout."""

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from scripts.shipping.locks import state_dir


def now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _read(path: Path) -> dict[str, Any]:
    try:
        data: dict[str, Any] = json.loads(path.read_text())
    except OSError, ValueError:
        return {}
    return data


def _write(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fresh = path.with_suffix(".tmp")
    fresh.write_text(json.dumps(data, indent=2))
    fresh.replace(path)


class Record:
    """One JSON file, e.g. the results for a git tree or the stages of a release."""

    def __init__(self, kind: str, key: str) -> None:
        self.path = state_dir() / kind / f"{key}.json"
        self.data = _read(self.path)

    def set(self, key: str, value: Any) -> None:
        self.data = {**_read(self.path), key: value}
        _write(self.path, self.data)


def folder(kind: str, key: str) -> Path:
    path = state_dir() / kind / key
    path.mkdir(parents=True, exist_ok=True)
    return path


def append(name: str, entry: dict[str, Any]) -> None:
    path = state_dir() / name
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a") as file:
        file.write(json.dumps(entry) + "\n")


def entries(name: str) -> list[dict[str, Any]]:
    try:
        return [json.loads(line) for line in (state_dir() / name).read_text().splitlines()]
    except OSError:
        return []
