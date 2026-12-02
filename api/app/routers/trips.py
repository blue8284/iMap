"""Trip management endpoints: trips, adding friends by user_id, shared origins, and stops."""
from datetime import date
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..auth import require_user
from ..db import dict_one, dict_rows, get_db

router = APIRouter(prefix="/api/trips", tags=["trips"])


class TripCreate(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=1000)
    start_date: Optional[date] = None
    end_date: Optional[date] = None


class TripPatch(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=120)
    description: Optional[str] = Field(default=None, max_length=1000)
    start_date: Optional[date] = None
    end_date: Optional[date] = None
    status: Optional[Literal["planning", "active", "completed"]] = None


class TripMemberAdd(BaseModel):
    user_id: Optional[str] = None
    username: Optional[str] = None
    role: Literal["editor", "viewer"] = "editor"


class TripMemberOriginPatch(BaseModel):
    origin_label: Optional[str] = Field(default=None, max_length=100)
    origin_lat: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    origin_lng: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    share_origin: bool = True


class TripOriginCreate(BaseModel):
    label: str = Field(min_length=1, max_length=120)
    lat: float = Field(ge=-90.0, le=90.0)
    lng: float = Field(ge=-180.0, le=180.0)
    day_number: Optional[int] = Field(default=None, ge=1, le=60)
    is_active: bool = True


class TripOriginPatch(BaseModel):
    label: Optional[str] = Field(default=None, min_length=1, max_length=120)
    is_active: Optional[bool] = None
    day_number: Optional[int] = Field(default=None, ge=1, le=60)


class TripStopCreate(BaseModel):
    place_id: str
    day_number: int = Field(default=1, ge=1, le=60)
    sort_order: Optional[int] = Field(default=None, ge=0)
    note: str = Field(default="", max_length=400)


class TripStopPatch(BaseModel):
    day_number: Optional[int] = Field(default=None, ge=1, le=60)
    sort_order: Optional[int] = Field(default=None, ge=0)
    note: Optional[str] = Field(default=None, max_length=400)


def _require_trip_membership(cur, trip_id: str, user_id: str, min_role: str = "viewer") -> dict:
    cur.execute(
        """
        SELECT t.id::text, t.owner_id::text, t.title, t.description, t.start_date, t.end_date, t.status,
               tm.role AS my_role
        FROM imap.trips t
        JOIN imap.trip_members tm ON tm.trip_id = t.id AND tm.user_id = %s::uuid
        WHERE t.id = %s::uuid
        """,
        (user_id, trip_id),
    )
    trip = dict_one(cur)
    if not trip:
        raise HTTPException(status_code=404, detail="Không tìm thấy Trip hoặc bạn không phải thành viên.")
    rank = {"viewer": 1, "editor": 2, "owner": 3}
    if rank[trip["my_role"]] < rank[min_role]:
        raise HTTPException(status_code=403, detail="Bạn không đủ quyền chỉnh sửa Trip này.")
    return trip


@router.get("")
def list_trips(user: dict = Depends(require_user)):
    """List all trips the user owns or participates in."""
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT t.id::text, t.owner_id::text, t.title, t.description, t.start_date, t.end_date,
                       t.status, tm.role AS my_role,
                       (SELECT COUNT(*) FROM imap.trip_members m WHERE m.trip_id = t.id) AS member_count,
                       (SELECT COUNT(*) FROM imap.trip_stops s WHERE s.trip_id = t.id) AS stop_count
                FROM imap.trips t
                JOIN imap.trip_members tm ON tm.trip_id = t.id AND tm.user_id = %s::uuid
                ORDER BY t.updated_at DESC
                """,
                (user["id"],),
            )
            return {"trips": dict_rows(cur)}


@router.post("", status_code=201)
def create_trip(payload: TripCreate, user: dict = Depends(require_user)):
    """Create a new trip and enroll the creator as owner."""
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO imap.trips (owner_id, title, description, start_date, end_date)
                VALUES (%s::uuid, %s, %s, %s, %s)
                RETURNING id::text, owner_id::text, title, description, start_date, end_date, status
                """,
                (user["id"], payload.title.strip(), payload.description.strip(), payload.start_date, payload.end_date),
            )
            trip = dict_one(cur)
            cur.execute(
                "INSERT INTO imap.trip_members (trip_id, user_id, role) VALUES (%s::uuid, %s::uuid, 'owner')",
                (trip["id"], user["id"]),
            )
            trip["my_role"] = "owner"
            return trip


@router.get("/{trip_id}")
def get_trip_detail(trip_id: str, user: dict = Depends(require_user)):
    """Fetch trip summary, members with shared origins, trip anchor origins, and stops."""
    with get_db() as conn:
        with conn.cursor() as cur:
            trip = _require_trip_membership(cur, trip_id, user["id"], "viewer")
            cur.execute(
                """
                SELECT tm.user_id::text, u.username, u.display_name, u.avatar_url,
                       tm.role, tm.origin_label, tm.origin_lat, tm.origin_lng, tm.share_origin,
                       (tm.user_id = %s::uuid) AS is_self
                FROM imap.trip_members tm
                JOIN imap.users u ON u.id = tm.user_id
                WHERE tm.trip_id = %s::uuid
                ORDER BY (tm.role = 'owner') DESC, u.display_name ASC
                """,
                (user["id"], trip_id),
            )
            members = dict_rows(cur)

            cur.execute(
                """
                SELECT id::text, label, lat, lng, day_number, is_active
                FROM imap.trip_origins
                WHERE trip_id = %s::uuid
                ORDER BY day_number NULLS LAST, created_at ASC
                """,
                (trip_id,),
            )
            origins = dict_rows(cur)

            cur.execute(
                """
                SELECT ts.id::text, ts.place_id::text, ts.day_number, ts.sort_order, ts.note,
                       ts.added_by::text, p.name, p.address, p.region_city, p.country_code,
                       p.lat, p.lng, p.status, p.rating,
                       COALESCE(
                           json_agg(
                               json_build_object('slug', t.slug, 'label', t.label, 'color', t.color)
                               ORDER BY t.label
                           ) FILTER (WHERE t.id IS NOT NULL),
                           '[]'::json
                       ) AS tags
                FROM imap.trip_stops ts
                JOIN imap.places p ON p.id = ts.place_id
                LEFT JOIN imap.place_tags pt ON pt.place_id = p.id
                LEFT JOIN imap.tags t ON t.id = pt.tag_id
                WHERE ts.trip_id = %s::uuid
                GROUP BY ts.id, p.id
                ORDER BY ts.day_number ASC, ts.sort_order ASC, ts.created_at ASC
                """,
                (trip_id,),
            )
            stops = dict_rows(cur)

    return {"trip": trip, "members": members, "origins": origins, "stops": stops}


@router.patch("/{trip_id}")
def update_trip(trip_id: str, payload: TripPatch, user: dict = Depends(require_user)):
    """Update trip metadata (owner only)."""
    with get_db() as conn:
        with conn.cursor() as cur:
            _require_trip_membership(cur, trip_id, user["id"], "owner")
            updates = payload.model_dump(exclude_unset=True)
            if updates:
                sets = [f"{k} = %s" for k in updates]
                vals = [v.strip() if isinstance(v, str) else v for v in updates.values()]
                vals.append(trip_id)
                cur.execute(f"UPDATE imap.trips SET {', '.join(sets)} WHERE id = %s::uuid", vals)
            return _require_trip_membership(cur, trip_id, user["id"], "owner")


@router.delete("/{trip_id}")
def delete_trip(trip_id: str, user: dict = Depends(require_user)):
    """Delete a trip (owner only)."""
    with get_db() as conn:
        with conn.cursor() as cur:
            _require_trip_membership(cur, trip_id, user["id"], "owner")
            cur.execute("DELETE FROM imap.trips WHERE id = %s::uuid", (trip_id,))
    return {"ok": True}


@router.post("/{trip_id}/members", status_code=201)
def add_trip_member(trip_id: str, payload: TripMemberAdd, user: dict = Depends(require_user)):
    """Add a friend or user to a trip by user_id or username (owner only)."""
    if not payload.user_id and not payload.username:
        raise HTTPException(status_code=400, detail="Cần nhập user_id hoặc username.")

    with get_db() as conn:
        with conn.cursor() as cur:
            _require_trip_membership(cur, trip_id, user["id"], "owner")
            if payload.user_id:
                cur.execute(
                    "SELECT id::text, username, display_name FROM imap.users WHERE id = %s::uuid AND is_active = TRUE",
                    (payload.user_id,),
                )
            else:
                cur.execute(
                    "SELECT id::text, username, display_name FROM imap.users WHERE username = %s AND is_active = TRUE",
                    (payload.username.strip().lower().lstrip("@"),),
                )
            target = dict_one(cur)
            if not target:
                raise HTTPException(status_code=404, detail="Không tìm thấy người dùng để thêm vào Trip.")

            cur.execute(
                """
                INSERT INTO imap.trip_members (trip_id, user_id, role)
                VALUES (%s::uuid, %s::uuid, %s)
                ON CONFLICT (trip_id, user_id) DO UPDATE SET role = EXCLUDED.role
                """,
                (trip_id, target["id"], payload.role),
            )
            return {"ok": True, "member": {**target, "role": payload.role}}


@router.patch("/{trip_id}/members/me")
def update_my_trip_origin(trip_id: str, payload: TripMemberOriginPatch, user: dict = Depends(require_user)):
    """Update the current member's shared departure origin within a trip."""
    if payload.share_origin and (payload.origin_lat is None or payload.origin_lng is None):
        raise HTTPException(status_code=400, detail="Cần có tọa độ khi bật chia sẻ điểm xuất phát.")

    with get_db() as conn:
        with conn.cursor() as cur:
            _require_trip_membership(cur, trip_id, user["id"], "viewer")
            cur.execute(
                """
                UPDATE imap.trip_members
                SET origin_label = %s,
                    origin_lat = %s,
                    origin_lng = %s,
                    share_origin = %s
                WHERE trip_id = %s::uuid AND user_id = %s::uuid
                """,
                (
                    payload.origin_label.strip() if payload.origin_label else user["display_name"],
                    round(payload.origin_lat, 6) if payload.share_origin and payload.origin_lat is not None else None,
                    round(payload.origin_lng, 6) if payload.share_origin and payload.origin_lng is not None else None,
                    payload.share_origin,
                    trip_id,
                    user["id"],
                ),
            )
    return {"ok": True}


@router.delete("/{trip_id}/members/{member_user_id}")
def remove_trip_member(trip_id: str, member_user_id: str, user: dict = Depends(require_user)):
    """Remove a member (owner only) or leave a trip (non-owner self)."""
    with get_db() as conn:
        with conn.cursor() as cur:
            trip = _require_trip_membership(cur, trip_id, user["id"], "viewer")
            if member_user_id == trip["owner_id"]:
                raise HTTPException(status_code=400, detail="Không thể xóa chủ Trip.")
            if trip["my_role"] != "owner" and member_user_id != user["id"]:
                raise HTTPException(status_code=403, detail="Chỉ chủ Trip mới có quyền xóa thành viên khác.")
            cur.execute(
                "DELETE FROM imap.trip_members WHERE trip_id = %s::uuid AND user_id = %s::uuid",
                (trip_id, member_user_id),
            )
    return {"ok": True}


@router.post("/{trip_id}/origins", status_code=201)
def add_trip_origin(trip_id: str, payload: TripOriginCreate, user: dict = Depends(require_user)):
    """Add a trip anchor origin such as a hotel, homestay, or station."""
    with get_db() as conn:
        with conn.cursor() as cur:
            _require_trip_membership(cur, trip_id, user["id"], "editor")
            cur.execute(
                """
                INSERT INTO imap.trip_origins (trip_id, label, lat, lng, day_number, is_active)
                VALUES (%s::uuid, %s, %s, %s, %s, %s)
                RETURNING id::text, label, lat, lng, day_number, is_active
                """,
                (trip_id, payload.label.strip(), round(payload.lat, 6), round(payload.lng, 6), payload.day_number, payload.is_active),
            )
            return dict_one(cur)


@router.patch("/{trip_id}/origins/{origin_id}")
def patch_trip_origin(trip_id: str, origin_id: str, payload: TripOriginPatch, user: dict = Depends(require_user)):
    """Toggle or rename a trip anchor origin."""
    with get_db() as conn:
        with conn.cursor() as cur:
            _require_trip_membership(cur, trip_id, user["id"], "editor")
            updates = payload.model_dump(exclude_unset=True)
            if updates:
                sets = [f"{k} = %s" for k in updates]
                vals = [v.strip() if isinstance(v, str) else v for v in updates.values()]
                vals.extend([origin_id, trip_id])
                cur.execute(
                    f"UPDATE imap.trip_origins SET {', '.join(sets)} WHERE id = %s::uuid AND trip_id = %s::uuid",
                    vals,
                )
    return {"ok": True}


@router.delete("/{trip_id}/origins/{origin_id}")
def delete_trip_origin(trip_id: str, origin_id: str, user: dict = Depends(require_user)):
    """Delete a trip anchor origin."""
    with get_db() as conn:
        with conn.cursor() as cur:
            _require_trip_membership(cur, trip_id, user["id"], "editor")
            cur.execute("DELETE FROM imap.trip_origins WHERE id = %s::uuid AND trip_id = %s::uuid", (origin_id, trip_id))
    return {"ok": True}


@router.post("/{trip_id}/stops", status_code=201)
def add_trip_stop(trip_id: str, payload: TripStopCreate, user: dict = Depends(require_user)):
    """Add a saved place to a trip itinerary."""
    with get_db() as conn:
        with conn.cursor() as cur:
            _require_trip_membership(cur, trip_id, user["id"], "editor")
            cur.execute("SELECT id FROM imap.places WHERE id = %s::uuid", (payload.place_id,))
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Không tìm thấy địa điểm.")
            if payload.sort_order is None:
                cur.execute(
                    "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM imap.trip_stops WHERE trip_id = %s::uuid AND day_number = %s",
                    (trip_id, payload.day_number),
                )
                order = cur.fetchone()[0]
            else:
                order = payload.sort_order
            cur.execute(
                """
                INSERT INTO imap.trip_stops (trip_id, place_id, day_number, sort_order, added_by, note)
                VALUES (%s::uuid, %s::uuid, %s, %s, %s::uuid, %s)
                ON CONFLICT (trip_id, place_id) DO UPDATE
                  SET day_number = EXCLUDED.day_number,
                      sort_order = EXCLUDED.sort_order,
                      note = EXCLUDED.note
                RETURNING id::text, place_id::text, day_number, sort_order, note
                """,
                (trip_id, payload.place_id, payload.day_number, order, user["id"], payload.note.strip()),
            )
            return dict_one(cur)


@router.patch("/{trip_id}/stops/{stop_id}")
def patch_trip_stop(trip_id: str, stop_id: str, payload: TripStopPatch, user: dict = Depends(require_user)):
    """Update day_number, sort_order, or note for a trip stop."""
    with get_db() as conn:
        with conn.cursor() as cur:
            _require_trip_membership(cur, trip_id, user["id"], "editor")
            updates = payload.model_dump(exclude_unset=True)
            if updates:
                sets = [f"{k} = %s" for k in updates]
                vals = [v.strip() if isinstance(v, str) else v for v in updates.values()]
                vals.extend([stop_id, trip_id])
                cur.execute(
                    f"UPDATE imap.trip_stops SET {', '.join(sets)} WHERE id = %s::uuid AND trip_id = %s::uuid",
                    vals,
                )
    return {"ok": True}


@router.delete("/{trip_id}/stops/{stop_id}")
def delete_trip_stop(trip_id: str, stop_id: str, user: dict = Depends(require_user)):
    """Remove a stop from a trip."""
    with get_db() as conn:
        with conn.cursor() as cur:
            _require_trip_membership(cur, trip_id, user["id"], "editor")
            cur.execute("DELETE FROM imap.trip_stops WHERE id = %s::uuid AND trip_id = %s::uuid", (stop_id, trip_id))
    return {"ok": True}
