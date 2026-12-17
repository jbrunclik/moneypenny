"""The lines of an answer a notification can show."""

from src.services.push import notification_lines


def test_skips_fences_and_marks() -> None:
    text = "```draft\nV sobotu otevíráme.\n```\n\n## Co dál\n**Hotovo**\n"
    assert notification_lines(text) == ["V sobotu otevíráme.", "Co dál", "Hotovo"]


def test_empty_answer_has_none() -> None:
    assert notification_lines("\n```\n```\n") == []
