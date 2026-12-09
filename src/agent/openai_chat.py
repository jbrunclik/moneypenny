"""OpenAI chat models (on Microsoft Foundry) for the provider switch.

The Responses API through langchain-openai (verified Dec 8 2026, see the spec's
"Verified" section): reasoning summaries stream as `reasoning` blocks, tool
loops run with store=False, and a history written by Gemini is accepted once
its thinking blocks and signatures are gone. Messages are built in the app's
Gemini shape (src/agent/message_content.py); to_openai_messages converts them
on every request. docs/features/model-providers.md.
"""

from langchain_core.language_models import BaseChatModel, LanguageModelInput
from langchain_core.messages import AIMessage, BaseMessage
from langchain_openai import ChatOpenAI

from src.config import Config
from src.utils.files import media_unsupported_reason

# Appended to the system prompt for OpenAI models only: the Gemini-tuned prompt
# left gpt-6.1-terra saying "I'll remember" without calling manage_memory, and
# describing a proposed reminder without its content (smoke evals, Dec 8 2026).
# The first full run (124/170, Dec 8 2026) added three habits: asking "shall I?"
# after a clear request, skipping a requested item because a similar one
# existed, and clarifying questions in place of an answer
OPENAI_TOOL_RULES = """

# Tool use rules
- Saying you will remember, save, change or schedule something is only true once
  the tool call that does it has run in this turn. When the user tells you a fact
  about themselves, a preference, or a plan that matters later, call
  manage_memory before you reply - never only promise to remember it.
- When a tool proposes something for the user to confirm on a card (a reminder,
  a scheduled job, a change), your reply still states what it is: for a
  reminder, what it reminds them of and when.
- A clear request to add, move, change or remove something is the go-ahead: make
  the change with the tool in this turn, then say what you did. The rule to ask
  "Move [event] to [time]?" first is for a change you infer; when the user names
  the change ("it moved to 9:00, update it"), that message is the explicit yes. Do every item
  the user listed; if one looks like something that already exists, still do it
  and mention the existing one.
- Answer first. When a detail is missing but a sensible assumption works, answer
  on that assumption and state it in a few words; ask at most one short question,
  after the answer, never instead of it. Asked to help with something (a
  presentation, a plan, a text, a choice), start on it in this reply - an
  outline, first points or a draft - then ask what to adjust.
- A skill you loaded sets the shape of the answer: give what it asks for (for a
  product choice, the 2-4 options it compares, with prices and shops), not a
  single pick.
- A question a dedicated tool answers (weather, a route, the calendar, tasks)
  needs no research or web_search on top of it."""

# Where langchain-google-genai keeps the thought signatures of tool calls
_GEMINI_SIGNATURES_KEY = "__gemini_function_call_thought_signatures__"

# A message content block (LangChain's dict-shaped parts)
Block = dict[str, object]


def _file_block(block: Block) -> Block:
    """A PDF (the app sends it as an image block, which Gemini takes inline)
    as the file block OpenAI wants for anything that is not an image."""
    mime = str(block.get("mime_type", "application/pdf"))
    return {
        "type": "file",
        "base64": block["base64"],
        "mime_type": mime,
        "filename": "document.pdf" if mime == "application/pdf" else "attachment",
    }


def _media_note(block: Block) -> Block:
    """The note a video or audio attachment becomes: OpenAI takes neither."""
    mime = str(block.get("mime_type", ""))
    kind = "Video" if mime.startswith("video/") else "Audio"
    name = block.get("name") or kind.lower()
    return {
        "type": "text",
        "text": f"[{kind} '{name}' could not be attached: "
        f"{media_unsupported_reason(mime)}. Tell the user.]",
    }


def _gemini_only(block: Block) -> bool:
    """Gemini's own reasoning parts: meaningless (and refused) on OpenAI."""
    return block.get("type") == "thinking" or bool(block.get("thought"))


def _without_signature(block: Block) -> Block:
    """The block without the Gemini signature in its extras."""
    extras = block.get("extras")
    if not isinstance(extras, dict):
        return block
    kept = {k: v for k, v in extras.items() if k != "signature"}
    out = {k: v for k, v in block.items() if k != "extras"}
    if kept:
        out["extras"] = kept
    return out


def _block(block: str | Block) -> str | Block | None:
    """The block as OpenAI takes it, or None to drop it."""
    if not isinstance(block, dict):
        return block
    if _gemini_only(block):
        return None
    kind = block.get("type")
    if kind == "media":
        return _media_note(block)
    is_image = str(block.get("mime_type", "")).startswith("image/")
    if kind == "image" and "base64" in block and not is_image:
        return _file_block(block)
    return _without_signature(block)


def _message(message: BaseMessage) -> BaseMessage:
    """The message with its content blocks converted and Gemini signatures gone."""
    update: dict[str, object] = {}
    if isinstance(message.content, list):
        blocks = (_block(b) for b in message.content)
        update["content"] = [b for b in blocks if b is not None]
    if isinstance(message, AIMessage) and _GEMINI_SIGNATURES_KEY in message.additional_kwargs:
        update["additional_kwargs"] = {
            k: v for k, v in message.additional_kwargs.items() if k != _GEMINI_SIGNATURES_KEY
        }
    return message.model_copy(update=update) if update else message


def _with_tool_rules(messages: list[BaseMessage]) -> list[BaseMessage]:
    """The messages with OPENAI_TOOL_RULES appended to the leading system message."""
    if not messages or messages[0].type != "system":
        return messages
    first = messages[0]
    content: str | list[str | Block]
    if isinstance(first.content, str):
        content = first.content + OPENAI_TOOL_RULES
    else:
        content = [*first.content, {"type": "text", "text": OPENAI_TOOL_RULES}]
    return [first.model_copy(update={"content": content}), *messages[1:]]


def to_openai_messages(
    messages: list[BaseMessage], *, tool_rules: bool = True
) -> list[BaseMessage]:
    """Gemini-shaped messages (the app's own, or a Gemini turn's history) as
    the Responses API takes them, with the OpenAI tool rules unless told not."""
    converted = [_message(m) for m in messages]
    return _with_tool_rules(converted) if tool_rules else converted


class _FoundryChat(ChatOpenAI):
    """ChatOpenAI that converts the app's messages on every request."""

    # The chat turn's tool rules; side calls (titles, the gate) go without
    tool_rules: bool = True

    def _get_request_payload(
        self, input_: LanguageModelInput, *, stop: list[str] | None = None, **kwargs: object
    ) -> dict[str, object]:
        messages = self._convert_input(input_).to_messages()
        converted = to_openai_messages(messages, tool_rules=self.tool_rules)
        return super()._get_request_payload(converted, stop=stop, **kwargs)


_EFFORTS = frozenset({"minimal", "low", "medium", "high"})


def openai_effort(thinking_level: str | None, role: str) -> str:
    """An explicit thinking level (the freshness gate) where OpenAI has it,
    else the role's configured effort."""
    if thinking_level in _EFFORTS:
        return str(thinking_level)
    return Config.OPENAI_REASONING_EFFORT.get(role, "medium")


def openai_chat_model(
    model_id: str,
    *,
    effort: str,
    include_thoughts: bool,
    timeout: float,
    max_retries: int,
    tool_rules: bool = True,
    include_response_headers: bool = False,
) -> BaseChatModel:
    """An OpenAI model deployed on Foundry (deployment name = model id).

    Reasoning models take no temperature; effort is the reasoning depth and a
    summary of the reasoning streams only when thoughts are shown. tool_rules
    False leaves the system prompt as given (side calls); include_response_headers
    puts the HTTP headers in response_metadata.
    """
    if not Config.provider_credentials_ok("openai"):
        raise ValueError(
            "OpenAI has no credentials: set FOUNDRY_ENDPOINT (https) and FOUNDRY_API_KEY"
        )
    reasoning: dict[str, str] = {"effort": effort}
    if include_thoughts:
        reasoning["summary"] = "auto"
    return _FoundryChat(
        model=model_id,
        base_url=Config.FOUNDRY_ENDPOINT.rstrip("/") + "/openai/v1/",
        api_key=Config.FOUNDRY_API_KEY,  # type: ignore[arg-type]
        use_responses_api=True,
        output_version="responses/v1",
        reasoning=reasoning,
        store=False,
        # With store off, reasoning goes back between tool rounds only encrypted
        # (Dec 9 2026 review: without it each round re-planned from its calls)
        include=["reasoning.encrypted_content"],
        stream_usage=True,
        timeout=timeout,
        max_retries=max_retries,
        tool_rules=tool_rules,
        include_response_headers=include_response_headers,
    )
