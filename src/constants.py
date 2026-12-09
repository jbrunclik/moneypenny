"""True constants - unit conversions and mathematical constants.

These are fundamental constants that should never need to be changed.
For developer-configurable values, see config.py.

Guidelines:
- Only include truly immutable values (unit conversions)
- Use SCREAMING_SNAKE_CASE for constant names
- Include units in the constant name (e.g., _SECONDS, _BYTES)
"""

# =============================================================================
# Time Constants (Base Units)
# =============================================================================

SECONDS_PER_MINUTE = 60
SECONDS_PER_HOUR = 60 * SECONDS_PER_MINUTE
SECONDS_PER_DAY = 24 * SECONDS_PER_HOUR
SECONDS_PER_WEEK = 7 * SECONDS_PER_DAY

# The planner starts a new day at this local hour (APP_TIMEZONE), not at midnight
PLANNER_RESET_HOUR = 4

# =============================================================================
# Size Constants (Base Units)
# =============================================================================

BYTES_PER_KB = 1024
BYTES_PER_MB = 1024 * BYTES_PER_KB

# =============================================================================
# Token Constants
# =============================================================================

# =============================================================================
# Skills (src/agent/skills/<name>/SKILL.md)
# =============================================================================
# A standing chat's name and instructions (the agent API and create_standing_chat)
AGENT_NAME_MAX_CHARS = 100
FEEDBACK_NOTE_MAX_CHARS = 300  # an answer-feedback "Other" note
AGENT_INSTRUCTIONS_MAX_CHARS = 10_000
SKILL_MAX_DESCRIPTION_CHARS = 300  # index entry - always in the prompt
SKILL_MAX_BODY_CHARS = 12_000  # ~3k tokens per load

# trafilatura parses one page at a time (src/agent/tools/trafilatura_lock.py):
# a wait for the lock past this long takes the plain html2text path instead of
# stalling every turn's parsing in the worker; every parse pass sees at most
# this much of a page (web_content.extract_text_from_html cuts it first)
TRAFILATURA_MAX_HTML_CHARS = 1_500_000
TRAFILATURA_LOCK_WAIT_SECONDS = 10.0

# The Gemini API rejects a request deadline below this (400 INVALID_ARGUMENT,
# "Minimum allowed deadline is 10s")
GEMINI_MIN_REQUEST_DEADLINE_SECONDS = 10

# The per-turn memory list shows each memory id's first this-many characters
# (a UUID prefix: a clash in one bank of 200 is ~1 in 200,000); the memory tools
# take that prefix or the full id
MEMORY_SHORT_ID_CHARS = 8

# Gemini's documented average for estimating tokens from text: the embedding
# API returns no usage, so embedding spend is priced from characters sent
EMBEDDING_CHARS_PER_TOKEN = 4
