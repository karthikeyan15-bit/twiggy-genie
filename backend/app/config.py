from functools import lru_cache
import os
from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict


BACKEND_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BACKEND_DIR.parent
_DEFAULT_SQLITE = "/tmp/twiggy_genie.db" if os.environ.get("VERCEL") else (REPO_ROOT / "twiggy_genie.db").as_posix()


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(str(BACKEND_DIR / ".env"), str(REPO_ROOT / ".env")),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "Twiggy Genie"
    jwt_secret: str = "twiggy-genie-local-dev-jwt-secret-2026"
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 1440

    database_url: str = f"sqlite:///{_DEFAULT_SQLITE}"

    llm_provider: str = "nvidia"
    nvidia_api_key: str = ""
    nvidia_model: str = "thinkingmachines/inkling-2-mini"
    nvidia_base_url: str = "https://integrate.api.nvidia.com/v1/chat/completions"
    nvidia_reasoning_effort: str = "medium"

    groq_api_key: str = ""
    groq_model: str = "llama-3.3-70b-versatile"

    dataset_dir: str = str(REPO_ROOT / "data" / "twiggy_genie_v1" / "twiggy_genie_v1")
    high_value_threshold: int = 2000
    confirmation_ttl_minutes: int = 5

    # Optional external Streamable HTTP MCP server (OAuth-authenticated)
    zomato_mcp_url: str = "https://mcp-server.zomato.com/mcp"


@lru_cache
def get_settings() -> Settings:
    return Settings()
