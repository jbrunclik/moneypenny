"""kv_claim / kv_release: a short claim that holds across workers."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING
from unittest.mock import patch

from src.utils.clock import utc_now

if TYPE_CHECKING:
    from src.db.models import Database

_KEY = ("system", "turn_start", "conv")


def test_only_one_holder_at_a_time(test_database: Database) -> None:
    assert test_database.kv_claim(*_KEY, "a", 30)
    assert not test_database.kv_claim(*_KEY, "b", 30)

    test_database.kv_release(*_KEY, "a")

    assert test_database.kv_claim(*_KEY, "b", 30)


def test_an_expired_claim_can_be_taken_and_its_old_holder_cannot_release_it(
    test_database: Database,
) -> None:
    with patch("src.db.models.kv_store.utc_now", return_value=utc_now() - timedelta(seconds=31)):
        assert test_database.kv_claim(*_KEY, "dead worker", 30)

    assert test_database.kv_claim(*_KEY, "b", 30)
    test_database.kv_release(*_KEY, "dead worker")

    assert not test_database.kv_claim(*_KEY, "c", 30)
