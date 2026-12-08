"""Image generation backend: Gemini's image model (Nano Banana 3) on either
provider (docs/features/image-generation.md).

It takes the prompt and its reference images ({"mime_type", "data": base64})
and returns an ImageResult or a tool error. The usage it reports names the
model that ran, so the cost is priced as that model (services/costs.py).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from google.genai import errors as genai_errors
from google.genai import types

from src.agent.gemini_clients import shared_genai_client
from src.agent.tools.errors import tool_error
from src.utils.logging import get_logger

logger = get_logger(__name__)

_SAFETY_BLOCKED = (
    "The image generation was blocked due to safety filters. Please try a different prompt."
)
_UNAVAILABLE = "Image generation service temporarily unavailable. Please try again."
_NO_IMAGE = "No image generated. The model may have refused the request."


@dataclass
class ImageResult:
    data: bytes
    mime_type: str
    # usage_metadata for calculate_image_generation_cost, with "model"
    usage: dict[str, Any] | None


def generate_with_gemini(
    model: str,
    prompt: str,
    *,
    aspect_ratio: str,
    image_size: str,
    use_search: bool,
    references: list[dict[str, str]],
) -> ImageResult | str:
    """One image from Gemini's image model, optionally grounded in Google Search."""
    contents: Any = prompt
    if references:
        contents = [prompt, *({"inline_data": ref} for ref in references)]
    try:
        response = shared_genai_client().models.generate_content(
            model=model,
            contents=contents,
            config=types.GenerateContentConfig(
                response_modalities=["IMAGE"],
                image_config=types.ImageConfig(aspect_ratio=aspect_ratio, image_size=image_size),
                tools=[types.Tool(google_search=types.GoogleSearch())] if use_search else None,
            ),
        )
    except genai_errors.ClientError as e:
        error_msg = str(e)
        logger.warning("Image generation client error", extra={"error": error_msg})
        if "SAFETY" in error_msg.upper() or "BLOCKED" in error_msg.upper():
            return tool_error(_SAFETY_BLOCKED)
        return tool_error(f"Image generation failed: {error_msg}")
    except genai_errors.ServerError as e:
        logger.exception("Image generation server error", extra={"error": str(e)})
        return tool_error(_UNAVAILABLE)
    except genai_errors.APIError as e:
        logger.exception("Image generation API error", extra={"error": str(e)})
        return tool_error(f"Image generation failed: {e}")
    return _gemini_image(response, model)


def _gemini_usage(response: types.GenerateContentResponse, model: str) -> dict[str, Any] | None:
    """Token usage of the generation for cost tracking, when the response has it."""
    if not (hasattr(response, "usage_metadata") and response.usage_metadata):
        return None
    usage = response.usage_metadata
    usage_metadata_dict: dict[str, Any] = {
        "model": model,
        "prompt_token_count": getattr(usage, "prompt_token_count", 0) or 0,
        "candidates_token_count": getattr(usage, "candidates_token_count", 0) or 0,
        "thoughts_token_count": getattr(usage, "thoughts_token_count", 0) or 0,
        "total_token_count": getattr(usage, "total_token_count", 0) or 0,
    }
    # Image output tokens bill ~10x text tokens; record them separately
    details = getattr(usage, "candidates_tokens_details", None)
    if isinstance(details, list) and details:
        usage_metadata_dict["image_output_token_count"] = sum(
            d.token_count or 0 for d in details if d.modality == types.MediaModality.IMAGE
        )
    logger.debug("Image generation usage metadata extracted", extra=usage_metadata_dict)
    return usage_metadata_dict


def _gemini_image(response: types.GenerateContentResponse, model: str) -> ImageResult | str:
    """The response's first image, or why there is none."""
    if not response.candidates:
        logger.warning("No candidates in image generation response")
        return tool_error(_NO_IMAGE)
    candidate = response.candidates[0]
    if not candidate.content or not candidate.content.parts:
        logger.warning("No content/parts in image generation response")
        return tool_error(_NO_IMAGE)
    for part in candidate.content.parts:
        image_data = part.inline_data if hasattr(part, "inline_data") else None
        if not image_data or image_data.data is None:
            continue
        return ImageResult(
            image_data.data, image_data.mime_type or "image/png", _gemini_usage(response, model)
        )
    logger.warning("No image data found in response parts")
    return tool_error("No image data found in response")
