"""Authentication endpoints using HttpOnly cookie sessions."""
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

from .. import config
from ..auth import create_session, get_current_user, hash_secret, hash_token, is_https_request, require_user, verify_secret
from ..db import dict_one, get_db

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginRequest(BaseModel):
    username: str = Field(min_length=3, max_length=32)
    passcode: str = Field(min_length=3, max_length=64)


class UpdatePasscodeRequest(BaseModel):
    current_passcode: str = Field(min_length=3, max_length=64)
    new_passcode: str = Field(min_length=4, max_length=64)


@router.get("/me")
def me(user: dict | None = Depends(get_current_user)):
    """Return current signed-in user profile and auth capabilities."""
    return {
        "signed_in": user is not None,
        "user": user,
        "google_oauth_enabled": False,
    }


@router.post("/login")
def login(payload: LoginRequest, request: Request, response: Response):
    """Verify username + passcode and issue an HttpOnly session cookie."""
    username = payload.username.strip().lower()
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, username, display_name, email, avatar_url, auth_provider, role, passcode_hash, is_active
                FROM imap.users
                WHERE username = %s
                """,
                (username,),
            )
            row = dict_one(cur)
            if not row or not row["is_active"] or not verify_secret(payload.passcode, row["passcode_hash"]):
                raise HTTPException(status_code=401, detail="Sai tên đăng nhập hoặc passcode.")
            raw_token, expires_at = create_session(cur, row["id"])

    response.set_cookie(
        key=config.COOKIE_NAME,
        value=raw_token,
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
        max_age=config.SESSION_DAYS * 86400,
        path="/",
    )
    return {
        "signed_in": True,
        "expires_at": expires_at.isoformat(),
        "user": {
            "id": str(row["id"]),
            "username": row["username"],
            "display_name": row["display_name"],
            "email": row["email"],
            "avatar_url": row["avatar_url"],
            "auth_provider": row["auth_provider"],
            "role": row["role"],
        },
    }


@router.post("/logout")
def logout(request: Request, response: Response):
    """Invalidate the active session cookie in PostgreSQL and clear it on the client."""
    token = request.cookies.get(config.COOKIE_NAME)
    if token:
        with get_db() as conn:
            with conn.cursor() as cur:
                cur.execute("DELETE FROM imap.user_sessions WHERE token_hash = %s", (hash_token(token),))
    response.delete_cookie(key=config.COOKIE_NAME, path="/")
    return {"ok": True}


@router.post("/passcode")
def update_passcode(payload: UpdatePasscodeRequest, user: dict = Depends(require_user)):
    """Allow an authenticated user to change their passcode."""
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT passcode_hash FROM imap.users WHERE id = %s::uuid", (user["id"],))
            row = dict_one(cur)
            if not row or not verify_secret(payload.current_passcode, row["passcode_hash"]):
                raise HTTPException(status_code=400, detail="Passcode hiện tại không đúng.")
            cur.execute(
                "UPDATE imap.users SET passcode_hash = %s WHERE id = %s::uuid",
                (hash_secret(payload.new_passcode), user["id"]),
            )
    return {"ok": True}
