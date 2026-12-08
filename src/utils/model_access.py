"""Which slots (fast/balanced/advanced) an account may use (Config.ADMIN_ONLY_SLOTS).

Admin-only slots are left out of the model list, refused when a chat or job is
saved with one, and a chat or job that still stores one runs on DEFAULT_SLOT.
Background work that runs on a role (the deep-research writer, memory defrag,
the eval judge) is not account-bound and unaffected.
"""

from src.config import Config
from src.utils.model_roles import SLOTS, Slot, slot_for


def is_admin_email(email: str) -> bool:
    """Whether the address is in ADMIN_EMAILS (case-insensitive)."""
    return email.lower() in {admin.lower() for admin in Config.ADMIN_EMAILS}


def slot_allowed(email: str, slot: str) -> bool:
    """Whether the account may pick the slot for a chat or job."""
    if slot not in SLOTS:
        return False
    return slot not in Config.ADMIN_ONLY_SLOTS or is_admin_email(email)


def slots_for(email: str) -> list[Slot]:
    """The slots the account may pick, in SLOTS order."""
    return [slot for slot in SLOTS if slot_allowed(email, slot)]


def turn_slot(email: str, stored: str | None) -> Slot:
    """The slot a turn or run uses: the stored one (a slot or a model id from
    before slots), unless it is admin-only and the account is not an admin."""
    slot = slot_for(stored)
    if slot in Config.ADMIN_ONLY_SLOTS and not is_admin_email(email):
        return slot_for(None)
    return slot
