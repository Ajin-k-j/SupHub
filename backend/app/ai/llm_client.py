from abc import ABC, abstractmethod
from dataclasses import dataclass
import logging
import httpx
from groq import Groq

from app.ai.embeddings import estimate_tokens
from app.config import get_settings

logger = logging.getLogger(__name__)


@dataclass
class LLMResponse:
    content: str
    prompt_tokens: int
    cached_tokens: int
    completion_tokens: int
    total_tokens: int
    is_estimated: bool
    model: str
    provider: str


class LLMClient(ABC):
    """Abstract LLM client interface for easy provider/model swapping."""

    @property
    @abstractmethod
    def provider_name(self) -> str:
        """Provider identifier."""

    @property
    @abstractmethod
    def model_name(self) -> str:
        """Model identifier."""

    @abstractmethod
    def chat(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.0,
        max_tokens: int | None = None,
        json_mode: bool = False,
    ) -> LLMResponse:
        """Execute a chat completion request."""


class GroqLLMClient(LLMClient):
    """Groq Cloud LLM client (default: openai/gpt-oss-120b)."""

    def __init__(
        self,
        api_key: str,
        model_name: str = "openai/gpt-oss-120b",
        default_max_tokens: int = 1600,
        timeout: float = 45.0,
    ):
        if not api_key:
            raise ValueError("GROQ_API_KEY is required when using GroqLLMClient.")
        self._model_name = model_name
        self._default_max_tokens = default_max_tokens
        self._client = Groq(api_key=api_key, timeout=timeout)

    @property
    def provider_name(self) -> str:
        return "groq"

    @property
    def model_name(self) -> str:
        return self._model_name

    def chat(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.0,
        max_tokens: int | None = None,
        json_mode: bool = False,
    ) -> LLMResponse:
        kwargs: dict = {
            "model": self._model_name,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens or self._default_max_tokens,
        }
        if json_mode:
            kwargs["response_format"] = {"type": "json_object"}

        completion = self._client.chat.completions.create(**kwargs)
        content = (completion.choices[0].message.content or "") if completion.choices else ""
        usage = getattr(completion, "usage", None)

        if usage is not None:
            p_tok = int(getattr(usage, "prompt_tokens", 0) or 0)
            c_tok = int(getattr(usage, "completion_tokens", 0) or 0)
            t_tok = int(getattr(usage, "total_tokens", 0) or (p_tok + c_tok))
            details = getattr(usage, "prompt_tokens_details", None)
            cached_tok = int(getattr(details, "cached_tokens", 0) or 0) if details else 0
            is_est = False
        else:
            p_tok = sum(estimate_tokens(m.get("content", "")) for m in messages)
            c_tok = estimate_tokens(content)
            t_tok = p_tok + c_tok
            cached_tok = 0
            is_est = True

        return LLMResponse(
            content=content,
            prompt_tokens=p_tok,
            cached_tokens=cached_tok,
            completion_tokens=c_tok,
            total_tokens=t_tok,
            is_estimated=is_est,
            model=self._model_name,
            provider=self.provider_name,
        )


class OpenAICompatibleLLMClient(LLMClient):
    """Generic OpenAI-compatible chat completions adapter for future provider swaps."""

    def __init__(
        self,
        api_key: str,
        base_url: str,
        model_name: str,
        default_max_tokens: int = 1600,
        timeout: float = 45.0,
    ):
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._model_name = model_name
        self._default_max_tokens = default_max_tokens
        self._timeout = timeout

    @property
    def provider_name(self) -> str:
        return "openai_compatible"

    @property
    def model_name(self) -> str:
        return self._model_name

    def chat(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.0,
        max_tokens: int | None = None,
        json_mode: bool = False,
    ) -> LLMResponse:
        payload: dict = {
            "model": self._model_name,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens or self._default_max_tokens,
        }
        if json_mode:
            payload["response_format"] = {"type": "json_object"}

        with httpx.Client(timeout=self._timeout) as client:
            resp = client.post(
                f"{self._base_url}/chat/completions",
                headers={"Authorization": f"Bearer {self._api_key}", "Content-Type": "application/json"},
                json=payload,
            )
            resp.raise_for_status()
            data = resp.json()

        choices = data.get("choices") or []
        content = choices[0]["message"].get("content", "") if choices else ""
        usage = data.get("usage") or {}
        if usage:
            p_tok = int(usage.get("prompt_tokens") or 0)
            c_tok = int(usage.get("completion_tokens") or 0)
            t_tok = int(usage.get("total_tokens") or (p_tok + c_tok))
            cached_tok = int((usage.get("prompt_tokens_details") or {}).get("cached_tokens") or 0)
            is_est = False
        else:
            p_tok = sum(estimate_tokens(m.get("content", "")) for m in messages)
            c_tok = estimate_tokens(content)
            t_tok = p_tok + c_tok
            cached_tok = 0
            is_est = True

        return LLMResponse(
            content=content,
            prompt_tokens=p_tok,
            cached_tokens=cached_tok,
            completion_tokens=c_tok,
            total_tokens=t_tok,
            is_estimated=is_est,
            model=self._model_name,
            provider=self.provider_name,
        )


def get_llm() -> LLMClient:
    """Factory returning the configured LLMClient."""
    settings = get_settings()
    provider = settings.LLM_PROVIDER.lower().strip()
    if provider == "openai_compatible":
        return OpenAICompatibleLLMClient(
            api_key=settings.OPENAI_API_KEY or settings.GROQ_API_KEY,
            base_url=settings.LLM_BASE_URL or "https://api.openai.com/v1",
            model_name=settings.LLM_MODEL,
            default_max_tokens=settings.LLM_MAX_TOKENS,
            timeout=settings.LLM_TIMEOUT_SECONDS,
        )
    return GroqLLMClient(
        api_key=settings.GROQ_API_KEY,
        model_name=settings.LLM_MODEL,
        default_max_tokens=settings.LLM_MAX_TOKENS,
        timeout=settings.LLM_TIMEOUT_SECONDS,
    )
