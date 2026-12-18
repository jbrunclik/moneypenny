"""A retention setting below one day never deletes anything.

`VIDEO_RETENTION_DAYS=0` (or negative) made every attachment, trashed chat or
deleted memory "expired" at once (codebase review, Dec 18 2026). Startup
refuses such a setting, and every purge refuses it again, whoever calls it.
"""

from typing import Any

import pytest

from src.config import Config
from src.db.models import db
from src.services import file_retention

SETTINGS = (
    "VIDEO_RETENTION_DAYS",
    "IMAGE_RETENTION_DAYS",
    "FILE_RETENTION_DAYS",
    "TRASH_RETENTION_DAYS",
    "MEMORY_SOFT_DELETE_RETENTION_DAYS",
    "DOCUMENTS_SOFT_DELETE_RETENTION_DAYS",
)


@pytest.mark.parametrize("name", SETTINGS)
@pytest.mark.parametrize("days", [0, -3])
def test_startup_refuses_a_retention_below_one_day(
    name: str, days: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(Config, name, days)

    errors = [e for e in Config.validate() if name in e]

    assert errors == [f"{name} must be at least 1 day, got {days}"]


def test_the_defaults_pass() -> None:
    assert not [e for e in Config.validate() if "RETENTION" in e]


def test_the_file_cleanup_refuses_before_touching_anything(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(Config, "IMAGE_RETENTION_DAYS", 0)

    def untouchable() -> Any:
        raise AssertionError("the cleanup ran")

    monkeypatch.setattr(file_retention, "get_blob_store", untouchable)

    with pytest.raises(ValueError, match="IMAGE_RETENTION_DAYS must be at least 1 day"):
        file_retention.cleanup_expired_files()


@pytest.mark.parametrize(
    "purge",
    [
        "purge_trashed_conversations",
        "purge_deleted_memories",
        "purge_deleted_documents",
        "purge_deleted_projects",
    ],
)
def test_every_purge_refuses_a_window_below_one_day(test_database: Any, purge: str) -> None:
    with pytest.raises(ValueError, match="at least 1 day"):
        getattr(db, purge)(0)
