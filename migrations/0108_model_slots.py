"""Chats and jobs store a slot (fast/balanced/advanced), not a model id.

Dec 8 2026: the admin's provider switch (Gemini or OpenAI) picks the model
for each slot at run time. docs/features/model-providers.md.
"""

from yoyo import step

__depends__ = {"0107_client_boot_timings_list"}

_TABLES = ("conversations", "scheduled_items")

_TO_SLOT = """
UPDATE {table} SET model = CASE
    WHEN model IN ('fast', 'balanced', 'advanced') THEN model
    WHEN model = 'gemini-4-neon' THEN 'balanced'
    WHEN model IN ('gemini-4-carbon', 'gemini-3.1-pro-preview') THEN 'advanced'
    ELSE 'fast'
END
WHERE model IS NOT NULL
"""

_TO_MODEL = """
UPDATE {table} SET model = CASE model
    WHEN 'balanced' THEN 'gemini-4-neon'
    WHEN 'advanced' THEN 'gemini-4-carbon'
    WHEN 'fast' THEN 'gemini-4-hydrogen'
    ELSE model
END
WHERE model IS NOT NULL
"""

steps = [step(_TO_SLOT.format(table=t), _TO_MODEL.format(table=t)) for t in _TABLES]
