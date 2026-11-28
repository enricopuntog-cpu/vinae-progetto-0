"""Legacy AI interface for tests and the disabled runtime provider."""
from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Protocol


class AIProviderError(RuntimeError):
    pass


class AIProvider(Protocol):
    async def stream_text(self, *, system: str, prompt: str, request_id: str) -> AsyncIterator[str]: ...
    async def complete_text(self, *, system: str, prompt: str, request_id: str) -> str: ...


class DisabledAIProvider:
    async def stream_text(self, *, system: str, prompt: str, request_id: str) -> AsyncIterator[str]:
        del system, prompt, request_id
        raise AIProviderError("Il servizio AI non è configurato")
        yield ""  # pragma: no cover

    async def complete_text(self, *, system: str, prompt: str, request_id: str) -> str:
        del system, prompt, request_id
        raise AIProviderError("Il servizio AI non è configurato")
