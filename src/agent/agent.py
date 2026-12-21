"""ChatAgent: runs one chat turn through the LangGraph agent graph.

Message content building lives in message_content.py, streamed output
translation in stream_events.py, usage/tool telemetry in turn_usage.py and
conversation title generation in title.py.
"""

import contextvars
import time
from collections.abc import Generator
from typing import Any, cast

from langchain_core.messages import BaseMessage, HumanMessage, SystemMessage, ToolMessage

from src.agent import freshness, grounding_check
from src.agent.cancellation import STOP_REASON_USER, TurnCancelled, is_cancelled
from src.agent.content import cut_short_note, final_response_text
from src.agent.freshness import FreshnessDecision, PendingGate, freshness_tool_event
from src.agent.graph import get_graph_config
from src.agent.graph_cache import get_compiled_graph
from src.agent.message_content import build_message_content, history_to_messages
from src.agent.project_context import ProjectContext
from src.agent.prompts import (
    CacheProfile,
    get_dynamic_prompt_parts,
    get_static_prompt_for_profile,
    get_system_prompt,
)
from src.agent.standing import StandingContext
from src.agent.stream_events import StreamEventProcessor
from src.agent.tools import get_tools_for_request, integration_status
from src.agent.turn_budget import initial_state
from src.agent.turn_usage import TurnClock, batch_usage_info, with_model_timing
from src.config import Config
from src.db.models import ConversationFact
from src.services.costs import calculate_freshness_cost
from src.services.model_provider import resolve_slot
from src.utils.logging import get_logger
from src.utils.model_roles import Slot

logger = get_logger(__name__)

# Contextvar to hold the current planner dashboard data
# This allows the refresh_planner_dashboard tool to update the context mid-conversation
planner_dashboard_context: contextvars.ContextVar[dict[str, Any] | None] = contextvars.ContextVar(
    "planner_dashboard_context", default=None
)


def _consume_stream(
    stream: Any, processor: StreamEventProcessor
) -> Generator[dict[str, Any], None, str | None]:
    """Yield the graph stream's events until it ends; return the stop reason.

    A user Stop ends the turn early (STOP_REASON_USER); an executor
    shutdown during a server restart ends it with what streamed so far.
    """
    try:
        for mode, event in stream:
            # Server-side Stop: stop consuming model output at once; the
            # text so far is the reply (a token read, no DB access)
            if is_cancelled():
                raise TurnCancelled
            yield from processor.process(mode, event)
    except TurnCancelled:
        logger.info(
            "Turn stopped by user",
            extra={"accumulated_response_length": len(processor.full_response)},
        )
        return STOP_REASON_USER
    except RuntimeError as e:
        # Handle executor shutdown gracefully (e.g., during server restart)
        # Python's ThreadPoolExecutor raises generic RuntimeError with specific messages
        # when submit() is called after shutdown - there's no specific exception class
        error_msg = str(e).lower()
        if "cannot schedule new futures" in error_msg and "shutdown" in error_msg:
            logger.warning(
                "Streaming interrupted by executor shutdown (likely server restart)",
                extra={
                    "accumulated_response_length": len(processor.full_response),
                    "has_tool_results": bool(processor.tool_results),
                },
            )
            # Continue to yield accumulated content and final event
        else:
            # Re-raise other RuntimeErrors
            raise
    finally:
        # Stop the graph run (a generator) when we leave early; plain
        # iterables have nothing to close
        close = getattr(stream, "close", None)
        if close is not None:
            close()
    return None


# chat_batch's result: (response_text, tool_results, usage_info, result_messages)
BatchResult = tuple[str, list[dict[str, Any]], dict[str, Any], list[BaseMessage]]


def _gate_spend(decision: FreshnessDecision | None) -> float:
    """What the freshness gate's call cost - the turn's spend before the graph."""
    if decision is None or not decision.usage:
        return 0.0
    return calculate_freshness_cost({"freshness_usage": decision.usage})


class ChatAgent:
    """Agent for handling chat conversations with tool support."""

    def __init__(
        self,
        model_name: str | None = None,
        with_tools: bool = True,
        include_thoughts: bool = False,
        anonymous_mode: bool = False,
        is_planning: bool = False,
        is_autonomous: bool = False,
        agent_context: dict[str, Any] | None = None,
        tools: list[Any] | None = None,
        standing: StandingContext | None = None,
        system_prompt_override: str | None = None,
        memoize_graph: bool = True,
        include_memories: bool = True,
        user_id: str | None = None,
        project: ProjectContext | None = None,
        slot: Slot | None = None,
    ) -> None:
        # A chat or job names a slot; the active provider's model for it is
        # resolved here, per turn, so a provider switch reaches the next turn.
        # model_name pins a model (subagents, evals).
        model_name = model_name or resolve_slot(slot)
        self.model_name = model_name
        # False: the prompt carries the user's context (language, saved
        # places) but not their memories - a standing job without manage_memory
        self.include_memories = include_memories
        self.with_tools = with_tools
        self.include_thoughts = include_thoughts
        self.anonymous_mode = anonymous_mode
        self.is_planning = is_planning
        self.is_autonomous = is_autonomous
        self.agent_context = agent_context
        # A standing chat (agent / sports / language): ordinary chat turn plus
        # its standing instructions and data (src/agent/standing.py)
        self.standing = standing
        # The project the chat is filed under: its instructions, memory and
        # documents ride in the turn's context (src/agent/project_context.py)
        self.project = project
        # A custom system prompt (delegate subagents) replaces the standard
        # prompt assembly entirely - the profiles all embed the standard
        # static prompt.
        self.system_prompt_override = system_prompt_override
        # Integrations the user never connected: their tools are not bound and
        # their prompt section is left out (per-user tool sets, Nov 23 2026)
        self.unconnected: frozenset[str] = (
            integration_status.unconnected_integrations(user_id)
            if user_id and tools is None and with_tools and not anonymous_mode
            else frozenset()
        )
        # Use provided tools, or get filtered tools based on mode
        if tools is not None:
            active_tools = tools
        else:
            active_tools = get_tools_for_request(
                anonymous_mode,
                is_planning,
                standing=standing is not None,
                unconnected=self.unconnected,
            )
        self.active_tools = active_tools

        # Look current facts up before the turn (src/agent/freshness.py) - chats
        # that can research, standing chats included; never runs, the planner or subagents
        self.freshness_gate = (
            with_tools
            and not (is_autonomous or is_planning)
            and system_prompt_override is None
            and any(t.name == "research" for t in active_tools)
        )

        # The split layout: the profile's static prompt leads as the
        # SystemMessage, so Gemini's implicit cache reuses the stable prefix
        # (static prompt + tools); the dynamic context rides at the tail.
        self._static_prefix_profile: CacheProfile | None = None
        if system_prompt_override is None and active_tools:
            self._static_prefix_profile = self._get_cache_profile()

        logger.debug(
            "Creating ChatAgent",
            extra={
                "model": model_name,
                "with_tools": with_tools,
                "include_thoughts": include_thoughts,
                "anonymous_mode": anonymous_mode,
                "is_planning": is_planning,
                "is_autonomous": is_autonomous,
                "tool_names": [t.name for t in active_tools],
                "static_prefix": self._static_prefix_profile is not None,
            },
        )

        # Memoized by build signature - the compiled graph is stateless and a
        # pure function of these args, so it is reused across requests instead
        # of recompiled on every ChatAgent construction (hot path).
        graph_args: dict[str, Any] = {
            "with_tools": with_tools,
            "include_thoughts": include_thoughts,
            "tools": active_tools,
            "is_autonomous": is_autonomous,
            # False for per-run tool closures (deep research subagents)
            "memoize": memoize_graph,
        }
        self.graph = get_compiled_graph(model_name, **graph_args)
        # The gate picks each turn's thinking (src/agent/freshness.py): low
        # turns run lighter - in ordinary chats only: a standing chat's
        # easy-looking session start or quiz grading still needs the model's
        # own thinking (the lookups stay) - and high ones deeper
        light_level = Config.FRESHNESS_GATE_LIGHT_THINKING_LEVEL
        self.light_graph = (
            get_compiled_graph(model_name, thinking_level=light_level, **graph_args)
            if self.freshness_gate and light_level and standing is None
            else None
        )
        deep_level = Config.FRESHNESS_GATE_DEEP_THINKING_LEVEL
        self.deep_graph = (
            get_compiled_graph(model_name, thinking_level=deep_level, **graph_args)
            if self.freshness_gate and deep_level
            else None
        )

    def _freshness_decision(
        self, messages: list[BaseMessage], pending: PendingGate | None
    ) -> FreshnessDecision | None:
        """The gate's decision for this turn, or None where the gate does not run."""
        if not getattr(self, "freshness_gate", False):
            return None
        return freshness.decide_freshness(messages, pending)

    def _turn_graph(self, decision: FreshnessDecision | None) -> Any:
        """The graph for the gate's thinking level: light for low, deep for
        high, the model's own for medium, no decision or a missing graph."""
        thinking = decision.thinking if decision else None
        chosen = {
            "low": getattr(self, "light_graph", None),
            "high": getattr(self, "deep_graph", None),
        }.get(thinking or "")
        return chosen if chosen is not None else self.graph

    @staticmethod
    def _prefetch(decision: FreshnessDecision, messages: list[BaseMessage]) -> list[BaseMessage]:
        """The research round the gate asked for (none when it fails)."""
        user_text, _ = freshness.latest_exchange(messages)
        try:
            return freshness.prefetch_messages(decision, user_text)
        except Exception:
            logger.warning("Freshness prefetch failed", exc_info=True)
            return []

    def _get_cache_profile(self) -> CacheProfile | None:
        """Determine the static prompt profile based on agent mode.

        Returns None for modes without a shared static prefix (autonomous
        agents, no-tools mode).
        """
        # Autonomous agents (variable tools) and no-tools mode get one SystemMessage
        if self.is_autonomous or not self.with_tools:
            return None
        if self.standing is not None:
            return CacheProfile.STANDING
        if self.is_planning:
            return CacheProfile.PLANNING
        if self.anonymous_mode:
            return CacheProfile.ANONYMOUS
        return CacheProfile.STANDARD

    def _build_messages(
        self,
        text: str,
        files: list[dict[str, Any]] | None = None,
        history: list[dict[str, Any]] | None = None,
        force_tools: list[str] | None = None,
        user_name: str | None = None,
        user_id: str | None = None,
        custom_instructions: str | None = None,
        is_planning: bool = False,
        dashboard_data: dict[str, Any] | None = None,
        conversation_title: str | None = None,
        conversation_facts: list[ConversationFact] | None = None,
    ) -> list[BaseMessage]:
        """Build the messages list from history and user message."""
        messages: list[BaseMessage] = []

        # Check for updated dashboard context from refresh_planner_dashboard tool
        refreshed_dashboard = planner_dashboard_context.get()

        # Split layout: the profile's static prompt is the SystemMessage and the
        # per-request dynamic context a HumanMessage at the TAIL (just before
        # the current user message), not the head: a volatile message near
        # position 0 would change the request prefix every turn and keep
        # Gemini's implicit cache from reusing the (stable) conversation history
        # that follows. Without a profile the SystemMessage carries everything.
        dynamic_context_msg: HumanMessage | None = None
        static_prefix_profile = getattr(self, "_static_prefix_profile", None)
        if self.system_prompt_override is not None:
            # Custom prompt (delegate subagents): used verbatim, no dynamic
            # context assembly
            messages.append(SystemMessage(content=self.system_prompt_override))
        elif static_prefix_profile:
            unconnected: frozenset[str] = getattr(self, "unconnected", frozenset())
            productivity = not {"todoist", "google_calendar"} <= unconnected
            messages.append(
                SystemMessage(
                    content=get_static_prompt_for_profile(
                        static_prefix_profile.value, productivity=productivity
                    )
                )
            )
            dynamic = get_dynamic_prompt_parts(
                force_tools=force_tools,
                user_name=user_name,
                user_id=user_id,
                custom_instructions=custom_instructions,
                anonymous_mode=self.anonymous_mode,
                is_planning=is_planning,
                dashboard_data=dashboard_data,
                planner_dashboard_context=refreshed_dashboard,
                standing=self.standing,
                include_memories=self.include_memories,
                conversation_title=conversation_title,
                conversation_facts=conversation_facts,
                unconnected=unconnected,
                project=getattr(self, "project", None),
            )
            dynamic_context_msg = HumanMessage(content=f"[CONTEXT]\n{dynamic}\n[/CONTEXT]")
        else:
            # No shared prefix: full SystemMessage with everything, at the head
            messages.append(
                SystemMessage(
                    content=get_system_prompt(
                        self.with_tools,
                        force_tools=force_tools,
                        user_name=user_name,
                        user_id=user_id,
                        custom_instructions=custom_instructions,
                        anonymous_mode=self.anonymous_mode,
                        is_planning=is_planning,
                        dashboard_data=dashboard_data,
                        planner_dashboard_context=refreshed_dashboard,
                        is_autonomous=self.is_autonomous,
                        agent_context=self.agent_context,
                        standing=self.standing,
                        include_memories=self.include_memories,
                        conversation_title=conversation_title,
                        conversation_facts=conversation_facts,
                        project=getattr(self, "project", None),
                    )
                )
            )

        if history:
            messages.extend(history_to_messages(history))

        # Append the deferred dynamic context (split layout) right before the
        # current user message, keeping the volatile content at the tail.
        if dynamic_context_msg is not None:
            messages.append(dynamic_context_msg)

        # Add the current user message
        content = build_message_content(text, files)
        messages.append(HumanMessage(content=content))

        return messages

    def chat_batch(
        self,
        text: str,
        files: list[dict[str, Any]] | None = None,
        history: list[dict[str, Any]] | None = None,
        force_tools: list[str] | None = None,
        user_name: str | None = None,
        user_id: str | None = None,
        custom_instructions: str | None = None,
        is_planning: bool = False,
        dashboard_data: dict[str, Any] | None = None,
        conversation_id: str | None = None,
        conversation_title: str | None = None,
        conversation_facts: list[ConversationFact] | None = None,
        freshness_gate: PendingGate | None = None,
        prefetched: list[BaseMessage] | None = None,
    ) -> BatchResult:
        """
        Send a message and get a response (non-streaming).

        Args:
            text: The user's message text
            files: Optional list of file attachments
            history: Optional list of previous messages with 'role', 'content', and 'files' keys
            force_tools: Optional list of tool names that must be used
            user_name: Optional user name from JWT for personalized responses
            user_id: Optional user ID for memory retrieval and injection
            custom_instructions: Optional user-provided custom instructions for LLM behavior
            is_planning: If True, use planner-specific system prompt with dashboard context
            dashboard_data: Dashboard data to inject into planner prompt (required if is_planning=True)
            prefetched: A tool round fetched before the model starts (the Daily
                Briefing's sources), appended after the user message

        Returns:
            Tuple of (response_text, tool_results, usage_info, result_messages)
        """
        clock = TurnClock()
        clock.model.user_id = user_id
        messages = self._build_messages(
            text,
            files,
            history,
            force_tools=force_tools,
            user_name=user_name,
            user_id=user_id,
            custom_instructions=custom_instructions,
            is_planning=is_planning,
            dashboard_data=dashboard_data,
            conversation_title=conversation_title,
            conversation_facts=conversation_facts,
        )
        messages = [*messages, *(prefetched or [])]
        logger.debug(
            "Starting chat_batch",
            extra={
                "model": self.model_name,
                "message_length": len(text),
                "has_files": bool(files),
                "file_count": len(files) if files else 0,
                "force_tools": force_tools,
                "total_messages": len(messages),
            },
        )

        # Run the graph
        config = with_model_timing(get_graph_config(), clock.model)
        turn_started = time.monotonic()
        decision = self._freshness_decision(messages, freshness_gate)
        clock.gate_done(turn_started)
        messages = freshness.with_failed_gate_note(messages, decision)
        if decision and decision.lookup:
            lookup_started = time.monotonic()
            messages = [*messages, *self._prefetch(decision, messages)]
            clock.lookup_done(lookup_started)
        result = self._turn_graph(decision).invoke(
            cast(Any, initial_state(messages, _gate_spend(decision))), config=config
        )
        turn_duration_ms = round((time.monotonic() - turn_started) * 1000)
        result_messages: list[BaseMessage] = result["messages"]

        # Extract response (last AI message with actual content)
        response_text = final_response_text(result_messages)
        response_text += cut_short_note(result_messages) or ""

        # Extract tool results
        tool_results: list[dict[str, Any]] = [
            {"type": "tool", "content": msg.content}
            for msg in result_messages
            if isinstance(msg, ToolMessage)
        ]

        if tool_results:
            logger.info("Tool results captured", extra={"tool_result_count": len(tool_results)})

        # Aggregate usage metadata from all AIMessages
        usage_info = batch_usage_info(result_messages, turn_duration_ms)
        if decision and decision.usage:
            usage_info["freshness_usage"] = decision.usage
        if decision and decision.thinking:
            usage_info["thinking"] = decision.thinking
        usage_info["timing"] = clock.timing(None, decision)
        grounding_check.apply_grounding(response_text, result_messages, usage_info, None, history)

        return response_text, tool_results, usage_info, result_messages

    def stream_chat_events(
        self,
        text: str,
        files: list[dict[str, Any]] | None = None,
        history: list[dict[str, Any]] | None = None,
        force_tools: list[str] | None = None,
        user_name: str | None = None,
        user_id: str | None = None,
        custom_instructions: str | None = None,
        is_planning: bool = False,
        dashboard_data: dict[str, Any] | None = None,
        conversation_id: str | None = None,
        conversation_title: str | None = None,
        conversation_facts: list[ConversationFact] | None = None,
        freshness_gate: PendingGate | None = None,
    ) -> Generator[dict[str, Any]]:
        """Stream response events including thinking, tool calls, and tokens.

        This method yields structured events that can be sent to the frontend.
        It requires include_thoughts=True on the ChatAgent to receive thinking content.

        Args:
            text: The user's message text
            files: Optional list of file attachments
            history: Optional list of previous messages with 'role', 'content', and 'files' keys
            force_tools: Optional list of tool names that must be used
            user_name: Optional user name from JWT for personalized responses
            user_id: Optional user ID for memory retrieval and injection
            custom_instructions: Optional user-provided custom instructions for LLM behavior

        Yields:
            Events as dicts with 'type' field:
            - {"type": "thinking", "text": "..."} - Model's reasoning/thinking text
            - {"type": "tool_start", "tool": "tool_name"} - Tool execution starting
            - {"type": "tool_end", "tool": "tool_name"} - Tool execution finished
            - {"type": "token", "text": "..."} - Text token for streaming display
            - {"type": "final", "content": "...", "tool_results": [...], "usage_info": {...}, "result_messages": [...]}
        """
        clock = TurnClock()
        clock.model.user_id = user_id
        messages = self._build_messages(
            text,
            files,
            history,
            force_tools=force_tools,
            user_name=user_name,
            user_id=user_id,
            custom_instructions=custom_instructions,
            is_planning=is_planning,
            dashboard_data=dashboard_data,
            conversation_title=conversation_title,
            conversation_facts=conversation_facts,
        )
        gate_started = time.monotonic()
        decision = self._freshness_decision(messages, freshness_gate)
        clock.gate_done(gate_started)
        messages = freshness.with_failed_gate_note(messages, decision)
        if decision and decision.lookup:
            # Shown like any tool call while it runs (it takes seconds)
            yield freshness_tool_event("tool_start", decision)
            lookup_started = time.monotonic()
            messages = [*messages, *self._prefetch(decision, messages)]
            clock.lookup_done(lookup_started)
            yield freshness_tool_event("tool_end", decision)
        processor = StreamEventProcessor(messages)

        # Stream the graph execution with messages mode for token-level streaming
        # Wrapped in try-except to handle executor shutdown gracefully
        config = with_model_timing(get_graph_config(), clock.model)
        turn_started = time.monotonic()
        stream = self._turn_graph(decision).stream(
            cast(Any, initial_state(messages, _gate_spend(decision))),
            config=config,
            # "custom" carries node-written statuses (transient-error
            # retries) that must reach the client while the node sleeps
            stream_mode=["messages", "custom"],
        )
        stop_reason = yield from _consume_stream(stream, processor)

        for event in processor.finish(turn_started, stop_reason=stop_reason):
            if event.get("type") == "final":
                if decision and decision.usage:
                    event["usage_info"]["freshness_usage"] = decision.usage
                if decision and decision.thinking:
                    event["usage_info"]["thinking"] = decision.thinking
                event["usage_info"]["timing"] = clock.timing(processor.first_token_at, decision)
                args = (event["content"], event["result_messages"])
                stop = event.get("stop_reason")
                # The verifier runs between the last token and done (~1 s)
                if grounding_check.should_check(*args, stop):
                    yield {"type": "grounding_started"}
                grounding_check.apply_grounding(*args, event["usage_info"], stop, history)
            yield event
