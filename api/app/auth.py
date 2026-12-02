"""Passcode hashing, session tokens, and FastAPI authentication dependencies."""
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import secrets
from typing import Optional

from fastapi import Depends, HTTPException, Request

from . import config
from .db import dict_one, get_db


def hash_secret(secret: str) -> str:
    """Hash a passcode or password using scrypt with a random 16-byte salt."""
    salt = secrets.token_hex(16)
    derived = hashlib.scrypt(secret.encode("utf-8"), salt=salt.encode("utf-8"), n=16384, r=8, p=1)
    return f"scrypt${salt}${derived.hex()}"


def verify_secret(secret: str, stored_hash: Optional[str]) -> bool:
    """Verify a plaintext passcode or password against a stored scrypt hash."""
    if not secret or not stored_hash:
        return False
    parts = stored_hash.split("$")
    if len(parts) != 3 or parts[0] != "scrypt":
        return False
    _, salt, expected_hex = parts
    derived = hashlib.scrypt(secret.encode("utf-8"), salt=salt.encode("utf-8"), n=16384, r=8, p=1)
    return hmac.compare_digest(derived.hex(), expected_hex)


def hash_token(token: str) -> str:
    """Return SHA-256 hex digest for session cookie storage."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_session(cur, user_id) -> tuple[str, datetime]:
    """Insert a new session row and return (raw_token, expires_at)."""
    raw_token = secrets.token_urlsafe(32)
    expires_at = datetime.now(timezone.utc) + timedelta(days=config.SESSION_DAYS)
    cur.execute(
        """
        INSERT INTO imap.user_sessions (user_id, token_hash, expires_at)
        VALUES (%s, %s, %s)
        """,
        (user_id, hash_token(raw_token), expires_at),
    )
    return raw_token, expires_at


def get_current_user(request: Request) -> Optional[dict]:
    """Resolve authenticated user from HttpOnly session cookie, or return None."""
    token = request.cookies.get(config.COOKIE_NAME)
    if not token:
        return None
    token_digest = hash_token(token)
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT u.id, u.username, u.display_name, u.email, u.avatar_url,
                       u.auth_provider, u.role, s.id AS session_id, s.expires_at
                FROM imap.user_sessions s
                JOIN imap.users u ON u.id = s.user_id
                WHERE s.token_hash = %s
                  AND s.expires_at > now()
                  AND u.is_active = TRUE
                """,
                (token_digest,),
            )
            user = dict_one(cur)
            if not user:
                return None
            cur.execute(
                "UPDATE imap.user_sessions SET last_seen_at = now() WHERE id = %s",
                (user["session_id"],),
            )
            user.pop("session_id", None)
            user.pop("expires_at", None)
            user["id"] = str(user["id"])
            return user


def require_user(user: Optional[dict] = Depends(get_current_user)) -> dict:
    """Ensure request has an authenticated user."""
    if not user:
        raise HTTPException(status_code=401, detail="Vui lòng đăng nhập để thực hiện thao tác này.")
    return user


def is_https_request(request: Request) -> bool:
    """Detect HTTPS directly or behind Cloudflare/Nginx proxy."""
    proto = request.headers.get("x-forwarded-proto", "")
    return config.COOKIE_SECURE or request.url.scheme == "https" or proto.split(",")[0].strip() == "https"
