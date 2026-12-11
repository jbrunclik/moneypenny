"""Side calls resolve their model by role on the active provider
(src/agent/side_models.py) and record their cost with the resolved id."""

from __future__ import annotations

import re
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import MagicMock, patch

import pytest
from langchain_core.messages import AIMessage
from langchain_google_genai import ChatGoogleGenerativeAI
from pydantic import BaseModel

from src.agent import side_models
from src.agent.turn_budget import call_cost_usd
from src.agent.turn_usage import TokenTotals
from src.config import Config
from src.db.models import use_database
from src.services.costs import calculate_token_cost, calculate_total_cost
from src.services.side_costs import record_side_cost

if TYPE_CHECKING:
    from src.db.models import Database

_ROOT = Path(__file__).parents[2]
_USAGE = {
    "input_tokens": 1000,
    "output_tokens": 50,
    "total_tokens": 1050,
    "input_token_details": {"cache_read": 200, "cache_creation": 300},
}


@pytest.fixture
def database(test_database: Database) -> Iterator[Database]:
    with use_database(test_database):
        yield test_database


@pytest.fixture
def openai_active(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(Config, "FOUNDRY_ENDPOINT", "https://foundry.example/")
    monkeypatch.setattr(Config, "FOUNDRY_API_KEY", "k")
    with patch("src.services.model_provider.active_provider", return_value="openai"):
        yield


def _rows(db: Database) -> list[dict[str, object]]:
    with db._pool.get_connection() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM side_costs").fetchall()]


class TestSideChatModel:
    def test_openai_serves_the_light_role_without_the_tool_rules(self, openai_active: None) -> None:
        model_id, model = side_models.side_chat_model("light")

        assert model_id == "gpt-6-luna"
        assert not isinstance(model, ChatGoogleGenerativeAI)
        effort = Config.OPENAI_REASONING_EFFORT["light"]
        assert model.reasoning == {"effort": effort}  # type: ignore[attr-defined]
        assert model.tool_rules is False  # type: ignore[attr-defined]

    def test_gemini_serves_it_by_default(self) -> None:
        with patch("src.services.model_provider.active_provider", return_value="gemini"):
            model_id, model = side_models.side_chat_model("light")

        assert model_id == "gemini-3.5-flash-lite"
        assert isinstance(model, ChatGoogleGenerativeAI)


class TestRunSideText:
    def test_openai_answers_and_records_the_resolved_model(
        self, openai_active: None, database: Database
    ) -> None:
        model = MagicMock()
        model.invoke.return_value = AIMessage(content="A summary.", usage_metadata=_USAGE)  # type: ignore[arg-type]
        with patch.object(side_models, "side_chat_model", return_value=("gpt-6.1-terra", model)):
            result = side_models.run_side_text(
                "standard", "Summarize", feature="compaction", temperature=0.3
            )

        assert (result.text, result.model) == ("A summary.", "gpt-6.1-terra")
        assert (result.input_tokens, result.output_tokens) == (1000, 50)
        [row] = _rows(database)
        assert (row["feature"], row["model"]) == ("compaction", "gpt-6.1-terra")

    def test_gemini_answers_on_standard(self, database: Database) -> None:
        usage = SimpleNamespace(
            prompt_token_count=10, candidates_token_count=2, thoughts_token_count=1
        )
        response = SimpleNamespace(text="ok", usage_metadata=usage, sdk_http_response=None)
        with (
            patch("src.services.model_provider.active_provider", return_value="gemini"),
            patch.object(side_models, "shared_genai_client") as client,
        ):
            client.return_value.models.generate_content.return_value = response
            result = side_models.run_side_text(
                "standard", "Review", feature="memory_review", temperature=0.2
            )

        call = client.return_value.models.generate_content.call_args
        assert call.kwargs["model"] == "gemini-4-hydrogen"
        assert call.kwargs["config"].service_tier is None
        assert (result.text, result.input_tokens, result.output_tokens) == ("ok", 10, 3)


class _Plan(BaseModel):
    keep: list[str]


def test_structured_output_on_openai_uses_json_schema(
    openai_active: None, database: Database
) -> None:
    structured = MagicMock()
    structured.invoke.return_value = {
        "raw": AIMessage(content="", usage_metadata=_USAGE),  # type: ignore[arg-type]
        "parsed": _Plan(keep=["a"]),
    }
    model = MagicMock()
    model.with_structured_output.return_value = structured
    with patch.object(side_models, "side_chat_model", return_value=("gpt-6.2-sol", model)):
        plan = side_models.run_side_structured(
            "writer", "System", "Plan it", _Plan, feature="memory_defrag", temperature=0.3
        )

    assert plan == _Plan(keep=["a"])
    assert model.with_structured_output.call_args.kwargs["method"] == "json_schema"
    [row] = _rows(database)
    assert row["model"] == "gpt-6.2-sol"


# Each side call's roles (the spec's role table)
_SITE_ROLES = [
    ("src/agent/title.py", "light"),
    ("src/agent/freshness.py", "light"),
    ("src/agent/grounding_check.py", "light"),
    ("src/agent/memory_summaries.py", "light"),
    ("src/agent/compaction.py", "standard"),
    ("src/agent/memory_review.py", "standard"),
    ("src/agent/program_review.py", "standard"),
    ("src/agent/instructions_review.py", "standard"),
    ("src/api/routes/agent_assist.py", "standard"),
    ("scripts/defragment_memories.py", "writer"),
    # The report on the writer; its follow-up extraction is a standard call
    ("src/agent/deep_research/writer.py", "writer standard"),
    ("src/agent/tools/delegate.py", "fast"),
    ("src/agent/deep_research/subagent.py", "fast"),
]


@pytest.mark.parametrize(("path", "role"), _SITE_ROLES)
def test_each_side_call_asks_for_its_role(path: str, role: str) -> None:
    text = (_ROOT / path).read_text()
    asked = set(
        re.findall(
            r'(?:side_chat_model|run_side_text|run_side_structured|resolve)\(\s*"(\w+)"', text
        )
    )
    assert asked == set(role.split()), path


# Files that may still name a model: the tables, the per-provider builders,
# and the backends Tasks 6-8 move onto roles
_MAY_NAME_MODELS = {
    "src/config.py",
    "src/agent/gemini_clients.py",
    "src/agent/side_models.py",
    "src/agent/chat_model.py",
    "src/services/costs.py",
    "src/utils/embeddings.py",
    "src/db/models/embeddings.py",
    "src/db/models/side_costs.py",
    "src/agent/tools/image_generation.py",
}


def test_no_side_call_names_a_model() -> None:
    pattern = re.compile(r"Config\.[A-Z_]*_MODEL\b|[\"']gemini-")
    offenders = [
        f"{path.relative_to(_ROOT)}:{n}"
        for base in ("src", "scripts")
        for path in (_ROOT / base).rglob("*.py")
        if str(path.relative_to(_ROOT)) not in _MAY_NAME_MODELS
        for n, line in enumerate(path.read_text().splitlines(), 1)
        if pattern.search(line) and not line.lstrip().startswith("#")
    ]
    assert offenders == []


class TestCacheWrites:
    """Azure bills prompt-cache writes at 1.25x input (Task 1)."""

    def test_a_side_call_pays_for_its_cache_writes(self, database: Database) -> None:
        reply = AIMessage(content="ok", usage_metadata=_USAGE)  # type: ignore[arg-type]

        record_side_cost("title", "gpt-6-luna", reply)

        [row] = _rows(database)
        assert row["cached_input_tokens"] == 200
        assert row["cost_usd"] == pytest.approx(
            calculate_token_cost("gpt-6-luna", 1000, 50, 200, cache_write_tokens=300)
        )

    def test_a_turn_round_pays_for_its_cache_writes(self) -> None:
        reply = AIMessage(content="ok", usage_metadata=_USAGE)  # type: ignore[arg-type]

        assert call_cost_usd(reply, "gpt-6.1-terra") == pytest.approx(
            calculate_token_cost("gpt-6.1-terra", 1000, 50, 200, cache_write_tokens=300)
        )

    def test_a_saved_reply_pays_for_its_cache_writes(self) -> None:
        assert calculate_total_cost(
            "gpt-6.1-terra", 1000, 50, cached_input_tokens=200, cache_write_tokens=300
        ) == pytest.approx(
            calculate_token_cost("gpt-6.1-terra", 1000, 50, 200, cache_write_tokens=300)
        )

    def test_turn_totals_count_cache_writes(self) -> None:
        totals = TokenTotals()
        totals.add_from(AIMessage(content="ok", usage_metadata=_USAGE))  # type: ignore[arg-type]

        assert totals.cache_write_tokens == 300
