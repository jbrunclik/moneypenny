"""Image generation tool: Gemini or OpenAI, whichever provider is active\n(backends in image_backends.py)."""

import base64
import json

from langchain_core.tools import BaseTool, tool

from src.agent.tools.context import (
    get_conversation_context,
    get_current_message_files,
)
from src.agent.tools.errors import tool_error
from src.agent.tools.image_backends import (
    ImageResult,
    generate_with_gemini,
    generate_with_openai,
    openai_quality,
    openai_size,
)
from src.agent.tools.permission_check import check_autonomous_permission
from src.config import Config
from src.db.blob_store import get_blob_store
from src.db.models import db, make_blob_key
from src.services.model_provider import resolve
from src.utils.files import StoredFile
from src.utils.images import downscale_image_for_reference
from src.utils.logging import get_logger
from src.utils.model_roles import provider_of

logger = get_logger(__name__)

# Valid aspect ratios for image generation
VALID_ASPECT_RATIOS = {"1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "4:5", "5:4", "21:9"}

# Output resolutions; 1K and 2K cost the same, 4K costs ~1.8x
VALID_IMAGE_SIZES = {"1K", "2K", "4K"}


_DESCRIPTION = """Create or edit an image.

Use this tool when the user asks you to create, generate, draw, or make an image.
If the user uploaded an image and wants you to modify/edit it, use reference_images
to include the uploaded image(s) as reference for the generation.

To use an image from earlier in the conversation, use history_image_message_id and
history_image_file_index. The IDs can be found in the conversation history metadata
(each message with files - the user's uploads and your own replies' generated images
or code outputs - includes a "files" array with "id" in format "message_id:file_index").

Before the first generate_image call of a turn, call load_skill('image-generation'):
how to write the prompt, what the image model cannot do, and keeping a person's likeness.

Args:
    prompt: A detailed description of the image to generate or the edit to make.
            Be specific about style, colors, composition, lighting, and any text.
    aspect_ratio: The image aspect ratio. Options: 1:1 (square, default),
                 16:9 (landscape/widescreen), 9:16 (portrait/mobile),
                 4:3 (standard), 3:4 (portrait), 3:2, 2:3,
                 4:5 (social media portrait), 5:4, 21:9 (ultrawide banner)
    image_size: Output resolution: "1K" (default), "2K", or "4K". Use "2K" when the
               user needs a sharper or higher-resolution result (profile pictures,
               wallpapers, edits of high-resolution photos) - same price as 1K.
               Use "4K" only for print or when explicitly asked (~1.8x the cost).
{search}    reference_images: Which uploaded images FROM THE CURRENT MESSAGE to use as reference.
                     Options: "all" (use all uploaded images), "0" (first image),
                     "0,1" (first and second), etc. None means generate from scratch.
    history_image_message_id: Message ID of a previously uploaded image to use as reference.
                             Found in history metadata as "id" in format "message_id:file_index".
    history_image_file_index: File index within the message (default 0 for first file).

Returns:
    JSON with the prompt used and base64 image data, or an error message
"""

# Gemini's image model can ground itself in web search results; OpenAI's
# cannot (the agent researches first and puts what it found in the prompt)
_SEARCH_ARG = """    use_search: Ground the image in web search results. Use for images that depend
               on real-world or current facts (today's weather, recent events, real
               products, landmarks, people's public appearance, data infographics).
"""


@tool("generate_image", description=_DESCRIPTION.format(search=_SEARCH_ARG))
def generate_image(
    prompt: str,
    aspect_ratio: str = "1:1",
    image_size: str = "1K",
    use_search: bool = False,
    reference_images: str | None = None,
    history_image_message_id: str | None = None,
    history_image_file_index: int = 0,
) -> str:
    return _generate(
        prompt,
        aspect_ratio,
        image_size,
        use_search,
        reference_images,
        history_image_message_id,
        history_image_file_index,
    )


@tool("generate_image", description=_DESCRIPTION.format(search=""))
def _generate_image_without_search(
    prompt: str,
    aspect_ratio: str = "1:1",
    image_size: str = "1K",
    reference_images: str | None = None,
    history_image_message_id: str | None = None,
    history_image_file_index: int = 0,
) -> str:
    return _generate(
        prompt,
        aspect_ratio,
        image_size,
        False,
        reference_images,
        history_image_message_id,
        history_image_file_index,
    )


def image_tool() -> BaseTool:
    """The generate_image tool for the active provider: OpenAI's offers no
    search grounding. Both run on whichever provider is active at call time."""
    if provider_of(resolve("image")) == "openai":
        return _generate_image_without_search
    return generate_image


def _generate(
    prompt: str,
    aspect_ratio: str,
    image_size: str,
    use_search: bool,
    reference_images: str | None,
    history_image_message_id: str | None,
    history_image_file_index: int,
) -> str:
    # Unattended runs: blocked unless the job grants it
    check_autonomous_permission("generate_image", {"prompt": prompt})

    normalized = _normalized_request(prompt, aspect_ratio, image_size)
    if isinstance(normalized, str):
        return normalized
    prompt, image_size = normalized

    model = resolve("image")
    logger.debug(
        "Starting image generation",
        extra={
            "model": model,
            "aspect_ratio": aspect_ratio,
            "image_size": image_size,
            "use_search": use_search,
            "has_reference_images": reference_images is not None,
            "has_history_image": history_image_message_id is not None,
        },
    )
    references: list[dict[str, str]] = []
    if history_image_message_id:
        history_image = _history_image(history_image_message_id, history_image_file_index)
        if isinstance(history_image, str):
            return history_image
        references.append(history_image)
    if reference_images:
        references.extend(_reference_images(reference_images))

    if provider_of(model) == "openai":
        result = generate_with_openai(
            model,
            prompt,
            size=openai_size(aspect_ratio),
            quality=openai_quality(image_size),
            references=references,
        )
    else:
        result = generate_with_gemini(
            model,
            prompt,
            aspect_ratio=aspect_ratio,
            image_size=image_size,
            use_search=use_search,
            references=references,
        )
    if isinstance(result, str):
        return result
    return _image_result(result, prompt, aspect_ratio, image_size, reference_images)


def _normalized_request(prompt: str, aspect_ratio: str, image_size: str) -> tuple[str, str] | str:
    """The stripped prompt and upper-cased size, or a tool error for an invalid request."""
    # Validate prompt
    if not prompt or not prompt.strip():
        return tool_error("Prompt cannot be empty")

    prompt = prompt.strip()
    if len(prompt) > Config.MAX_IMAGE_PROMPT_LENGTH:
        return tool_error(
            f"Prompt is too long. Maximum length is {Config.MAX_IMAGE_PROMPT_LENGTH} characters, got {len(prompt)}"
        )

    # Validate image size (the API rejects a lowercase "k")
    image_size = image_size.strip().upper()
    if image_size not in VALID_IMAGE_SIZES:
        return tool_error(
            f"Invalid image size '{image_size}'. Valid options: {', '.join(sorted(VALID_IMAGE_SIZES))}"
        )

    # Validate aspect ratio
    if aspect_ratio not in VALID_ASPECT_RATIOS:
        return tool_error(
            f"Invalid aspect ratio '{aspect_ratio}'. Valid options: {', '.join(sorted(VALID_ASPECT_RATIOS))}"
        )
    return prompt, image_size


def _history_file(message_id: str, file_index: int) -> StoredFile | str:
    """The metadata of an image file in this conversation's history, or a tool error."""
    conv_id, user_id = get_conversation_context()

    if not conv_id or not user_id:
        return tool_error("Cannot access conversation history. No conversation context available.")

    # Get the message
    message = db.get_message_by_id(message_id)
    if not message:
        return tool_error(f"Message not found: {message_id}")

    # Verify message belongs to this conversation
    if message.conversation_id != conv_id:
        return tool_error("Message does not belong to this conversation.")

    # Check file exists and is an image
    if not message.files or file_index >= len(message.files):
        return tool_error(
            f"File index {file_index} not found in message. "
            f"Message has {len(message.files) if message.files else 0} file(s)."
        )

    file_meta = message.files[file_index]
    mime_type = file_meta.get("type", "")
    if not mime_type.startswith("image/"):
        return tool_error(
            f"File is not an image (type: {mime_type}). Only images can be used as references."
        )
    return file_meta


def _history_image(message_id: str, file_index: int) -> dict[str, str] | str:
    """An earlier message's image as inline data for the request, or a tool error."""
    file_meta = _history_file(message_id, file_index)
    if isinstance(file_meta, str):
        return file_meta
    mime_type = file_meta.get("type", "")

    # Get file data from blob store
    blob_store = get_blob_store()
    blob_key = make_blob_key(message_id, file_index)
    blob_result = blob_store.get(blob_key)

    if blob_result:
        binary_data, stored_mime_type = blob_result
        if stored_mime_type:
            mime_type = stored_mime_type
    elif "data" in file_meta:
        try:
            binary_data = base64.b64decode(file_meta["data"])
        except ValueError, TypeError:
            return tool_error("Failed to read image data from conversation history.")
    else:
        return tool_error("Image data not found in storage.")

    # Cap resolution so a 4K image can't exceed the inline request limit
    binary_data, mime_type = downscale_image_for_reference(binary_data, mime_type)

    logger.debug(
        "Retrieved history image for generation",
        extra={
            "message_id": message_id,
            "file_index": file_index,
            "mime_type": mime_type,
            "size": len(binary_data),
        },
    )
    return {
        "mime_type": mime_type,
        "data": base64.b64encode(binary_data).decode("utf-8"),
    }


def _reference_indices(reference_images: str, image_count: int) -> list[int]:
    """Which uploaded images to use: "all" or comma-separated indices."""
    if reference_images.lower() == "all":
        return list(range(image_count))
    # Parse comma-separated indices
    try:
        return [int(i.strip()) for i in reference_images.split(",") if i.strip().isdigit()]
    except ValueError:
        return []


def _reference_images(reference_images: str) -> list[dict[str, str]]:
    """The current message's images named by reference_images, base64."""
    files = get_current_message_files()
    if not files:
        logger.warning("reference_images specified but no files in current message")
        return []
    image_files = [f for f in files if f.get("type", "").startswith("image/")]
    if not image_files:
        logger.warning("reference_images specified but no image files found in uploads")
        return []

    indices = _reference_indices(reference_images, len(image_files))
    images = [
        {"mime_type": image_files[idx]["type"], "data": image_files[idx]["data"]}
        for idx in indices
        if 0 <= idx < len(image_files)
    ]
    if indices:
        logger.debug(
            "Added current message reference images to generation request",
            extra={
                "reference_image_count": len(images),
                "total_available_images": len(image_files),
            },
        )
    return images


def _image_result(
    image: ImageResult,
    prompt: str,
    aspect_ratio: str,
    image_size: str,
    reference_images: str | None,
) -> str:
    """The tool result for a generated image."""
    logger.info(
        "Image generated successfully",
        extra={
            "image_size_bytes": len(image.data),
            "image_size": image_size,
            "mime_type": image.mime_type,
            "aspect_ratio": aspect_ratio,
            "used_reference_images": reference_images is not None,
            "model": image.usage.get("model") if image.usage else None,
        },
    )
    # Return TWO things:
    # 1. A summary for the LLM (no image data - to avoid sending 500KB back to the model)
    # 2. The full image data stored in a special field that gets extracted server-side
    #
    # The LLM only sees the summary, which confirms the image was generated.
    # The server extracts _full_result for storage and display.
    result: dict[str, object] = {
        "success": True,
        "prompt": prompt,
        "aspect_ratio": aspect_ratio,
        "message": "Image generated successfully. The image will be displayed to the user.",
        # This field is extracted server-side and NOT sent to the LLM
        "_full_result": {
            "image": {
                "data": base64.b64encode(image.data).decode("utf-8"),
                "mime_type": image.mime_type,
            },
        },
    }
    # Include usage_metadata for cost tracking
    if image.usage:
        result["usage_metadata"] = image.usage
    return json.dumps(result)
