"""Saved map layers (destination filter presets and origin sets)."""
import json
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..auth import get_current_user, require_user
from ..db import dict_one, dict_rows, get_db

router = APIRouter(prefix="/api/layers", tags=["layers"])


class LayerCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    layer_type: Literal["destination_filter", "origin_set"]
    config: dict = Field(default_factory=dict)
    is_pinned: bool = True
    sort_order: int = 0


@router.get("")
def list_layers(user: Optional[dict] = Depends(get_current_user)):
    """Return saved layers for the signed-in user (or admin demo presets if anonymous)."""
    with get_db() as conn:
        with conn.cursor() as cur:
            if user:
                cur.execute(
                    """
                    SELECT id::text, owner_id::text, name, layer_type, config, is_pinned, sort_order
                    FROM imap.map_layers
                    WHERE owner_id = %s::uuid
                    ORDER BY is_pinned DESC, sort_order ASC, created_at ASC
                    """,
                    (user["id"],),
                )
            else:
                cur.execute(
                    """
                    SELECT l.id::text, l.owner_id::text, l.name, l.layer_type, l.config, l.is_pinned, l.sort_order
                    FROM imap.map_layers l
                    JOIN imap.users u ON u.id = l.owner_id
                    WHERE u.username = 'admin' AND l.is_pinned = TRUE
                    ORDER BY l.sort_order ASC
                    """
                )
            return {"layers": dict_rows(cur)}


@router.post("", status_code=201)
def create_layer(payload: LayerCreate, user: dict = Depends(require_user)):
    """Save a destination filter preset or origin set for the current user."""
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO imap.map_layers (owner_id, name, layer_type, config, is_pinned, sort_order)
                VALUES (%s::uuid, %s, %s, %s::jsonb, %s, %s)
                RETURNING id::text, owner_id::text, name, layer_type, config, is_pinned, sort_order
                """,
                (user["id"], payload.name.strip(), payload.layer_type, json.dumps(payload.config), payload.is_pinned, payload.sort_order),
            )
            return dict_one(cur)


@router.delete("/{layer_id}")
def delete_layer(layer_id: str, user: dict = Depends(require_user)):
    """Delete a saved map layer owned by the current user."""
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM imap.map_layers WHERE id = %s::uuid AND owner_id = %s::uuid RETURNING id",
                (layer_id, user["id"]),
            )
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Không tìm thấy layer.")
    return {"ok": True}
