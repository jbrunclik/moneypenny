"""Who takes care of an event on a calendar the family shares.

A shared calendar is one that at least two people here have selected. The
answer lives on the Google Calendar event itself (a shared extended property
Google's own apps do not show), so everyone's planner reads the same one. An
event nobody was named for follows the calendar's usual person; a calendar
without a usual person counts for everyone.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from src.services.planner.models import Member

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from src.db.models import User
    from src.services.planner.models import PlannerEvent

# The event's shared extended property: user ids, comma separated
OWNER_PROPERTY = "moneypenny_owner"
# kv_store namespace; the key is the calendar's id, kept for each of its members
USUAL_OWNER_NAMESPACE = "planner_usual_owner"


def first_name(user: User) -> str:
    """The name a family uses."""
    return user.name.split()[0] if user.name.strip() else "Someone"


def shared_calendar_members(users: Iterable[User]) -> dict[str, list[Member]]:
    """Every calendar at least two people selected, with those people.

    Selecting proves nothing by itself (the ids are the client's). What shows
    these names is an event Google gave this user for that calendar, and what
    changes one is a write Google allowed them to make.
    """
    members: dict[str, list[Member]] = {}
    for user in users:
        for calendar_id in user.google_calendar_selected_ids or []:
            if calendar_id == "primary" or calendar_id == user.google_calendar_email:
                continue
            members.setdefault(calendar_id, []).append(Member(id=user.id, name=first_name(user)))
    return {calendar: people for calendar, people in members.items() if len(people) > 1}


def split_ids(value: str | None) -> list[str]:
    """The user ids in a stored owner value."""
    return [part for part in (value or "").split(",") if part]


def assign_owners(
    events: Iterable[PlannerEvent],
    user_id: str,
    members: Mapping[str, list[Member]],
    usual: Mapping[str, list[str]],
) -> None:
    """Fill in who has each shared event, and whether it takes this user's time."""
    for event in events:
        people = members.get(event.calendar_id or "")
        if not people:
            continue
        known = {person["id"] for person in people}
        named = [owner for owner in event.owner_ids if owner in known]
        by_default = [owner for owner in usual.get(event.calendar_id or "", []) if owner in known]
        event.members = list(people)
        event.owner_ids = named or by_default
        event.owner_is_usual = not named and bool(by_default)
        event.takes_my_time = not event.owner_ids or user_id in event.owner_ids


def owner_of(event: Mapping[str, Any]) -> list[str]:
    """The owners a raw Google event names."""
    shared = (event.get("extendedProperties") or {}).get("shared") or {}
    return split_ids(shared.get(OWNER_PROPERTY))
