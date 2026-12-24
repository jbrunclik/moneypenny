# ruff: noqa
# type: ignore
"""Names vulture (C2, `make lint`) can't see being used. Only parsed, never run.

A new finding is either dead (delete it) or belongs to one of these sections,
each with its reason. There is no baseline: dead code is deleted.
"""

# --- API wire format: Pydantic fields and StrEnum members, read by the client
# and by (de)serialization, never as Python attributes --------------------------
# src/api/schemas/jobs.py (the job list, built as dicts in job_responses.py)
area
editable
cost_7d_display
jobs_waiting
jobs_with_errors
pending_approvals
total_runs
total_completed
total_failed
total_unread
# src/api/schemas/documents.py (the Data page reads it)
bytes_limit
# src/api/schemas/projects.py (the sidebar and project page read them)
is_owner
author_name
instructions_limit
memory_limit
documents_limit
moved_ids
deleted_memories
deleted_documents
# src/api/schemas/admin.py
agents
month_chats
month_turns
over_threshold
daily
by_feature
by_model
runs_7d
failed_7d
recent_failures
providers
turns_7d
median_ms
p95_ms
tool_error_rate
database_bytes
files_bytes
last_backup_at
latest_migration
last_seen
generated_at
spend
browser_errors
layout_checks
standalone_count
threshold_usd
available
# src/api/schemas/jobs.py (the editor, runs, approvals) and agent_assist.py
RUNNING
COMPLETED
WAITING_APPROVAL
APPROVED
REJECTED
effective_instructions
system_type
unread_count
spend_today_usd
last_run_status
completed
total_cost_display
enhanced_prompt
# src/api/schemas/auth.py
client_id
# src/api/schemas/base.py (Pydantic reads it)
model_config
# src/api/schemas/chat.py
note_changes
accuracy_m
timestamp_ms
source_message_id
claim_index
prompt_length
model_fallback  # also a LangGraph state key (src/agent/graph_state.py)
ratable  # set as a dict key by serialize_messages_for_response
# src/api/schemas/client_errors.py
ERROR
UNHANDLED_REJECTION
LOGGED
COMPOSER_GAP
STRANDED_PAN
INSET_MISMATCH
ANCHOR_DRIFT
SCROLL_BOTTOM_MISS
# src/api/schemas/device_checks.py
build_marker
standalone
ua_summary
environment
measurements
notes
finished_at
# src/api/schemas/conversations.py
max_count
read_count
purge_at
trashed_ids
restored_ids
removed_ids
pinned_conversations
message_pagination
lost_reply
message_snippet
# src/api/schemas/costs.py
active
boundary_message_id
image_generation_cost_formatted
# src/api/schemas/files.py
messageId
fileIndex
image_index
# src/api/schemas/integrations.py
mfa_required
access_role
background_color
# src/api/schemas/kv_store.py
key_count
# src/api/schemas/proposals.py (a research card's plan, built as a dict in api/utils.py)
base_minutes
per_wave_minutes
parallelism
base_czk
per_item_czk
autostart
# src/api/schemas/programs.py
has_conversation
last_session_at
session_count
# src/api/schemas/system.py
short_name
maxFileSize
maxVideoFileSize
maxFilesPerMessage
allowedFileTypes
# src/enums.py: parsed from the `direction` query parameter
NEWER

# --- Serialized dataclass fields and TypedDict keys (asdict / JSON caches /
# dict access) ---------------------------------------------------------------
dead  # src/agent/tools/browser_artifact_check.py _Probe/ArtifactFindings key, filled by the in-page probe's JSON
probe_finished  # src/agent/tools/browser_artifact_check.py ArtifactFindings key, read by subscript in artifact_check.py
requests_blocked  # src/agent/tools/browser_artifact_check.py ArtifactFindings key, read by subscript in artifact_check.py
edge  # src/agent/tools/pdf_check.py _OffPage key, read by subscript in _file_lines
off_page  # src/agent/tools/pdf_check.py _Found key, filled by the sandbox script's JSON
overlaps  # src/agent/tools/pdf_check.py _Found key, filled by the sandbox script's JSON
# src/agent/tools/garmin_blocks.py Block/BlocksResult keys, sent to the model as JSON
avg_w
avg_hr
max_hr
decoupling_pct
minutes_per_point
power_w
hr_bpm
pauses_note
# src/agent/graph_state.py: the turn's budget (LangGraph state keys)
turn_started_at
turn_time_budget_s
turn_cost_usd
turn_context_cost_usd
failed_calls
final_answer
wrap_up_noticed
batching_hinted
recent_rounds
ab_warned
seen_results
session_gap  # src/agent/history.py MessageMetadata
created_by_message_id  # src/db/models/dataclasses.py: rows mirror their table
reported  # Proposal: mirrors its column, read in SQL (unreported_proposals)
resolved_at  # Proposal: mirrors its column, read in SQL (ordering, the rerun note)
consumed  # Proposal: mirrors its column, read in SQL (consume_run_approval)
last_viewed_at
last_used_at
hrv_status  # src/services/planner/models.py PlannerHealthSummary
_.hrv_status
# Never set, but cached dashboards carry the key and PlannerHealthSummary(**data)
# would reject them without the field
training_status
wind_speed  # src/utils/weather.py WeatherPeriod / WeatherForecast
wind_direction
cloud_coverage
fetched_at
gemini_file_uri  # src/utils/files.py UploadedFile / StoredFile (read as file["..."])
gemini_upload_error
history_file_id  # src/utils/files.py UploadedFile (read as file.get("history_file_id"))

# --- Framework interfaces -----------------------------------------------------
_.row_factory  # sqlite3.Connection
init_connection  # yoyo DatabaseBackend (src/db/models/migration_backend.py)
_.begin
_._in_transaction
raise_error  # langchain BaseCallbackHandler (src/agent/cancellation.py)
_.on_llm_new_token
_.base_exceptions  # limits Storage (src/utils/rate_limit_storage.py)
_.incr
_.get_expiry
_.ignore_links  # html2text.HTML2Text options (src/agent/tools/web.py)
_.ignore_images
_.ignore_emphasis
_.body_width
_.handle_starttag  # html.parser.HTMLParser callbacks (src/agent/tools/artifact_checklist.py)
_.handle_endtag
_.handle_data
# src/agent/tools/browser_worker.py: dispatched as getattr(self, f"_do_{name}")
_._do_navigate
_._do_artifact_check
_._do_click
_._do_type
_._do_screenshot
_._do_extract
_._do_scroll
_._do_back
_._do_press
_._do_select
_._do_download
_._do_close
_._do_cleanup_stale
# Env vars read by the systemd unit / gunicorn command line, declared in
# Config like every other setting
GUNICORN_WORKERS
GUNICORN_THREADS
GUNICORN_TIMEOUT_SECONDS
GUNICORN_GRACEFUL_TIMEOUT_SECONDS
GUNICORN_MAX_REQUESTS
GUNICORN_MAX_REQUESTS_JITTER
# tests/e2e_server: signal handler signature, Mock configuration
signum
_.__enter__
_.__exit__
_.return_value
_.side_effect

# --- Test seams: reset or inspect module state from tests ---------------------
reset_slots  # src/agent/deep_research/orchestrator.py
clear_cached_clients  # src/agent/gemini_clients.py
clear_graph_cache  # src/agent/graph_cache.py
clear_sessions  # src/agent/tools/garmin_session.py
stop_malloc_trimmer  # src/utils/malloc_trim.py
_.connection_count  # src/utils/connection_pool.py
_.peek  # src/utils/lazy.py (tests/conftest.py)
_._validated_body  # src/api/validation.py: the OpenAPI/query tests find views by it
_._validated_query
_.pending_proposals  # src/db/models/proposals.py: the proposal tests read open cards by it

# --- Staged rollout: shipped ahead of their callers ---------------------------
# Timezone migration step 2a (docs/superpowers/specs/2026-10-26-timezone-aware-
# datetimes-design.md): step 2b moves the app onto them, then drop these lines
local_today  # src/utils/clock.py
local_day_start
local_month_bounds
planner_cutoff
normalize_cursor  # src/db/models/timestamps.py
ends  # src/agent/tools/scheduling.py Spec key, read as spec["ends"]
claimed_at  # ScheduledItem field, written through dataclasses.fields()
chat_items  # CommandCenterResponse field, read by the client (CommandCenter.ts)
action_id  # src/services/program_setup.py SetupChange key, read as change.get("action_id")
declined_at  # src/services/program_setup.py DeclinedEntry key, read as e["declined_at"]
httpStatusCode  # src/services/page_extract.py Exa reply key, read with .get("httpStatusCode")
costDollars  # src/services/page_extract.py Exa reply key, read with .get("costDollars")
response_end_ms  # src/api/schemas/client_timing.py BootMarks field, read via model_dump() in routes/client_timing.py
dom_content_loaded_ms  # src/api/schemas/client_timing.py BootMarks field, read via model_dump() in routes/client_timing.py
script_ms  # src/api/schemas/client_timing.py BootMarks field, read via model_dump() in routes/client_timing.py
auth_ms  # src/api/schemas/client_timing.py BootMarks field, read via model_dump() in routes/client_timing.py
data_ms  # src/api/schemas/client_timing.py BootMarks field, read via model_dump() in routes/client_timing.py
route_ms  # src/api/schemas/client_timing.py BootMarks field, read via model_dump() in routes/client_timing.py
ready_ms  # src/api/schemas/client_timing.py BootMarks field, read via model_dump() in routes/client_timing.py
list_ms  # src/api/schemas/client_timing.py BootMarks field, read via model_dump() in routes/client_timing.py
get_workouts  # evals/fakes.py FakeGarmin, called by name through garmin.safe_api_call
update_workout  # evals/fakes.py FakeGarmin, called by name through garmin.safe_api_call
