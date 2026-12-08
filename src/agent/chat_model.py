"""Chat models for the graph: creation per provider, tool binding and the
slot fallback (docs/features/model-providers.md)."""

from collections.abc import Callable
from typing import Any

from langchain_core.language_models import BaseChatModel
from langchain_google_genai import ChatGoogleGenerativeAI

from src.agent.openai_chat import openai_chat_model
from src.agent.tools import get_available_tools
from src.config import Config
from src.utils.model_roles import Provider, Role, fallback_slot, provider_of, slot_of_model

FallbackModel = Callable[[], tuple[str, BaseChatModel]]

# Gemini thinking levels an OpenAI reasoning effort takes as they are
_EFFORTS = frozenset({"minimal", "low", "medium", "high"})


def _provider(model_id: str) -> Provider:
    """The model's provider; ids in no role (evals, tests) are Gemini's."""
    try:
        return provider_of(model_id)
    except KeyError:
        return "gemini"


def _model_kwargs(
    model_name: str,
    include_thoughts: bool,
    temperature: float | None,
    thinking_level: str | None,
) -> dict[str, Any]:
    """ChatGoogleGenerativeAI arguments shared by the turn's model and its fallback."""
    # No convert_system_message_to_human: deprecated, and on langchain-google-genai
    # 4.x it folded the system prompt into the first HumanMessage instead of using
    # Gemini's native systemInstruction field (plus a DeprecationWarning per request).
    # Native handling: SystemMessage at position 0 becomes systemInstruction, and
    # mid-conversation SystemMessages are merged into it - which changes the request
    # prefix, hence mid-turn guidance goes as a wrapped HumanMessage.
    kwargs: dict[str, Any] = {
        "model": model_name,
        "google_api_key": Config.GEMINI_API_KEY,
        "max_retries": Config.AGENT_MODEL_SDK_MAX_RETRIES,
        "temperature": temperature
        if temperature is not None
        else Config.GEMINI_DEFAULT_TEMPERATURE,
        "include_thoughts": include_thoughts,
    }

    # Optional per-model reasoning depth (Gemini 3+ thinking_level). Unset =
    # API default. Configured via the "thinking_level" key on MODELS entries.
    thinking_level = thinking_level or Config.MODELS.get(model_name, {}).get("thinking_level")
    if thinking_level:
        kwargs["thinking_level"] = thinking_level
    return kwargs


def _openai_effort(thinking_level: str | None, role: Role) -> str:
    """An explicit thinking level (the freshness gate) where OpenAI has it,
    else the role's configured effort."""
    if thinking_level in _EFFORTS:
        return str(thinking_level)
    return Config.OPENAI_REASONING_EFFORT.get(role, "medium")


def create_chat_model(
    model_name: str,
    with_tools: bool = True,
    include_thoughts: bool = False,
    tools: list[Any] | None = None,
    temperature: float | None = None,
    thinking_level: str | None = None,
    role: Role = "fast",
) -> BaseChatModel:
    """Create a chat model on the model's provider, optionally with tools bound.

    Args:
        model_name: The model id (a Gemini or an OpenAI one)
        with_tools: Whether to bind tools to the model
        include_thoughts: Whether to include thinking/reasoning summaries in responses
        tools: Custom list of tools to bind (defaults to get_available_tools())
        temperature: Override for model temperature (defaults to
            Config.GEMINI_DEFAULT_TEMPERATURE; OpenAI reasoning models take none)
        thinking_level: Overrides the model's configured thinking_level (the
            freshness gate runs easy turns lighter); on OpenAI the reasoning effort.
        role: The role the model serves: picks the OpenAI reasoning effort
            when no thinking_level is given.
    """
    model: BaseChatModel
    if _provider(model_name) == "openai":
        model = openai_chat_model(
            model_name,
            effort=_openai_effort(thinking_level, role),
            include_thoughts=include_thoughts,
            timeout=Config.GEMINI_REQUEST_TIMEOUT_SECONDS,
            max_retries=Config.AGENT_MODEL_SDK_MAX_RETRIES,
        )
    else:
        kwargs = _model_kwargs(model_name, include_thoughts, temperature, thinking_level)
        model = ChatGoogleGenerativeAI(**kwargs, timeout=Config.GEMINI_REQUEST_TIMEOUT_SECONDS)

    active_tools = tools if tools is not None else get_available_tools()
    if with_tools and active_tools:
        return model.bind_tools(active_tools)  # type: ignore[return-value]

    return model


def fallback_model_id(model_name: str) -> str | None:
    """The model a turn falls back to when this one fails: its slot's fallback
    slot on the same provider (never another provider), or None for a model
    that serves no slot."""
    slot = slot_of_model(model_name)
    provider = _provider(model_name)
    if slot is None or model_name not in Config.MODEL_ROLES[provider].values():
        return None
    return Config.MODEL_ROLES[provider][fallback_slot(slot)]


def fallback_model_factory(
    model_name: str, with_tools: bool, include_thoughts: bool, tools: list[Any]
) -> FallbackModel | None:
    """Builds the fallback slot's model on first use, with the same tools."""
    other = fallback_model_id(model_name)
    if other is None:
        return None
    built: list[BaseChatModel] = []

    def factory() -> tuple[str, BaseChatModel]:
        if not built:
            built.append(
                create_chat_model(
                    other, with_tools=with_tools, include_thoughts=include_thoughts, tools=tools
                )
            )
        return other, built[0]

    return factory
