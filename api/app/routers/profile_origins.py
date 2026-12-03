"""Private profile departure points and explicit friend grants."""
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..auth import require_user
from ..db import dict_one, dict_rows, get_db

router = APIRouter(prefix="/api/profile-origins", tags=["profile origins"])

FRIENDS_SQL = """
    EXISTS (SELECT FROM imap.friendships f WHERE f.status = 'accepted'
        AND ((f.requester_id = {owner} AND f.addressee_id = {friend})
          OR (f.addressee_id = {owner} AND f.requester_id = {friend})))
"""


class OriginInput(BaseModel):
    label: str = Field(min_length=1, max_length=100)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    is_default: bool = False


@router.get("")
def list_origins(user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        cur.execute("""
            SELECT o.id::text, o.label, o.lat, o.lng, o.is_default,
                   COALESCE(json_agg(json_build_object('id', u.id, 'name', u.display_name))
                            FILTER (WHERE u.id IS NOT NULL), '[]') AS grants
            FROM imap.profile_origins o
            LEFT JOIN imap.profile_origin_grants g ON g.origin_id = o.id
            LEFT JOIN imap.users u ON u.id = g.user_id AND
            """ + FRIENDS_SQL.format(owner="o.owner_id", friend="u.id") + """
            WHERE o.owner_id = %s GROUP BY o.id ORDER BY o.is_default DESC, o.label
            """, (user["id"],))
        mine = dict_rows(cur)
        cur.execute("""
            SELECT o.id::text, o.owner_id::text, o.label, o.lat, o.lng, u.display_name
            FROM imap.profile_origins o
            JOIN imap.profile_origin_grants g ON g.origin_id = o.id
            JOIN imap.users u ON u.id = o.owner_id
            WHERE g.user_id = %(user)s AND
            """ + FRIENDS_SQL.format(owner="o.owner_id", friend="g.user_id") + " ORDER BY u.display_name, o.label",
            {"user": user["id"]})
        return {"origins": mine, "shared": dict_rows(cur)}


def _save_origin(cur, user_id, payload, origin_id=None):
    cur.execute("SELECT id FROM imap.users WHERE id = %s FOR UPDATE", (user_id,))
    if payload.is_default:
        cur.execute("UPDATE imap.profile_origins SET is_default = false WHERE owner_id = %s", (user_id,))
    values = (payload.label.strip(), payload.lat, payload.lng, payload.is_default, user_id)
    if not values[0]:
        raise HTTPException(422, "Cần nhập tên mốc.")
    if origin_id is None:
        cur.execute("""
            INSERT INTO imap.profile_origins (label, lat, lng, is_default, owner_id)
            VALUES (%s, %s, %s, %s, %s) RETURNING id::text
            """, values)
    else:
        cur.execute("""
            UPDATE imap.profile_origins SET label = %s, lat = %s, lng = %s, is_default = %s
            WHERE owner_id = %s AND id = %s RETURNING id::text
            """, (*values, origin_id))
    origin = dict_one(cur)
    if not origin:
        raise HTTPException(404, "Không tìm thấy mốc.")
    return origin


@router.post("", status_code=201)
def create_origin(payload: OriginInput, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        return _save_origin(cur, user["id"], payload)


@router.put("/{origin_id}")
def update_origin(origin_id: UUID, payload: OriginInput, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        return _save_origin(cur, user["id"], payload, origin_id)


@router.delete("/{origin_id}")
def delete_origin(origin_id: UUID, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        cur.execute("DELETE FROM imap.profile_origins WHERE id = %s AND owner_id = %s", (origin_id, user["id"]))
    return {"ok": True}


@router.put("/{origin_id}/grants/{friend_id}")
def grant_origin(origin_id: UUID, friend_id: UUID, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        cur.execute("""
            SELECT id FROM imap.profile_origins o WHERE o.id = %(origin)s AND o.owner_id = %(owner)s AND
            """ + FRIENDS_SQL.format(owner="o.owner_id", friend="%(friend)s::uuid"),
            {"origin": origin_id, "owner": user["id"], "friend": friend_id})
        if not cur.fetchone():
            raise HTTPException(404, "Cần chọn mốc của bạn và một người đã kết bạn.")
        cur.execute("INSERT INTO imap.profile_origin_grants VALUES (%s, %s) ON CONFLICT DO NOTHING",
                    (origin_id, friend_id))
    return {"ok": True}


@router.delete("/{origin_id}/grants/{friend_id}")
def revoke_origin(origin_id: UUID, friend_id: UUID, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        cur.execute("""
            DELETE FROM imap.profile_origin_grants g USING imap.profile_origins o
            WHERE g.origin_id = o.id AND o.owner_id = %s AND g.origin_id = %s AND g.user_id = %s
            """, (user["id"], origin_id, friend_id))
    return {"ok": True}
