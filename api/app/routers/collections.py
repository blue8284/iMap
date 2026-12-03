"""Named, fixed lists of place references with explicit viewer access."""
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..auth import require_user
from ..db import dict_one, dict_rows, get_db
from ..helpers import build_visibility_clause

router = APIRouter(prefix="/api/collections", tags=["collections"])


class CollectionInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    place_ids: list[UUID] = Field(default_factory=list, max_length=5000)


class ViewerInput(BaseModel):
    username: str = Field(min_length=1, max_length=64)


def _require_collection(cur, collection_id, user_id, owner_only=False):
    cur.execute("""
        SELECT c.id::text, c.owner_id::text, c.name, (c.owner_id = %(user)s::uuid) AS is_owner
        FROM imap.collections c
        WHERE c.id = %(id)s AND (c.owner_id = %(user)s::uuid OR EXISTS (
            SELECT FROM imap.collection_viewers v WHERE v.collection_id = c.id AND v.user_id = %(user)s::uuid
        ))
        """ + (" FOR UPDATE" if owner_only else ""), {"id": collection_id, "user": user_id})
    collection = dict_one(cur)
    if not collection:
        raise HTTPException(404, "Không tìm thấy bộ sưu tập.")
    if owner_only and not collection["is_owner"]:
        raise HTTPException(403, "Chỉ chủ bộ sưu tập mới có quyền sửa.")
    return collection


def _save_places(cur, collection_id, owner_id, place_ids):
    ids = list(dict.fromkeys(place_ids))
    visibility, params = build_visibility_clause(owner_id, [])
    cur.execute(f"""
        SELECT p.id FROM imap.places p WHERE p.id = ANY(%s::uuid[]) AND
        ({visibility} OR EXISTS (SELECT FROM imap.collection_places cp
            WHERE cp.collection_id = %s AND cp.place_id = p.id))
        """, [ids, *params, collection_id])
    if len(cur.fetchall()) != len(ids):
        raise HTTPException(404, "Có địa điểm bạn không có quyền lưu.")
    cur.execute("DELETE FROM imap.collection_places WHERE collection_id = %s", (collection_id,))
    cur.execute("""
        INSERT INTO imap.collection_places (collection_id, place_id, position)
        SELECT %s, place_id, position FROM unnest(%s::uuid[]) WITH ORDINALITY AS p(place_id, position)
        """, (collection_id, ids))


@router.get("")
def list_collections(user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        cur.execute("""
            SELECT c.id::text, c.name, (c.owner_id = %(user)s::uuid) AS is_owner, u.display_name AS owner_name
            FROM imap.collections c JOIN imap.users u ON u.id = c.owner_id
            WHERE c.owner_id = %(user)s::uuid OR EXISTS (
                SELECT FROM imap.collection_viewers v WHERE v.collection_id = c.id AND v.user_id = %(user)s::uuid
            )
            ORDER BY c.created_at DESC
            """, {"user": user["id"]})
        return {"collections": dict_rows(cur)}


@router.post("", status_code=201)
def create_collection(payload: CollectionInput, user=Depends(require_user)):
    if not payload.name.strip():
        raise HTTPException(422, "Cần nhập tên bộ sưu tập.")
    with get_db() as conn, conn.cursor() as cur:
        cur.execute("INSERT INTO imap.collections (owner_id, name) VALUES (%s, %s) RETURNING id",
                    (user["id"], payload.name.strip()))
        collection_id = cur.fetchone()[0]
        _save_places(cur, collection_id, user["id"], payload.place_ids)
        return {"id": str(collection_id)}


@router.get("/{collection_id}")
def get_collection(collection_id: UUID, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        collection = _require_collection(cur, collection_id, user["id"])
        visibility, params = build_visibility_clause(collection["owner_id"], [])
        cur.execute(f"""
            SELECT CASE WHEN access.allowed OR %s THEN p.id::text END AS id,
                   CASE WHEN access.allowed THEN p.name ELSE 'Địa điểm không còn được chia sẻ' END AS name,
                   CASE WHEN access.allowed THEN p.lat END AS lat,
                   CASE WHEN access.allowed THEN p.lng END AS lng,
                   CASE WHEN access.allowed THEN p.address END AS address,
                   NOT access.allowed AS unavailable
            FROM imap.collection_places cp JOIN imap.places p ON p.id = cp.place_id
            CROSS JOIN LATERAL (SELECT COALESCE({visibility}, FALSE) AS allowed) access
            WHERE cp.collection_id = %s ORDER BY cp.position
            """, [collection["is_owner"], *params, collection_id])
        collection["places"] = dict_rows(cur)
        if collection["is_owner"]:
            cur.execute("""
                SELECT u.id::text, u.username, u.display_name
                FROM imap.collection_viewers v JOIN imap.users u ON u.id = v.user_id
                WHERE v.collection_id = %s ORDER BY u.username
                """, (collection_id,))
            collection["viewers"] = dict_rows(cur)
        return collection


@router.put("/{collection_id}")
def update_collection(collection_id: UUID, payload: CollectionInput, user=Depends(require_user)):
    if not payload.name.strip():
        raise HTTPException(422, "Cần nhập tên bộ sưu tập.")
    with get_db() as conn, conn.cursor() as cur:
        _require_collection(cur, collection_id, user["id"], True)
        _save_places(cur, collection_id, user["id"], payload.place_ids)
        cur.execute("UPDATE imap.collections SET name = %s WHERE id = %s", (payload.name.strip(), collection_id))
    return {"ok": True}


@router.delete("/{collection_id}")
def delete_collection(collection_id: UUID, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        _require_collection(cur, collection_id, user["id"], True)
        cur.execute("DELETE FROM imap.collections WHERE id = %s", (collection_id,))
    return {"ok": True}


@router.post("/{collection_id}/viewers", status_code=201)
def add_viewer(collection_id: UUID, payload: ViewerInput, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        _require_collection(cur, collection_id, user["id"], True)
        cur.execute("""
            SELECT id FROM imap.users WHERE username = %s AND is_active AND id <> %s
            """, (payload.username.strip().lower().lstrip("@"), user["id"]))
        target = cur.fetchone()
        if not target:
            raise HTTPException(404, "Không tìm thấy tài khoản người xem.")
        cur.execute("INSERT INTO imap.collection_viewers VALUES (%s, %s) ON CONFLICT DO NOTHING",
                    (collection_id, target[0]))
    return {"ok": True}


@router.delete("/{collection_id}/viewers/{viewer_id}")
def remove_viewer(collection_id: UUID, viewer_id: UUID, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        _require_collection(cur, collection_id, user["id"], True)
        cur.execute("DELETE FROM imap.collection_viewers WHERE collection_id = %s AND user_id = %s",
                    (collection_id, viewer_id))
    return {"ok": True}
