"""Proposals: anything awaiting the user's yes (docs/features/proposals.md).

A tool files one during a turn; the saved reply links it (link_proposals);
the user answers it on its card or with a typed yes; claim_proposal lets
exactly one answer win, and finish_proposal records what applying did.
"""

from __future__ import annotations

import json
import sqlite3
from typing import TYPE_CHECKING, Literal, cast

from src.db.models.dataclasses import Proposal, ProposalOption, ProposalState
from src.db.models.timestamps import from_db, from_db_or_none, to_db, to_db_or_none
from src.utils.clock import utc_now

if TYPE_CHECKING:
    from datetime import datetime

    from src.utils.connection_pool import ConnectionPool

_RESOLVED = ("approved", "declined", "expired", "failed")
INTERRUPTED = "Interrupted before it finished - check whether it was set up, and ask again if not."


def _row_to_proposal(row: sqlite3.Row) -> Proposal:
    return Proposal(
        id=row["id"],
        user_id=row["user_id"],
        conversation_id=row["conversation_id"],
        message_id=row["message_id"],
        request_id=row["request_id"],
        kind=row["kind"],
        summary=row["summary"],
        details=json.loads(row["details"]),
        options=cast("list[ProposalOption]", json.loads(row["options"])),
        state=cast("ProposalState", row["state"]),
        chosen=row["chosen"],
        result=row["result"],
        resolved_by=row["resolved_by"],
        reported=bool(row["reported"]),
        created_at=from_db(row["created_at"]),
        resolved_at=from_db_or_none(row["resolved_at"]),
        origin=cast("Literal['chat', 'run']", row["origin"]),
        job_id=row["job_id"],
        execution_id=row["execution_id"],
        expires_at=from_db_or_none(row["expires_at"]),
        consumed=bool(row["consumed"]),
    )


_INSERT_COLUMNS = """id, user_id, conversation_id, message_id, request_id, kind, summary,
    details, options, state, created_at, origin, job_id, execution_id, expires_at"""
_INSERT_MARKS = ", ".join("?" * 15)


def _insert_params(proposal: Proposal) -> tuple[object, ...]:
    return (
        proposal.id,
        proposal.user_id,
        proposal.conversation_id,
        proposal.message_id,
        proposal.request_id,
        proposal.kind,
        proposal.summary,
        json.dumps(proposal.details, ensure_ascii=False),
        json.dumps(proposal.options, ensure_ascii=False),
        proposal.state,
        to_db(proposal.created_at),
        proposal.origin,
        proposal.job_id,
        proposal.execution_id,
        to_db_or_none(proposal.expires_at),
    )


class ProposalsMixin:
    """Mixin providing proposal storage."""

    _pool: ConnectionPool

    def _execute_with_timing(
        self,
        conn: sqlite3.Connection,
        query: str,
        params: tuple[object, ...] = (),
    ) -> sqlite3.Cursor:
        """Execute query with timing (defined in base class)."""
        raise NotImplementedError

    def _write(self, query: str, params: tuple[object, ...]) -> int:
        with self._pool.get_connection() as conn:
            cursor = self._execute_with_timing(conn, query, params)
            conn.commit()
        return cursor.rowcount

    def _select(self, query: str, params: tuple[object, ...]) -> list[Proposal]:
        with self._pool.get_connection() as conn:
            rows = self._execute_with_timing(conn, query, params).fetchall()
        return [_row_to_proposal(row) for row in rows]

    def create_proposal(self, proposal: Proposal) -> Proposal:
        """Store a new (pending) proposal."""
        self._write(
            f"INSERT INTO proposals ({_INSERT_COLUMNS}) VALUES ({_INSERT_MARKS})",
            _insert_params(proposal),
        )
        return proposal

    def create_proposal_capped(self, proposal: Proposal, cap: int) -> bool:
        """Store it only while its turn has fewer than `cap` pending proposals
        of its kind - one statement, so parallel tool calls cannot all pass."""
        inserted = self._write(
            f"""INSERT INTO proposals ({_INSERT_COLUMNS}) SELECT {_INSERT_MARKS}
                WHERE (SELECT COUNT(*) FROM proposals
                       WHERE request_id = ? AND kind = ? AND state = 'pending') < ?""",
            (*_insert_params(proposal), proposal.request_id, proposal.kind, cap),
        )
        return inserted == 1

    def create_proposal_on_latest(self, proposal: Proposal) -> bool:
        """Store it only while its message is still the conversation's latest
        (any role) - one statement, so a message saved meanwhile wins."""
        inserted = self._write(
            f"""INSERT INTO proposals ({_INSERT_COLUMNS}) SELECT {_INSERT_MARKS}
                WHERE ? = (SELECT id FROM messages WHERE conversation_id = ?
                           ORDER BY created_at DESC, rowid DESC LIMIT 1)""",
            (*_insert_params(proposal), proposal.message_id, proposal.conversation_id),
        )
        return inserted == 1

    def get_proposal(self, proposal_id: str, user_id: str) -> Proposal | None:
        """The user's proposal, or None (unknown, or another user's)."""
        found = self._select(
            "SELECT * FROM proposals WHERE id = ? AND user_id = ?", (proposal_id, user_id)
        )
        return found[0] if found else None

    def proposals_for_messages(self, message_ids: list[str]) -> dict[str, list[Proposal]]:
        """Each reply's proposals (oldest first); replies without any are absent."""
        if not message_ids:
            return {}
        marks = ",".join("?" * len(message_ids))
        grouped: dict[str, list[Proposal]] = {}
        for proposal in self._select(
            f"SELECT * FROM proposals WHERE message_id IN ({marks}) ORDER BY created_at, rowid",
            tuple(message_ids),
        ):
            grouped.setdefault(proposal.message_id or "", []).append(proposal)
        return grouped

    def kind_proposals(self, conversation_id: str, kind: str) -> list[Proposal]:
        """The conversation's proposals of one kind, newest first (any state)."""
        return self._select(
            """SELECT * FROM proposals WHERE conversation_id = ? AND kind = ?
               ORDER BY created_at DESC, rowid DESC""",
            (conversation_id, kind),
        )

    def user_kind_proposals(self, user_id: str, kind: str) -> list[Proposal]:
        """The user's proposals of one kind across their chats, newest first (any state)."""
        return self._select(
            """SELECT * FROM proposals WHERE user_id = ? AND kind = ?
               ORDER BY created_at DESC, rowid DESC""",
            (user_id, kind),
        )

    def pending_proposals(self, conversation_id: str) -> list[Proposal]:
        """The conversation's proposals still awaiting an answer (oldest first)."""
        return self._select(
            """SELECT * FROM proposals WHERE conversation_id = ? AND state = 'pending'
               ORDER BY created_at, rowid""",
            (conversation_id,),
        )

    def claim_proposal(
        self,
        proposal_id: str,
        state: ProposalState,
        chosen: int | None,
        resolved_by: str,
        options: list[ProposalOption] | None = None,
    ) -> bool:
        """Resolve a pending proposal - True for the one answer that wins.
        `options` replaces the stored ones in the same write (a deep-research
        start keeps the plan the user edited)."""
        return (
            self._write(
                """UPDATE proposals SET state = ?, chosen = ?, resolved_by = ?, resolved_at = ?,
                       options = COALESCE(?, options)
                   WHERE id = ? AND state = 'pending'""",
                (
                    state,
                    chosen,
                    resolved_by,
                    to_db(utc_now()),
                    json.dumps(options) if options is not None else None,
                    proposal_id,
                ),
            )
            == 1
        )

    def set_proposal_options(self, proposal_id: str, options: list[ProposalOption]) -> None:
        """Rewrite a resolved proposal's options (a typed start records its plan)."""
        self._write(
            "UPDATE proposals SET options = ? WHERE id = ?", (json.dumps(options), proposal_id)
        )

    def reopen_proposal(self, proposal_id: str, options: list[ProposalOption]) -> bool:
        """Put an approved (started) proposal back to pending with `options`
        - True for the one call that wins (a deep-research run re-offered)."""
        return (
            self._write(
                """UPDATE proposals SET state = 'pending', chosen = NULL, resolved_by = NULL,
                       resolved_at = NULL, result = NULL, options = ?
                   WHERE id = ? AND state = 'approved'""",
                (json.dumps(options), proposal_id),
            )
            == 1
        )

    def finish_proposal(self, proposal_id: str, state: ProposalState, result: str) -> None:
        """Record what applying the claimed option did (or why it failed)."""
        self._write(
            "UPDATE proposals SET state = ?, result = ? WHERE id = ?", (state, result, proposal_id)
        )

    def link_proposals(self, request_id: str, message_id: str) -> None:
        """Attach the proposals a turn filed to the reply that shows them."""
        if request_id:
            self._write(
                "UPDATE proposals SET message_id = ? WHERE request_id = ? AND message_id IS NULL",
                (message_id, request_id),
            )

    def expire_proposals(
        self,
        conversation_id: str,
        message_id: str | None = None,
        *,
        keep_unlinked: bool = False,
        keep_kinds: frozenset[str] = frozenset(),
    ) -> int:
        """Expire pending proposals - the conversation's, or one reply's; how
        many. keep_unlinked spares the ones no saved reply shows yet (a turn
        still running filed them); keep_kinds the kinds this message could
        not answer (a batch turn cannot start deep research)."""
        # A run's card waits for its answer (or its expiry), whatever is said meanwhile
        query = """UPDATE proposals SET state = 'expired', resolved_by = 'system', resolved_at = ?
                   WHERE conversation_id = ? AND state = 'pending' AND origin = 'chat'"""
        params: tuple[object, ...] = (to_db(utc_now()), conversation_id)
        if message_id is not None:
            query += " AND message_id = ?"
            params = (*params, message_id)
        if keep_unlinked:
            query += " AND message_id IS NOT NULL"
        if keep_kinds:
            query += f" AND kind NOT IN ({', '.join('?' * len(keep_kinds))})"
            params = (*params, *sorted(keep_kinds))
        return self._write(query, params)

    def fail_stale_applying(self, before: datetime) -> int:
        """Proposals claimed before a moment but never finished (the worker
        died mid-apply) become failed - never a card stuck "setting up" or a
        false "done"; how many."""
        return self._write(
            """UPDATE proposals SET state = 'failed', result = ?
               WHERE state = 'applying' AND resolved_at < ?""",
            (INTERRUPTED, to_db(before)),
        )

    def supersede_proposals(self, request_id: str, kind: str, keep_id: str) -> int:
        """A turn's newer proposal of a kind replaces its older pending ones."""
        return self._write(
            """UPDATE proposals SET state = 'superseded', resolved_by = 'system', resolved_at = ?
               WHERE request_id = ? AND kind = ? AND id != ? AND state = 'pending'""",
            (to_db(utc_now()), request_id, kind, keep_id),
        )

    def turn_proposal(self, request_id: str, kind: str) -> Proposal | None:
        """This turn's pending proposal of a kind (a chat change collects calls)."""
        found = self._select(
            """SELECT * FROM proposals WHERE request_id = ? AND kind = ? AND state = 'pending'
               ORDER BY created_at, rowid LIMIT 1""",
            (request_id, kind),
        )
        return found[0] if found else None

    def extend_proposal(
        self,
        proposal_id: str,
        summary: str,
        details: dict[str, object],
        options: list[ProposalOption],
    ) -> None:
        """Rewrite a pending proposal with another call on it."""
        self._write(
            """UPDATE proposals SET summary = ?, details = ?, options = ?
               WHERE id = ? AND state = 'pending'""",
            (summary, json.dumps(details), json.dumps(options), proposal_id),
        )

    def supersede_open_proposals(self, conversation_id: str, kind: str, keep_id: str) -> int:
        """A newer proposal of a kind replaces the conversation's older open
        ones (one open research offer per chat)."""
        return self._write(
            """UPDATE proposals SET state = 'superseded', resolved_by = 'system', resolved_at = ?
               WHERE conversation_id = ? AND kind = ? AND id != ? AND state = 'pending'""",
            (to_db(utc_now()), conversation_id, kind, keep_id),
        )

    def unreported_proposals(self, conversation_id: str) -> list[Proposal]:
        """Resolved proposals the agent has not been told about yet."""
        marks = ",".join("?" * len(_RESOLVED))
        return self._select(
            f"""SELECT * FROM proposals WHERE conversation_id = ? AND reported = 0
                AND state IN ({marks}) ORDER BY resolved_at, rowid""",
            (conversation_id, *_RESOLVED),
        )

    def resolved_proposals_since(self, conversation_id: str, since: datetime) -> list[Proposal]:
        """Proposals resolved at or after a moment (a rerun's outcomes, told again)."""
        marks = ",".join("?" * len(_RESOLVED))
        return self._select(
            f"""SELECT * FROM proposals WHERE conversation_id = ? AND resolved_at >= ?
                AND state IN ({marks}) ORDER BY resolved_at, rowid""",
            (conversation_id, to_db(since), *_RESOLVED),
        )

    def unlinked_run_proposals(self, job_id: str) -> list[Proposal]:
        """The job's cards filed this round, not yet under a waiting message."""
        return self._select(
            """SELECT * FROM proposals WHERE job_id = ? AND origin = 'run'
               AND state = 'pending' AND message_id IS NULL ORDER BY created_at, rowid""",
            (job_id,),
        )

    def link_run_proposals(self, job_id: str, message_id: str, execution_id: str) -> None:
        """A parked run's cards show under its waiting message, for that execution."""
        self._write(
            """UPDATE proposals SET message_id = ?, execution_id = ?
               WHERE job_id = ? AND origin = 'run' AND state = 'pending' AND message_id IS NULL""",
            (message_id, execution_id, job_id),
        )

    def execution_proposals(self, execution_id: str) -> list[Proposal]:
        """Every card a paused execution waits on (oldest first)."""
        return self._select(
            "SELECT * FROM proposals WHERE execution_id = ? ORDER BY created_at, rowid",
            (execution_id,),
        )

    def latest_reply_proposals(self, conversation_id: str) -> list[Proposal]:
        """Pending, unexpired proposals under the conversation's latest
        assistant message - the only ones a typed answer may reach."""
        return self._select(
            """SELECT * FROM proposals WHERE conversation_id = ? AND state = 'pending'
               AND (expires_at IS NULL OR expires_at > ?)
               AND message_id = (
                   SELECT id FROM messages WHERE conversation_id = ? AND role = 'assistant'
                   ORDER BY created_at DESC, rowid DESC LIMIT 1)
               ORDER BY created_at, rowid""",
            (conversation_id, to_db(utc_now()), conversation_id),
        )

    def pending_run_proposals(self, user_id: str) -> list[Proposal]:
        """The user's runs waiting on a card (the Agents page's "Needs you")."""
        return self._select(
            """SELECT * FROM proposals WHERE user_id = ? AND origin = 'run' AND state = 'pending'
               ORDER BY created_at, rowid""",
            (user_id,),
        )

    def has_pending_run_proposal(self, job_id: str) -> bool:
        """Whether the job's run waits on a card (the scheduler skips it)."""
        found = self._select(
            "SELECT * FROM proposals WHERE job_id = ? AND origin = 'run' AND state = 'pending' LIMIT 1",
            (job_id,),
        )
        return bool(found)

    def consume_run_approval(self, job_id: str, signature: str) -> bool:
        """Spend one approved, unexpired run approval for exactly this call
        (tool + canonical arguments): True once, for the identical call only.
        Applying counts: the resumed run may start before the card finishes."""
        return (
            self._write(
                """UPDATE proposals SET consumed = 1
                   WHERE id = (
                       SELECT id FROM proposals
                       WHERE job_id = ? AND origin = 'run' AND consumed = 0
                         AND state IN ('approved', 'applying')
                         AND (expires_at IS NULL OR expires_at > ?)
                         AND json_extract(options, '$[' || chosen || '].payload.signature') = ?
                       ORDER BY resolved_at LIMIT 1)""",
                (job_id, to_db(utc_now()), signature),
            )
            == 1
        )

    def expire_run_proposals(self, now: datetime) -> list[Proposal]:
        """Run cards past their expiry become expired; returns them (their
        waiting runs are closed by the caller)."""
        stale = self._select(
            """SELECT * FROM proposals WHERE origin = 'run' AND state = 'pending'
               AND expires_at IS NOT NULL AND expires_at <= ?""",
            (to_db(now),),
        )
        for proposal in stale:
            self.claim_proposal(proposal.id, "expired", None, "system")
        return [p for p in (self.get_proposal(s.id, s.user_id) for s in stale) if p]

    def mark_reported(self, ids: list[str]) -> None:
        """The agent has been told these outcomes."""
        if ids:
            marks = ",".join("?" * len(ids))
            self._write(
                f"UPDATE proposals SET reported = 1 WHERE id IN ({marks})",
                tuple(ids),
            )
