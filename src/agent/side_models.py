"""Side calls (titles, the freshness gate, grounding, summaries, reviews,
AI assist, compaction, memory defrag) on the active provider, by role.

Code asks for a role; the admin's provider switch picks the model
(docs/features/model-providers.md). Every helper records the call's cost with
the model id it resolved, so a switch mid-day prices each call by what ran it.
Gemini keeps its Flex tier for calls nobody waits on; OpenAI runs them on
standard (Terra, the standard role, has no Flex).
"""

from dataclasses import dataclass
from functools import lru_cache

from google.genai.types import GenerateContentConfig, ThinkingConfig, ThinkingLevel
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import BaseMessage, HumanMessage, SystemMessage
from pydantic import BaseModel

from src.agent.flex import generate_on_flex
from src.agent.gemini_clients import chat_model, shared_genai_client
from src.agent.openai_chat import openai_chat_model, openai_effort
from src.config import Config
from src.services.model_provider import resolve
from src.services.side_costs import record_side_cost
from src.utils.model_roles import Provider, Role, provider_of

# Distinct (model, effort, timeout, retries) settings in use; a few each
_MAX_CACHED_MODELS = 32
_GEMINI_LEVELS = {
    "minimal": ThinkingLevel.MINIMAL,
    "low": ThinkingLevel.LOW,
    "medium": ThinkingLevel.MEDIUM,
    "high": ThinkingLevel.HIGH,
}


@dataclass(frozen=True)
class SideText:
    """A side call's answer, the model that gave it and its tokens."""

    text: str
    model: str
    input_tokens: int
    output_tokens: int


@lru_cache(maxsize=_MAX_CACHED_MODELS)
def _openai_side_model(
    model_id: str, effort: str, timeout: float | None, max_retries: int | None
) -> BaseChatModel:
    """One OpenAI side model per setting (shared like gemini_clients.chat_model)."""
    return openai_chat_model(
        model_id,
        effort=effort,
        include_thoughts=False,
        timeout=timeout or Config.GEMINI_REQUEST_TIMEOUT_SECONDS,
        max_retries=Config.AGENT_MODEL_SDK_MAX_RETRIES if max_retries is None else max_retries,
        tool_rules=False,
        # Foundry's spillover header, for the freshness gate's timing line
        include_response_headers=True,
    )


def waited_on_provider() -> Provider | None:
    """Gemini, for the light calls a turn waits on (the freshness gate, the
    grounding check), whoever writes the answer: OpenAI's light model is too slow
    for them (Dec 2026: gate ~4 s against 0.7 s, grounding ~30 s against 1.6 s).
    None = the active provider, for a setup without a Gemini key."""
    return "gemini" if Config.provider_credentials_ok("gemini") else None


def side_chat_model(
    role: Role,
    *,
    temperature: float | None = None,
    timeout: float | None = None,
    max_retries: int | None = None,
    thinking_level: str | None = None,
    provider: Provider | None = None,
) -> tuple[str, BaseChatModel]:
    """The role's model id on `provider` (default: the active one) and a shared
    model for it.
    OpenAI reasoning models take no temperature; thinking_level is their effort."""
    model_id = resolve(role, provider)
    if provider_of(model_id) == "openai":
        effort = openai_effort(thinking_level, role)
        return model_id, _openai_side_model(model_id, effort, timeout, max_retries)
    model = chat_model(
        model_id,
        temperature=temperature,
        timeout=timeout,
        max_retries=max_retries,
        thinking_level=thinking_level,
    )
    return model_id, model


def _usage(usage: object) -> tuple[int, int]:
    """(input, output) tokens from a LangChain reply or a genai response."""
    metadata = getattr(usage, "usage_metadata", None)
    if isinstance(metadata, dict):
        return int(metadata.get("input_tokens", 0)), int(metadata.get("output_tokens", 0))
    if metadata is None:
        return 0, 0
    output = int(getattr(metadata, "candidates_token_count", 0) or 0) + int(
        getattr(metadata, "thoughts_token_count", 0) or 0
    )
    return int(getattr(metadata, "prompt_token_count", 0) or 0), output


def _gemini_config(
    temperature: float | None, thinking_level: str | None, system: str | None
) -> GenerateContentConfig:
    level = _GEMINI_LEVELS.get(thinking_level or "")
    return GenerateContentConfig(
        temperature=temperature,
        thinking_config=ThinkingConfig(thinking_level=level) if level else None,
        system_instruction=system,
    )


def _openai_messages(prompt: str, system: str | None) -> list[BaseMessage]:
    return [*([SystemMessage(content=system)] if system else []), HumanMessage(content=prompt)]


def run_side_text(
    role: Role,
    prompt: str,
    *,
    feature: str,
    temperature: float | None = None,
    thinking_level: str | None = "low",
    user_id: str | None = None,
) -> SideText:
    """One plain-text side call on the role's model, its cost recorded.
    Raises when the call fails (callers decide their own fallback)."""
    model_id = resolve(role)
    if provider_of(model_id) == "openai":
        _, model = side_chat_model(role, thinking_level=thinking_level)
        reply = model.invoke(_openai_messages(prompt, None))
        record_side_cost(feature, model_id, reply, user_id=user_id)
        text = reply.text if isinstance(reply.text, str) else str(reply.content)
        return SideText(text, model_id, *_usage(reply))
    config = _gemini_config(temperature, thinking_level, None)
    response = shared_genai_client().models.generate_content(
        model=model_id, contents=prompt, config=config
    )
    record_side_cost(feature, model_id, response, user_id=user_id)
    return SideText(response.text or "", model_id, *_usage(response))


def run_side_structured[T: BaseModel](
    role: Role,
    system: str,
    prompt: str,
    schema: type[T],
    *,
    feature: str,
    temperature: float | None = None,
    flex: bool = False,
) -> T | None:
    """A schema-validated side call (a plan, not JSON in prose), its cost
    recorded; None when the model returned nothing parseable."""
    model_id = resolve(role)
    if provider_of(model_id) == "openai":
        _, model = side_chat_model(role)
        structured = model.with_structured_output(schema, method="json_schema", include_raw=True)
        out = structured.invoke(_openai_messages(prompt, system))
        if isinstance(out, dict):
            record_side_cost(feature, model_id, out.get("raw"))
            parsed = out.get("parsed")
            return parsed if isinstance(parsed, schema) else None
        return None
    config = _gemini_config(temperature, None, system).model_copy(
        update={"response_mime_type": "application/json", "response_schema": schema}
    )
    if flex:
        response = generate_on_flex(model_id, prompt, config, feature=feature)
    else:
        response = shared_genai_client().models.generate_content(
            model=model_id, contents=prompt, config=config
        )
    record_side_cost(feature, model_id, response)
    if isinstance(response.parsed, schema):
        return response.parsed
    return schema.model_validate_json(response.text) if response.text else None
