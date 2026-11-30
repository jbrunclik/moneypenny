"""When the chat list was first drawn at startup, and whether it came from
the copy kept on the device (Nov 30 2026, faster startup): the list stopped
waiting on the integration checks and is drawn from the device on a repeat
open, so `list_ms` by `list_cached` shows what each change bought."""

from yoyo import step

__depends__ = {"0106_message_model_fallback"}

steps = [
    step(
        "ALTER TABLE client_boot_timings ADD COLUMN list_ms INTEGER",
        "ALTER TABLE client_boot_timings DROP COLUMN list_ms",
    ),
    step(
        "ALTER TABLE client_boot_timings ADD COLUMN list_cached INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE client_boot_timings DROP COLUMN list_cached",
    ),
]
