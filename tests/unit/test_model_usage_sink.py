"""A model-usage sink records every model call's tokens as it happens.

Deep-research subagents are cut mid-turn (deadline, Finish now, Stop); the
turn's own usage never comes back then, so spend is recorded per call.
"""

from unittest.mock import MagicMock, patch

from langchain_core.messages import AIMessage

from src.agent import chat_node
from src.agent.graph_state import AgentState
from src.agent.turn_usage import TokenTotals, collecting_model_usage, record_model_usage

USAGE = {"input_tokens": 120, "output_tokens": 30, "total_tokens": 150}


def test_calls_inside_the_block_are_recorded() -> None:
    totals = TokenTotals()
    with collecting_model_usage(totals):
        record_model_usage(AIMessage(content="a", usage_metadata=USAGE))
        record_model_usage(AIMessage(content="b", usage_metadata=USAGE))
    record_model_usage(AIMessage(content="c", usage_metadata=USAGE))  # outside: ignored

    assert (totals.input_tokens, totals.output_tokens) == (240, 60)


def test_without_a_sink_nothing_happens() -> None:
    record_model_usage(AIMessage(content="a", usage_metadata=USAGE))  # no error


def test_every_graph_model_call_feeds_the_sink() -> None:
    model = MagicMock()
    model.invoke.return_value = AIMessage(content="answer", usage_metadata=USAGE)
    totals = TokenTotals()

    with collecting_model_usage(totals):
        chat_node._invoke_model(model, [], None)

    assert totals.input_tokens == 120


def test_a_turn_that_changed_models_keeps_each_models_tokens() -> None:
    """A lost turn priced the backup model's calls at the model that was down."""
    main, backup = MagicMock(), MagicMock()
    main.invoke.side_effect = [
        AIMessage(content="", usage_metadata=USAGE),
        RuntimeError("503 UNAVAILABLE"),
    ]
    backup.invoke.return_value = AIMessage(content="answer", usage_metadata=USAGE)
    totals = TokenTotals()
    state: AgentState = {"messages": [], "tool_retries": 0, "tool_rounds": 0}

    with collecting_model_usage(totals), patch.object(chat_node, "_emit_model_fallback"):
        for _ in range(2):
            chat_node._invoke_with_fallback(
                state, main, [], None, lambda: ("backup", backup), "main"
            )

    assert {model: t.input_tokens for model, t in totals.by_model.items()} == {
        "main": 120,
        "backup": 120,
    }
