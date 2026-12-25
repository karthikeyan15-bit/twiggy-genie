import asyncio
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.types import ASGIApp, Receive, Scope, Send

from backend.app import agent, auth, commerce, oauth_mcp
from backend.app.config import get_settings
from backend.app.db import Base, SessionLocal, engine
from backend.app.mcp_server import create_mcp_asgi_app, mcp
from backend.app.seed import seed_database


@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        seed_database(db)
    warm_task = asyncio.create_task(oauth_mcp.warm_external_oauth_clients())
    try:
        async with mcp.session_manager.run():
            yield
    finally:
        warm_task.cancel()
        await oauth_mcp.close_http_client()


class MCPMountWrapper:
    """Routes /mcp and /mcp/ directly to the Streamable HTTP MCP ASGI app without 307 redirects."""

    def __init__(self, fastapi_app: FastAPI, mcp_app: ASGIApp):
        self.fastapi_app = fastapi_app
        self.mcp_app = mcp_app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope.get("path") in {"/mcp", "/mcp/"}:
            mcp_scope = dict(scope)
            mcp_scope["path"] = "/"
            mcp_scope["raw_path"] = b"/"
            await self.mcp_app(mcp_scope, receive, send)
            return
        await self.fastapi_app(scope, receive, send)


def create_app() -> ASGIApp:
    settings = get_settings()
    fastapi_app = FastAPI(
        title=settings.app_name,
        description="Twiggy Genie Commerce API + Remote Streamable HTTP MCP Server + Groq Genie Agent",
        version="2.0.0",
        lifespan=lifespan,
    )

    fastapi_app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    fastapi_app.include_router(auth.router)
    fastapi_app.include_router(commerce.router)
    fastapi_app.include_router(agent.router)
    fastapi_app.include_router(oauth_mcp.router)

    @fastapi_app.get("/api/health")
    def health():
        return {"status": "ok", "service": settings.app_name}

    mcp_app = create_mcp_asgi_app()
    wrapper = MCPMountWrapper(fastapi_app, mcp_app)
    fastapi_app.state.mcp_root_app = wrapper
    return wrapper


app = create_app()
