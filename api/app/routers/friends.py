"""Friendships and user lookup by user_id or username."""
import uuid
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from ..auth import require_user
from ..db import dict_one, dict_rows, get_db

router = APIRouter(prefix="/api/friends", tags=["friends"])


class FriendRequestCreate(BaseModel):
    target_user_id: Optional[str] = None
    username: Optional[str] = None


class FriendRespondRequest(BaseModel):
    action: Literal["accept", "decline", "block"]


@router.get("/lookup")
def lookup_users(q: str = Query(min_length=1, max_length=64), user: dict = Depends(require_user)):
    """Search active users by exact UUID user_id or username/display_name."""
    term = q.strip()
    is_uuid = False
    try:
        uuid.UUID(term)
        is_uuid = True
    except ValueError:
        pass

    with get_db() as conn:
        with conn.cursor() as cur:
            if is_uuid:
                cur.execute(
                    """
                    SELECT id::text, username, display_name, avatar_url
                    FROM imap.users
                    WHERE id = %s::uuid AND is_active = TRUE AND id <> %s::uuid
                    """,
                    (term, user["id"]),
                )
            else:
                like = f"%{term.lower().lstrip('@')}%"
                cur.execute(
                    """
                    SELECT id::text, username, display_name, avatar_url
                    FROM imap.users
                    WHERE (lower(username) LIKE %s OR lower(display_name) LIKE %s)
                      AND is_active = TRUE AND id <> %s::uuid
                    ORDER BY username
                    LIMIT 15
                    """,
                    (like, like, user["id"]),
                )
            return {"users": dict_rows(cur)}


@router.get("")
def list_friends(user: dict = Depends(require_user)):
    """Return accepted friends plus incoming and outgoing pending requests."""
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT f.id::text AS friendship_id, f.status, f.requester_id::text, f.addressee_id::text,
                       u.id::text AS friend_id, u.username, u.display_name, u.avatar_url,
                       (f.requester_id = %s::uuid) AS is_outgoing
                FROM imap.friendships f
                JOIN imap.users u
                  ON u.id = CASE WHEN f.requester_id = %s::uuid THEN f.addressee_id ELSE f.requester_id END
                WHERE (f.requester_id = %s::uuid OR f.addressee_id = %s::uuid)
                  AND f.status <> 'blocked'
                ORDER BY f.status ASC, u.display_name ASC
                """,
                (user["id"], user["id"], user["id"], user["id"]),
            )
            rows = dict_rows(cur)
    return {
        "accepted": [r for r in rows if r["status"] == "accepted"],
        "incoming": [r for r in rows if r["status"] == "pending" and not r["is_outgoing"]],
        "outgoing": [r for r in rows if r["status"] == "pending" and r["is_outgoing"]],
    }


@router.post("/request", status_code=201)
def send_friend_request(payload: FriendRequestCreate, user: dict = Depends(require_user)):
    """Send a friend request by target_user_id or username."""
    if not payload.target_user_id and not payload.username:
        raise HTTPException(status_code=400, detail="Cần nhập user_id hoặc username.")

    with get_db() as conn:
        with conn.cursor() as cur:
            if payload.target_user_id:
                cur.execute(
                    "SELECT id::text, username, display_name FROM imap.users WHERE id = %s::uuid AND is_active = TRUE",
                    (payload.target_user_id,),
                )
            else:
                cur.execute(
                    "SELECT id::text, username, display_name FROM imap.users WHERE username = %s AND is_active = TRUE",
                    (payload.username.strip().lower().lstrip("@"),),
                )
            target = dict_one(cur)
            if not target:
                raise HTTPException(status_code=404, detail="Không tìm thấy người dùng.")
            if target["id"] == user["id"]:
                raise HTTPException(status_code=400, detail="Không thể tự kết bạn với chính mình.")

            cur.execute(
                """
                SELECT id::text, status, requester_id::text
                FROM imap.friendships
                WHERE LEAST(requester_id, addressee_id) = LEAST(%s::uuid, %s::uuid)
                  AND GREATEST(requester_id, addressee_id) = GREATEST(%s::uuid, %s::uuid)
                """,
                (user["id"], target["id"], user["id"], target["id"]),
            )
            existing = dict_one(cur)
            if existing:
                if existing["status"] == "accepted":
                    raise HTTPException(status_code=409, detail="Hai bạn đã kết bạn rồi.")
                if existing["status"] == "blocked":
                    raise HTTPException(status_code=403, detail="Không thể gửi lời mời kết bạn.")
                if existing["requester_id"] != user["id"]:
                    # Mutual request -> auto-accept!
                    cur.execute(
                        "UPDATE imap.friendships SET status = 'accepted' WHERE id = %s::uuid",
                        (existing["id"],),
                    )
                    return {"friendship_id": existing["id"], "status": "accepted", "friend": target}
                raise HTTPException(status_code=409, detail="Đã gửi lời mời kết bạn trước đó.")

            cur.execute(
                """
                INSERT INTO imap.friendships (requester_id, addressee_id, status)
                VALUES (%s::uuid, %s::uuid, 'pending')
                RETURNING id::text AS friendship_id, status
                """,
                (user["id"], target["id"]),
            )
            created = dict_one(cur)
            created["friend"] = target
            return created


@router.post("/{friendship_id}/respond")
def respond_friend_request(
    friendship_id: str, payload: FriendRespondRequest, user: dict = Depends(require_user)
):
    """Accept, decline, or block an incoming friend request."""
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id::text, requester_id::text, addressee_id::text, status
                FROM imap.friendships
                WHERE id = %s::uuid
                """,
                (friendship_id,),
            )
            row = dict_one(cur)
            if not row or (row["addressee_id"] != user["id"] and row["requester_id"] != user["id"]):
                raise HTTPException(status_code=404, detail="Không tìm thấy lời mời kết bạn.")

            if payload.action == "accept":
                if row["addressee_id"] != user["id"]:
                    raise HTTPException(status_code=403, detail="Chỉ người nhận mới có thể chấp nhận.")
                cur.execute("UPDATE imap.friendships SET status = 'accepted' WHERE id = %s::uuid", (friendship_id,))
                return {"ok": True, "status": "accepted"}
            if payload.action == "decline":
                cur.execute("DELETE FROM imap.friendships WHERE id = %s::uuid", (friendship_id,))
                return {"ok": True, "status": "declined"}

            cur.execute("UPDATE imap.friendships SET status = 'blocked' WHERE id = %s::uuid", (friendship_id,))
            return {"ok": True, "status": "blocked"}


@router.delete("/{friendship_id}")
def remove_friendship(friendship_id: str, user: dict = Depends(require_user)):
    """Remove an existing friendship or cancel an outgoing request."""
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                DELETE FROM imap.friendships
                WHERE id = %s::uuid AND (requester_id = %s::uuid OR addressee_id = %s::uuid)
                RETURNING id
                """,
                (friendship_id, user["id"], user["id"]),
            )
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Không tìm thấy kết nối bạn bè.")
    return {"ok": True}
