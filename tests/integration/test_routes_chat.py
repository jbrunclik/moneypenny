"""Integration tests for chat routes."""

import json
import time
from collections.abc import Callable
from typing import TYPE_CHECKING, Any
from unittest.mock import MagicMock, patch

import pytest
from flask.testing import FlaskClient

from src.config import Config
from src.utils.logging import get_request_id

if TYPE_CHECKING:
    from src.db.models import Conversation, Database, User


class TestChatBatch:
    """Tests for POST /api/conversations/<conv_id>/chat/batch endpoint."""

    def test_successful_chat(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
    ) -> None:
        """Should return assistant response."""
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = (
                "Hello! How can I help?",  # response
                [],  # tool_results
                {"input_tokens": 100, "output_tokens": 50},  # usage_info
                [],  # result_messages
            )
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Hello!"},
            )

        assert response.status_code == 200
        data = json.loads(response.data)
        assert data["role"] == "assistant"
        assert "Hello" in data["content"]

    def test_a_family_chat_on_an_admin_only_model_moves_to_the_default(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_user: User,
        test_database: Database,
    ) -> None:
        """An Advanced chat from before the gate: the turn runs on Fast and the
        chat stays there, so the picker shows what answered."""
        conv = test_database.create_conversation(test_user.id, "Old", model="gemini-4-carbon")
        with (
            patch.object(Config, "ADMIN_EMAILS", ["someone-else@example.com"]),
            patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class,
        ):
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = (
                "Hi!",
                [],
                {"input_tokens": 1, "output_tokens": 1},
                [],
            )
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{conv.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Hello!"},
            )

        assert response.status_code == 200
        assert mock_agent_class.call_args.kwargs["model_name"] == "gemini-4-helium"
        stored = test_database.get_conversation(conv.id, test_user.id)
        assert stored is not None and stored.model == Config.DEFAULT_SLOT

    def test_response_carries_the_conversation_message_count(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        """The exact server count after the turn (see the stream done event)."""
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = (
                "Hi!",
                [],
                {"input_tokens": 1, "output_tokens": 1},
                [],
            )
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Hello!"},
            )

        data = json.loads(response.data)
        assert data["message_count"] == test_database.count_messages(test_conversation.id) == 2

    def test_requires_message_or_files(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
    ) -> None:
        """Should return 400 when neither message nor files provided."""
        response = client.post(
            f"/api/conversations/{test_conversation.id}/chat/batch",
            headers=auth_headers,
            json={},
        )

        assert response.status_code == 400
        data = json.loads(response.data)
        assert "error" in data

    def test_saves_messages_to_database(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        """Should save user and assistant messages."""
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = (
                "Response text",
                [],
                {"input_tokens": 100, "output_tokens": 50},
                [],  # result_messages
            )
            mock_agent_class.return_value = mock_agent

            client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "User message"},
            )

        messages = test_database.get_messages(test_conversation.id)
        assert len(messages) == 2
        assert messages[0].role == "user"
        assert messages[0].content == "User message"
        assert messages[1].role == "assistant"

    def test_includes_sources_in_response(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
    ) -> None:
        """Pages the turn read become the response's sources (no citation tool)."""
        from langchain_core.messages import AIMessage, ToolMessage

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            result_msgs = [
                AIMessage(
                    content="",
                    tool_calls=[{"name": "research", "args": {"question": "q"}, "id": "tc-1"}],
                ),
                ToolMessage(
                    content=json.dumps(
                        {
                            "sources": [
                                {
                                    "title": "Test Source",
                                    "url": "https://example.com",
                                    "content": "x",
                                }
                            ]
                        }
                    ),
                    tool_call_id="tc-1",
                    name="research",
                ),
                AIMessage(content="Based on search results..."),
            ]
            mock_agent.chat_batch.return_value = (
                "Based on search results...",
                [],
                {"input_tokens": 150, "output_tokens": 100},
                result_msgs,
            )
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Search for something"},
            )

        assert response.status_code == 200
        data = json.loads(response.data)
        assert data["sources"] == [{"title": "Test Source", "url": "https://example.com"}]

    def test_persists_tool_output_digest(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        """Non-web tool results are digested onto the assistant message so a
        later turn can recall them without re-calling the tool."""
        from langchain_core.messages import AIMessage, ToolMessage

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            result_msgs = [
                AIMessage(
                    content="",
                    tool_calls=[
                        {"name": "garmin_connect", "args": {"action": "hrv"}, "id": "tc-1"}
                    ],
                ),
                ToolMessage(content='{"hrv": 62}', tool_call_id="tc-1", name="garmin_connect"),
                AIMessage(content="Your HRV is 62."),
            ]
            mock_agent.chat_batch.return_value = (
                "Your HRV is 62.",
                [],
                {"input_tokens": 150, "output_tokens": 100},
                result_msgs,
            )
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "What is my HRV?"},
            )

        assert response.status_code == 200
        assistant = test_database.get_messages(test_conversation.id)[-1]
        assert assistant.tool_outputs == [
            {"tool": "garmin_connect", "args": '{"action":"hrv"}', "result": '{"hrv":62}'}
        ]

    def test_flags_reply_cut_off_by_round_cap(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
    ) -> None:

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = (
                "Partial answer.",
                [],
                {
                    "input_tokens": 150,
                    "output_tokens": 100,
                    "tool_rounds": 6,
                    "stopped_by": "rounds",
                },
                [],
            )
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Research everything"},
            )
            listed = client.get(f"/api/conversations/{test_conversation.id}", headers=auth_headers)

        assert json.loads(response.data)["stopped_early"] is True
        messages = json.loads(listed.data)["messages"]
        assert messages[-1]["stopped_early"] is True
        assert not messages[0].get("stopped_early")

    def test_agent_retitle_applied_in_batch(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        """A set_conversation_title tool call retitles a non-default conversation."""
        from langchain_core.messages import AIMessage

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            result_msgs = [
                AIMessage(
                    content="Let's dive into Rust.",
                    tool_calls=[
                        {
                            "name": "set_conversation_title",
                            "args": {"title": "🦀 Rust Ownership Basics"},
                            "id": "tc-1",
                        }
                    ],
                )
            ]
            mock_agent.chat_batch.return_value = (
                "Let's dive into Rust.",
                [],
                {"input_tokens": 100, "output_tokens": 50},
                result_msgs,
            )
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Actually, tell me about Rust instead"},
            )

        assert response.status_code == 200
        data = json.loads(response.data)
        assert data["title"] == "🦀 Rust Ownership Basics"
        conv = test_database.get_conversation(test_conversation.id, test_conversation.user_id)
        assert conv is not None
        assert conv.title == "🦀 Rust Ownership Basics"

    def test_returns_404_for_nonexistent_conversation(
        self, client: FlaskClient, auth_headers: dict[str, str]
    ) -> None:
        """Should return 404 for non-existent conversation."""
        response = client.post(
            "/api/conversations/nonexistent-id/chat/batch",
            headers=auth_headers,
            json={"message": "Hello"},
        )

        assert response.status_code == 404

    def test_requires_auth(self, client: FlaskClient, test_conversation: Conversation) -> None:
        """Should return 401 without authentication."""
        response = client.post(
            f"/api/conversations/{test_conversation.id}/chat/batch",
            json={"message": "Hello"},
        )
        assert response.status_code == 401

    def test_force_tools_parameter(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
    ) -> None:
        """Should pass force_tools to agent."""
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = (
                "Response",
                [],
                {"input_tokens": 100, "output_tokens": 50},
                [],  # result_messages
            )
            mock_agent_class.return_value = mock_agent

            client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Hello", "force_tools": ["web_search"]},
            )

            # Verify force_tools was passed
            call_kwargs = mock_agent.chat_batch.call_args.kwargs
            assert call_kwargs.get("force_tools") == ["web_search"]


class TestChatStream:
    """Tests for POST /api/conversations/<conv_id>/chat/stream endpoint."""

    def test_returns_sse_stream(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
    ) -> None:
        """Should return SSE content type."""
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
                yield {"type": "token", "text": "Hello"}
                yield {"type": "token", "text": " world"}
                yield {
                    "type": "final",
                    "content": "Hello world",
                    "result_messages": [],
                    "tool_results": [],
                    "usage_info": {"input_tokens": 50, "output_tokens": 10},
                }

            mock_agent.stream_chat_events = mock_stream_events
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Hello"},
            )

        assert response.status_code == 200
        assert "text/event-stream" in response.content_type

    def test_agent_logs_under_the_request_id(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
    ) -> None:
        """The agent runs on the producer thread; its log lines keep the id."""
        seen: list[str | None] = []

        def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
            seen.append(get_request_id())
            yield {
                "type": "final",
                "content": "Hello",
                "result_messages": [],
                "tool_results": [],
                "usage_info": {"input_tokens": 5, "output_tokens": 1},
            }

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent_class.return_value.stream_chat_events = mock_stream_events
            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers={**auth_headers, "X-Request-ID": "req-stream"},
                json={"message": "Hello"},
            )
            response.get_data()  # drain the stream

        assert seen == ["req-stream"]

    def test_streams_tokens(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
    ) -> None:
        """Should stream tokens as SSE events."""
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
                yield {"type": "token", "text": "Token1"}
                yield {"type": "token", "text": "Token2"}
                yield {
                    "type": "final",
                    "content": "Token1Token2",
                    "result_messages": [],
                    "tool_results": [],
                    "usage_info": {"input_tokens": 50, "output_tokens": 10},
                }

            mock_agent.stream_chat_events = mock_stream_events
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Hello"},
            )

        # Check response contains SSE data events
        response_text = response.data.decode("utf-8")
        assert "data:" in response_text
        assert "Token1" in response_text or "Token2" in response_text

    def test_requires_message_or_files(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
    ) -> None:
        """Should return 400 when neither message nor files provided."""
        response = client.post(
            f"/api/conversations/{test_conversation.id}/chat/stream",
            headers=auth_headers,
            json={},
        )

        assert response.status_code == 400

    def test_returns_404_for_nonexistent_conversation(
        self, client: FlaskClient, auth_headers: dict[str, str]
    ) -> None:
        """Should return 404 for non-existent conversation."""
        response = client.post(
            "/api/conversations/nonexistent-id/chat/stream",
            headers=auth_headers,
            json={"message": "Hello"},
        )

        assert response.status_code == 404

    def test_saves_message_on_client_disconnect(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
        join_turn_threads: Callable[[], None],
    ) -> None:
        """Should save message to DB even if client disconnects during streaming."""
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
                yield {"type": "token", "text": "Token1"}
                yield {"type": "token", "text": "Token2"}
                yield {
                    "type": "final",
                    "content": "Token1Token2",
                    "result_messages": [],
                    "tool_results": [],
                    "usage_info": {"input_tokens": 50, "output_tokens": 10},
                }

            mock_agent.stream_chat_events = mock_stream_events
            mock_agent_class.return_value = mock_agent

            # Start the request and read partial response (simulating client disconnect)
            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Hello"},
            )

            # Read just a portion of the response to simulate client starting to receive data
            # then disconnecting (we don't read the full response)
            response_data = response.data
            # Just verify we got some data (client started receiving)
            assert len(response_data) > 0

        # The turn's stream and save threads finish (the reply is saved)
        join_turn_threads()

        # Verify message was saved to database even though client disconnected
        messages = test_database.get_messages(test_conversation.id)
        # Should have user message and assistant message
        assert len(messages) >= 2
        assert messages[-2].role == "user"
        assert messages[-2].content == "Hello"
        assert messages[-1].role == "assistant"
        assert messages[-1].content == "Token1Token2"

    def test_stream_saves_partial_content_on_timeout(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
        monkeypatch: Any,
        join_turn_threads: Callable[[], None],
    ) -> None:
        """When CHAT_TIMEOUT_SECONDS trips mid-stream, the partial text is persisted
        with the timeout marker and a 'timeout' event is sent."""

        from src.api.helpers.stream_consumer import STREAM_TIMEOUT_MARKER
        from src.config import Config

        monkeypatch.setattr(Config, "CHAT_TIMEOUT_SECONDS", 0)  # trip after first event

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
                yield {"type": "token", "text": "partial reply"}
                # Would continue, but the producer deadline (0s) stops it here.
                while True:
                    yield {"type": "token", "text": " more"}

            mock_agent.stream_chat_events = mock_stream_events
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "hi"},
            )
            body = response.data.decode("utf-8")

        assert response.status_code == 200
        assert '"type": "timeout"' in body

        # The turn's stream and save threads finish (the reply is saved)
        join_turn_threads()

        messages = test_database.get_messages(test_conversation.id)
        assistant = [m for m in messages if m.role == "assistant"]
        assert assistant, "expected a persisted assistant message"
        assert assistant[-1].content.startswith("partial reply")
        assert assistant[-1].content.endswith(STREAM_TIMEOUT_MARKER)

    def test_requires_auth(self, client: FlaskClient, test_conversation: Conversation) -> None:
        """Should return 401 without authentication."""
        response = client.post(
            f"/api/conversations/{test_conversation.id}/chat/stream",
            json={"message": "Hello"},
        )
        assert response.status_code == 401


class TestChatWithFiles:
    """Tests for chat endpoints with file attachments."""

    def test_batch_chat_with_files(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        sample_file: dict[str, Any],
    ) -> None:
        """Should handle file attachments in batch mode."""
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = (
                "I see your image",
                [],
                {"input_tokens": 200, "output_tokens": 50},
                [],  # result_messages
            )
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={
                    "message": "What's in this image?",
                    "files": [sample_file],
                },
            )

        assert response.status_code == 200

    def test_current_message_files_carry_their_history_ids(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        sample_file: dict[str, Any],
        test_database: Database,
    ) -> None:
        """The agent gets each upload's history id (message_id:file_index), so
        execute_code(files=...) can open a file attached to this very message."""
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = (
                "ok",
                [],
                {"input_tokens": 1, "output_tokens": 1},
                [],
            )
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Draw it to scale", "files": [sample_file]},
            )

        assert response.status_code == 200
        user_msg = next(
            m for m in test_database.get_messages(test_conversation.id) if m.role == "user"
        )
        passed = mock_agent.chat_batch.call_args.kwargs["files"]
        assert passed[0]["history_file_id"] == f"{user_msg.id}:0"

    def test_files_only_no_message(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        sample_file: dict[str, Any],
    ) -> None:
        """Should accept files without text message."""
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = (
                "This is an image of...",
                [],
                {"input_tokens": 200, "output_tokens": 50},
                [],  # result_messages
            )
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={
                    "message": "",
                    "files": [sample_file],
                },
            )

        assert response.status_code == 200


class TestChatWithGeneratedImages:
    """Tests for chat endpoints with generated images from tools.

    Note: These tests mock ChatAgent but also store full tool results to simulate
    what the tool node would capture in production. The tool node wrapper (create_tool_node)
    stores full results (store_tool_result) before stripping _full_result,
    and routes.py retrieves them via get_full_tool_results().
    """

    def test_batch_chat_with_generated_image(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
        sample_png_base64: str,
    ) -> None:
        """Should extract generated images from tool results and include in response."""
        from langchain_core.messages import AIMessage

        from src.agent.tool_results import get_current_request_id, store_tool_result

        # Build tool result with _full_result containing image data
        tool_result_content = json.dumps(
            {
                "success": True,
                "prompt": "a red square",
                "aspect_ratio": "1:1",
                "message": "Image generated successfully.",
                "_full_result": {
                    "image": {
                        "data": sample_png_base64,
                        "mime_type": "image/png",
                    },
                },
                "usage_metadata": {
                    "prompt_token_count": 50,
                    "candidates_token_count": 0,
                    "thoughts_token_count": 0,
                },
            }
        )

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            # Mock chat_batch to return the response AND simulate tool node capture
            def mock_chat_batch(*args: Any, **kwargs: Any) -> Any:

                # Simulate what the tool node does: capture full results
                request_id = get_current_request_id()
                if request_id:
                    store_tool_result(request_id, tool_result_content)
                # Result messages include an AIMessage with generate_image tool call
                result_msgs = [
                    AIMessage(
                        content="Here is the image I generated for you.",
                        tool_calls=[
                            {
                                "name": "generate_image",
                                "args": {"prompt": "a red square"},
                                "id": "tc-1",
                            }
                        ],
                    )
                ]
                return (
                    "Here is the image I generated for you.",
                    [{"type": "tool", "content": tool_result_content}],
                    {"input_tokens": 100, "output_tokens": 50},
                    result_msgs,
                )

            mock_agent.chat_batch = mock_chat_batch
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Generate a red square"},
            )

        assert response.status_code == 200
        data = json.loads(response.data)

        # Response should include files (generated images)
        assert "files" in data, "Response should include files with generated images"
        assert len(data["files"]) == 1
        assert data["files"][0]["type"] == "image/png"
        assert "messageId" in data["files"][0]

        # Response should include generated_images metadata
        assert "generated_images" in data
        assert len(data["generated_images"]) == 1
        assert data["generated_images"][0]["prompt"] == "a red square"

        # Verify message was saved with files
        messages = test_database.get_messages(test_conversation.id)
        assistant_msg = messages[-1]
        assert assistant_msg.role == "assistant"
        assert assistant_msg.files is not None
        assert len(assistant_msg.files) == 1

    def test_streaming_chat_with_generated_image(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
        sample_png_base64: str,
        join_turn_threads: Callable[[], None],
    ) -> None:
        """Should extract generated images during streaming and include in done event.

        This test verifies the fix for a regression where generated images
        weren't showing up until the conversation was reloaded.
        """

        from langchain_core.messages import AIMessage

        from src.agent.tool_results import get_current_request_id, store_tool_result

        # Build tool result with _full_result containing image data
        tool_result_content = json.dumps(
            {
                "success": True,
                "prompt": "a blue circle",
                "aspect_ratio": "1:1",
                "message": "Image generated successfully.",
                "_full_result": {
                    "image": {
                        "data": sample_png_base64,
                        "mime_type": "image/png",
                    },
                },
                "usage_metadata": {
                    "prompt_token_count": 50,
                    "candidates_token_count": 0,
                    "thoughts_token_count": 0,
                },
            }
        )

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
                """Mock stream_chat_events that yields structured events with tool results.

                Also simulates the tool node storing full results (store_tool_result).
                """
                # Simulate what the tool node does: capture full results
                # This happens during graph execution (before yielding final tuple)
                request_id = get_current_request_id()
                if request_id:
                    store_tool_result(request_id, tool_result_content)

                # Build result_messages with generate_image tool call for extraction
                result_msgs = [
                    AIMessage(
                        content="Here is the image",
                        tool_calls=[
                            {
                                "name": "generate_image",
                                "args": {"prompt": "a blue circle"},
                                "id": "tc-1",
                            }
                        ],
                    )
                ]

                yield {"type": "token", "text": "Here"}
                yield {"type": "token", "text": " is"}
                yield {"type": "token", "text": " the"}
                yield {"type": "token", "text": " image"}
                # Final event with content, result_messages, and tool results
                yield {
                    "type": "final",
                    "content": "Here is the image",
                    "result_messages": result_msgs,
                    "tool_results": [{"type": "tool", "content": tool_result_content}],
                    "usage_info": {"input_tokens": 100, "output_tokens": 50},
                }

            mock_agent.stream_chat_events = mock_stream_events
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Generate a blue circle"},
            )

        assert response.status_code == 200
        assert "text/event-stream" in response.content_type

        # Parse SSE events
        response_text = response.data.decode("utf-8")
        events = []
        for line in response_text.split("\n"):
            if line.startswith("data: "):
                try:
                    event = json.loads(line[6:])
                    events.append(event)
                except json.JSONDecodeError:
                    pass

        # Find done event
        done_events = [e for e in events if e.get("type") == "done"]
        assert len(done_events) == 1, f"Expected 1 done event, got {len(done_events)}"
        done_event = done_events[0]

        # Verify done event includes files
        assert "files" in done_event, f"Done event should include files. Event: {done_event}"
        assert len(done_event["files"]) == 1
        assert done_event["files"][0]["type"] == "image/png"
        assert "messageId" in done_event["files"][0]

        # Verify done event includes generated_images metadata
        assert "generated_images" in done_event
        assert len(done_event["generated_images"]) == 1
        assert done_event["generated_images"][0]["prompt"] == "a blue circle"

        # The turn's stream and save threads finish (the reply is saved)
        join_turn_threads()

        # Verify message was saved with files
        messages = test_database.get_messages(test_conversation.id)
        assistant_msg = messages[-1]
        assert assistant_msg.role == "assistant"
        assert assistant_msg.files is not None, "Message should have files saved"
        assert len(assistant_msg.files) == 1, f"Expected 1 file, got {len(assistant_msg.files)}"

    def test_streaming_without_generated_images(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        join_turn_threads: Callable[[], None],
    ) -> None:
        """Verify streaming works correctly when no images are generated.

        This tests the normal case where no generate_image tool is used.
        The done event should not include files when no images are generated.
        """

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
                yield {"type": "token", "text": "Test"}
                yield {"type": "token", "text": " response"}
                yield {
                    "type": "final",
                    "content": "Test response",
                    "result_messages": [],
                    "tool_results": [],  # No tool results
                    "usage_info": {"input_tokens": 10, "output_tokens": 5},
                }

            mock_agent.stream_chat_events = mock_stream_events
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Test"},
            )

        assert response.status_code == 200

        # The turn's stream and save threads finish (the reply is saved)
        join_turn_threads()

        # Parse response to verify done event is present and doesn't have files
        response_text = response.data.decode("utf-8")
        found_done = False
        for line in response_text.split("\n"):
            if line.startswith("data: "):
                try:
                    event = json.loads(line[6:])
                    if event.get("type") == "done":
                        found_done = True
                        # Should not have files when no images generated
                        assert "files" not in event, (
                            f"Done event should not have files when no images generated. "
                            f"Event: {event}"
                        )
                except json.JSONDecodeError:
                    pass

        assert found_done, "Done event was not found in stream"


class TestChatStreamDoneEvent:
    """Tests for done event handling in streaming chat.

    These tests verify the fix for a bug where the done event was not sent
    when the client appeared to be disconnected (client_connected=False),
    causing the frontend to show an empty message even though the message
    was saved successfully on the server.
    """

    def test_done_event_sent_when_content_exists(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        join_turn_threads: Callable[[], None],
    ) -> None:
        """Should send done event when content exists regardless of client status."""

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
                yield {"type": "thinking", "text": "Thinking about the response..."}
                yield {"type": "token", "text": "Hello"}
                yield {"type": "token", "text": " there!"}
                yield {
                    "type": "final",
                    "content": "Hello there!",
                    "result_messages": [],
                    "tool_results": [],
                    "usage_info": {"input_tokens": 50, "output_tokens": 10},
                }

            mock_agent.stream_chat_events = mock_stream_events
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Hello"},
            )

        assert response.status_code == 200

        # The turn's stream and save threads finish (the reply is saved)
        join_turn_threads()

        # Parse SSE events to verify done event was sent
        response_text = response.data.decode("utf-8")
        done_events = []
        for line in response_text.split("\n"):
            if line.startswith("data: "):
                try:
                    event = json.loads(line[6:])
                    if event.get("type") == "done":
                        done_events.append(event)
                except json.JSONDecodeError:
                    pass

        assert len(done_events) == 1, (
            f"Expected exactly 1 done event, got {len(done_events)}. "
            f"Full response: {response_text[:500]}"
        )

        # Verify done event has message ID
        done_event = done_events[0]
        assert "id" in done_event, "Done event should have message ID"

    def test_done_event_includes_message_id_and_created_at(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
        join_turn_threads: Callable[[], None],
    ) -> None:
        """Done event should include message id and created_at for finalization."""

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
                yield {"type": "token", "text": "Response content"}
                yield {
                    "type": "final",
                    "content": "Response content",
                    "result_messages": [],
                    "tool_results": [],
                    "usage_info": {"input_tokens": 50, "output_tokens": 10},
                }

            mock_agent.stream_chat_events = mock_stream_events
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Test"},
            )

        assert response.status_code == 200

        # The turn's stream and save threads finish (the reply is saved)
        join_turn_threads()

        # Parse the done event
        response_text = response.data.decode("utf-8")
        done_event = None
        for line in response_text.split("\n"):
            if line.startswith("data: "):
                try:
                    event = json.loads(line[6:])
                    if event.get("type") == "done":
                        done_event = event
                        break
                except json.JSONDecodeError:
                    pass

        assert done_event is not None, "Done event was not found"
        assert "id" in done_event, "Done event missing 'id'"
        assert "created_at" in done_event, "Done event missing 'created_at'"

        # Verify the message was saved with matching ID
        messages = test_database.get_messages(test_conversation.id)
        assistant_msg = messages[-1]
        assert assistant_msg.id == done_event["id"]

    def test_done_event_carries_the_conversation_message_count(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        """Other-device sync compares counts: the client needs the exact
        server count after its own turn, not a +2 guess (regenerate/continue
        change it by 0/+1)."""
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
                yield {"type": "token", "text": "Response content"}
                yield {
                    "type": "final",
                    "content": "Response content",
                    "result_messages": [],
                    "tool_results": [],
                    "usage_info": {"input_tokens": 50, "output_tokens": 10},
                }

            mock_agent.stream_chat_events = mock_stream_events
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Test"},
            )
            events = [
                json.loads(line[6:])
                for line in response.get_data(as_text=True).split("\n")
                if line.startswith("data: ")
            ]

        done_event = next(e for e in events if e.get("type") == "done")
        assert done_event["message_count"] == test_database.count_messages(test_conversation.id)
        assert done_event["message_count"] == 2

    def test_done_event_includes_content_for_recovery(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        join_turn_threads: Callable[[], None],
    ) -> None:
        """Done event should include content for stream recovery when tokens are lost."""

        expected_content = "This is the full response content."

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
                yield {"type": "token", "text": expected_content}
                yield {
                    "type": "final",
                    "content": expected_content,
                    "result_messages": [],
                    "tool_results": [],
                    "usage_info": {"input_tokens": 50, "output_tokens": 10},
                }

            mock_agent.stream_chat_events = mock_stream_events
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Test"},
            )

        assert response.status_code == 200

        # The turn's stream and save threads finish (the reply is saved)
        join_turn_threads()

        # Parse the done event
        response_text = response.data.decode("utf-8")
        done_event = None
        for line in response_text.split("\n"):
            if line.startswith("data: "):
                try:
                    event = json.loads(line[6:])
                    if event.get("type") == "done":
                        done_event = event
                        break
                except json.JSONDecodeError:
                    pass

        assert done_event is not None, "Done event was not found"
        assert "content" in done_event, "Done event missing 'content' field for stream recovery"
        assert done_event["content"] == expected_content, (
            f"Done event content mismatch: expected '{expected_content}', "
            f"got '{done_event.get('content')}'"
        )

    def test_done_event_sent_when_content_empty(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        join_turn_threads: Callable[[], None],
    ) -> None:
        """Should send done event even when content is empty (e.g., memory-only tool calls)."""

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
                # Only thinking, no actual content (e.g. manage_memory only)
                yield {"type": "thinking", "text": "Thinking..."}
                yield {
                    "type": "final",
                    "content": "",  # Empty content - memory-only operation
                    "result_messages": [],
                    "tool_results": [],
                    "usage_info": {"input_tokens": 50, "output_tokens": 0},
                }

            mock_agent.stream_chat_events = mock_stream_events
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Hello"},
            )

        assert response.status_code == 200

        # The turn's stream and save threads finish (the reply is saved)
        join_turn_threads()

        # Parse SSE events - done event must be sent even when content is empty
        # so the frontend can finalize the message (e.g. manage_memory-only responses)
        response_text = response.data.decode("utf-8")
        done_events = []
        for line in response_text.split("\n"):
            if line.startswith("data: "):
                try:
                    event = json.loads(line[6:])
                    if event.get("type") == "done":
                        done_events.append(event)
                except json.JSONDecodeError:
                    pass

        # Done event should always be sent when save succeeded, even with empty content
        assert len(done_events) == 1, (
            f"Should send done event even when content is empty, but got {len(done_events)}"
        )

    def test_user_message_saved_includes_expected_assistant_id(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        join_turn_threads: Callable[[], None],
    ) -> None:
        """user_message_saved event should include expected_assistant_message_id for recovery."""

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
                yield {"type": "token", "text": "Response"}
                yield {
                    "type": "final",
                    "content": "Response",
                    "result_messages": [],
                    "tool_results": [],
                    "usage_info": {"input_tokens": 50, "output_tokens": 10},
                }

            mock_agent.stream_chat_events = mock_stream_events
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Test"},
            )

        assert response.status_code == 200

        # The turn's stream and save threads finish (the reply is saved)
        join_turn_threads()

        # Parse SSE events to find user_message_saved
        response_text = response.data.decode("utf-8")
        user_saved_event = None
        done_event = None
        for line in response_text.split("\n"):
            if line.startswith("data: "):
                try:
                    event = json.loads(line[6:])
                    if event.get("type") == "user_message_saved":
                        user_saved_event = event
                    elif event.get("type") == "done":
                        done_event = event
                except json.JSONDecodeError:
                    pass

        assert user_saved_event is not None, "user_message_saved event not found"
        assert "expected_assistant_message_id" in user_saved_event, (
            "user_message_saved event should include expected_assistant_message_id"
        )

        # The expected ID should match the actual message ID in done event
        assert done_event is not None, "done event not found"
        assert user_saved_event["expected_assistant_message_id"] == done_event["id"], (
            "Expected assistant message ID should match actual message ID in done event"
        )

    def test_message_uses_pre_generated_id(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
        join_turn_threads: Callable[[], None],
    ) -> None:
        """Message should be saved with the pre-generated ID for reliable recovery."""

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
                yield {"type": "token", "text": "Test message"}
                yield {
                    "type": "final",
                    "content": "Test message",
                    "result_messages": [],
                    "tool_results": [],
                    "usage_info": {"input_tokens": 50, "output_tokens": 10},
                }

            mock_agent.stream_chat_events = mock_stream_events
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Test"},
            )

        assert response.status_code == 200

        # The turn's stream and save threads finish (the reply is saved)
        join_turn_threads()

        # Get the expected ID from user_message_saved event
        response_text = response.data.decode("utf-8")
        expected_id = None
        for line in response_text.split("\n"):
            if line.startswith("data: "):
                try:
                    event = json.loads(line[6:])
                    if event.get("type") == "user_message_saved":
                        expected_id = event.get("expected_assistant_message_id")
                        break
                except json.JSONDecodeError:
                    pass

        assert expected_id is not None, "Expected ID not found in user_message_saved event"

        # Verify the message was saved with this exact ID
        saved_msg = test_database.get_message_by_id(expected_id)
        assert saved_msg is not None, "Message should be saved with pre-generated ID"
        assert saved_msg.content == "Test message"
        assert saved_msg.role == "assistant"


class TestGetMessage:
    """Tests for GET /api/messages/<message_id> endpoint."""

    def test_get_message_success(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        """Should return the message when it exists and belongs to user."""
        # Create a message
        msg = test_database.add_message(
            test_conversation.id,
            "assistant",
            "Test response content",
        )

        response = client.get(
            f"/api/messages/{msg.id}",
            headers=auth_headers,
        )

        assert response.status_code == 200
        data = json.loads(response.data)
        assert data["id"] == msg.id
        assert data["content"] == "Test response content"
        assert data["role"] == "assistant"

    def test_get_message_is_the_message_the_history_shows(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
        test_user: User,
    ) -> None:
        """Stream recovery renders this reply: a field left out is lost until a reload."""
        msg = test_database.add_message(test_conversation.id, "assistant", "partial")
        test_database.save_message_cost(
            msg.id, test_conversation.id, test_user.id, "m", 10, 10, 0.0, stopped_by="cost"
        )

        single = client.get(f"/api/messages/{msg.id}", headers=auth_headers).get_json()
        page = client.get(
            f"/api/conversations/{test_conversation.id}/messages", headers=auth_headers
        ).get_json()

        assert single["stopped_early"] is True
        assert single == page["messages"][-1]

    def test_get_message_returns_a_reply_still_being_written(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        """The client polls the empty placeholder until its text lands."""
        msg = test_database.add_message(test_conversation.id, "assistant", "")

        response = client.get(f"/api/messages/{msg.id}", headers=auth_headers)

        assert response.status_code == 200
        assert response.get_json()["content"] == ""

    def test_get_message_not_found(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
    ) -> None:
        """Should return 404 when message doesn't exist."""
        response = client.get(
            "/api/messages/nonexistent-id",
            headers=auth_headers,
        )

        assert response.status_code == 404

    def test_get_message_requires_auth(
        self,
        client: FlaskClient,
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        """Should return 401 without authentication."""
        msg = test_database.add_message(
            test_conversation.id,
            "assistant",
            "Test content",
        )

        response = client.get(f"/api/messages/{msg.id}")

        assert response.status_code == 401


class TestChatVideoUpload:
    """Video attachments trigger the Gemini Files API attach step."""

    def test_video_upload_triggers_gemini_files_attach(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
    ) -> None:
        import base64
        from pathlib import Path

        mp4_bytes = (Path(__file__).parent.parent / "fixtures" / "tiny.mp4").read_bytes()
        attached: dict[str, Any] = {}

        def fake_attach(message_id: str, files: list[dict[str, Any]]) -> None:
            attached["message_id"] = message_id
            attached["files"] = files

        with (
            patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class,
            patch("src.api.helpers.chat_turn.attach_gemini_file_uris", side_effect=fake_attach),
        ):
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = (
                "I see a test pattern.",
                [],
                {"input_tokens": 100, "output_tokens": 50},
                [],
            )
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={
                    "message": "what is in this video?",
                    "files": [
                        {
                            "name": "clip.mp4",
                            "type": "video/mp4",
                            "data": base64.b64encode(mp4_bytes).decode("utf-8"),
                        }
                    ],
                },
            )

        assert response.status_code == 200
        assert attached["files"][0]["name"] == "clip.mp4"
        assert attached["message_id"]


class TestClientMessageId:
    """Tests for client-supplied message IDs (idempotent sends)."""

    @staticmethod
    def _mock_batch_agent(mock_agent_class: MagicMock) -> None:
        mock_agent = MagicMock()
        mock_agent.chat_batch.return_value = (
            "Response",
            [],
            {"input_tokens": 10, "output_tokens": 5},
            [],
        )
        mock_agent_class.return_value = mock_agent

    def test_batch_saves_user_message_with_client_id(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        """User message should be persisted under the client-supplied UUID."""
        client_id = "0f7b8a3c-2f1d-4e5a-9b6c-8d7e6f5a4b3c"
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            self._mock_batch_agent(mock_agent_class)
            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Hello", "client_message_id": client_id},
            )

        assert response.status_code == 200
        messages = test_database.get_messages(test_conversation.id)
        assert messages[0].role == "user"
        assert messages[0].id == client_id

    def test_batch_duplicate_client_id_returns_409(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        """Retrying a send that already landed must not duplicate the message."""
        client_id = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d"
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            self._mock_batch_agent(mock_agent_class)
            first = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Hello", "client_message_id": client_id},
            )
            second = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Hello", "client_message_id": client_id},
            )

        assert first.status_code == 200
        assert second.status_code == 409
        data = json.loads(second.data)
        assert data["error"]["code"] == "CONFLICT"
        assert data["error"]["details"]["message_id"] == client_id
        user_messages = [
            m for m in test_database.get_messages(test_conversation.id) if m.role == "user"
        ]
        assert len(user_messages) == 1

    def test_stream_duplicate_client_id_returns_409(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        """The stream endpoint must dedupe before starting a new stream."""
        client_id = "2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e"
        test_database.add_message(test_conversation.id, "user", "Hello", message_id=client_id)

        response = client.post(
            f"/api/conversations/{test_conversation.id}/chat/stream",
            headers=auth_headers,
            json={"message": "Hello", "client_message_id": client_id},
        )

        assert response.status_code == 409
        data = json.loads(response.data)
        assert data["error"]["code"] == "CONFLICT"
        assert data["error"]["details"]["message_id"] == client_id

    def test_client_id_owned_by_other_conversation_rejected(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
        test_user: User,
    ) -> None:
        """An ID already used in a different conversation is a validation error."""
        client_id = "3c4d5e6f-7a8b-4c3d-8e4f-5a6b7c8d9e0f"
        other_conv = test_database.create_conversation(
            user_id=test_user.id, title="Other", model="gemini-4-hydrogen"
        )
        test_database.add_message(other_conv.id, "user", "Hi", message_id=client_id)

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            self._mock_batch_agent(mock_agent_class)
            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Hello", "client_message_id": client_id},
            )

        assert response.status_code == 400

    def test_malformed_client_id_rejected(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
    ) -> None:
        """Non-UUID client message IDs are rejected."""
        response = client.post(
            f"/api/conversations/{test_conversation.id}/chat/batch",
            headers=auth_headers,
            json={"message": "Hello", "client_message_id": "not-a-uuid"},
        )

        assert response.status_code == 400


class TestTruncateAndRerun:
    """Truncate-and-rerun: the shared primitive behind edit, regenerate
    and continue."""

    @staticmethod
    def _seed(db, conversation):
        ids = []
        for role, text in [
            ("user", "q1"),
            ("assistant", "a1"),
            ("user", "q2"),
            ("assistant", "a2"),
        ]:
            ids.append(db.add_message(conversation.id, role, text).id)
        return ids

    def test_truncate_inclusive(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        ids = self._seed(test_database, test_conversation)
        response = client.post(
            f"/api/conversations/{test_conversation.id}/truncate",
            headers=auth_headers,
            json={"message_id": ids[2], "inclusive": True},
        )
        assert response.status_code == 200
        assert response.get_json()["deleted"] == 2
        assert len(test_database.get_messages(test_conversation.id)) == 2

    def test_edit_keeps_the_attachments_and_drops_the_tail(
        self, client, auth_headers, test_database, test_conversation, test_blob_store
    ) -> None:
        """Nov 17 2026: a message with files could not be edited (truncate and
        resend lost the files); the edit now changes the text in place."""
        from src.db.models import make_blob_key

        photo = test_database.add_message(
            test_conversation.id,
            "user",
            "What is this?",
            files=[{"name": "a.png", "type": "image/png", "size": 5, "data": "aGVsbG8="}],
        )
        test_database.add_message(test_conversation.id, "assistant", "A cat.")

        response = client.post(
            f"/api/messages/{photo.id}/edit",
            json={"content": "  What breed is it?  "},
            headers=auth_headers,
        )

        assert response.status_code == 200
        assert response.get_json() == {"deleted": 1}
        [kept] = test_database.get_messages(test_conversation.id)
        assert (kept.id, kept.content) == (photo.id, "What breed is it?")
        assert kept.files and kept.files[0]["name"] == "a.png"
        assert test_blob_store.get(make_blob_key(photo.id, 0)) is not None

    def test_edit_refuses_a_reply_and_an_empty_text(
        self, client, auth_headers, test_database, test_conversation
    ) -> None:
        reply = test_database.add_message(test_conversation.id, "assistant", "Hi")
        question = test_database.add_message(test_conversation.id, "user", "Q")

        assert (
            client.post(
                f"/api/messages/{reply.id}/edit", json={"content": "x"}, headers=auth_headers
            ).status_code
            == 404
        )
        assert (
            client.post(
                f"/api/messages/{question.id}/edit", json={"content": "   "}, headers=auth_headers
            ).status_code
            == 400
        )

    def test_truncate_unknown_message_404(self, client, auth_headers, test_conversation) -> None:
        response = client.post(
            f"/api/conversations/{test_conversation.id}/truncate",
            headers=auth_headers,
            json={"message_id": "00000000-0000-4000-8000-000000000000", "inclusive": True},
        )
        assert response.status_code == 404

    def test_rerun_regenerate_adds_no_user_message(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        """rerun_mode=regenerate re-runs the agent on existing history
        (after the client deleted the last assistant message) without
        inserting a new user message."""
        test_database.add_message(test_conversation.id, "user", "q1")

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = (
                "Regenerated answer",
                [],
                {"input_tokens": 10, "output_tokens": 5},
                [],
            )
            mock_agent_class.return_value = mock_agent
            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"rerun_mode": "regenerate"},
            )

        assert response.status_code == 200
        messages = test_database.get_messages(test_conversation.id)
        assert [m.role for m in messages] == ["user", "assistant"]
        assert messages[-1].content == "Regenerated answer"

    def test_regenerate_sends_the_user_messages_attachments(
        self, client, auth_headers, test_conversation, test_database, test_blob_store
    ) -> None:
        """Nov 27 2026: a Retry on a failed reply to a PDF re-ran the turn
        without the PDF - the model said no file was attached."""
        report = test_database.add_message(
            test_conversation.id,
            "user",
            "Here is my fit report",
            files=[{"name": "fit.pdf", "type": "application/pdf", "size": 5, "data": "aGVsbG8="}],
        )

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = ("Read it", [], {"input_tokens": 1}, [])
            mock_agent_class.return_value = mock_agent
            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"rerun_mode": "regenerate"},
            )

        assert response.status_code == 200
        [sent] = mock_agent.chat_batch.call_args.kwargs["files"]
        assert (sent["name"], sent["type"], sent["data"]) == (
            "fit.pdf",
            "application/pdf",
            "aGVsbG8=",
        )
        assert sent["history_file_id"] == f"{report.id}:0"

    def test_rerun_requires_empty_message(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        test_database.add_message(test_conversation.id, "user", "q1")
        response = client.post(
            f"/api/conversations/{test_conversation.id}/chat/batch",
            headers=auth_headers,
            json={"rerun_mode": "regenerate", "message": "also text"},
        )
        assert response.status_code == 400

    def test_regenerate_requires_user_last(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        """Regenerating right after an assistant message would duplicate
        answers - the client must delete the assistant message first."""
        test_database.add_message(test_conversation.id, "user", "q1")
        test_database.add_message(test_conversation.id, "assistant", "a1")
        response = client.post(
            f"/api/conversations/{test_conversation.id}/chat/batch",
            headers=auth_headers,
            json={"rerun_mode": "regenerate"},
        )
        assert response.status_code == 400

    def _batch_regenerate(self, client, auth_headers, conv_id, **extra):
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = (
                "Regenerated answer",
                [],
                {"input_tokens": 10, "output_tokens": 5},
                [],
            )
            mock_agent_class.return_value = mock_agent
            return client.post(
                f"/api/conversations/{conv_id}/chat/batch",
                headers=auth_headers,
                json={"rerun_mode": "regenerate", **extra},
            )

    def test_regenerate_replaces_the_reply_when_the_turn_starts(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        """The old reply goes only once the re-run reached the server: a
        re-run lost on the way (network) leaves it in place."""
        test_database.add_message(test_conversation.id, "user", "q1")
        old = test_database.add_message(test_conversation.id, "assistant", "a1")

        response = self._batch_regenerate(
            client, auth_headers, test_conversation.id, replaces_message_id=old.id
        )

        assert response.status_code == 200
        messages = test_database.get_messages(test_conversation.id)
        assert [(m.role, m.content) for m in messages] == [
            ("user", "q1"),
            ("assistant", "Regenerated answer"),
        ]
        assert old.id not in {m.id for m in messages}

    def test_regenerate_refuses_to_replace_anything_but_the_last_reply(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        test_database.add_message(test_conversation.id, "user", "q1")
        first = test_database.add_message(test_conversation.id, "assistant", "a1")
        test_database.add_message(test_conversation.id, "user", "q2")
        test_database.add_message(test_conversation.id, "assistant", "a2")

        response = self._batch_regenerate(
            client, auth_headers, test_conversation.id, replaces_message_id=first.id
        )

        assert response.status_code == 400
        assert len(test_database.get_messages(test_conversation.id)) == 4

    def test_regenerate_after_a_continue_keeps_the_reply(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        """Two replies in a row (a continue): deleting the last would leave the
        chat ending on a reply, so the re-run is refused - before anything goes."""
        test_database.add_message(test_conversation.id, "user", "q1")
        test_database.add_message(test_conversation.id, "assistant", "a1")
        cont = test_database.add_message(test_conversation.id, "assistant", "a1 continued")

        response = self._batch_regenerate(
            client, auth_headers, test_conversation.id, replaces_message_id=cont.id
        )

        assert response.status_code == 400
        assert len(test_database.get_messages(test_conversation.id)) == 3

    def test_regenerate_waits_for_a_running_turn(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        test_database.add_message(test_conversation.id, "user", "q1")
        reply = test_database.add_message(test_conversation.id, "assistant", "a1")

        with patch("src.api.helpers.chat_turn.running_turn_id", return_value="live-turn"):
            response = self._batch_regenerate(
                client, auth_headers, test_conversation.id, replaces_message_id=reply.id
            )

        assert response.status_code == 409
        assert len(test_database.get_messages(test_conversation.id)) == 2

    def test_regenerate_retry_after_the_reply_is_gone(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        """A retry whose first attempt already replaced the reply (it then
        died): the chat ends on the question, so the re-run just answers it."""
        test_database.add_message(test_conversation.id, "user", "q1")

        response = self._batch_regenerate(
            client, auth_headers, test_conversation.id, replaces_message_id="gone-id"
        )

        assert response.status_code == 200
        assert [m.role for m in test_database.get_messages(test_conversation.id)] == [
            "user",
            "assistant",
        ]

    def test_replaces_message_id_only_with_regenerate(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        test_database.add_message(test_conversation.id, "user", "q1")
        reply = test_database.add_message(test_conversation.id, "assistant", "a1")
        response = client.post(
            f"/api/conversations/{test_conversation.id}/chat/batch",
            headers=auth_headers,
            json={"message": "q2", "replaces_message_id": reply.id},
        )
        assert response.status_code == 400

    def test_rerun_regenerate_streams_without_new_user_message(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        test_database.add_message(test_conversation.id, "user", "q1")

        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def mock_stream_events(*args: Any, **kwargs: Any) -> Any:
                yield {"type": "token", "text": "Regenerated"}
                yield {
                    "type": "final",
                    "content": "Regenerated",
                    "result_messages": [],
                    "tool_results": [],
                    "usage_info": {"input_tokens": 5, "output_tokens": 2},
                }

            mock_agent.stream_chat_events = mock_stream_events
            mock_agent_class.return_value = mock_agent

            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"rerun_mode": "regenerate"},
            )
            body = response.data.decode("utf-8")

        assert response.status_code == 200
        assert "Regenerated" in body
        messages = test_database.get_messages(test_conversation.id)
        assert [m.role for m in messages] == ["user", "assistant"]


class TestDeadTurnPlaceholder:
    """Oct 2026: a restart killed a worker mid-turn. Its empty reply stayed:
    hidden by the UI, it blocked the regenerate (the chat no longer ended on
    the user's message) and went into the next turn's history."""

    @staticmethod
    def _batch(
        client: FlaskClient, auth_headers: dict[str, str], conv_id: str, body: dict[str, Any]
    ) -> Any:
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = (
                "Answer",
                [],
                {"input_tokens": 10, "output_tokens": 5},
                [],
            )
            mock_agent_class.return_value = mock_agent
            return client.post(
                f"/api/conversations/{conv_id}/chat/batch", headers=auth_headers, json=body
            )

    @staticmethod
    def _dead_stream_placeholder(
        test_database: Database, conv_id: str, monkeypatch: pytest.MonkeyPatch
    ) -> str:
        placeholder = test_database.add_message(conv_id, "assistant", "")
        test_database.journal_append_events(placeholder.id, [(1, '{"type": "token", "seq": 1}')])
        # Its journal is now older than the stall window: the producer is gone
        monkeypatch.setattr(Config, "STREAM_RESUME_STALL_SECONDS", 0)
        return placeholder.id

    def test_regenerate_answers_after_a_dead_turn(
        self, client, auth_headers, test_conversation, test_database, monkeypatch
    ) -> None:
        test_database.add_message(test_conversation.id, "user", "q1")
        self._dead_stream_placeholder(test_database, test_conversation.id, monkeypatch)

        response = self._batch(
            client, auth_headers, test_conversation.id, {"rerun_mode": "regenerate"}
        )

        assert response.status_code == 200
        messages = test_database.get_messages(test_conversation.id)
        assert [(m.role, m.content) for m in messages] == [("user", "q1"), ("assistant", "Answer")]

    def test_next_send_drops_a_dead_turn(
        self, client, auth_headers, test_conversation, test_database, monkeypatch
    ) -> None:
        test_database.add_message(test_conversation.id, "user", "q1")
        dead_id = self._dead_stream_placeholder(test_database, test_conversation.id, monkeypatch)

        response = self._batch(client, auth_headers, test_conversation.id, {"message": "q2"})

        assert response.status_code == 200
        assert test_database.get_message_by_id(dead_id) is None
        messages = test_database.get_messages(test_conversation.id)
        assert [m.role for m in messages] == ["user", "user", "assistant"]

    def test_keeps_a_young_reply_with_no_journal(
        self, client, auth_headers, test_conversation, test_database, monkeypatch
    ) -> None:
        """A batch turn journals nothing: past the stall window it may still
        be running (up to CHAT_TIMEOUT_SECONDS) - only its age proves it dead."""
        test_database.add_message(test_conversation.id, "user", "q1")
        batch_reply = test_database.add_message(test_conversation.id, "assistant", "")
        monkeypatch.setattr(Config, "STREAM_RESUME_STALL_SECONDS", 0)

        self._batch(client, auth_headers, test_conversation.id, {"message": "q2"})

        assert test_database.get_message_by_id(batch_reply.id) is not None


class TestLostTurnActions:
    """Oct 2026: a deploy gave running turns gunicorn's 30 s grace while tool
    turns run p90 ~42 s - a turn could die right after a Todoist or Calendar
    write. Retry re-answered the question with no record of what had run, so
    the write could happen twice. The next turn is told what already ran."""

    _WRITE = (
        (1, '{"type": "tool_start", "tool": "todoist", "detail": "add_task: Buy milk"}'),
        (2, '{"type": "tool_end", "tool": "todoist"}'),
        (3, '{"type": "tool_start", "tool": "google_calendar", "detail": "create: Dentist"}'),
    )

    @staticmethod
    def _batch_text(
        client: FlaskClient, auth_headers: dict[str, str], conv_id: str, body: dict[str, Any]
    ) -> str:
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = ("Answer", [], {}, [])
            mock_agent_class.return_value = mock_agent
            response = client.post(
                f"/api/conversations/{conv_id}/chat/batch", headers=auth_headers, json=body
            )
        assert response.status_code == 200
        return str(mock_agent.chat_batch.call_args.kwargs["text"])

    def test_retry_after_a_dead_turn_is_told_what_already_ran(
        self, client, auth_headers, test_conversation, test_database, monkeypatch
    ) -> None:
        test_database.add_message(test_conversation.id, "user", "Add milk and book the dentist")
        dead = test_database.add_message(test_conversation.id, "assistant", "")
        test_database.journal_append_events(
            dead.id, [*self._WRITE, (4, '{"type": "tool_start", "tool": "web_search"}')]
        )
        monkeypatch.setattr(Config, "STREAM_RESUME_STALL_SECONDS", 0)

        text = self._batch_text(
            client, auth_headers, test_conversation.id, {"rerun_mode": "regenerate"}
        )

        assert text.startswith("Add milk and book the dentist")
        assert "todoist: add_task: Buy milk (finished)" in text
        assert "google_calendar: create: Dentist (cut off" in text
        assert "web_search" not in text
        # Told once: the turn after it starts clean
        later = self._batch_text(client, auth_headers, test_conversation.id, {"message": "Díky"})
        assert later == "Díky"

    def test_retry_after_a_failed_stream_is_told_what_already_ran(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def write_then_fail(*args: Any, **kwargs: Any) -> Any:
                yield {"type": "tool_start", "tool": "todoist", "detail": "add_task: Buy milk"}
                yield {"type": "tool_end", "tool": "todoist"}
                raise RuntimeError("model down")

            mock_agent.stream_chat_events = write_then_fail
            mock_agent_class.return_value = mock_agent
            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Add milk"},
            )
            assert '"type": "error"' in response.data.decode()

        text = self._batch_text(
            client, auth_headers, test_conversation.id, {"rerun_mode": "regenerate"}
        )

        assert "todoist: add_task: Buy milk (finished)" in text

    def test_a_refused_rerun_keeps_the_note_for_the_next_turn(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        from src.api.helpers.lost_actions import KV_NAMESPACE

        test_database.add_message(test_conversation.id, "user", "Add milk")
        test_database.add_message(test_conversation.id, "assistant", "Done?")
        user_id = test_conversation.user_id
        test_database.kv_set(
            user_id, KV_NAMESPACE, test_conversation.id, '{"m1": ["- todoist: add_task: Milk"]}'
        )

        refused = client.post(
            f"/api/conversations/{test_conversation.id}/chat/batch",
            headers=auth_headers,
            json={"rerun_mode": "regenerate"},
        )
        assert refused.status_code == 400

        text = self._batch_text(client, auth_headers, test_conversation.id, {"message": "A?"})
        assert "todoist: add_task: Milk" in text

    def test_a_dead_turn_that_only_read_adds_nothing(
        self, client, auth_headers, test_conversation, test_database, monkeypatch
    ) -> None:
        test_database.add_message(test_conversation.id, "user", "Co je nového?")
        dead = test_database.add_message(test_conversation.id, "assistant", "")
        test_database.journal_append_events(
            dead.id, [(1, '{"type": "tool_start", "tool": "web_search", "detail": "news"}')]
        )
        monkeypatch.setattr(Config, "STREAM_RESUME_STALL_SECONDS", 0)

        text = self._batch_text(
            client, auth_headers, test_conversation.id, {"rerun_mode": "regenerate"}
        )

        assert text == "Co je nového?"


class TestConversationFacts:
    """Facts the agent records apply when its reply is saved, reach every
    later turn, and go with the reply that set them."""

    @staticmethod
    def _record(key: str, text: str) -> list[Any]:
        from langchain_core.messages import AIMessage

        call = {
            "name": "record_conversation_facts",
            "args": {"set": [{"key": key, "text": text}]},
            "id": "f1",
        }
        return [AIMessage(content="Noted.", tool_calls=[call])]

    @staticmethod
    def _batch(
        client: FlaskClient,
        auth_headers: dict[str, str],
        conv_id: str,
        body: dict[str, Any],
        result_messages: list[Any] | None = None,
    ) -> MagicMock:
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()
            mock_agent.chat_batch.return_value = ("Noted.", [], {}, result_messages or [])
            mock_agent_class.return_value = mock_agent
            response = client.post(
                f"/api/conversations/{conv_id}/chat/batch", headers=auth_headers, json=body
            )
        assert response.status_code == 200
        return mock_agent

    @pytest.fixture(autouse=True)
    def _enabled(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(Config, "CONVERSATION_FACTS_ENABLED", True)

    def test_batch_reply_records_and_the_next_turn_gets_it(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        self._batch(
            client,
            auth_headers,
            test_conversation.id,
            {"message": "Zdi jsou beton"},
            self._record("walls", "All walls are concrete"),
        )
        facts = test_database.get_conversation_facts(test_conversation.id)
        reply = test_database.get_messages(test_conversation.id)[-1]
        assert [(f.key, f.text, f.message_id) for f in facts] == [
            ("walls", "All walls are concrete", reply.id)
        ]

        agent = self._batch(client, auth_headers, test_conversation.id, {"message": "Další?"})
        sent = agent.chat_batch.call_args.kwargs["conversation_facts"]
        assert [f.key for f in sent] == ["walls"]

    def test_stream_reply_records(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        result = self._record("walls", "All walls are concrete")
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def stream(*args: Any, **kwargs: Any) -> Any:
                yield {"type": "token", "text": "Noted."}
                yield {
                    "type": "final",
                    "content": "Noted.",
                    "tool_results": [],
                    "usage_info": {},
                    "result_messages": result,
                }

            mock_agent.stream_chat_events = stream
            mock_agent_class.return_value = mock_agent
            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Zdi jsou beton"},
            )
            response.data.decode()

        assert [f.key for f in test_database.get_conversation_facts(test_conversation.id)] == [
            "walls"
        ]

    def test_regenerate_drops_the_deleted_replys_facts(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        self._batch(
            client,
            auth_headers,
            test_conversation.id,
            {"message": "Zdi jsou beton"},
            self._record("walls", "All walls are concrete"),
        )
        reply = test_database.get_messages(test_conversation.id)[-1]
        test_database.delete_message(reply.id, test_conversation.user_id)

        agent = self._batch(
            client, auth_headers, test_conversation.id, {"rerun_mode": "regenerate"}
        )

        assert agent.chat_batch.call_args.kwargs["conversation_facts"] == []

    def test_disabled_records_nothing_and_sends_nothing(
        self, client, auth_headers, test_conversation, test_database, monkeypatch
    ) -> None:
        monkeypatch.setattr(Config, "CONVERSATION_FACTS_ENABLED", False)
        agent = self._batch(
            client,
            auth_headers,
            test_conversation.id,
            {"message": "Zdi jsou beton"},
            self._record("walls", "All walls are concrete"),
        )
        assert test_database.get_conversation_facts(test_conversation.id) == []
        assert agent.chat_batch.call_args.kwargs["conversation_facts"] is None

    def test_anonymous_conversations_get_no_facts(
        self, client, auth_headers, test_conversation, test_database
    ) -> None:
        agent = self._batch(
            client,
            auth_headers,
            test_conversation.id,
            {"message": "Zdi jsou beton", "anonymous_mode": True},
            self._record("walls", "All walls are concrete"),
        )
        assert test_database.get_conversation_facts(test_conversation.id) == []
        assert agent.chat_batch.call_args.kwargs["conversation_facts"] is None


class TestStreamModelErrorLeavesNoPlaceholder:
    """A model error before any text: the route deleted the empty reply
    placeholder only if the producer thread had already exited - it is still
    running its cleanup right after reporting the error, so the placeholder
    stayed. The chat then ended on an empty assistant row: Regenerate (which
    needs a user message last) was refused with a 400."""

    def test_the_empty_reply_is_removed(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        import src.api.helpers.stream_producer as producer

        real_clear = producer.clear_finish_request

        def slow_clear(*args: Any, **kwargs: Any) -> None:
            time.sleep(0.3)  # the producer's cleanup still running
            real_clear(*args, **kwargs)

        with (
            patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class,
            patch.object(producer, "clear_finish_request", slow_clear),
        ):
            mock_agent = MagicMock()

            def failing_stream(*args: Any, **kwargs: Any) -> Any:
                raise RuntimeError("model down")
                yield  # pragma: no cover - makes this a generator

            mock_agent.stream_chat_events = failing_stream
            mock_agent_class.return_value = mock_agent
            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Hello"},
            )
            body = response.data.decode()

        assert '"type": "error"' in body
        messages = test_database.get_messages(test_conversation.id)
        assert [m.role for m in messages] == ["user"]


class TestLostTurnCost:
    """Nov 27 2026: a turn ran 13 tools, then its last model call failed with
    a 504 - the completed calls were billed but no cost was recorded, since
    only the final event carries a turn's usage."""

    @staticmethod
    def _billed_call() -> None:
        from langchain_core.messages import AIMessage

        from src.agent.turn_usage import record_model_usage

        record_model_usage(
            AIMessage(
                content="",
                usage_metadata={"input_tokens": 1000, "output_tokens": 50, "total_tokens": 1050},
            )
        )

    @staticmethod
    def _lost_rows(database: Database) -> list[dict[str, Any]]:
        with database._pool.get_connection() as conn:
            return [
                dict(r)
                for r in conn.execute(
                    "SELECT feature, model, input_tokens, output_tokens, cost_usd FROM side_costs"
                ).fetchall()
            ]

    def test_a_crashed_stream_records_its_completed_calls(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def failing_stream(*args: Any, **kwargs: Any) -> Any:
                self._billed_call()
                yield {"type": "thinking", "text": "hmm"}
                raise RuntimeError("504 DEADLINE_EXCEEDED")

            mock_agent.stream_chat_events = failing_stream
            mock_agent_class.return_value = mock_agent
            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/stream",
                headers=auth_headers,
                json={"message": "Hello"},
            )
            body = response.data.decode()

        assert '"type": "error"' in body
        [row] = self._lost_rows(test_database)
        assert (row["feature"], row["model"], row["input_tokens"], row["output_tokens"]) == (
            "lost_turn",
            test_conversation.model,
            1000,
            50,
        )
        assert row["cost_usd"] > 0

    def test_a_lost_turn_prices_each_model_it_used(self, test_database: Database) -> None:
        from langchain_core.messages import AIMessage

        from src.agent.turn_usage import record_model_usage
        from src.api.helpers.chat_turn import recording_lost_usage
        from src.db.models import use_database
        from src.services.costs import calculate_token_cost

        usage = {"input_tokens": 1000, "output_tokens": 50, "total_tokens": 1050}
        with (
            use_database(test_database),
            pytest.raises(RuntimeError),
            recording_lost_usage("gemini-4-helium", "u", delivered=lambda: False),
        ):
            record_model_usage(AIMessage(content="", usage_metadata=usage), "gemini-4-helium")
            record_model_usage(AIMessage(content="", usage_metadata=usage), "gemini-4-carbon")
            raise RuntimeError("504")

        rows = {r["model"]: r["cost_usd"] for r in self._lost_rows(test_database)}
        assert rows == {
            model: pytest.approx(calculate_token_cost(model, 1000, 50))
            for model in ("gemini-4-helium", "gemini-4-carbon")
        }

    def test_a_crashed_batch_turn_records_its_completed_calls(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def failing_batch(*args: Any, **kwargs: Any) -> Any:
                self._billed_call()
                raise RuntimeError("504 DEADLINE_EXCEEDED")

            mock_agent.chat_batch.side_effect = failing_batch
            mock_agent_class.return_value = mock_agent
            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Hello"},
            )

        assert response.status_code >= 500
        [row] = self._lost_rows(test_database)
        assert (row["feature"], row["input_tokens"], row["output_tokens"]) == (
            "lost_turn",
            1000,
            50,
        )

    def test_a_finished_turn_records_nothing_extra(
        self,
        client: FlaskClient,
        auth_headers: dict[str, str],
        test_conversation: Conversation,
        test_database: Database,
    ) -> None:
        with patch("src.api.helpers.chat_turn.ChatAgent") as mock_agent_class:
            mock_agent = MagicMock()

            def finished_batch(*args: Any, **kwargs: Any) -> Any:
                self._billed_call()
                return ("Done", [], {"input_tokens": 1000, "output_tokens": 50}, [])

            mock_agent.chat_batch.side_effect = finished_batch
            mock_agent_class.return_value = mock_agent
            response = client.post(
                f"/api/conversations/{test_conversation.id}/chat/batch",
                headers=auth_headers,
                json={"message": "Hello"},
            )

        assert response.status_code == 200
        assert self._lost_rows(test_database) == []
