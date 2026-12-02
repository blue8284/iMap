"""Tags management endpoints."""
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..auth import get_current_user, require_user
from ..db import dict_one, dict_rows, get_db
from ..helpers import slugify_tag

router = APIRouter(prefix="/api/tags", tags=["tags"])


class TagCreate(BaseModel):
    label: str = Field(min_length=1, max_length=48)
    group_kind: Literal["category", "vibe", "occasion", "custom"] = "custom"
    color: str = Field(default="#6366f1", pattern=r"^#[0-9a-fA-F]{6}$")
    icon: str = Field(default="tag", max_length=24)


@router.get("")
def list_tags(user: Optional[dict] = Depends(get_current_user)):
    """List system preset tags and the current user's custom tags."""
    user_id = user["id"] if user else None
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT t.id::text, t.owner_id::text, t.slug, t.label, t.group_kind, t.color, t.icon,
                       COUNT(pt.place_id) AS place_count
                FROM imap.tags t
                LEFT JOIN imap.place_tags pt ON pt.tag_id = t.id
                WHERE t.owner_id IS NULL OR (%s::uuid IS NOT NULL AND t.owner_id = %s::uuid)
                GROUP BY t.id
                ORDER BY (t.owner_id IS NOT NULL), t.group_kind, t.label
                """,
                (user_id, user_id),
            )
            return {"tags": dict_rows(cur)}


@router.post("", status_code=201)
def create_tag(payload: TagCreate, user: dict = Depends(require_user)):
    """Create a custom tag owned by the current user."""
    slug = slugify_tag(payload.label)
    if not slug:
        raise HTTPException(status_code=400, detail="Tên tag không hợp lệ.")
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO imap.tags (owner_id, slug, label, group_kind, color, icon)
                VALUES (%s::uuid, %s, %s, %s, %s, %s)
                ON CONFLICT (COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid), slug)
                DO UPDATE SET label = EXCLUDED.label, color = EXCLUDED.color
                RETURNING id::text, owner_id::text, slug, label, group_kind, color, icon
                """,
                (user["id"], slug, payload.label.strip(), payload.group_kind, payload.color, payload.icon),
            )
            return dict_one(cur)


@router.delete("/{tag_id}")
def delete_tag(tag_id: str, user: dict = Depends(require_user)):
    """Delete a user-owned custom tag (system tags cannot be deleted here)."""
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM imap.tags WHERE id = %s::uuid AND owner_id = %s::uuid RETURNING id",
                (tag_id, user["id"]),
            )
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Không tìm thấy tag cá nhân để xóa.")
    return {"ok": True}
