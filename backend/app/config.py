from functools import lru_cache
import json
import secrets
from typing import Annotated, Any
from pydantic import field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

_EPHEMERAL_DEV_SECRET = secrets.token_urlsafe(32)


class Settings(BaseSettings):
    """Application settings loaded from environment or defaults."""

    APP_ENV: str = "development"  # development | production | test
    APP_NAME: str = "SupHub"
    APP_VERSION: str = "0.2.0"

    # Database
    DATABASE_URL: str = "sqlite:///./suphub_demo.db"

    # CORS (accepts comma-separated string or JSON list)
    CORS_ORIGINS: Annotated[list[str], NoDecode] = ["http://localhost:3000", "http://127.0.0.1:3000"]

    # Vector Store & Embeddings
    VECTOR_STORE_BACKEND: str = "sqlite"  # pgvector | sqlite
    EMBEDDING_PROVIDER: str = "hashing"  # cloudflare | openai | fastembed | hashing
    EMBEDDING_MODEL: str = "@cf/baai/bge-small-en-v1.5"
    EMBEDDING_DIM: int = 384
    EMBEDDING_POOLING: str = "cls"  # cls | mean
    EMBEDDING_BATCH_SIZE: int = 64
    CLOUDFLARE_ACCOUNT_ID: str = ""
    CLOUDFLARE_API_TOKEN: str = ""
    OPENAI_API_KEY: str = ""

    # LLM
    LLM_PROVIDER: str = "groq"  # groq | openai_compatible
    LLM_MODEL: str = "openai/gpt-oss-120b"
    LLM_BASE_URL: str = ""
    GROQ_API_KEY: str = ""
    LLM_MAX_TOKENS: int = 1600
    LLM_TIMEOUT_SECONDS: float = 45.0

    # Retrieval & Thresholds
    RRF_K: int = 60
    MIN_DENSE_SCORE: float = 0.35
    TICKET_CONTEXT_MIN_SCORE: float = 0.70
    SOP_EVENT_CONTEXT_MIN_SCORE: float = 0.75
    DEFAULT_ENGINEER_NAME: str = "Support Engineer"

    # Two-Tier Caching
    CACHE_BACKEND: str = "sqlite"  # postgres | sqlite
    CACHE_SIMILARITY_THRESHOLD: float = 0.90
    CACHE_TTL_HOURS: int = 168

    # Security & Demo Access Gate
    DEMO_ACCESS_CODE: str = ""
    SESSION_SECRET: str = ""
    COOKIE_NAME: str = "suphub_demo_session"
    COOKIE_SECURE: bool = False
    COOKIE_SAMESITE: str = "lax"  # lax | none | strict
    SESSION_TTL_HOURS: int = 24

    # Rate Limiting & Daily Hard Caps
    RATE_LIMIT_LOGIN_RPM: int = 5
    RATE_LIMIT_AI_RPM: int = 10
    RATE_LIMIT_IMPORT_RPM: int = 3
    RATE_LIMIT_DEFAULT_RPM: int = 60
    DAILY_LLM_CALL_CAP: int = 150
    DAILY_EMBED_TOKEN_CAP: int = 200000

    # Guardrails & Input Bounds
    MAX_QUERY_CHARS: int = 4000
    MAX_HISTORY_TURNS: int = 10
    MAX_HISTORY_CHARS: int = 12000

    # LangSmith Observability
    LANGSMITH_TRACING: bool = False
    LANGSMITH_API_KEY: str = ""
    LANGSMITH_PROJECT: str = "suphub-capstone"
    LANGSMITH_ENDPOINT: str = "https://api.smith.langchain.com"

    # Optional Pricing Overrides (USD per 1M tokens)
    GROQ_GPT_OSS_120B_FREE_TIER: bool = False

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    @field_validator("CORS_ORIGINS", mode="before")
    @classmethod
    def parse_cors_origins(cls, v: Any) -> list[str]:
        if isinstance(v, list):
            return [str(x).strip() for x in v if str(x).strip()]
        if isinstance(v, str):
            raw = v.strip()
            if not raw:
                return []
            if raw.startswith("["):
                try:
                    parsed = json.loads(raw)
                    if isinstance(parsed, list):
                        return [str(x).strip() for x in parsed if str(x).strip()]
                except json.JSONDecodeError:
                    pass
            return [item.strip() for item in raw.split(",") if item.strip()]
        return ["http://localhost:3000", "http://127.0.0.1:3000"]

    @property
    def normalized_database_url(self) -> str:
        url = self.DATABASE_URL.strip()
        if url.startswith("postgres://"):
            return "postgresql+psycopg://" + url[len("postgres://") :]
        if url.startswith("postgresql://"):
            return "postgresql+psycopg://" + url[len("postgresql://") :]
        return url

    @property
    def is_postgres(self) -> bool:
        return self.normalized_database_url.startswith("postgresql")

    @property
    def effective_session_secret(self) -> str:
        if self.SESSION_SECRET.strip():
            return self.SESSION_SECRET.strip()
        if self.APP_ENV.lower() == "production":
            raise RuntimeError("SESSION_SECRET must be set in production")
        return _EPHEMERAL_DEV_SECRET


@lru_cache
def get_settings() -> Settings:
    return Settings()
