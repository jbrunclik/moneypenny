"""Where production is and how to reach it: read from outside the repo (S9).

`~/.config/moneypenny/ship.toml` (or $SHIP_CONFIG):

    [production]
    ssh = ["ssh", "-A", "<host>"]          # the remote script is added as one argument
    directory = "<path of the checkout there>"
    unit = "<systemd --user unit>"
    health_url = "<URL that answers 200 when healthy>"
    log = "<where the deploy's output goes>"

    [scan]
    forbidden = ["<names that must never reach the public repo>"]
"""

import os
import tomllib
from dataclasses import dataclass
from pathlib import Path

from scripts.shipping.repo import StopRelease


@dataclass(frozen=True)
class Config:
    ssh: list[str]
    directory: str
    unit: str
    health_url: str
    log: str
    forbidden: list[str]
    recheck_seconds: int = 45
    timeout_seconds: int = 20 * 60


def config_path() -> Path:
    return Path(os.environ.get("SHIP_CONFIG") or Path.home() / ".config/moneypenny/ship.toml")


def load() -> Config:
    path = config_path()
    try:
        data = tomllib.loads(path.read_text())
        production = data["production"]
        return Config(
            **{key: production[key] for key in ("ssh", "directory", "unit", "health_url", "log")},
            forbidden=data["scan"]["forbidden"],
            **{k: production[k] for k in ("recheck_seconds", "timeout_seconds") if k in production},
        )
    except (OSError, KeyError, tomllib.TOMLDecodeError) as e:
        raise StopRelease(
            f"No usable release settings in {path} ({type(e).__name__}: {e}). "
            "scripts/shipping/config.py shows the format."
        ) from e
