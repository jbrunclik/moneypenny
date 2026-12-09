"""Text embeddings for semantic recall (memories, past conversations).

Vectors come from the provider's embedding API (Gemini, or OpenAI on Azure
AI Foundry) and are stored as packed float32 blobs in the embeddings table,
one row per model (migration 0109). Similarity search is brute-force cosine in
Python - at family scale (a few thousand vectors per user) that beats the
complexity of a vector-index extension.

Every entry point degrades gracefully: embed_text returns None on any
failure, and callers fall back to keyword-only search.
"""

import math
import struct
from array import array
from typing import Any

import openai
from google import genai
from google.genai import types

from src.config import Config
from src.utils.lazy import Lazy
from src.utils.logging import get_logger
from src.utils.model_roles import provider_of

logger = get_logger(__name__)

MAX_EMBED_CHARS = 8000


def _new_client() -> Any:

    return genai.Client(
        api_key=Config.GEMINI_API_KEY,
        http_options=types.HttpOptions(timeout=Config.EMBEDDING_TIMEOUT_SECONDS * 1000),
    )


# per-worker: a stateless API client
_client = Lazy(_new_client)


def _get_client() -> Any:
    return _client.get()


def _new_openai_client() -> openai.OpenAI:
    return openai.OpenAI(
        base_url=Config.FOUNDRY_ENDPOINT.rstrip("/") + "/openai/v1/",
        api_key=Config.FOUNDRY_API_KEY,
        timeout=Config.EMBEDDING_TIMEOUT_SECONDS,
        max_retries=1,
    )


# per-worker: a stateless API client
_openai_client = Lazy(_new_openai_client)


def _get_openai_client() -> openai.OpenAI:
    return _openai_client.get()


def _embed(text: str, model: str) -> list[float]:
    if provider_of(model) == "openai":
        if not Config.provider_credentials_ok("openai"):
            raise ValueError("OpenAI has no credentials")
        # Same dimension as the Gemini vectors: the table and search assume one
        response = _get_openai_client().embeddings.create(
            model=model, input=text, dimensions=Config.EMBEDDING_DIM
        )
        return list(response.data[0].embedding)
    result = _get_client().models.embed_content(
        model=model, contents=text, config={"output_dimensionality": Config.EMBEDDING_DIM}
    )
    return list(result.embeddings[0].values)


def embed_text(text: str, model: str) -> list[float] | None:
    """Embed one text with `model`; None on any failure (callers degrade to
    keyword search)."""
    text = (text or "").strip()
    if not text:
        return None
    try:
        return _embed(text[:MAX_EMBED_CHARS], model)
    except Exception as e:  # optional; callers degrade to keyword search
        logger.warning(
            "Embedding failed",
            extra={"error": str(e), "text_length": len(text), "model": model},
            exc_info=True,
        )
        return None


def min_similarity(model: str) -> float:
    """The cosine score below which a semantic hit is noise, on `model`'s scale."""
    return Config.MIN_SIMILARITY_BY_EMBEDDING_MODEL.get(model, Config.MEMORY_SEARCH_MIN_SIMILARITY)


def pack_vector(vec: list[float]) -> bytes:
    """Pack a vector as little-endian float32 bytes for BLOB storage."""
    return struct.pack(f"<{len(vec)}f", *vec)


def top_k_similar(
    query_vec: list[float],
    candidates: list[tuple[str, bytes]],
    k: int,
) -> list[tuple[str, float]]:
    """Rank (ref_id, packed_vector) candidates by cosine similarity, best first.

    Vectors are stored little-endian float32 and read natively (every host
    this runs on is little-endian). ``math.sumprod`` over ``array("f")`` runs in C: ~3x faster than the
    per-element loop for a user's ~11k message vectors (Nov 16 2026). A zero
    vector or one of another dimension scores 0.0.
    """
    query_norm = math.sqrt(math.sumprod(query_vec, query_vec))
    scored: list[tuple[str, float]] = []
    for ref_id, blob in candidates:
        vector = array("f")
        vector.frombytes(blob[: len(blob) // 4 * 4])
        if len(vector) != len(query_vec) or query_norm == 0.0:
            scored.append((ref_id, 0.0))
            continue
        norm = math.sqrt(math.sumprod(vector, vector))
        score = math.sumprod(query_vec, vector) / (query_norm * norm) if norm else 0.0
        scored.append((ref_id, score))
    scored.sort(key=lambda pair: pair[1], reverse=True)
    return scored[:k]
