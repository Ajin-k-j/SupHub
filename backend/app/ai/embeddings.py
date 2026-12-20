from abc import ABC, abstractmethod
from dataclasses import dataclass
import hashlib
import logging
import time
import httpx
import numpy as np

from app.config import get_settings

logger = logging.getLogger(__name__)


def estimate_tokens(text: str) -> int:
    """Approximate token count (~4 chars/token) when provider omits usage."""
    if not text:
        return 0
    return max(1, (len(text) + 3) // 4)


def l2_normalize(vectors: np.ndarray) -> np.ndarray:
    """L2-normalize rows with zero-norm safety."""
    if vectors.size == 0:
        return vectors.astype(np.float32)
    arr = np.asarray(vectors, dtype=np.float32)
    if arr.ndim == 1:
        arr = arr.reshape(1, -1)
    norms = np.linalg.norm(arr, axis=1, keepdims=True)
    norms = np.where(norms == 0.0, 1.0, norms)
    return (arr / norms).astype(np.float32)


@dataclass
class EmbeddingResult:
    vectors: np.ndarray
    input_tokens: int
    is_estimated: bool
    model: str
    pooling: str


class EmbeddingProvider(ABC):
    """Abstract interface for text embedding providers (cloud or local)."""

    @property
    @abstractmethod
    def provider_name(self) -> str:
        """Provider identifier (e.g. cloudflare, openai, fastembed, hashing)."""

    @property
    @abstractmethod
    def model_name(self) -> str:
        """Model identifier."""

    @property
    @abstractmethod
    def pooling(self) -> str:
        """Pooling strategy (cls | mean)."""

    @property
    @abstractmethod
    def dimension(self) -> int:
        """Return the embedding vector dimension."""

    @abstractmethod
    def embed_with_usage(self, texts: list[str]) -> EmbeddingResult:
        """Return L2-normalized float32 embeddings and token usage metadata."""

    def embed(self, texts: list[str]) -> np.ndarray:
        """Return L2-normalized float32 embeddings of shape (len(texts), dimension)."""
        return self.embed_with_usage(texts).vectors


class CloudflareEmbeddingProvider(EmbeddingProvider):
    """Cloudflare Workers AI REST embedding provider with explicit cls pooling and batching."""

    def __init__(
        self,
        account_id: str,
        api_token: str,
        model_name: str = "@cf/baai/bge-small-en-v1.5",
        dim: int = 384,
        pooling: str = "cls",
        batch_size: int = 64,
        max_chars_per_text: int = 1800,
        timeout: float = 30.0,
        max_retries: int = 3,
        http_client: httpx.Client | None = None,
    ):
        if not account_id or not api_token:
            raise ValueError("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required for Cloudflare embeddings.")
        self._account_id = account_id
        self._api_token = api_token
        self._model_name = model_name
        self._dim = dim
        self._pooling = pooling or "cls"
        self._batch_size = max(1, min(100, batch_size))
        self._max_chars = min(max_chars_per_text, 1400)
        self._max_words = 350
        self._timeout = timeout
        self._max_retries = max_retries
        self._client = http_client
        self._shared_client: httpx.Client | None = None

    @property
    def provider_name(self) -> str:
        return "cloudflare"

    @property
    def model_name(self) -> str:
        return self._model_name

    @property
    def pooling(self) -> str:
        return self._pooling

    @property
    def dimension(self) -> int:
        return self._dim

    def _post_batch(self, client: httpx.Client, batch: list[str]) -> dict:
        url = f"https://api.cloudflare.com/client/v4/accounts/{self._account_id}/ai/run/{self._model_name}"
        headers = {
            "Authorization": f"Bearer {self._api_token}",
            "Content-Type": "application/json",
        }
        payload = {"text": batch, "pooling": self._pooling}

        last_exc: Exception | None = None
        for attempt in range(self._max_retries + 1):
            try:
                resp = client.post(url, headers=headers, json=payload, timeout=self._timeout)
                if resp.status_code == 429 or resp.status_code >= 500:
                    if attempt < self._max_retries:
                        retry_after = resp.headers.get("Retry-After")
                        delay = float(retry_after) if retry_after and retry_after.isdigit() else (0.5 * (2**attempt))
                        time.sleep(min(delay, 8.0))
                        continue
                    resp.raise_for_status()
                resp.raise_for_status()
                data = resp.json()
                if not data.get("success", True):
                    raise RuntimeError(f"Cloudflare Workers AI error: {data.get('errors')}")
                return data
            except (httpx.TimeoutException, httpx.TransportError, httpx.HTTPStatusError) as exc:
                last_exc = exc
                if attempt < self._max_retries:
                    time.sleep(0.5 * (2**attempt))
                    continue
                raise
        raise RuntimeError(f"Cloudflare embedding request failed: {last_exc}")

    def embed_with_usage(self, texts: list[str]) -> EmbeddingResult:
        if not texts:
            return EmbeddingResult(
                vectors=np.zeros((0, self._dim), dtype=np.float32),
                input_tokens=0,
                is_estimated=False,
                model=self._model_name,
                pooling=self._pooling,
            )

        def _safe_truncate(raw_text: str) -> str:
            t = (raw_text or "").strip()
            if not t:
                return " "
            t = t[: self._max_chars]
            words = t.split()
            if len(words) > self._max_words:
                t = " ".join(words[: self._max_words])
            return t

        safe_texts = [_safe_truncate(t) for t in texts]
        all_vecs: list[np.ndarray] = []
        total_tokens = 0
        any_estimated = False

        if self._client is not None:
            client = self._client
        else:
            if self._shared_client is None:
                self._shared_client = httpx.Client(timeout=self._timeout)
            client = self._shared_client

        for start in range(0, len(safe_texts), self._batch_size):
            batch = safe_texts[start : start + self._batch_size]
            body = self._post_batch(client, batch)
            result = body.get("result") or {}
            raw_data = result.get("data") or []
            if len(raw_data) != len(batch):
                raise RuntimeError(
                    f"Cloudflare returned {len(raw_data)} vectors for batch of {len(batch)}."
                )
            all_vecs.append(np.asarray(raw_data, dtype=np.float32))

            usage = result.get("usage") or body.get("usage") or {}
            batch_tokens = usage.get("prompt_tokens") or usage.get("total_tokens")
            if isinstance(batch_tokens, (int, float)) and batch_tokens > 0:
                total_tokens += int(batch_tokens)
            else:
                any_estimated = True
                total_tokens += sum(estimate_tokens(item) for item in batch)

        stacked = np.vstack(all_vecs)
        normalized = l2_normalize(stacked)
        return EmbeddingResult(
            vectors=normalized,
            input_tokens=total_tokens,
            is_estimated=any_estimated,
            model=self._model_name,
            pooling=self._pooling,
        )


class OpenAIEmbeddingProvider(EmbeddingProvider):
    """Optional OpenAI embeddings adapter for future paid swap."""

    def __init__(
        self,
        api_key: str,
        model_name: str = "text-embedding-3-small",
        dim: int = 384,
        batch_size: int = 64,
        timeout: float = 30.0,
    ):
        if not api_key:
            raise ValueError("OPENAI_API_KEY is required for OpenAI embeddings.")
        self._api_key = api_key
        self._model_name = model_name
        self._dim = dim
        self._batch_size = max(1, batch_size)
        self._timeout = timeout

    @property
    def provider_name(self) -> str:
        return "openai"

    @property
    def model_name(self) -> str:
        return self._model_name

    @property
    def pooling(self) -> str:
        return "openai"

    @property
    def dimension(self) -> int:
        return self._dim

    def embed_with_usage(self, texts: list[str]) -> EmbeddingResult:
        if not texts:
            return EmbeddingResult(
                vectors=np.zeros((0, self._dim), dtype=np.float32),
                input_tokens=0,
                is_estimated=False,
                model=self._model_name,
                pooling=self.pooling,
            )

        safe_texts = [(t or "")[:8000] if (t or "").strip() else " " for t in texts]
        all_vecs: list[np.ndarray] = []
        total_tokens = 0
        any_estimated = False

        with httpx.Client(timeout=self._timeout) as client:
            for start in range(0, len(safe_texts), self._batch_size):
                batch = safe_texts[start : start + self._batch_size]
                resp = client.post(
                    "https://api.openai.com/v1/embeddings",
                    headers={"Authorization": f"Bearer {self._api_key}", "Content-Type": "application/json"},
                    json={"model": self._model_name, "input": batch, "dimensions": self._dim},
                )
                resp.raise_for_status()
                body = resp.json()
                ordered = sorted(body["data"], key=lambda item: item["index"])
                all_vecs.append(np.asarray([item["embedding"] for item in ordered], dtype=np.float32))
                usage = body.get("usage") or {}
                if usage.get("prompt_tokens") or usage.get("total_tokens"):
                    total_tokens += int(usage.get("prompt_tokens") or usage.get("total_tokens"))
                else:
                    any_estimated = True
                    total_tokens += sum(estimate_tokens(item) for item in batch)

        return EmbeddingResult(
            vectors=l2_normalize(np.vstack(all_vecs)),
            input_tokens=total_tokens,
            is_estimated=any_estimated,
            model=self._model_name,
            pooling=self.pooling,
        )


class FastEmbedProvider(EmbeddingProvider):
    """Local ONNX embedding provider (lazy-imported only when EMBEDDING_PROVIDER=fastembed)."""

    def __init__(self, model_name: str = "BAAI/bge-small-en-v1.5"):
        from fastembed import TextEmbedding

        self._model_name = model_name
        self._model = TextEmbedding(model_name=model_name)
        probe = list(self._model.embed(["dimension probe"]))[0]
        self._dim = int(len(probe))

    @property
    def provider_name(self) -> str:
        return "fastembed"

    @property
    def model_name(self) -> str:
        return self._model_name

    @property
    def pooling(self) -> str:
        return "cls"

    @property
    def dimension(self) -> int:
        return self._dim

    def embed_with_usage(self, texts: list[str]) -> EmbeddingResult:
        if not texts:
            return EmbeddingResult(
                vectors=np.zeros((0, self._dim), dtype=np.float32),
                input_tokens=0,
                is_estimated=True,
                model=self._model_name,
                pooling=self.pooling,
            )
        vectors = np.array(list(self._model.embed(texts)), dtype=np.float32)
        return EmbeddingResult(
            vectors=l2_normalize(vectors),
            input_tokens=sum(estimate_tokens(t) for t in texts),
            is_estimated=True,
            model=self._model_name,
            pooling=self.pooling,
        )


class HashingNgramEmbeddingProvider(EmbeddingProvider):
    """Zero-dependency deterministic embedding provider for offline pytest and fallback."""

    def __init__(self, dim: int = 384, model_name: str = "hashing-ngram-384"):
        self._dim = dim
        self._model_name = model_name

    @property
    def provider_name(self) -> str:
        return "hashing"

    @property
    def model_name(self) -> str:
        return self._model_name

    @property
    def pooling(self) -> str:
        return "cls"

    @property
    def dimension(self) -> int:
        return self._dim

    def embed_with_usage(self, texts: list[str]) -> EmbeddingResult:
        if not texts:
            return EmbeddingResult(
                vectors=np.zeros((0, self._dim), dtype=np.float32),
                input_tokens=0,
                is_estimated=True,
                model=self._model_name,
                pooling=self.pooling,
            )
        mat = np.zeros((len(texts), self._dim), dtype=np.float32)
        for row_idx, text in enumerate(texts):
            tokens = (text or "").lower().split()
            features = list(tokens)
            for i in range(len(tokens) - 1):
                features.append(f"{tokens[i]}_{tokens[i + 1]}")
            for feat in features:
                digest = hashlib.blake2b(feat.encode("utf-8"), digest_size=8).digest()
                bucket = int.from_bytes(digest[:4], "little") % self._dim
                sign = 1.0 if (digest[4] & 1) == 0 else -1.0
                mat[row_idx, bucket] += sign
        return EmbeddingResult(
            vectors=l2_normalize(mat),
            input_tokens=sum(estimate_tokens(t) for t in texts),
            is_estimated=True,
            model=self._model_name,
            pooling=self.pooling,
        )


_provider_instance: EmbeddingProvider | None = None


def reset_embedding_provider() -> None:
    """Clear singleton embedding provider (used in tests)."""
    global _provider_instance
    _provider_instance = None


def get_embedding_provider(model_name: str | None = None) -> EmbeddingProvider:
    """Return a singleton embedding provider configured via Settings."""
    global _provider_instance
    if _provider_instance is not None:
        return _provider_instance

    settings = get_settings()
    provider = settings.EMBEDDING_PROVIDER.lower().strip()
    chosen_model = model_name or settings.EMBEDDING_MODEL

    if provider == "cloudflare":
        _provider_instance = CloudflareEmbeddingProvider(
            account_id=settings.CLOUDFLARE_ACCOUNT_ID,
            api_token=settings.CLOUDFLARE_API_TOKEN,
            model_name=chosen_model,
            dim=settings.EMBEDDING_DIM,
            pooling=settings.EMBEDDING_POOLING,
            batch_size=settings.EMBEDDING_BATCH_SIZE,
        )
        logger.info("Initialized CloudflareEmbeddingProvider (%s, pooling=%s)", chosen_model, settings.EMBEDDING_POOLING)
    elif provider == "openai":
        _provider_instance = OpenAIEmbeddingProvider(
            api_key=settings.OPENAI_API_KEY,
            model_name=chosen_model,
            dim=settings.EMBEDDING_DIM,
            batch_size=settings.EMBEDDING_BATCH_SIZE,
        )
        logger.info("Initialized OpenAIEmbeddingProvider (%s)", chosen_model)
    elif provider == "fastembed":
        try:
            _provider_instance = FastEmbedProvider(model_name=chosen_model)
            logger.info("Initialized FastEmbedProvider (%s)", chosen_model)
        except Exception as exc:
            logger.warning("FastEmbed unavailable (%s); falling back to HashingNgramEmbeddingProvider.", exc)
            _provider_instance = HashingNgramEmbeddingProvider(dim=settings.EMBEDDING_DIM)
    else:
        _provider_instance = HashingNgramEmbeddingProvider(dim=settings.EMBEDDING_DIM)
        logger.info("Initialized HashingNgramEmbeddingProvider (dim=%d)", settings.EMBEDDING_DIM)

    return _provider_instance
