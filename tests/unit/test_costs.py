"""Unit tests for src/services/costs.py."""

import json
from collections.abc import Generator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import ClassVar

import pytest
from langchain_core.messages import AIMessage

from src.services.costs import (
    cache_write_tokens,
    calculate_image_generation_cost,
    calculate_image_generation_cost_from_tool_results,
    calculate_token_cost,
    calculate_total_cost,
    convert_currency,
    format_cost,
    get_model_pricing,
)

# Rates are date-aware (Flash doubles on Jan 1 2027): the fixed-rate tests
# below run on a fixed day, not on whatever day the suite runs
_BEFORE_SWITCH = datetime(2026, 11, 15, 12, tzinfo=UTC)
_JAN_1_2027 = datetime(2027, 1, 1, tzinfo=UTC)


@pytest.fixture(autouse=True)
def _pinned_clock(monkeypatch: pytest.MonkeyPatch) -> Generator[None]:
    from src.utils import clock

    monkeypatch.setattr(clock, "_now", lambda: _BEFORE_SWITCH)
    yield


class TestDatedPricing:
    """Gemini 3.8 Flash's introductory rates double on Jan 1 2027: costs
    recorded from then on (and the charts and spend warning built on them)
    must use the new rates without a deploy on the day."""

    def test_flash_keeps_introductory_rates_until_the_switch(self) -> None:
        pricing = get_model_pricing(
            "gemini-3.8-flash", at=datetime(2026, 12, 31, 23, 59, tzinfo=UTC)
        )
        assert (pricing["input"], pricing["cached_input"], pricing["output"]) == (0.75, 0.075, 3.75)

    def test_flash_doubles_on_jan_1_2027(self) -> None:
        pricing = get_model_pricing("gemini-3.8-flash", at=_JAN_1_2027)
        assert (pricing["input"], pricing["cached_input"], pricing["output"]) == (1.50, 0.15, 7.50)

    def test_defaults_to_the_current_time(self, monkeypatch: pytest.MonkeyPatch) -> None:
        from src.utils import clock

        monkeypatch.setattr(clock, "_now", lambda: datetime(2027, 3, 1, tzinfo=UTC))
        assert get_model_pricing("gemini-3.8-flash")["output"] == 7.50
        assert calculate_token_cost("gemini-3.8-flash", 1_000_000, 1_000_000) == pytest.approx(9.00)

    def test_models_without_a_change_keep_their_rates(self) -> None:
        assert get_model_pricing("gemini-3.1-pro-preview", at=_JAN_1_2027)["output"] == 12.00

    def test_unknown_model_falls_back_to_flash_at_that_date(self) -> None:
        assert get_model_pricing("unknown-model-xyz", at=_JAN_1_2027)["output"] == 7.50

    def test_carbon_keeps_introductory_rates_through_nov_30(self) -> None:
        pricing = get_model_pricing(
            "gemini-4-carbon", at=datetime(2026, 11, 30, 23, 59, tzinfo=UTC)
        )
        assert (pricing["input"], pricing["cached_input"], pricing["output"]) == (2.00, 0.10, 10.00)

    def test_carbon_doubles_on_dec_1_2026(self) -> None:
        pricing = get_model_pricing("gemini-4-carbon", at=datetime(2026, 12, 1, tzinfo=UTC))
        assert (pricing["input"], pricing["cached_input"], pricing["output"]) == (4.00, 0.20, 20.00)

    def test_hydrogen_has_no_dated_change(self) -> None:
        pricing = get_model_pricing("gemini-4-hydrogen", at=_JAN_1_2027)
        assert (pricing["input"], pricing["cached_input"], pricing["output"]) == (1.50, 0.075, 7.50)

    def test_neon_has_no_dated_change(self) -> None:
        pricing = get_model_pricing("gemini-4-neon", at=datetime(2027, 1, 2, tzinfo=UTC))
        assert (pricing["input"], pricing["cached_input"], pricing["output"]) == (3.00, 0.15, 15.00)

    @pytest.mark.parametrize(
        ("model", "rate"),
        [
            ("gemini-4-hydrogen", 1.875),
            ("gemini-4-helium", 1.875),
            ("gemini-4-neon", 3.75),
            ("gemini-4-carbon", 5.00),
        ],
    )
    def test_gemini_4_cache_writes_cost_more_from_jan_12_2027(
        self, model: str, rate: float
    ) -> None:
        before = get_model_pricing(model, at=datetime(2027, 1, 11, 23, 59, tzinfo=UTC))
        after = get_model_pricing(model, at=datetime(2027, 1, 12, tzinfo=UTC))

        assert "cache_write" not in before
        assert after == {**before, "cache_write": rate}

    def test_the_schedule_does_not_mutate_the_base_table(self) -> None:
        get_model_pricing("gemini-3.8-flash", at=_JAN_1_2027)
        assert get_model_pricing("gemini-3.8-flash", at=_BEFORE_SWITCH)["output"] == 3.75


class TestGetModelPricing:
    """Tests for get_model_pricing function."""

    def test_flash_model_pricing(self) -> None:
        """Test pricing for gemini-3.8-flash model."""
        pricing = get_model_pricing("gemini-3.8-flash")
        assert pricing["input"] == 0.75
        assert pricing["output"] == 3.75

    def test_pro_model_pricing(self) -> None:
        """Test pricing for gemini-3.1-pro-preview model."""
        pricing = get_model_pricing("gemini-3.1-pro-preview")
        assert pricing["input"] == 2.00
        assert pricing["output"] == 12.00

    def test_image_model_pricing(self) -> None:
        """Test pricing for image generation model."""
        pricing = get_model_pricing("gemini-3-pro-image")
        assert pricing["input"] == 2.00
        assert pricing["output"] == 12.00
        assert pricing["image_output"] == 120.00

    def test_unknown_model_falls_back_to_the_fast_model(self) -> None:
        """Unknown models should fall back to the Fast model's pricing."""
        pricing = get_model_pricing("unknown-model-xyz")
        flash_pricing = get_model_pricing("gemini-4-hydrogen")
        assert pricing == flash_pricing

    def test_an_unknown_model_is_logged_not_priced_silently(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        """Dec 9 2026: slot names ("fast") were priced as Hydrogen for a day unseen."""
        with caplog.at_level("WARNING"):
            get_model_pricing("fast")
        line = next(
            r for r in caplog.records if r.getMessage() == "Unknown model priced as Hydrogen"
        )
        assert line.model == "fast"


class TestCalculateTokenCost:
    """Tests for calculate_token_cost function."""

    def test_flash_model_cost_one_million_tokens(self) -> None:
        """Calculate cost for 1M input + 1M output tokens on flash."""
        # 1M input at $0.75 + 1M output at $3.75 = $4.50
        cost = calculate_token_cost("gemini-3.8-flash", 1_000_000, 1_000_000)
        assert cost == pytest.approx(4.50)

    def test_pro_model_cost_one_million_tokens(self) -> None:
        """Calculate cost for 1M input + 1M output tokens on pro."""
        # 1M input at $2.00 + 1M output at $12.00 = $14.00
        cost = calculate_token_cost("gemini-3.1-pro-preview", 1_000_000, 1_000_000)
        assert cost == pytest.approx(14.00)

    def test_zero_tokens_zero_cost(self) -> None:
        """Zero tokens should result in zero cost."""
        cost = calculate_token_cost("gemini-3.8-flash", 0, 0)
        assert cost == 0.0

    def test_realistic_conversation_cost(self) -> None:
        """Test cost for a typical conversation (5000 input + 1000 output)."""
        cost = calculate_token_cost("gemini-3.8-flash", 5000, 1000)
        expected = (5000 / 1_000_000 * 0.75) + (1000 / 1_000_000 * 3.75)
        assert cost == pytest.approx(expected)

    def test_input_only(self) -> None:
        """Test cost with only input tokens."""
        cost = calculate_token_cost("gemini-3.8-flash", 10000, 0)
        expected = 10000 / 1_000_000 * 0.75
        assert cost == pytest.approx(expected)

    def test_output_only(self) -> None:
        """Test cost with only output tokens."""
        cost = calculate_token_cost("gemini-3.8-flash", 0, 10000)
        expected = 10000 / 1_000_000 * 3.75
        assert cost == pytest.approx(expected)

    def test_cached_tokens_billed_at_discount(self) -> None:
        """Cached input tokens bill at the cached_input rate, the rest at full rate."""
        # 1M input of which 400k cached: 600k * $0.75 + 400k * $0.075 = $0.48
        cost = calculate_token_cost("gemini-3.8-flash", 1_000_000, 0, cached_input_tokens=400_000)
        assert cost == pytest.approx(0.6 * 0.75 + 0.4 * 0.075)

    def test_fully_cached_input(self) -> None:
        """All input cached: entire input bills at the cached rate."""
        cost = calculate_token_cost("gemini-3.8-flash", 1_000_000, 0, cached_input_tokens=1_000_000)
        assert cost == pytest.approx(0.075)

    def test_cached_tokens_clamped_to_input(self) -> None:
        """cache_read larger than input_tokens must not produce negative uncached cost."""
        cost = calculate_token_cost("gemini-3.8-flash", 1_000_000, 0, cached_input_tokens=2_000_000)
        assert cost == pytest.approx(0.075)

    def test_negative_cached_tokens_ignored(self) -> None:
        """Negative cache_read (malformed metadata) is treated as zero."""
        cost = calculate_token_cost("gemini-3.8-flash", 1_000_000, 0, cached_input_tokens=-5)
        assert cost == pytest.approx(0.75)

    def test_zero_cached_matches_legacy_behavior(self) -> None:
        """Default cached_input_tokens=0 gives the same cost as before the feature."""
        assert calculate_token_cost("gemini-3.8-flash", 5000, 1000) == pytest.approx(
            calculate_token_cost("gemini-3.8-flash", 5000, 1000, cached_input_tokens=0)
        )


class TestCalculateImageGenerationCost:
    """Tests for calculate_image_generation_cost function."""

    def test_with_all_token_types(self) -> None:
        """Image tokens bill at the image rate; text + thinking at the text rate."""
        usage = {
            "prompt_token_count": 100,
            "candidates_token_count": 500,
            "image_output_token_count": 450,
            "thoughts_token_count": 100,
        }
        cost = calculate_image_generation_cost(usage)
        # Input: 100/1M * $2.00
        # Image output: 450/1M * $120.00
        # Text output: (50 text + 100 thinking)/1M * $12.00
        expected = (100 / 1_000_000 * 2.0) + (450 / 1_000_000 * 120.0) + (150 / 1_000_000 * 12.0)
        assert cost == pytest.approx(expected)

    def test_real_1k_image_matches_published_price(self) -> None:
        """A real 1K image response (captured Sep 2026) costs ~$0.134 per image."""
        usage = {
            "prompt_token_count": 8,
            "candidates_token_count": 1177,
            "image_output_token_count": 1120,
            "thoughts_token_count": 82,
        }
        cost = calculate_image_generation_cost(usage)
        assert cost == pytest.approx(0.1360, abs=0.0005)

    def test_missing_breakdown_bills_candidates_as_image(self) -> None:
        """Without a modality breakdown, candidates are billed as image output."""
        usage = {
            "prompt_token_count": 0,
            "candidates_token_count": 1000,
            "thoughts_token_count": 0,
        }
        cost = calculate_image_generation_cost(usage)
        assert cost == pytest.approx(1000 / 1_000_000 * 120.0)

    def test_empty_usage_metadata(self) -> None:
        """Empty usage metadata should return zero cost."""
        cost = calculate_image_generation_cost({})
        assert cost == 0.0

    def test_missing_token_counts(self) -> None:
        """Missing token counts should be treated as zero."""
        usage = {"prompt_token_count": 100}  # missing candidates and thoughts
        cost = calculate_image_generation_cost(usage)
        expected = 100 / 1_000_000 * 2.0  # Only input cost
        assert cost == pytest.approx(expected)


class TestCalculateTotalCost:
    """Tests for calculate_total_cost function."""

    def test_tokens_only(self) -> None:
        """Test total cost with only tokens (no image generation)."""
        cost = calculate_total_cost("gemini-3.8-flash", 5000, 1000)
        expected = calculate_token_cost("gemini-3.8-flash", 5000, 1000)
        assert cost == pytest.approx(expected)

    def test_with_image_generation(self) -> None:
        """Test total cost including image generation."""
        image_cost = 0.05
        cost = calculate_total_cost(
            "gemini-3.8-flash", 5000, 1000, image_generation_cost=image_cost
        )
        token_cost = calculate_token_cost("gemini-3.8-flash", 5000, 1000)
        assert cost == pytest.approx(token_cost + image_cost)

    def test_zero_tokens_with_image_cost(self) -> None:
        """Test cost with only image generation (no tokens)."""
        image_cost = 0.10
        cost = calculate_total_cost("gemini-3.8-flash", 0, 0, image_generation_cost=image_cost)
        assert cost == pytest.approx(image_cost)

    def test_cached_tokens_passed_through(self) -> None:
        """calculate_total_cost forwards cached_input_tokens to the token pricing."""
        cost = calculate_total_cost("gemini-3.8-flash", 100_000, 1000, cached_input_tokens=80_000)
        expected = calculate_token_cost(
            "gemini-3.8-flash", 100_000, 1000, cached_input_tokens=80_000
        )
        assert cost == pytest.approx(expected)
        assert cost < calculate_total_cost("gemini-3.8-flash", 100_000, 1000)


class TestConvertCurrency:
    """Tests for convert_currency function."""

    # Fixed rates for testing (mocked to avoid dependency on DB/Config values)
    MOCK_RATES: ClassVar[dict[str, float]] = {"CZK": 23.0, "EUR": 0.92, "GBP": 0.79}

    @pytest.fixture(autouse=True)
    def mock_rates(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """Mock get_currency_rates to return fixed test values."""
        monkeypatch.setattr("src.services.costs.get_currency_rates", lambda: self.MOCK_RATES)

    def test_usd_to_usd(self) -> None:
        """USD to USD conversion should be 1:1."""
        assert convert_currency(1.0, "USD") == 1.0
        assert convert_currency(10.5, "USD") == 10.5

    def test_usd_to_czk(self) -> None:
        """USD to CZK conversion."""
        # Using mocked rate of 23.0
        assert convert_currency(1.0, "CZK") == 23.0
        assert convert_currency(0.5, "CZK") == 11.5

    def test_usd_to_eur(self) -> None:
        """USD to EUR conversion."""
        # Using mocked rate of 0.92
        assert convert_currency(1.0, "EUR") == 0.92
        assert convert_currency(10.0, "EUR") == pytest.approx(9.2)

    def test_usd_to_gbp(self) -> None:
        """USD to GBP conversion."""
        # Using mocked rate of 0.79
        assert convert_currency(1.0, "GBP") == 0.79

    def test_unknown_currency_uses_default_rate(self) -> None:
        """Unknown currency should use 1.0 rate (same as USD)."""
        assert convert_currency(10.0, "XYZ") == 10.0

    def test_case_insensitive(self) -> None:
        """Currency codes should be case insensitive."""
        assert convert_currency(1.0, "czk") == convert_currency(1.0, "CZK")


class TestFormatCost:
    """Tests for format_cost function."""

    def test_format_usd(self) -> None:
        """Format USD amounts."""
        assert format_cost(0.0523, "USD") == "$0.0523"
        assert format_cost(1.0, "USD") == "$1.0000"

    def test_format_czk(self) -> None:
        """Format CZK amounts."""
        assert format_cost(1.15, "CZK") == "1.15 Kč"
        assert format_cost(23.50, "CZK") == "23.50 Kč"
        assert format_cost(4197.5, "CZK") == "4,197.50 Kč"

    def test_format_eur(self) -> None:
        """Format EUR amounts."""
        assert format_cost(0.0523, "EUR") == "€0.0523"

    def test_format_gbp(self) -> None:
        """Format GBP amounts."""
        assert format_cost(0.0523, "GBP") == "£0.0523"

    def test_format_unknown_currency(self) -> None:
        """Unknown currency should use generic format."""
        assert format_cost(1.5, "XYZ") == "1.5000 XYZ"


class TestDelegateCostFromToolResults:
    """Delegated-subagent token spend must land in the message cost."""

    def test_extracts_delegate_usage(self) -> None:
        import json

        from src.services.costs import (
            calculate_delegate_cost_from_tool_results,
            calculate_token_cost,
        )

        tool_results = [
            {
                "type": "tool",
                "content": json.dumps(
                    {
                        "result": "digest",
                        "_delegate_usage": {
                            "model": "gemini-3.8-flash",
                            "input_tokens": 1_000_000,
                            "output_tokens": 100_000,
                            "cached_input_tokens": 0,
                        },
                    }
                ),
            }
        ]

        cost = calculate_delegate_cost_from_tool_results(tool_results)

        expected = calculate_token_cost("gemini-3.8-flash", 1_000_000, 100_000)
        assert cost == expected
        assert cost > 0

    def test_no_delegate_usage_is_zero(self) -> None:
        from src.services.costs import calculate_delegate_cost_from_tool_results

        assert calculate_delegate_cost_from_tool_results([]) == 0.0
        assert (
            calculate_delegate_cost_from_tool_results([{"type": "tool", "content": "not json"}])
            == 0.0
        )
        assert (
            calculate_delegate_cost_from_tool_results([{"type": "tool", "content": '{"a": 1}'}])
            == 0.0
        )

    def test_total_cost_includes_tool_llm_cost(self) -> None:
        from src.services.costs import calculate_total_cost

        base = calculate_total_cost("gemini-3.8-flash", 1000, 100)
        with_tool = calculate_total_cost("gemini-3.8-flash", 1000, 100, tool_llm_cost=0.5)
        assert with_tool == base + 0.5


class TestImageCostFromToolResults:
    """Only image generations carry image usage: code and file results also
    have a _full_result (their files) and are not images (Nov 15 2026 audit:
    all 30 "missing usage_metadata" warnings were code and file results)."""

    def _result(self, content: dict[str, object]) -> dict[str, object]:
        return {"type": "tool", "content": json.dumps(content)}

    @pytest.mark.parametrize(
        "content",
        [
            {
                "success": True,
                "exit_code": 0,
                "stdout": "",
                "files": [],
                "_full_result": {"files": []},
            },
            {
                "success": True,
                "file": {"name": "a.pdf"},
                "message": "ok",
                "_full_result": {"file": {}},
            },
        ],
    )
    def test_file_results_are_not_images(self, content: dict[str, object]) -> None:
        from unittest.mock import patch

        from src.services import costs

        with patch.object(costs.logger, "warning") as warning:
            assert calculate_image_generation_cost_from_tool_results([self._result(content)]) == 0.0
        warning.assert_not_called()

    def test_an_image_without_usage_is_still_reported(self) -> None:
        from unittest.mock import patch

        from src.services import costs

        image = {
            "success": True,
            "_full_result": {"image": {"data": "x", "mime_type": "image/png"}},
        }
        with patch.object(costs.logger, "warning") as warning:
            assert calculate_image_generation_cost_from_tool_results([self._result(image)]) == 0.0
        warning.assert_called_once()


class TestCacheWriteTokens:
    """Gemini bills cache writes from Jan 12 2027 but reports no count."""

    @staticmethod
    def _reply(provider: str, tokens: int, **details: int) -> AIMessage:
        return AIMessage(
            content="ok",
            response_metadata={"model_provider": provider},
            usage_metadata={
                "input_tokens": tokens,
                "output_tokens": 1,
                "total_tokens": tokens + 1,
                "input_token_details": details,  # type: ignore[typeddict-item]
            },
        )

    def test_gemini_is_estimated_as_the_uncached_input(self) -> None:
        assert cache_write_tokens(self._reply("google_genai", 10_000, cache_read=4_000)) == 6_000

    def test_a_short_gemini_prompt_is_never_cached(self) -> None:
        assert cache_write_tokens(self._reply("google_genai", 4_095)) == 0
        assert cache_write_tokens(self._reply("google_genai", 4_096)) == 4_096

    def test_openai_reports_its_own_count(self) -> None:
        assert cache_write_tokens(self._reply("openai", 10_000, cache_creation=300)) == 300

    def test_openai_without_a_count_is_not_estimated(self) -> None:
        """LangChain drops the count when it is missing."""
        assert cache_write_tokens(self._reply("openai", 10_000, cache_read=0)) == 0

    def test_a_google_genai_response_is_estimated_too(self) -> None:
        usage = SimpleNamespace(prompt_token_count=10_000, cached_content_token_count=None)

        assert cache_write_tokens(SimpleNamespace(usage_metadata=usage)) == 10_000

    def test_no_usage_is_no_writes(self) -> None:
        assert cache_write_tokens(AIMessage(content="ok")) == 0


class TestCacheWritesInSidePaths:
    """Azure bills cache writes at 1.25x input: every path that prices OpenAI
    tokens must pass them on, or it undercounts."""

    _MODEL = "gpt-6.1-terra"
    _USAGE: ClassVar[dict[str, int]] = {
        "input_tokens": 1_000_000,
        "output_tokens": 0,
        "cached_input_tokens": 0,
        "cache_write_tokens": 1_000_000,
    }

    def _expected(self) -> float:
        return calculate_token_cost(
            self._MODEL, 1_000_000, 0, cached_input_tokens=0, cache_write_tokens=1_000_000
        )

    def test_deep_research_subagents(self) -> None:
        from src.services.costs import calculate_deep_research_cost

        usage = {"deep_research_usage": [{"model": self._MODEL, **self._USAGE}]}

        assert calculate_deep_research_cost(usage) == pytest.approx(self._expected())

    def test_delegated_subagents(self) -> None:
        from src.services.costs import calculate_delegate_cost_from_tool_results

        content = json.dumps({"_delegate_usage": {"model": self._MODEL, **self._USAGE}})
        cost = calculate_delegate_cost_from_tool_results([{"type": "tool", "content": content}])

        assert cost == pytest.approx(self._expected())

    def test_the_freshness_gate(self) -> None:
        from src.services.costs import calculate_freshness_cost

        usage = {"freshness_usage": {"model": self._MODEL, **self._USAGE}}

        assert calculate_freshness_cost(usage) == pytest.approx(self._expected())
