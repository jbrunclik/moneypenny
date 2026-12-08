"""System schemas: models, upload config, version and health."""

from __future__ import annotations

from pydantic import Field

from src.api.schemas.base import ResponseModel


class ModelResponse(ResponseModel):
    """A slot the account may pick. No model name: the admin's provider switch
    changes what serves it."""

    id: str = Field(..., description="Slot: fast, balanced or advanced")
    short_name: str = Field(..., description="Display name (e.g., 'Fast', 'Advanced')")
    description: str = Field(..., description="One line on what the slot is for")


class ModelsListResponse(ResponseModel):
    """The slots the account may pick."""

    models: list[ModelResponse]
    default: str = Field(..., description="Default slot")


class UploadConfigResponse(ResponseModel):
    """File upload configuration."""

    maxFileSize: int = Field(..., description="Maximum file size in bytes")  # noqa: N815 - camelCase is the API wire format
    maxVideoFileSize: int = Field(..., description="Maximum video file size in bytes")  # noqa: N815 - camelCase is the API wire format
    maxFilesPerMessage: int = Field(..., description="Maximum files per message")  # noqa: N815 - camelCase is the API wire format
    allowedFileTypes: list[str] = Field(..., description="Allowed MIME types")  # noqa: N815 - camelCase is the API wire format


class VersionResponse(ResponseModel):
    """App version info."""

    version: str | None = Field(default=None, description="App version (JS bundle hash)")


class HealthResponse(ResponseModel):
    """Liveness probe response."""

    status: str
    version: str | None = None


class HealthCheckDetail(ResponseModel):
    """Individual health check result."""

    status: str
    message: str | None = None


class ReadinessResponse(ResponseModel):
    """Readiness probe response."""

    status: str = Field(..., description="'ready' or 'not_ready'")
    checks: dict[str, HealthCheckDetail]
    version: str | None = None
