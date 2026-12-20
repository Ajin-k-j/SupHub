from abc import ABC, abstractmethod
from dataclasses import dataclass
import logging
import httpx
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langchain_core.prompts import ChatPromptTemplate
from langchain_groq import ChatGroq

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

    def chat_lcel(
        self,
        prompt: ChatPromptTemplate,
        variables: dict,
        temperature: float = 0.0,
        max_tokens: int | None = None,
        json_mode: bool = False,
    ) -> LLMResponse:
        """Format a LangChain ChatPromptTemplate and execute via chat()."""
        formatted = prompt.format_messages(**variables)
        msg_dicts: list[dict[str, str]] = []
        for m in formatted:
            if isinstance(m, SystemMessage):
                role = "system"
            elif isinstance(m, AIMessage):
                role = "assistant"
            else:
                role = "user"
            msg_dicts.append({"role": role, "content": str(m.content)})
        return self.chat(
            messages=msg_dicts,
            temperature=temperature,
            max_tokens=max_tokens,
            json_mode=json_mode,
        )


def _extract_langchain_usage(ai_msg: AIMessage, fallback_messages: list, content: str) -> tuple[int, int, int, int, bool]:
    usage_meta = getattr(ai_msg, "usage_metadata", None) or {}
    resp_meta = getattr(ai_msg, "response_metadata", None) or {}
    token_usage = resp_meta.get("token_usage") or {}

    if usage_meta:
        p_tok = int(usage_meta.get("input_tokens") or 0)
        c_tok = int(usage_meta.get("output_tokens") or 0)
        t_tok = int(usage_meta.get("total_tokens") or (p_tok + c_tok))
        details = usage_meta.get("input_token_details") or {}
        cached_tok = int(details.get("cache_read") or 0)
        return p_tok, cached_tok, c_tok, t_tok, False

    if token_usage:
        p_tok = int(token_usage.get("prompt_tokens") or 0)
        c_tok = int(token_usage.get("completion_tokens") or 0)
        t_tok = int(token_usage.get("total_tokens") or (p_tok + c_tok))
        p_details = token_usage.get("prompt_tokens_details") or {}
        cached_tok = int(p_details.get("cached_tokens") or 0)
        return p_tok, cached_tok, c_tok, t_tok, False

    p_tok = sum(estimate_tokens(str(m.get("content", "") if isinstance(m, dict) else getattr(m, "content", ""))) for m in fallback_messages)
    c_tok = estimate_tokens(content)
    return p_tok, 0, c_tok, p_tok + c_tok, True


class GroqLLMClient(LLMClient):
    """LangChain ChatGroq LCEL client (default: openai/gpt-oss-120b)."""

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
        self._timeout = timeout
        self._api_key = api_key

    @property
    def provider_name(self) -> str:
        return "groq"

    @property
    def model_name(self) -> str:
        return self._model_name

    def _build_chat_model(self, temperature: float, max_tokens: int, json_mode: bool):
        model = ChatGroq(
            api_key=self._api_key,
            model=self._model_name,
            temperature=temperature,
            max_tokens=max_tokens,
            timeout=self._timeout,
        )
        if json_mode:
            return model.bind(response_format={"type": "json_object"})
        return model

    def chat_lcel(
        self,
        prompt: ChatPromptTemplate,
        variables: dict,
        temperature: float = 0.0,
        max_tokens: int | None = None,
        json_mode: bool = False,
    ) -> LLMResponse:
        runnable = prompt | self._build_chat_model(
            temperature=temperature,
            max_tokens=max_tokens or self._default_max_tokens,
            json_mode=json_mode,
        )
        ai_msg = runnable.invoke(variables)
        content = str(ai_msg.content or "")
        formatted = prompt.format_messages(**variables)
        p_tok, cached_tok, c_tok, t_tok, is_est = _extract_langchain_usage(ai_msg, formatted, content)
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

    def chat(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.0,
        max_tokens: int | None = None,
        json_mode: bool = False,
    ) -> LLMResponse:
        lc_messages = []
        for m in messages:
            role = (m.get("role") or "user").lower()
            content = m.get("content", "")
            if role == "system":
                lc_messages.append(SystemMessage(content=content))
            elif role == "assistant":
                lc_messages.append(AIMessage(content=content))
            else:
                lc_messages.append(HumanMessage(content=content))

        model = self._build_chat_model(
            temperature=temperature,
            max_tokens=max_tokens or self._default_max_tokens,
            json_mode=json_mode,
        )
        ai_msg = model.invoke(lc_messages)
        content = str(ai_msg.content or "")
        p_tok, cached_tok, c_tok, t_tok, is_est = _extract_langchain_usage(ai_msg, messages, content)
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
