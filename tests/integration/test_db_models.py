"""Integration tests for src/db/models.py Database class."""

import sqlite3
from datetime import datetime
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from src.db.models import Conversation, Database, User


class TestUserOperations:
    """Tests for User CRUD operations."""

    def test_create_user(self, test_database: Database) -> None:
        """Should create a new user with all fields."""
        user = test_database.get_or_create_user(
            email="new@example.com",
            name="New User",
            picture="https://example.com/pic.jpg",
        )

        assert user.id is not None
        assert len(user.id) == 36  # UUID format
        assert user.email == "new@example.com"
        assert user.name == "New User"
        assert user.picture == "https://example.com/pic.jpg"
        assert isinstance(user.created_at, datetime)

    def test_get_existing_user(self, test_database: Database) -> None:
        """Should return existing user without creating duplicate."""
        user1 = test_database.get_or_create_user(
            email="existing@example.com",
            name="First Name",
        )

        # Get same user again with different name
        user2 = test_database.get_or_create_user(
            email="existing@example.com",
            name="Different Name",  # Should be ignored
        )

        assert user1.id == user2.id
        assert user2.name == "First Name"  # Original name preserved

    def test_refresh_google_profile_updates_changed_fields(self, test_database: Database) -> None:
        user = test_database.get_or_create_user("a@example.com", "Old", "https://x/old.jpg")

        refreshed = test_database.refresh_google_profile(user, "New", "https://x/new.jpg")

        assert (refreshed.name, refreshed.picture) == ("New", "https://x/new.jpg")
        stored = test_database.get_user_by_id(user.id)
        assert stored is not None
        assert (stored.name, stored.picture) == ("New", "https://x/new.jpg")

    def test_refresh_google_profile_keeps_values_google_did_not_send(
        self, test_database: Database
    ) -> None:
        """No picture in the token, or the email standing in for a missing
        name, must not wipe what is stored."""
        user = test_database.get_or_create_user("a@example.com", "Real Name", "https://x/p.jpg")

        refreshed = test_database.refresh_google_profile(user, "a@example.com", None)

        assert (refreshed.name, refreshed.picture) == ("Real Name", "https://x/p.jpg")

    def test_get_user_by_id(self, test_database: Database, test_user: User) -> None:
        """Should find user by ID."""
        found_user = test_database.get_user_by_id(test_user.id)

        assert found_user is not None
        assert found_user.id == test_user.id
        assert found_user.email == test_user.email

    def test_get_nonexistent_user_returns_none(self, test_database: Database) -> None:
        """Should return None for non-existent user ID."""
        user = test_database.get_user_by_id("nonexistent-user-id")
        assert user is None

    def test_user_without_picture(self, test_database: Database) -> None:
        """Should create user without picture."""
        user = test_database.get_or_create_user(
            email="nopic@example.com",
            name="No Picture",
        )

        assert user.picture is None

    def test_user_custom_instructions_default_none(self, test_database: Database) -> None:
        """New user should have custom_instructions as None."""
        user = test_database.get_or_create_user(
            email="new_instructions@example.com",
            name="New User",
        )

        assert user.custom_instructions is None

    def test_update_user_custom_instructions(
        self, test_database: Database, test_user: User
    ) -> None:
        """Should update custom instructions."""
        success = test_database.update_user_custom_instructions(test_user.id, "Be concise.")

        assert success is True

        # Verify the update
        updated_user = test_database.get_user_by_id(test_user.id)
        assert updated_user is not None
        assert updated_user.custom_instructions == "Be concise."

    def test_update_user_custom_instructions_clear(
        self, test_database: Database, test_user: User
    ) -> None:
        """Should clear custom instructions with None."""
        # First set some instructions
        test_database.update_user_custom_instructions(test_user.id, "Be concise.")

        # Then clear them
        success = test_database.update_user_custom_instructions(test_user.id, None)

        assert success is True

        # Verify they were cleared
        updated_user = test_database.get_user_by_id(test_user.id)
        assert updated_user is not None
        assert updated_user.custom_instructions is None

    def test_update_user_custom_instructions_nonexistent_user(
        self, test_database: Database
    ) -> None:
        """Should return False for non-existent user."""
        success = test_database.update_user_custom_instructions(
            "nonexistent-user-id", "Be concise."
        )

        assert success is False


class TestConversationOperations:
    """Tests for Conversation CRUD operations."""

    def test_create_conversation(self, test_database: Database, test_user: User) -> None:
        """Should create conversation with all fields."""
        conv = test_database.create_conversation(
            user_id=test_user.id,
            title="Test Chat",
            model="gemini-3-flash-preview",
        )

        assert conv.id is not None
        assert len(conv.id) == 36  # UUID format
        assert conv.title == "Test Chat"
        assert conv.model == "gemini-3-flash-preview"
        assert conv.user_id == test_user.id
        assert isinstance(conv.created_at, datetime)
        assert isinstance(conv.updated_at, datetime)

    def test_create_conversation_default_model(
        self, test_database: Database, test_user: User
    ) -> None:
        """Should use default model when not specified."""
        from src.config import Config

        conv = test_database.create_conversation(user_id=test_user.id)

        assert conv.model == Config.DEFAULT_SLOT

    def test_get_conversation(self, test_database: Database, test_user: User) -> None:
        """Should get conversation by ID and user."""
        conv = test_database.create_conversation(test_user.id, "Test")

        found = test_database.get_conversation(conv.id, test_user.id)

        assert found is not None
        assert found.id == conv.id
        assert found.title == "Test"

    def test_get_conversation_wrong_user(self, test_database: Database, test_user: User) -> None:
        """Should not return conversation for wrong user."""
        conv = test_database.create_conversation(test_user.id)

        found = test_database.get_conversation(conv.id, "different-user-id")

        assert found is None

    def test_list_conversations_ordered_by_updated(
        self, test_database: Database, test_user: User
    ) -> None:
        """Should list conversations ordered by updated_at DESC."""
        conv1 = test_database.create_conversation(test_user.id, "Conv 1")
        _conv2 = test_database.create_conversation(test_user.id, "Conv 2")

        # Update conv1 to make it more recent
        test_database.update_conversation(conv1.id, test_user.id, title="Conv 1 Updated")

        conversations = [
            c for c, _, _ in test_database.list_conversations_with_message_count(test_user.id)
        ]

        assert len(conversations) == 2
        assert conversations[0].id == conv1.id  # Most recently updated first

    def test_list_conversations_empty(self, test_database: Database, test_user: User) -> None:
        """Should return empty list when user has no conversations."""
        conversations = [
            c for c, _, _ in test_database.list_conversations_with_message_count(test_user.id)
        ]
        assert conversations == []

    def test_update_conversation_title(self, test_database: Database, test_user: User) -> None:
        """Should update conversation title."""
        conv = test_database.create_conversation(test_user.id, "Original")

        result = test_database.update_conversation(conv.id, test_user.id, title="New Title")

        assert result is True
        updated = test_database.get_conversation(conv.id, test_user.id)
        assert updated is not None
        assert updated.title == "New Title"

    def test_update_conversation_model(self, test_database: Database, test_user: User) -> None:
        """Should update conversation model."""
        conv = test_database.create_conversation(test_user.id, model="gemini-3-flash-preview")

        result = test_database.update_conversation(conv.id, test_user.id, model="gemini-4-carbon")

        assert result is True
        updated = test_database.get_conversation(conv.id, test_user.id)
        assert updated is not None
        assert updated.model == "gemini-4-carbon"

    def test_update_nonexistent_conversation(
        self, test_database: Database, test_user: User
    ) -> None:
        """Should return False for non-existent conversation."""
        result = test_database.update_conversation("nonexistent-id", test_user.id, title="Test")
        assert result is False

    def test_delete_conversation(self, test_database: Database, test_user: User) -> None:
        """Should delete conversation."""
        conv = test_database.create_conversation(test_user.id)

        result = test_database.delete_conversation(conv.id, test_user.id)

        assert result is True
        assert test_database.get_conversation(conv.id, test_user.id) is None

    def test_delete_conversation_cascades_messages(
        self, test_database: Database, test_user: User
    ) -> None:
        """Should delete related messages when conversation is deleted."""
        conv = test_database.create_conversation(test_user.id)
        test_database.add_message(conv.id, "user", "Hello")
        test_database.add_message(conv.id, "assistant", "Hi there")

        result = test_database.delete_conversation(conv.id, test_user.id)

        assert result is True
        assert test_database.get_messages(conv.id) == []

    def test_delete_nonexistent_conversation(
        self, test_database: Database, test_user: User
    ) -> None:
        """Should return False for non-existent conversation."""
        result = test_database.delete_conversation("nonexistent-id", test_user.id)
        assert result is False


class TestMessageOperations:
    """Tests for Message CRUD operations."""

    def test_add_message(self, test_database: Database, test_conversation: Conversation) -> None:
        """Should add message to conversation."""
        msg = test_database.add_message(
            conversation_id=test_conversation.id,
            role="user",
            content="Hello!",
        )

        assert msg.id is not None
        assert msg.role == "user"
        assert msg.content == "Hello!"
        assert msg.conversation_id == test_conversation.id
        assert isinstance(msg.created_at, datetime)

    def test_add_message_with_files(
        self, test_database: Database, test_conversation: Conversation, test_blob_store
    ) -> None:
        """Should store file attachments with data in blob store and metadata in message."""
        import base64

        from src.db.models import make_blob_key

        # Create valid base64 data
        test_data = b"test file content"
        base64_data = base64.b64encode(test_data).decode()
        files = [{"name": "test.png", "type": "image/png", "data": base64_data}]

        msg = test_database.add_message(
            conversation_id=test_conversation.id,
            role="user",
            content="See attachment",
            files=files,
        )

        # Verify metadata is stored in message (not the raw data)
        assert len(msg.files) == 1
        assert msg.files[0]["name"] == "test.png"
        assert msg.files[0]["type"] == "image/png"
        assert msg.files[0]["size"] == len(test_data)
        assert msg.files[0]["has_thumbnail"] is False
        assert "data" not in msg.files[0]  # Data should be in blob store, not message

        # Verify data is in blob store
        blob_key = make_blob_key(msg.id, 0)
        result = test_blob_store.get(blob_key)
        assert result is not None
        data, mime_type = result
        assert data == test_data
        assert mime_type == "image/png"

    def test_add_message_with_sources(
        self, test_database: Database, test_conversation: Conversation
    ) -> None:
        """Should store web sources for assistant messages."""
        sources = [{"title": "Wikipedia", "url": "https://wikipedia.org"}]

        msg = test_database.add_message(
            conversation_id=test_conversation.id,
            role="assistant",
            content="Based on sources...",
            sources=sources,
        )

        assert msg.sources == sources

    def test_add_message_with_generated_images(
        self, test_database: Database, test_conversation: Conversation
    ) -> None:
        """Should store generated image metadata."""
        generated_images = [{"prompt": "A sunset over mountains"}]

        msg = test_database.add_message(
            conversation_id=test_conversation.id,
            role="assistant",
            content="Here's your image",
            generated_images=generated_images,
        )

        assert msg.generated_images == generated_images

    def test_add_message_updates_conversation(
        self, test_database: Database, test_conversation: Conversation, test_user: User
    ) -> None:
        """Adding message should update conversation's updated_at."""
        original_updated = test_conversation.updated_at

        test_database.add_message(test_conversation.id, "user", "New message")

        updated_conv = test_database.get_conversation(test_conversation.id, test_user.id)
        assert updated_conv is not None
        assert updated_conv.updated_at >= original_updated

    def test_get_messages_ordered_by_time(
        self, test_database: Database, test_conversation: Conversation
    ) -> None:
        """Should return messages ordered by creation time."""
        test_database.add_message(test_conversation.id, "user", "First")
        test_database.add_message(test_conversation.id, "assistant", "Second")
        test_database.add_message(test_conversation.id, "user", "Third")

        messages = test_database.get_messages(test_conversation.id)

        assert len(messages) == 3
        assert messages[0].content == "First"
        assert messages[1].content == "Second"
        assert messages[2].content == "Third"

    def test_get_messages_empty(
        self, test_database: Database, test_conversation: Conversation
    ) -> None:
        """Should return empty list for conversation with no messages."""
        messages = test_database.get_messages(test_conversation.id)
        assert messages == []

    def test_get_message_by_id(
        self, test_database: Database, test_conversation: Conversation
    ) -> None:
        """Should find message by ID."""
        msg = test_database.add_message(test_conversation.id, "user", "Test")

        found = test_database.get_message_by_id(msg.id)

        assert found is not None
        assert found.id == msg.id
        assert found.content == "Test"

    def test_get_nonexistent_message(self, test_database: Database) -> None:
        """Should return None for non-existent message."""
        msg = test_database.get_message_by_id("nonexistent-id")
        assert msg is None


class TestCostOperations:
    """Tests for cost tracking operations."""

    def test_save_message_cost(
        self,
        test_database: Database,
        test_user: User,
        test_conversation: Conversation,
    ) -> None:
        """Should save message cost data."""
        msg = test_database.add_message(test_conversation.id, "assistant", "Response")

        test_database.save_message_cost(
            message_id=msg.id,
            conversation_id=test_conversation.id,
            user_id=test_user.id,
            model="gemini-3-flash-preview",
            input_tokens=1000,
            output_tokens=500,
            cost_usd=0.05,
        )

        cost = test_database.get_message_cost(msg.id)

        assert cost is not None
        assert cost["cost_usd"] == pytest.approx(0.05)
        assert cost["input_tokens"] == 1000
        assert cost["output_tokens"] == 500
        assert cost["model"] == "gemini-3-flash-preview"

    def test_save_message_cost_with_image_generation(
        self,
        test_database: Database,
        test_user: User,
        test_conversation: Conversation,
    ) -> None:
        """Should save cost including image generation cost."""
        msg = test_database.add_message(test_conversation.id, "assistant", "Image")

        test_database.save_message_cost(
            message_id=msg.id,
            conversation_id=test_conversation.id,
            user_id=test_user.id,
            model="gemini-3-flash-preview",
            input_tokens=100,
            output_tokens=50,
            cost_usd=0.10,
            image_generation_cost_usd=0.08,
        )

        cost = test_database.get_message_cost(msg.id)

        assert cost is not None
        assert cost["image_generation_cost_usd"] == pytest.approx(0.08)

    def test_save_message_cost_with_cached_tokens(
        self,
        test_database: Database,
        test_user: User,
        test_conversation: Conversation,
    ) -> None:
        """Should persist and return cached_input_tokens; default is 0."""
        msg = test_database.add_message(test_conversation.id, "assistant", "Cached")

        test_database.save_message_cost(
            message_id=msg.id,
            conversation_id=test_conversation.id,
            user_id=test_user.id,
            model="gemini-4-hydrogen",
            input_tokens=100_000,
            output_tokens=2_000,
            cost_usd=0.06,
            cached_input_tokens=80_000,
        )

        cost = test_database.get_message_cost(msg.id)
        assert cost is not None
        assert cost["cached_input_tokens"] == 80_000

        # Default path (callers that don't pass the kwarg) records 0
        msg2 = test_database.add_message(test_conversation.id, "assistant", "Uncached")
        test_database.save_message_cost(
            message_id=msg2.id,
            conversation_id=test_conversation.id,
            user_id=test_user.id,
            model="gemini-4-hydrogen",
            input_tokens=100,
            output_tokens=50,
            cost_usd=0.001,
        )
        cost2 = test_database.get_message_cost(msg2.id)
        assert cost2 is not None
        assert cost2["cached_input_tokens"] == 0

    def test_save_message_cost_with_tool_telemetry(
        self,
        test_database: Database,
        test_user: User,
        test_conversation: Conversation,
    ) -> None:
        """Should persist and return tool_rounds / tool_call_count; default 0."""
        msg = test_database.add_message(test_conversation.id, "assistant", "Searched")

        test_database.save_message_cost(
            message_id=msg.id,
            conversation_id=test_conversation.id,
            user_id=test_user.id,
            model="gemini-4-hydrogen",
            input_tokens=300_000,
            output_tokens=4_000,
            cost_usd=0.45,
            tool_rounds=13,
            tool_call_count=13,
        )

        cost = test_database.get_message_cost(msg.id)
        assert cost is not None
        assert cost["tool_rounds"] == 13
        assert cost["tool_call_count"] == 13

        # Default path records 0 for non-tool turns
        msg2 = test_database.add_message(test_conversation.id, "assistant", "Plain")
        test_database.save_message_cost(
            message_id=msg2.id,
            conversation_id=test_conversation.id,
            user_id=test_user.id,
            model="gemini-4-hydrogen",
            input_tokens=100,
            output_tokens=50,
            cost_usd=0.001,
        )
        cost2 = test_database.get_message_cost(msg2.id)
        assert cost2 is not None
        assert cost2["tool_rounds"] == 0
        assert cost2["tool_call_count"] == 0

    def test_get_conversation_cost(
        self,
        test_database: Database,
        test_user: User,
        test_conversation: Conversation,
    ) -> None:
        """Should sum all message costs in conversation."""
        msg1 = test_database.add_message(test_conversation.id, "assistant", "R1")
        msg2 = test_database.add_message(test_conversation.id, "assistant", "R2")

        test_database.save_message_cost(
            msg1.id, test_conversation.id, test_user.id, "gemini-3-flash-preview", 100, 50, 0.01
        )
        test_database.save_message_cost(
            msg2.id, test_conversation.id, test_user.id, "gemini-3-flash-preview", 200, 100, 0.02
        )

        total = test_database.get_conversation_cost(test_conversation.id)

        assert total == pytest.approx(0.03)

    def test_get_conversation_cost_empty(
        self, test_database: Database, test_conversation: Conversation
    ) -> None:
        """Should return 0 for conversation with no cost data."""
        total = test_database.get_conversation_cost(test_conversation.id)
        assert total == 0.0

    def test_get_user_cost_history(
        self,
        test_database: Database,
        test_user: User,
        test_conversation: Conversation,
    ) -> None:
        """Should return monthly cost history."""
        msg = test_database.add_message(test_conversation.id, "assistant", "R1")
        test_database.save_message_cost(
            msg.id, test_conversation.id, test_user.id, "gemini-3-flash-preview", 100, 50, 0.05
        )

        history = test_database.get_user_cost_history(test_user.id)

        assert len(history) >= 1
        now = datetime.now()
        assert any(h["year"] == now.year and h["month"] == now.month for h in history)

    def test_get_user_daily_costs(
        self,
        test_database: Database,
        test_user: User,
        test_conversation: Conversation,
    ) -> None:
        """A month's days, newest first, each in local time; other months stay out."""
        for at, cost in (
            ("2026-06-30T12:00:00.000000+00:00", 1.0),  # the month before
            ("2026-06-30T22:30:00.000000+00:00", 0.1),  # already 1 July in APP_TIMEZONE
            ("2026-07-01T10:00:00.000000+00:00", 0.2),
            ("2026-07-15T10:00:00.000000+00:00", 0.4),
        ):
            msg = test_database.add_message(test_conversation.id, "assistant", "R")
            test_database.save_message_cost(
                msg.id, test_conversation.id, test_user.id, "gemini-3-flash-preview", 1, 1, cost
            )
            with test_database._pool.get_connection() as conn:
                conn.execute(
                    "UPDATE message_costs SET created_at = ? WHERE message_id = ?", (at, msg.id)
                )
                conn.commit()

        days = test_database.get_user_daily_costs(test_user.id, 2026, 7)

        assert [day for day, _ in days] == ["2026-07-15", "2026-07-01"]
        assert [usd for _, usd in days] == [pytest.approx(0.4), pytest.approx(0.3)]

    def test_delete_conversation_preserves_costs(
        self,
        test_database: Database,
        test_user: User,
        test_conversation: Conversation,
    ) -> None:
        """Deleting conversation should preserve cost data for accurate reporting."""
        msg = test_database.add_message(test_conversation.id, "assistant", "R1")
        test_database.save_message_cost(
            msg.id, test_conversation.id, test_user.id, "gemini-3-flash-preview", 100, 50, 0.05
        )

        test_database.delete_conversation(test_conversation.id, test_user.id)

        # Cost should still exist (money was already spent)
        cost = test_database.get_message_cost(msg.id)
        assert cost is not None
        assert cost["cost_usd"] == 0.05
        assert cost["input_tokens"] == 100
        assert cost["output_tokens"] == 50


class TestSyncOperations:
    """Tests for sync-related operations (list with message count, updated_since)."""

    def test_list_conversations_with_message_count_empty(
        self, test_database: Database, test_user: User
    ) -> None:
        """Should return empty list when user has no conversations."""
        result = test_database.list_conversations_with_message_count(test_user.id)
        assert result == []

    def test_list_conversations_with_message_count_no_messages(
        self, test_database: Database, test_user: User
    ) -> None:
        """Should return conversations with zero message count."""
        conv = test_database.create_conversation(test_user.id, "Empty Chat")

        result = test_database.list_conversations_with_message_count(test_user.id)

        assert len(result) == 1
        conversation, message_count, _preview = result[0]
        assert conversation.id == conv.id
        assert conversation.title == "Empty Chat"
        assert message_count == 0

    def test_list_conversations_with_message_count_with_messages(
        self, test_database: Database, test_user: User
    ) -> None:
        """Should return correct message counts."""
        conv1 = test_database.create_conversation(test_user.id, "Chat 1")
        conv2 = test_database.create_conversation(test_user.id, "Chat 2")

        # Add messages to conv1
        test_database.add_message(conv1.id, "user", "Hello")
        test_database.add_message(conv1.id, "assistant", "Hi there")
        test_database.add_message(conv1.id, "user", "How are you?")

        # Add messages to conv2
        test_database.add_message(conv2.id, "user", "One message")

        result = test_database.list_conversations_with_message_count(test_user.id)

        assert len(result) == 2
        # Results should be ordered by updated_at DESC (conv2 is most recent since we added message last)
        conv2_result = next((r for r in result if r[0].id == conv2.id), None)
        conv1_result = next((r for r in result if r[0].id == conv1.id), None)

        assert conv1_result is not None
        assert conv2_result is not None
        assert conv1_result[1] == 3  # 3 messages in conv1
        assert conv2_result[1] == 1  # 1 message in conv2

    def test_list_conversations_with_message_count_ordered_by_updated(
        self, test_database: Database, test_user: User
    ) -> None:
        """Should return conversations ordered by updated_at DESC."""
        conv1 = test_database.create_conversation(test_user.id, "First")
        conv2 = test_database.create_conversation(test_user.id, "Second")

        # Update conv1 to make it most recent
        test_database.add_message(conv1.id, "user", "Update")

        result = test_database.list_conversations_with_message_count(test_user.id)

        assert len(result) == 2
        assert result[0][0].id == conv1.id  # Most recently updated first
        assert result[1][0].id == conv2.id

    def test_list_conversations_with_message_count_different_user(
        self, test_database: Database, test_user: User
    ) -> None:
        """Should not return conversations from other users."""
        # Create conversation for test user
        test_database.create_conversation(test_user.id, "Test User Conv")

        # Create conversation for different user
        other_user = test_database.get_or_create_user("other@example.com", "Other")
        test_database.create_conversation(other_user.id, "Other User Conv")

        result = test_database.list_conversations_with_message_count(test_user.id)

        assert len(result) == 1
        assert result[0][0].title == "Test User Conv"


class TestArchiveOperations:
    """Tests for conversation archive/unarchive operations."""

    def test_archive_conversation(self, test_database: Database, test_user: User) -> None:
        """Should archive a conversation and exclude it from list_conversations."""
        conv = test_database.create_conversation(test_user.id, "Active Conv")

        result = test_database.archive_conversation(conv.id, test_user.id)

        assert result is True
        # Archived conversation should not appear in regular listing
        active_conversations = [
            c for c, _, _ in test_database.list_conversations_with_message_count(test_user.id)
        ]
        assert not any(c.id == conv.id for c in active_conversations)

    def test_unarchive_conversation(self, test_database: Database, test_user: User) -> None:
        """Should unarchive a conversation and restore it to list_conversations."""
        conv = test_database.create_conversation(test_user.id, "To Restore")

        test_database.archive_conversation(conv.id, test_user.id)
        result = test_database.unarchive_conversation(conv.id, test_user.id)

        assert result is True
        # Unarchived conversation should appear in regular listing again
        active_conversations = [
            c for c, _, _ in test_database.list_conversations_with_message_count(test_user.id)
        ]
        assert any(c.id == conv.id for c in active_conversations)

    def test_archive_excluded_from_paginated_list(
        self, test_database: Database, test_user: User
    ) -> None:
        """Should exclude archived conversations from list_conversations_paginated_with_counts."""
        active_conv = test_database.create_conversation(test_user.id, "Active")
        archived_conv = test_database.create_conversation(test_user.id, "Archived")

        test_database.archive_conversation(archived_conv.id, test_user.id)

        conv_with_counts, _next_cursor, _has_more, total_count = (
            test_database.list_conversations_paginated_with_counts(test_user.id)
        )
        returned_ids = [c.id for c, _count, _preview in conv_with_counts]

        assert active_conv.id in returned_ids
        assert archived_conv.id not in returned_ids
        assert total_count == 1

    def test_list_archived_conversations(self, test_database: Database, test_user: User) -> None:
        """Should return only archived conversations from list_archived_conversations_paginated."""
        active_conv = test_database.create_conversation(test_user.id, "Active Chat")
        archived_conv1 = test_database.create_conversation(test_user.id, "Archived 1")
        archived_conv2 = test_database.create_conversation(test_user.id, "Archived 2")

        test_database.archive_conversation(archived_conv1.id, test_user.id)
        test_database.archive_conversation(archived_conv2.id, test_user.id)

        archived_with_counts, _next_cursor, _has_more, total_count = (
            test_database.list_archived_conversations_paginated(test_user.id)
        )
        returned_ids = [c.id for c, _count, _preview in archived_with_counts]

        assert archived_conv1.id in returned_ids
        assert archived_conv2.id in returned_ids
        assert active_conv.id not in returned_ids
        assert total_count == 2

    def test_archive_nonexistent_conversation(
        self, test_database: Database, test_user: User
    ) -> None:
        """Should return False when archiving a nonexistent conversation."""
        result = test_database.archive_conversation("nonexistent-conv-id", test_user.id)
        assert result is False


class TestTurnMetricsColumns:
    """Per-turn observability columns on message_costs (migration 0050)."""

    def test_save_and_read_turn_metrics(self, test_database, test_user) -> None:
        conv = test_database.create_conversation(test_user.id, "t", model="gemini-4-hydrogen")
        msg = test_database.add_message(conv.id, "assistant", "hello")

        test_database.save_message_cost(
            msg.id,
            conv.id,
            test_user.id,
            "gemini-4-hydrogen",
            100,
            50,
            0.001,
            duration_ms=12345,
            tool_errors=2,
            tools_used=["fetch_url", "web_search"],
        )

        with test_database._pool.get_connection() as conn:
            row = conn.execute(
                "SELECT duration_ms, tool_errors, tools_used FROM message_costs WHERE message_id = ?",
                (msg.id,),
            ).fetchone()
        assert row[0] == 12345
        assert row[1] == 2
        import json

        assert json.loads(row[2]) == ["fetch_url", "web_search"]

    def test_defaults_when_omitted(self, test_database, test_user) -> None:
        conv = test_database.create_conversation(test_user.id, "t2", model="gemini-4-hydrogen")
        msg = test_database.add_message(conv.id, "assistant", "hello")

        test_database.save_message_cost(
            msg.id, conv.id, test_user.id, "gemini-4-hydrogen", 100, 50, 0.001
        )

        with test_database._pool.get_connection() as conn:
            row = conn.execute(
                "SELECT duration_ms, tool_errors, tools_used FROM message_costs WHERE message_id = ?",
                (msg.id,),
            ).fetchone()
        assert (row[0], row[1], row[2]) == (None, 0, None)


class TestGetUserByEmail:
    def test_returns_existing_user(self, test_database, test_user) -> None:
        found = test_database.get_user_by_email(test_user.email)
        assert found is not None
        assert found.id == test_user.id

    def test_returns_none_for_unknown_email(self, test_database) -> None:
        assert test_database.get_user_by_email("nobody@example.com") is None


class TestEditUserMessage:
    """Editing a sent message deletes its replies and changes its text together:
    a failure between the two once left the replies gone and the old text
    (codebase review, Dec 18 2026)."""

    def _seed(self, test_database, test_conversation):
        return [
            test_database.add_message(test_conversation.id, role, text).id
            for role, text in [
                ("user", "q1"),
                ("assistant", "a1"),
                ("user", "q2"),
                ("assistant", "a2"),
            ]
        ]

    def test_edit_replaces_the_text_and_drops_the_tail(
        self, test_database, test_conversation, test_user
    ) -> None:
        ids = self._seed(test_database, test_conversation)

        deleted = test_database.edit_user_message(test_conversation.id, test_user.id, ids[2], "q2!")

        assert deleted == 1
        kept = test_database.get_messages(test_conversation.id)
        assert [m.id for m in kept] == ids[:3]
        assert kept[2].content == "q2!"

    def test_a_failed_text_update_keeps_the_replies(
        self, test_database, test_conversation, test_user, monkeypatch
    ) -> None:
        ids = self._seed(test_database, test_conversation)
        real = test_database._execute_with_timing

        def failing(conn, sql, *args, **kwargs):
            if sql.lstrip().startswith("UPDATE messages SET content"):
                raise sqlite3.OperationalError("disk I/O error")
            return real(conn, sql, *args, **kwargs)

        monkeypatch.setattr(test_database, "_execute_with_timing", failing)

        with pytest.raises(sqlite3.OperationalError):
            test_database.edit_user_message(test_conversation.id, test_user.id, ids[0], "q1!")

        kept = test_database.get_messages(test_conversation.id)
        assert [m.id for m in kept] == ids
        assert kept[0].content == "q1"


_FILES = [
    {"name": "a.png", "type": "image/png", "size": 5, "data": "aGVsbG8="},
    {
        "name": "b.png",
        "type": "image/png",
        "size": 5,
        "data": "aGVsbG8=",
        "thumbnail": "aGVsbG8=",
    },
]


class TestAttachmentWrites:
    """A message whose attachment could not be stored is not saved: it was,
    listing a file whose bytes were never written (codebase review, Dec 18 2026)."""

    def test_a_failed_file_write_fails_the_save(
        self, test_database, test_conversation, test_blob_store, monkeypatch
    ) -> None:
        from src.db.models.helpers import make_blob_key

        real_save = type(test_blob_store).save
        saved_keys: list[str] = []

        def failing_second(self, key: str, data: bytes, mime_type: str) -> None:
            if key.endswith("/1"):
                raise OSError("disk full")
            saved_keys.append(key)
            real_save(self, key, data, mime_type)

        monkeypatch.setattr(type(test_blob_store), "save", failing_second)

        with pytest.raises(OSError):
            test_database.add_message(test_conversation.id, "user", "two files", files=_FILES)

        assert test_database.get_messages(test_conversation.id) == []
        message_id = saved_keys[0].split("/")[0]
        assert test_blob_store.get(make_blob_key(message_id, 0)) is None

    def test_a_failed_thumbnail_still_saves(
        self, test_database, test_conversation, test_blob_store, monkeypatch
    ) -> None:
        real_save = type(test_blob_store).save

        def failing_thumb(self, key: str, data: bytes, mime_type: str) -> None:
            if key.endswith(".thumb"):
                raise OSError("disk full")
            real_save(self, key, data, mime_type)

        monkeypatch.setattr(type(test_blob_store), "save", failing_thumb)

        msg = test_database.add_message(test_conversation.id, "user", "two files", files=_FILES)

        assert [m.id for m in test_database.get_messages(test_conversation.id)] == [msg.id]


class TestDeleteMessagesAfter:
    def _seed(self, test_database, test_conversation):
        ids = []
        for role, text in [
            ("user", "q1"),
            ("assistant", "a1"),
            ("user", "q2"),
            ("assistant", "a2"),
        ]:
            msg = test_database.add_message(test_conversation.id, role, text)
            ids.append(msg.id)
        return ids

    def test_deletes_messages_after_exclusive(
        self, test_database, test_conversation, test_user
    ) -> None:
        ids = self._seed(test_database, test_conversation)
        deleted = test_database.delete_messages_after(
            test_conversation.id, test_user.id, ids[1], inclusive=False
        )
        assert deleted == 2
        remaining = [m.id for m in test_database.get_messages(test_conversation.id)]
        assert remaining == ids[:2]

    def test_deletes_messages_after_inclusive(
        self, test_database, test_conversation, test_user
    ) -> None:
        ids = self._seed(test_database, test_conversation)
        deleted = test_database.delete_messages_after(
            test_conversation.id, test_user.id, ids[2], inclusive=True
        )
        assert deleted == 2
        remaining = [m.id for m in test_database.get_messages(test_conversation.id)]
        assert remaining == ids[:2]

    def test_rejects_foreign_conversation(
        self, test_database, test_conversation, test_user
    ) -> None:
        ids = self._seed(test_database, test_conversation)
        other = test_database.get_or_create_user("other@example.com", "Other")
        deleted = test_database.delete_messages_after(
            test_conversation.id, other.id, ids[0], inclusive=True
        )
        assert deleted == 0
        assert len(test_database.get_messages(test_conversation.id)) == 4
