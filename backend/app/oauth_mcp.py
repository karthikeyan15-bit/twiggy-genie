"""Backend-managed OAuth 2.1 + PKCE and Zomato external MCP support.

All OAuth tokens (access + rotating refresh) are stored encrypted per user in
the backend database and never exposed to the frontend UI.
"""

import asyncio
import base64
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json
import secrets
from typing import Any, Literal
from urllib.parse import urlencode, urlparse
from cryptography.fernet import Fernet
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse
import httpx
from sqlalchemy.orm import Session

from backend.app.auth import get_current_user
from backend.app.config import get_settings
from backend.app.db import ExternalMcpToken, OAuthState, SessionLocal, User, ensure_utc, get_db


router = APIRouter(tags=["external-mcp-oauth"])

OAUTH_PROVIDER_CONFIG: dict[str, dict[str, str]] = {
    "zomato": {
        "name": "Zomato",
        "register_url": "https://mcp-server.zomato.com/register",
        "authorize_url": "https://mcp-server.zomato.com/authorize",
        "token_url": "https://mcp-server.zomato.com/token",
        "logout_url": "",
        "token_content_type": "form",
    },
}

_DCR_CLIENT_CACHE: dict[tuple[str, str], dict[str, str]] = {}
_HTTP_CLIENT: httpx.AsyncClient | None = None
OAUTH_STATE_TTL_SECONDS = 600


def _sign_state_token(nonce: str, provider: str, user_id: str) -> str:
    """Create a compact URL-safe state token cryptographically bound to user_id and provider."""
    secret = get_settings().jwt_secret.encode("utf-8")
    mac = hmac.new(secret, f"{nonce}:{provider}:{user_id}".encode("utf-8"), hashlib.sha256).hexdigest()[:24]
    return f"{nonce}.{mac}"


def _verify_state_signature(state: str, provider: str, user_id: str) -> bool:
    if "." not in state:
        return False
    nonce, _ = state.split(".", 1)
    expected = _sign_state_token(nonce, provider, user_id)
    return hmac.compare_digest(state, expected)


def _get_http_client() -> httpx.AsyncClient:
    global _HTTP_CLIENT
    if _HTTP_CLIENT is None or _HTTP_CLIENT.is_closed:
        _HTTP_CLIENT = httpx.AsyncClient(timeout=12.0)
    return _HTTP_CLIENT


async def close_http_client() -> None:
    global _HTTP_CLIENT
    if _HTTP_CLIENT is not None and not _HTTP_CLIENT.is_closed:
        await _HTTP_CLIENT.aclose()
        _HTTP_CLIENT = None


def _resolve_public_origin(request: Request) -> str:
    """Resolve browser-facing origin so OAuth redirects stay on the same origin (e.g. :5173 Vite proxy)."""
    origin = request.headers.get("origin")
    if origin and origin.startswith(("http://", "https://")):
        return origin.rstrip("/")
    referer = request.headers.get("referer")
    if referer and referer.startswith(("http://", "https://")):
        parsed = urlparse(referer)
        if parsed.scheme and parsed.netloc:
            return f"{parsed.scheme}://{parsed.netloc}"
    fwd_host = request.headers.get("x-forwarded-host")
    fwd_proto = request.headers.get("x-forwarded-proto") or ("https" if request.url.scheme == "https" else "http")
    if fwd_host:
        return f"{fwd_proto}://{fwd_host}"
    host = request.headers.get("host", "127.0.0.1:8000")
    scheme = "https" if request.url.scheme == "https" else "http"
    return f"{scheme}://{host}"


async def _ensure_dcr_client(provider: str, redirect_uri: str) -> dict[str, str]:
    cached = _DCR_CLIENT_CACHE.get((provider, redirect_uri))
    if cached and cached.get("client_id"):
        return cached
    cfg = OAUTH_PROVIDER_CONFIG[provider]
    client = _get_http_client()
    dcr_resp = await client.post(
        cfg["register_url"],
        json={
            "client_name": "Twiggy Genie",
            "redirect_uris": [redirect_uri],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
        },
    )
    if dcr_resp.status_code >= 400:
        raise HTTPException(
            status_code=400,
            detail={
                "error": f"{provider.upper()}_DCR_FAILED",
                "message": f"{cfg['name']} registration returned {dcr_resp.status_code}: {dcr_resp.text}",
            },
        )
    data = dcr_resp.json()
    client_id = data.get("client_id", "")
    if not client_id:
        raise HTTPException(status_code=400, detail={"error": "MISSING_CLIENT_ID", "message": "DCR did not return client_id"})
    entry = {
        "client_id": client_id,
        "client_secret": str(data.get("client_secret") or ""),
    }
    _DCR_CLIENT_CACHE[(provider, redirect_uri)] = entry
    return entry


async def warm_external_oauth_clients() -> None:
    """Best-effort startup warm-up so Connect Zomato responds immediately."""
    origins = ["http://127.0.0.1:5173", "http://localhost:5173", "http://127.0.0.1:8000"]
    tasks = [
        _ensure_dcr_client("zomato", f"{origin}/callback")
        for origin in origins
    ]
    await asyncio.gather(*tasks, return_exceptions=True)


async def _post_token_endpoint(provider: str, payload: dict[str, Any]) -> httpx.Response:
    cfg = OAUTH_PROVIDER_CONFIG[provider]
    client = _get_http_client()
    if cfg.get("token_content_type") == "form":
        return await client.post(cfg["token_url"], data=payload)
    return await client.post(cfg["token_url"], json=payload)


def _fernet() -> Fernet:
    secret = get_settings().jwt_secret.encode("utf-8")
    key = base64.urlsafe_b64encode(hashlib.sha256(secret).digest())
    return Fernet(key)


def encrypt_token(raw: str) -> str:
    return _fernet().encrypt(raw.encode("utf-8")).decode("ascii")


def decrypt_token(enc: str) -> str:
    return _fernet().decrypt(enc.encode("ascii")).decode("utf-8")


def _generate_pkce_pair() -> tuple[str, str]:
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode("ascii")
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest())
        .rstrip(b"=")
        .decode("ascii")
    )
    return verifier, challenge


def _save_user_external_tokens(
    db: Session,
    user_id: str,
    provider: str,
    access_token: str,
    refresh_token: str,
    expires_in: int,
    client_id: str = "",
    scope: str = "mcp:tools",
) -> ExternalMcpToken:
    expires_at = datetime.now(timezone.utc) + timedelta(seconds=max(60, int(expires_in or 432000)))
    row = (
        db.query(ExternalMcpToken)
        .filter(ExternalMcpToken.user_id == user_id, ExternalMcpToken.provider == provider)
        .first()
    )
    if row:
        row.access_token_enc = encrypt_token(access_token)
        if refresh_token:
            row.refresh_token_enc = encrypt_token(refresh_token)
        if client_id:
            row.client_id = client_id
        row.scope = scope
        row.expires_at = expires_at
    else:
        row = ExternalMcpToken(
            user_id=user_id,
            provider=provider,
            access_token_enc=encrypt_token(access_token),
            refresh_token_enc=encrypt_token(refresh_token or access_token),
            client_id=client_id,
            scope=scope,
            expires_at=expires_at,
        )
        db.add(row)

    db.commit()
    db.refresh(row)
    return row


async def refresh_external_token(db: Session, user_id: str, provider: str) -> str | None:
    """Refresh access_token using rotating refresh_token; discard old refresh token on success."""
    cfg = OAUTH_PROVIDER_CONFIG.get(provider)
    if not cfg:
        return None
    row = (
        db.query(ExternalMcpToken)
        .filter(ExternalMcpToken.user_id == user_id, ExternalMcpToken.provider == provider)
        .first()
    )
    if not row:
        return None
    try:
        current_refresh = decrypt_token(row.refresh_token_enc)
    except Exception:
        db.delete(row)
        db.commit()
        return None

    payload: dict[str, Any] = {
        "grant_type": "refresh_token",
        "refresh_token": current_refresh,
    }
    if row.client_id:
        payload["client_id"] = row.client_id

    try:
        resp = await _post_token_endpoint(provider, payload)
        if resp.status_code >= 400:
            db.delete(row)
            db.commit()
            return None
        data = resp.json()
        new_access = data.get("access_token")
        new_refresh = data.get("refresh_token") or current_refresh
        if not new_access:
            return None
        _save_user_external_tokens(
            db=db,
            user_id=user_id,
            provider=provider,
            access_token=new_access,
            refresh_token=new_refresh,
            expires_in=int(data.get("expires_in", 432000)),
            client_id=row.client_id,
            scope=data.get("scope", row.scope),
        )
        return new_access
    except Exception:
        return None


async def get_valid_external_access_token(db: Session, user: User, provider: str) -> str | None:
    """Return a valid per-user access token for external MCP providers, proactively refreshing when <= 60s remain."""
    row = (
        db.query(ExternalMcpToken)
        .filter(ExternalMcpToken.user_id == user.id, ExternalMcpToken.provider == provider)
        .first()
    )
    if not row:
        return None
    now = datetime.now(timezone.utc)
    if ensure_utc(row.expires_at) <= now + timedelta(seconds=60):
        return await refresh_external_token(db, user.id, provider)
    try:
        return decrypt_token(row.access_token_enc)
    except Exception:
        db.delete(row)
        db.commit()
        return None


ZOMATO_MANIFEST: dict[str, Any] = {
    "name": "Zomato MCP Server",
    "url": "https://mcp-server.zomato.com/mcp",
    "type": "http",
    "repo": "https://github.com/Zomato/mcp-server-manifest",
    "supported_features": [
        "Restaurant Discovery - Find nearby restaurants based on your location and preferences.",
        "Menu Browsing - Browse through detailed menus with prices, descriptions, and ratings.",
        "Cart Creation - Add items to your cart and customize orders with ease.",
        "Food Ordering - Place orders seamlessly with order tracking support.",
        "QR code payment - Complete secure payments using QR code integration.",
    ],
    "whitelisted_redirect_uris": [
        "claude://claude.ai/settings/connectors",
        "https://chatgpt.com/connector_platform_oauth_redirect",
        "https://claude.ai/api/mcp/auth_callback",
        "https://insiders.vscode.dev/redirect",
        "https://oauth.pstmn.io/v1/callback",
        "https://vscode.dev/redirect",
    ],
    "example_prompts": [
        "Show me the best rated restaurants near me",
        "Find pizza places within 3km",
        "Show me vegan restaurants in my area",
        "Add 2 margherita pizzas from dominoz to my cart",
        "Order my usual coffee",
        "Reorder from my last order",
        "Order butter chicken with naan from a nearby restaurant",
    ],
    "install_configs": {
        "claude_desktop": {
            "mcpServers": {
                "zomato-mcp": {
                    "command": "npx",
                    "args": ["mcp-remote", "https://mcp-server.zomato.com/mcp"],
                }
            }
        },
        "vscode": {
            "servers": {
                "zomato-mcp-server": {
                    "url": "https://mcp-server.zomato.com/mcp",
                    "type": "http",
                }
            }
        },
    },
    "disclaimer": (
        "For testing purposes only. Zomato is not allowing third-party apps to be built on top "
        "of Zomato MCP without approval and disclaims liabilities from erroneous/non-functional integration."
    ),
}


@router.get("/api/zomato/manifest")
def get_zomato_manifest():
    return ZOMATO_MANIFEST


@router.get("/api/oauth/{provider}/status")
def external_connection_status(
    provider: Literal["zomato"],
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    row = (
        db.query(ExternalMcpToken)
        .filter(ExternalMcpToken.user_id == current_user.id, ExternalMcpToken.provider == provider)
        .first()
    )
    if not row:
        return {"provider": provider, "connected": False}
    return {
        "provider": provider,
        "connected": True,
        "expires_at": ensure_utc(row.expires_at).isoformat(),
        "scope": row.scope,
    }


@router.post("/api/oauth/{provider}/disconnect")
async def disconnect_external_provider(
    provider: Literal["zomato"],
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    cfg = OAUTH_PROVIDER_CONFIG[provider]
    row = (
        db.query(ExternalMcpToken)
        .filter(ExternalMcpToken.user_id == current_user.id, ExternalMcpToken.provider == provider)
        .first()
    )
    if row:
        if cfg["logout_url"]:
            try:
                tok = decrypt_token(row.access_token_enc)
                async with httpx.AsyncClient(timeout=5.0) as client:
                    await client.post(cfg["logout_url"], headers={"Authorization": f"Bearer {tok}"})
            except Exception:
                pass
        db.delete(row)
    db.commit()
    return {"provider": provider, "connected": False}


@router.get("/api/oauth/{provider}/start")
async def start_external_oauth(
    provider: Literal["zomato"],
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Initiate backend-managed OAuth 2.1 + PKCE with DB-persisted, user-bound state."""
    cfg = OAUTH_PROVIDER_CONFIG[provider]
    public_origin = _resolve_public_origin(request)
    # Zomato's OAuth consent screen requires exact `/callback` path on localhost/127.0.0.1
    redirect_uri = f"{public_origin}/callback"

    verifier, challenge = _generate_pkce_pair()
    nonce = secrets.token_urlsafe(24)
    state = _sign_state_token(nonce, provider, current_user.id)

    try:
        dcr_client = await _ensure_dcr_client(provider, redirect_uri)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail={"error": "OAUTH_UNREACHABLE", "message": str(exc)})

    client_id = dcr_client["client_id"]
    client_secret = dcr_client.get("client_secret", "")

    now = datetime.now(timezone.utc)
    db.query(OAuthState).filter(OAuthState.expires_at < now).delete()
    db.add(
        OAuthState(
            state=state,
            provider=provider,
            user_id=current_user.id,
            code_verifier=verifier,
            redirect_uri=redirect_uri,
            public_origin=public_origin,
            client_id=client_id,
            client_secret=client_secret,
            used=False,
            expires_at=now + timedelta(seconds=OAUTH_STATE_TTL_SECONDS),
        )
    )
    db.commit()

    params = urlencode(
        {
            "response_type": "code",
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "state": state,
            "scope": "mcp:tools",
        }
    )
    return {
        "provider": provider,
        "authorize_url": f"{cfg['authorize_url']}?{params}",
        "state": state,
        "client_id": client_id,
        "redirect_uri": redirect_uri,
    }


@router.get("/callback", response_class=HTMLResponse)
async def zomato_root_callback(code: str, state: str):
    """Root /callback route required by Zomato's OAuth consent allowlist."""
    return await external_oauth_callback(provider="zomato", code=code, state=state)


@router.get("/api/oauth/{provider}/callback", response_class=HTMLResponse)
async def external_oauth_callback(
    provider: Literal["zomato"],
    code: str,
    state: str,
):
    """Exchange authorization code + PKCE verifier in backend using DB-bound state -> user_id."""
    cfg = OAUTH_PROVIDER_CONFIG[provider]
    now = datetime.now(timezone.utc)

    with SessionLocal() as db:
        row = db.query(OAuthState).filter(OAuthState.state == state).first()
        if (
            not row
            or row.used
            or row.provider != provider
            or ensure_utc(row.expires_at) < now
            or not _verify_state_signature(state, provider, row.user_id)
        ):
            return HTMLResponse("<h3>Invalid or expired OAuth state. Please start login again.</h3>", status_code=400)

        row.used = True
        db.commit()
        user_id = row.user_id
        code_verifier = row.code_verifier
        client_id = row.client_id
        client_secret = row.client_secret
        redirect_uri = row.redirect_uri
        public_origin = row.public_origin

    token_payload: dict[str, Any] = {
        "grant_type": "authorization_code",
        "code": code,
        "code_verifier": code_verifier,
        "client_id": client_id,
        "redirect_uri": redirect_uri,
    }
    if client_secret:
        token_payload["client_secret"] = client_secret

    tok_resp = await _post_token_endpoint(provider, token_payload)
    if tok_resp.status_code >= 400:
        return HTMLResponse(f"<h3>{cfg['name']} OAuth token exchange failed: {tok_resp.text}</h3>", status_code=400)

    token_data = tok_resp.json()
    access_token = token_data.get("access_token", "")
    refresh_token = token_data.get("refresh_token", "")
    expires_in = int(token_data.get("expires_in", 432000))
    scope = token_data.get("scope", "mcp:tools")

    if not access_token:
        return HTMLResponse(f"<h3>{cfg['name']} did not return an access_token.</h3>", status_code=400)

    with SessionLocal() as db:
        _save_user_external_tokens(
            db=db,
            user_id=user_id,
            provider=provider,
            access_token=access_token,
            refresh_token=refresh_token,
            expires_in=expires_in,
            client_id=client_id,
            scope=scope,
        )

    app_return_url = f"{public_origin}/?oauth_connected={provider}"
    safe_payload = json.dumps({"type": "provider_connected", "provider": provider, "connected": True})
    return HTMLResponse(
        f"""<!doctype html><html><body style="font-family:Segoe UI,sans-serif;padding:28px;background:#F5F7FA;color:#0F172A;">
        <div style="max-width:420px;margin:40px auto;background:#fff;border:1px solid #E2E8F0;border-radius:12px;padding:24px;">
          <h3 style="margin:0 0 8px;color:#107C10;">✓ {cfg['name']} connected</h3>
          <p style="margin:0;font-size:14px;color:#475569;">
            Your {cfg['name']} session is saved securely. You can close this tab and return to Twiggy Genie.
          </p>
        </div>
        <script>
          try {{
            const bc = new BroadcastChannel("twiggy_oauth");
            bc.postMessage({safe_payload});
            bc.close();
          }} catch (e) {{}}
          if (window.opener && !window.opener.closed) {{
            window.opener.postMessage({safe_payload}, "*");
            window.close();
          }} else if (window.localStorage && window.localStorage.getItem("twiggy_token")) {{
            window.location.replace({json.dumps(app_return_url)});
          }}
        </script>
        </body></html>"""
    )
