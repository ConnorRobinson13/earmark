"""The one OpenRouter client every AI feature goes through.

Auto-sort and the insights page both talk to the same provider with the same
key and the same pinned model, so the request is built once, here. The key is
sent as a bearer token and nowhere else: it is never logged and never returned.
With no key configured `available()` is False and `complete` refuses before any
network traffic, so "no key" means off everywhere rather than off in some places.
"""

from __future__ import annotations

import httpx

from ..config import settings

OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"


class OpenRouterDisabled(RuntimeError):
    """Raised when an AI feature is used without OPENROUTER_API_KEY configured."""


def available() -> bool:
    return bool((settings.openrouter_api_key or "").strip())


def complete(messages: list[dict], *, timeout: float) -> str:
    """One chat completion against the pinned model. Returns the reply text."""
    if not available():
        raise OpenRouterDisabled("OPENROUTER_API_KEY is not set")
    resp = httpx.post(
        OPENROUTER_URL,
        headers={
            "Authorization": f"Bearer {settings.openrouter_api_key}",
            "Content-Type": "application/json",
        },
        json={"model": settings.openrouter_model, "messages": messages},
        timeout=timeout,
    )
    resp.raise_for_status()
    body = resp.json()
    return (body["choices"][0]["message"]["content"] or "").strip()
