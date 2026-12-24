# API Design

The API follows RESTful principles with OpenAPI documentation and Pydantic request validation. Rate limiting and error handling have their own pages: [Rate Limiting](rate-limiting.md), [Error Handling](error-handling.md).

## OpenAPI Documentation

The API is documented using [APIFlask](https://apiflask.com/) which automatically generates an OpenAPI 3.0 specification.

### Available Documentation

- **OpenAPI Spec**: [/api/openapi.json](http://localhost:8000/api/openapi.json) - JSON specification
- **Swagger UI**: [/api/docs](http://localhost:8000/api/docs) - Interactive API documentation
- **Static Spec**: [static/openapi.json](../../static/openapi.json) - Committed spec file for TypeScript generation

### TypeScript Type Generation

Types are auto-generated from the OpenAPI spec using [openapi-typescript](https://www.npmjs.com/package/openapi-typescript):

```bash
# Generate types from the committed spec
make types
```

This creates `web/src/types/generated-api.ts`. The manual types in [api.ts](../../web/src/types/api.ts) re-export these and add frontend-only types (e.g., `StreamEvent`, `ThinkingState`).

### Adding Response Schemas

Response schemas are defined in the feature modules of [src/api/schemas/](../../src/api/schemas/) (e.g. `agents.py`, `conversations.py`) alongside request schemas; import from the module directly - the package re-exports nothing. Use `@api.output()` for success responses and `@api.doc(responses=[...])` to document error status codes:

```python
from apiflask import APIBlueprint
from src.api.schemas.my_feature import MyResponse
from src.api.errors import raise_not_found_error

api = APIBlueprint("api", __name__, url_prefix="/api")

@api.route("/endpoint/<item_id>", methods=["GET"])
@api.output(MyResponse)  # 200 response - generates OpenAPI schema
@api.doc(responses=[404])  # Document possible error codes
@require_auth
def my_endpoint(user: User, item_id: str) -> tuple[dict, int]:
    item = db.get_item(item_id)
    if not item:
        raise_not_found_error("Item")  # Raises APIError, handled by error processor
    return {"id": item.id, "name": item.name}, 200
```

**Timestamps**: a field holding an instant is typed `Timestamp` (from `src/api/schemas/base.py`, a string with `format: date-time`) and filled with `to_api(dt)` from `src/utils/clock.py`, which writes UTC with an explicit offset, `YYYY-MM-DDTHH:MM:SS.ffffff+00:00`. A value without an offset would be read as browser-local time. `tests/integration/test_api_timestamps.py` checks both the spec and live responses (rule B12).

**Note**: Error responses use `raise_xxx_error()` functions from [errors.py](../../src/api/errors.py), which raise `APIError` exceptions. These are handled by the custom error processor in [app.py](../../src/app.py) and return our standardized error format.

### Response Validation

APIFlask validates responses against schemas in development mode:
- Enable via `app.config["VALIDATION_MODE"] = "response"`
- Automatically enabled in tests via the `openapi_client` fixture
- Disabled in production for performance

### Regenerating the Spec

To update the static OpenAPI spec after adding new endpoints or schemas:

```bash
# Export OpenAPI spec to static/openapi.json
make openapi

# Generate TypeScript types from the spec
make types
```

This workflow should be run whenever you modify:
- Response schemas in `src/api/schemas/<feature>.py`
- Endpoint definitions or `@api.output()` decorators in `src/api/routes/`

### Key Files

- [app.py](../../src/app.py) - APIFlask configuration
- [schemas/](../../src/api/schemas/) - Request and response Pydantic schemas, one module per feature
- [routes/](../../src/api/routes/) - API endpoints organized by feature (see Route Organization below)
- [static/openapi.json](../../static/openapi.json) - Generated OpenAPI specification
- [web/src/types/generated-api.ts](../../web/src/types/generated-api.ts) - Auto-generated TypeScript types
- [web/src/types/api.ts](../../web/src/types/api.ts) - Frontend type definitions
- [tests/integration/test_openapi.py](../../tests/integration/test_openapi.py) - OpenAPI spec tests

### Route Organization

Routes are organized into focused modules by feature area and registered via
`register_blueprints()` in [routes/__init__.py](../../src/api/routes/__init__.py).

**Auth-related routes** (`/auth` prefix):
- [routes/auth.py](../../src/api/routes/auth.py) - Google authentication
- [routes/todoist.py](../../src/api/routes/todoist.py) - Todoist OAuth
- [routes/calendar.py](../../src/api/routes/calendar.py) - Google Calendar OAuth, calendar selection
- [routes/garmin.py](../../src/api/routes/garmin.py) - Garmin Connect
- [routes/rouvy.py](../../src/api/routes/rouvy.py) - Rouvy

**API routes** (`/api` prefix):
- [routes/system.py](../../src/api/routes/system.py) - Models, config, version, health
- [routes/memory.py](../../src/api/routes/memory.py) - User memory management
- [routes/notes.py](../../src/api/routes/notes.py) - Topic notes: list, correct, delete, restore
- [routes/documents.py](../../src/api/routes/documents.py) - Saved documents: list, download, delete, restore
- [routes/projects.py](../../src/api/routes/projects.py) - Projects, and moving chats in and out of them
- [routes/settings.py](../../src/api/routes/settings.py) - User settings; [instructions_review.py](../../src/api/routes/instructions_review.py) (the instructions Review) attaches to its blueprint
- [routes/conversations.py](../../src/api/routes/conversations.py) - Conversation list, CRUD, anonymous mode, sync; owns the shared `Conversations` blueprint that
  [conversation_messages.py](../../src/api/routes/conversation_messages.py) (messages, truncate), [conversation_organize.py](../../src/api/routes/conversation_organize.py) (archive, pins),
  [conversation_search.py](../../src/api/routes/conversation_search.py), [conversation_trash.py](../../src/api/routes/conversation_trash.py), [message_feedback.py](../../src/api/routes/message_feedback.py) (thumbs-down),
  [proposals.py](../../src/api/routes/proposals.py) (approve, decline or re-offer a card) and [schedules.py](../../src/api/routes/schedules.py) (a chat's scheduled items) attach their routes to
- [routes/chat.py](../../src/api/routes/chat.py) - batch, stream, interject, stop, finish now, stream resume - see [Chat and Streaming](../features/chat-and-streaming.md)
- [routes/files.py](../../src/api/routes/files.py) - File serving, thumbnails
- [routes/artifacts.py](../../src/api/routes/artifacts.py) - An artifact version's HTML for the sandboxed frame, and its saved state
- [routes/costs.py](../../src/api/routes/costs.py) - Cost tracking, compaction status
- [routes/planner.py](../../src/api/routes/planner.py) - Planner dashboard
- [routes/jobs.py](../../src/api/routes/jobs.py) - Jobs (`/api/jobs`): the overview of every scheduled item and standing job, standing chat CRUD, run, runs, viewed, conversation sync; owns the shared `jobs` blueprint that
  [approvals.py](../../src/api/routes/approvals.py) (`/api/approvals`: the runs waiting on a card)
  and [agent_assist.py](../../src/api/routes/agent_assist.py) (AI-assist helpers) attach their routes to
- [routes/kv_store.py](../../src/api/routes/kv_store.py) - K/V store (`/api/kv`)
- [routes/push.py](../../src/api/routes/push.py) - Web Push (`/api/push`)
- [routes/sports.py](../../src/api/routes/sports.py), [routes/language.py](../../src/api/routes/language.py) - program features, generated by the shared factory in [routes/programs.py](../../src/api/routes/programs.py), with quick actions from [program_quick_actions.py](../../src/api/routes/program_quick_actions.py) and their setup Review from [program_setup_review.py](../../src/api/routes/program_setup_review.py)
- [routes/admin.py](../../src/api/routes/admin.py) - The admin page and spend status; [admin_device_checks.py](../../src/api/routes/admin_device_checks.py) attaches the device check runs to its blueprint
- [routes/client_errors.py](../../src/api/routes/client_errors.py), [routes/client_timing.py](../../src/api/routes/client_timing.py) - Browser error and startup timing reports

**Helper modules** ([helpers/](../../src/api/helpers/)):
- [chat_turn.py](../../src/api/helpers/chat_turn.py) - turn setup shared by batch and streaming
- [chat_streaming.py](../../src/api/helpers/chat_streaming.py), [stream_producer.py](../../src/api/helpers/stream_producer.py), [stream_consumer.py](../../src/api/helpers/stream_consumer.py), [stream_finalize.py](../../src/api/helpers/stream_finalize.py) - the stream and its producer, consumer and finalize steps
- [chat_save.py](../../src/api/helpers/chat_save.py) - saving a finished turn
- [stream_resume.py](../../src/api/helpers/stream_resume.py) - stream journal and resume
- [job_responses.py](../../src/api/helpers/job_responses.py), [standing_responses.py](../../src/api/helpers/standing_responses.py) - the jobs overview; standing chat, run and approval response dicts
- [standing_context.py](../../src/agent/standing_context.py) - a standing chat's (agent / sports / language) instructions, data and kv namespace for a turn; [program_context.py](../../src/agent/program_context.py) loads a program's stored data for it

## Request Validation

The API uses Pydantic v2 for request validation. All validation follows a consistent pattern using the `@validate_request` decorator. The decorator also puts the schema in the OpenAPI spec as the request body (as APIFlask's `@api.input` would), so `make openapi && make types` generates the frontend request type. Request schemas inherit `RequestModel` and response schemas `ResponseModel` (`src/api/schemas/base.py`): a response lists every property as required (the server always sends it), a request leaves defaulted fields optional, and `make types` runs openapi-typescript with `--default-non-nullable false` so the types follow `required` alone.

### Schema Location

Request schemas are defined in the feature modules of [src/api/schemas/](../../src/api/schemas/):
- `GoogleAuthRequest` - POST /auth/google
- `CreateConversationRequest` - POST /api/conversations
- `UpdateConversationRequest` - PATCH /api/conversations/<id>
- `ChatRequest` - POST /api/conversations/<id>/chat/batch and .../chat/stream (also `client_message_id`, `rerun_mode`, `client_location`)
- `FileAttachment` - Nested schema for file uploads

### Adding Validation to a New Endpoint

**1. Define the schema in `src/api/schemas/<feature>.py`:**

```python
from pydantic import Field, field_validator

from src.api.schemas.base import RequestModel

class MyRequest(RequestModel):
    name: str = Field(..., min_length=1, max_length=100)
    count: int = Field(default=10, ge=1, le=100)

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        if v.startswith("_"):
            raise ValueError("Name cannot start with underscore")
        return v
```

**2. Apply the decorator to your route:**

```python
from src.api.schemas.my_feature import MyRequest
from src.api.validation import validate_request
from src.db.models import User

@api.route("/endpoint", methods=["POST"])
@require_auth
@validate_request(MyRequest)
def my_endpoint(user: User, data: MyRequest) -> tuple[dict, int]:
    # user is injected by @require_auth
    # data is the validated Pydantic model from @validate_request
    name = data.name
    count = data.count
    ...
```

### Decorator Order

Decorators are applied bottom-to-top, so the order matters:

```python
@api.route("/endpoint", methods=["POST"])
@require_auth           # 2nd: checks auth, injects user
@validate_request(...)  # 1st: validates JSON, appends data after user
def handler(user: User, data: MySchema):
    ...
```

This means auth errors return before validation is attempted (correct behavior - don't validate requests from unauthenticated users). The `user` argument comes first (from `@require_auth`), followed by `data` (from `@validate_request`).

### Query Strings

Query parameters go through `@validate_query(Schema)` (same module), never `request.args` (rule B4; `tests/unit/test_route_input.py` checks it). The schema inherits `QueryModel` (`src/api/schemas/base.py`) and lives in the feature's schemas module; the validated model is injected as `query` after `user` (and `data`) and before URL parameters, a bad value is the standard 400 `VALIDATION_ERROR` naming the field, and the parameters appear in the OpenAPI spec (as APIFlask's `@api.input(location="query")` would document them), so the generated types carry them.

```python
@api.route("/conversations/<conv_id>/messages", methods=["GET"])
@require_auth
@validate_query(MessagesPageQuery)
def get_messages(user: User, query: MessagesPageQuery, conv_id: str) -> ...:
    query.limit, query.cursor, query.direction
```

Every value arrives as a string. The `parse_int` / `parse_flag` helpers in `base.py` keep the routes' reading of them: a blank or unparsable number falls back to its default and is then clamped (page sizes), and a flag is true only for `"true"` (any case). Use a plain typed field (or `Field(ge=...)`) where a bad value should be a 400 instead.

### Two-Phase File Validation

File uploads use two-phase validation:

1. **Structure (Pydantic)**: Field presence, MIME type in allowed list, file count limit
2. **Content (validate_files)**: Base64 decoding, file size limits, magic bytes verification

This allows fast-fail on structure before expensive base64 operations.

### Magic Bytes Validation

After base64 decoding and size validation, files are verified using `python-magic` (libmagic) to ensure file content matches the claimed MIME type. This prevents MIME type spoofing attacks where malicious files are disguised as allowed types.

**How it works:**
1. Binary file formats (images, PDF) are validated by comparing magic-detected MIME type against allowed aliases
2. Text-based formats (text/plain, markdown, csv, json) skip magic validation since libmagic detection is unreliable for these
3. If magic detection fails (library error), validation passes to avoid blocking legitimate files

**MIME type aliases:**
The `MIME_TYPE_ALIASES` dict in [files.py](../../src/utils/files.py) maps claimed MIME types to acceptable magic-detected types. This handles cases where libmagic detects a slightly different type (e.g., `text/x-python` for Python source vs `text/plain`).

**System dependency:**
Requires `libmagic` system library:
- macOS: `brew install libmagic`
- Ubuntu/Debian: `apt-get install libmagic1`
- Alpine: `apk add libmagic`

**Key files:**
- [files.py](../../src/utils/files.py) - `verify_file_type_by_magic()`, `MIME_TYPE_ALIASES`, `TEXT_BASED_MIME_TYPES`
- [test_files.py](../../tests/unit/test_files.py) - Unit tests for magic validation

### Error Response Format

Validation errors return the standard error format:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable error message",
    "retryable": false,
    "details": {"field": "field_name"}
  }
}
```

### Key Files

- [schemas/](../../src/api/schemas/) - Pydantic schema definitions (one module per feature)
- [validation.py](../../src/api/validation.py) - `@validate_request` decorator and error conversion
- [errors.py](../../src/api/errors.py) - Error response helpers
- [files.py](../../src/utils/files.py) - Content validation for files

## See Also

- [Rate Limiting](rate-limiting.md) - per-category limits and decorators
- [Error Handling](error-handling.md) - error format, frontend error UX
- [Authentication](authentication.md) - `@require_auth`, JWT
- [File Handling](../features/file-handling.md) - uploads validated here
