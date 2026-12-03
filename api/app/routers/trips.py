"""Trip management endpoints: trips, adding friends by user_id, shared origins, and stops."""
import json
from itertools import islice
from datetime import date, time
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from psycopg2.extras import Json

from ..auth import require_user
from ..db import dict_one, dict_rows, get_db
from ..helpers import build_visibility_clause
from ..itinerary_store import ensure_day, resolve_route
from ..pricing import Price
from .collections import _require_collection
from .profile_origins import FRIENDS_SQL

router = APIRouter(prefix="/api/trips", tags=["trips"])


class TripCreate(BaseModel):
    title: str = Field(min_length=1, max_length=120, pattern=r"\S")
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
    user_id: UUID | None = None
    username: Optional[str] = None
    role: Literal["editor", "viewer"] = "viewer"
    attending: bool = False


class TripMemberOriginPatch(BaseModel):
    origin_label: Optional[str] = Field(default=None, max_length=100)
    origin_lat: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    origin_lng: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    share_origin: bool = True


    attending: bool | None = None
    for_participants: bool = False
    manual_minutes: int | None = Field(default=None, ge=0, le=1440)
    profile_origin_id: UUID | None = None
    day_number: int | None = Field(default=None, ge=1, le=60)
    use_trip_default: bool = False


class TripOriginCreate(BaseModel):
    pickup_people: int = Field(default=0, ge=0, le=1000)
    place_id: UUID | None = None
    label: str = Field(min_length=1, max_length=120)
    lat: float = Field(ge=-90.0, le=90.0)
    lng: float = Field(ge=-180.0, le=180.0)
    day_number: Optional[int] = Field(default=None, ge=1, le=60)
    is_active: bool = True


class TripOriginPatch(BaseModel):
    label: Optional[str] = Field(default=None, min_length=1, max_length=120)
    is_active: Optional[bool] = None
    day_number: Optional[int] = Field(default=None, ge=1, le=60)


class TripStopPatch(BaseModel):
    day_number: int | None = Field(default=None, ge=1, le=60)
    route_id: UUID | None = None
    sort_order: int | None = Field(default=None, ge=0)
    note: str | None = Field(default=None, max_length=400)
    stay_minutes: int | None = Field(default=None, ge=0, le=1440)
    manual_minutes: int | None = Field(default=None, ge=0, le=1440)
    participant_count: int | None = Field(default=None, ge=0, le=1000)
    estimated_price: Price | None = None


class TripStopCreate(TripStopPatch):
    place_id: UUID
    collection_id: UUID | None = None
    day_number: int = Field(default=1, ge=1, le=60)
    note: str = Field(default="", max_length=400)
    stay_minutes: int = Field(default=0, ge=0, le=1440)


class StopBatch(BaseModel):
    stops: list[TripStopCreate] = Field(min_length=1, max_length=500)


class StopOrder(BaseModel):
    stop_ids: list[UUID] = Field(max_length=1000)
    previous_ids: list[UUID] = Field(max_length=1000)


class ExtraCost(BaseModel):
    label: str = Field(min_length=1, max_length=120, pattern=r"\S")
    estimated_price: Price


class ExtraCostsInput(BaseModel):
    costs: list[ExtraCost] = Field(max_length=100)
    previous_costs: list[ExtraCost] = Field(max_length=100)


class DayInput(BaseModel):
    new_meeting: TripOriginCreate | None = None
    name: str = Field(default="", max_length=120)
    local_date: date | None = None
    timezone: str = Field(default="Asia/Ho_Chi_Minh", max_length=80)
    meeting_time: time | None = None
    meeting_origin_id: UUID | None = None
    together: bool = False
    participant_ids: list[UUID] | None = Field(default=None, max_length=1000)

    @field_validator("timezone")
    @classmethod
    def validate_timezone(cls, value):
        try:
            ZoneInfo(value)
        except (ValueError, ZoneInfoNotFoundError):
            raise ValueError("Múi giờ cần theo định dạng IANA, ví dụ Asia/Ho_Chi_Minh.")
        return value

    @field_validator("meeting_time")
    @classmethod
    def validate_wall_time(cls, value):
        if value is not None and value.tzinfo is not None:
            raise ValueError("Nhập giờ địa phương theo múi giờ của ngày.")
        return value


class RouteInput(BaseModel):
    name: str = Field(min_length=1, max_length=120, pattern=r"\S")
    departure_time: time | None = None
    wait_minutes: int = Field(default=0, ge=0, le=1440)
    connect_previous: bool = False

    @field_validator("departure_time")
    @classmethod
    def validate_departure(cls, value):
        return DayInput.validate_wall_time(value)


def _require_trip_membership(cur, trip_id: UUID, user_id: str, min_role: str = "viewer", lock=False) -> dict:
    if lock:
        cur.execute("""
            SELECT 1 FROM imap.trips t JOIN imap.trip_members tm ON tm.trip_id = t.id
            WHERE t.id = %s AND tm.user_id = %s FOR UPDATE OF t
            """, (trip_id, user_id))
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
                "INSERT INTO imap.trip_members (trip_id, user_id, role, attending) VALUES (%s::uuid, %s::uuid, 'owner', TRUE)",
                (trip["id"], user["id"]),
            )
            ensure_day(cur, trip["id"], 1)
            trip["my_role"] = "owner"
            return trip


def _trip_detail(cur, trip, user_id):
    trip_id = trip["id"]
    cur.execute("""
        SELECT tm.user_id::text, u.username, u.display_name, u.avatar_url, tm.role, tm.attending,
               (tm.user_id = %(user)s::uuid) AS is_self,
               (tm.origin_lat IS NOT NULL AND tm.share_origin) AS has_origin,
               CASE WHEN tm.user_id = %(user)s::uuid THEN tm.profile_origin_id::text END AS profile_origin_id,
               CASE WHEN tm.user_id = %(user)s::uuid THEN tm.origin_for_participants END AS for_participants,
               CASE WHEN tm.share_origin AND (
                   tm.user_id = %(user)s::uuid OR %(owner)s::uuid = %(user)s::uuid OR
                   (tm.origin_for_participants AND me.attending)
               ) THEN json_build_object('label', tm.origin_label, 'lat', tm.origin_lat, 'lng', tm.origin_lng,
                                        'manual_minutes', tm.origin_manual_minutes) END AS origin,
               (%(owner)s::uuid = %(user)s::uuid AND EXISTS (
                   SELECT FROM imap.profile_origins o JOIN imap.profile_origin_grants g ON g.origin_id = o.id
                   WHERE o.owner_id = tm.user_id AND g.user_id = %(user)s::uuid AND
                   """ + FRIENDS_SQL.format(owner="o.owner_id", friend="g.user_id") + """
               )) AS has_shared_profile_origin
        FROM imap.trip_members tm JOIN imap.users u ON u.id = tm.user_id
        JOIN imap.trip_members me ON me.trip_id = tm.trip_id AND me.user_id = %(user)s::uuid
        WHERE tm.trip_id = %(trip)s::uuid
        ORDER BY (tm.role = 'owner') DESC, u.display_name
        """, {"user": user_id, "owner": trip["owner_id"], "trip": trip_id})
    members = dict_rows(cur)
    for member in members:
        origin = member.pop("origin") or {}
        member.update(origin_label=origin.get("label"), origin_lat=origin.get("lat"),
                      origin_lng=origin.get("lng"), origin_manual_minutes=origin.get("manual_minutes"), share_origin=bool(origin))
        if not member["is_self"] and trip["my_role"] != "owner":
            member.pop("has_origin")
    cur.execute("""
        SELECT o.id::text, COALESCE(p.name, o.label) AS label,
               COALESCE(p.lat, o.lat) AS lat, COALESCE(p.lng, o.lng) AS lng, o.day_number, o.is_active, o.pickup_people
        FROM imap.trip_origins o LEFT JOIN imap.places p ON p.id = o.place_id
        WHERE o.trip_id = %(trip)s AND (o.place_id IS NULL OR
            p.owner_id = %(owner)s::uuid OR p.visibility = 'public' OR (
                EXISTS (SELECT FROM imap.trip_members m WHERE m.trip_id = o.trip_id AND m.user_id = o.added_by)
                AND (p.owner_id = o.added_by OR (p.visibility = 'friends' AND
                    """ + FRIENDS_SQL.format(owner="p.owner_id", friend="o.added_by") + """))
            ))
        ORDER BY o.day_number NULLS LAST, o.created_at
        """, {"trip": trip_id, "owner": trip["owner_id"]})
    origins = dict_rows(cur)
    cur.execute("""
        SELECT day_number, name, local_date, timezone, meeting_time, meeting_origin_id, together, participant_ids, extra_costs
        FROM imap.trip_days WHERE trip_id = %s ORDER BY day_number
    """, (trip_id,))
    days = dict_rows(cur)
    invited = {member["user_id"] for member in members}
    for day in days:
        if day["participant_ids"] is not None:
            day["participant_ids"] = [str(member) for member in day["participant_ids"] if str(member) in invited]
    cur.execute("""
        SELECT id::text, day_number, position, name, departure_time, wait_minutes, connect_previous
        FROM imap.trip_routes WHERE trip_id = %s ORDER BY day_number, position
        """, (trip_id,))
    routes = dict_rows(cur)
    cur.execute("""
        SELECT o.day_number, o.user_id::text,
               CASE WHEN o.user_id = %(user)s::uuid OR %(owner)s::uuid = %(user)s::uuid OR
                        (o.for_participants AND me.attending)
                    THEN json_build_object('label', o.label, 'lat', o.lat, 'lng', o.lng, 'manual_minutes', o.manual_minutes) END AS origin,
               CASE WHEN o.user_id = %(user)s::uuid THEN o.for_participants END AS for_participants
        FROM imap.trip_day_origins o
        JOIN imap.trip_members me ON me.trip_id = o.trip_id AND me.user_id = %(user)s::uuid
        WHERE o.trip_id = %(trip)s
        """, {"user": user_id, "owner": trip["owner_id"], "trip": trip_id})
    day_origins = dict_rows(cur)
    # Borrowed source access follows the original grant, including collections
    # and friendships, even when the trip itself is still shared.
    cur.execute("""
        SELECT s.id::text, s.day_number, s.route_id::text, s.sort_order, s.note, s.stay_minutes,
               s.manual_minutes, s.participant_count, s.estimated_price,
               CASE WHEN access.allowed THEN p.id::text END AS place_id,
               CASE WHEN access.allowed THEN p.name ELSE 'Địa điểm không còn được chia sẻ' END AS name,
               CASE WHEN access.allowed THEN p.address END AS address,
               CASE WHEN access.allowed THEN p.lat END AS lat,
               CASE WHEN access.allowed THEN p.lng END AS lng,
               NOT access.allowed AS unavailable
        FROM imap.trip_stops s JOIN imap.places p ON p.id = s.place_id
        JOIN imap.trip_routes r ON r.id = s.route_id
        LEFT JOIN imap.collections c ON c.id = s.collection_id
        CROSS JOIN LATERAL (
            SELECT COALESCE(
                CASE WHEN s.collection_id IS NOT NULL THEN
                    EXISTS (SELECT FROM imap.collection_places cp WHERE cp.collection_id = c.id AND cp.place_id = p.id)
                    AND (c.owner_id = s.added_by OR EXISTS (
                        SELECT FROM imap.collection_viewers cv WHERE cv.collection_id = c.id AND cv.user_id = s.added_by
                    ))
                    AND (p.owner_id = c.owner_id OR p.visibility = 'public' OR
                        (p.visibility = 'friends' AND """ + FRIENDS_SQL.format(owner="p.owner_id", friend="c.owner_id") + """))
                    AND EXISTS (SELECT FROM imap.trip_members m WHERE m.trip_id = s.trip_id AND m.user_id = s.added_by)
                ELSE p.owner_id = %(owner)s::uuid OR p.visibility = 'public' OR (
                    EXISTS (SELECT FROM imap.trip_members m WHERE m.trip_id = s.trip_id AND m.user_id = s.added_by)
                    AND (p.owner_id = s.added_by OR
                        (p.visibility = 'friends' AND """ + FRIENDS_SQL.format(owner="p.owner_id", friend="s.added_by") + """))
                ) END, FALSE) AS allowed
        ) access
        WHERE s.trip_id = %(trip)s
        ORDER BY s.day_number, r.position, s.sort_order, s.created_at, s.id
        """, {"owner": trip["owner_id"], "trip": trip_id})
    stops = dict_rows(cur)
    for stop in stops:
        if stop["unavailable"]:
            stop.update(note="", estimated_price=None)
    return {"trip": trip, "members": members, "origins": origins, "days": days,
            "routes": routes, "day_origins": day_origins, "stops": stops}


@router.get("/{trip_id}")
def get_trip_detail(trip_id: UUID, user: dict = Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        cur.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        trip = _require_trip_membership(cur, trip_id, user["id"])
        return _trip_detail(cur, trip, user["id"])


@router.patch("/{trip_id}")
def update_trip(trip_id: UUID, payload: TripPatch, user: dict = Depends(require_user)):
    """Update trip metadata (owner only)."""
    with get_db() as conn:
        with conn.cursor() as cur:
            _require_trip_membership(cur, trip_id, user["id"], "owner", lock=True)
            updates = payload.model_dump(exclude_unset=True)
            if updates:
                sets = [f"{k} = %s" for k in updates]
                vals = [v.strip() if isinstance(v, str) else v for v in updates.values()]
                vals.append(trip_id)
                cur.execute(f"UPDATE imap.trips SET {', '.join(sets)} WHERE id = %s::uuid", vals)
            return _require_trip_membership(cur, trip_id, user["id"], "owner")


@router.delete("/{trip_id}")
def delete_trip(trip_id: UUID, user: dict = Depends(require_user)):
    """Delete a trip (owner only)."""
    with get_db() as conn:
        with conn.cursor() as cur:
            _require_trip_membership(cur, trip_id, user["id"], "owner", lock=True)
            cur.execute("DELETE FROM imap.trips WHERE id = %s::uuid", (trip_id,))
    return {"ok": True}


@router.post("/{trip_id}/members", status_code=201)
def add_trip_member(trip_id: UUID, payload: TripMemberAdd, user: dict = Depends(require_user)):
    """Add a friend or user to a trip by user_id or username (owner only)."""
    if not payload.user_id and not payload.username:
        raise HTTPException(status_code=400, detail="Cần nhập user_id hoặc username.")

    with get_db() as conn:
        with conn.cursor() as cur:
            _require_trip_membership(cur, trip_id, user["id"], "owner", lock=True)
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

            if target["id"] == user["id"]:
                raise HTTPException(400, "Bạn đã là chủ Trip.")
            cur.execute("""
                INSERT INTO imap.trip_members (trip_id, user_id, role, attending)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (trip_id, user_id) DO NOTHING
                RETURNING role
                """, (trip_id, target["id"], payload.role, payload.attending))
            if not cur.fetchone():
                raise HTTPException(409, "Tài khoản này đã có quyền xem Trip.")
            return {"ok": True, "member": {**target, "role": payload.role}}


@router.patch("/{trip_id}/members/me")
def update_my_trip_origin(trip_id: UUID, payload: TripMemberOriginPatch, user: dict = Depends(require_user)):
    """Confirm your own departure point or change your attendance."""
    origin_fields = {"share_origin", "origin_label", "origin_lat", "origin_lng", "profile_origin_id",
                     "for_participants", "manual_minutes", "use_trip_default"}
    save_origin = bool(origin_fields & payload.model_fields_set)
    with get_db() as conn, conn.cursor() as cur:
        _require_trip_membership(cur, trip_id, user["id"], lock=True)
        if payload.attending is not None:
            cur.execute("UPDATE imap.trip_members SET attending = %s WHERE trip_id = %s AND user_id = %s",
                        (payload.attending, trip_id, user["id"]))
        if not save_origin:
            return {"ok": True}
        if payload.use_trip_default:
            if payload.day_number is None:
                raise HTTPException(422, "Hãy chọn ngày dùng lại mốc mặc định.")
            cur.execute("DELETE FROM imap.trip_day_origins WHERE trip_id = %s AND day_number = %s AND user_id = %s",
                        (trip_id, payload.day_number, user["id"]))
            return {"ok": True}
        label, lat, lng = None, None, None
        if payload.share_origin:
            if payload.profile_origin_id:
                cur.execute("SELECT label, lat, lng FROM imap.profile_origins WHERE id = %s AND owner_id = %s",
                            (payload.profile_origin_id, user["id"]))
                saved = cur.fetchone()
                if not saved:
                    raise HTTPException(404, "Không tìm thấy mốc của bạn.")
                label, lat, lng = saved
            else:
                label = (payload.origin_label or user["display_name"]).strip()
                lat, lng = payload.origin_lat, payload.origin_lng
                if lat is None or lng is None:
                    raise HTTPException(400, "Cần có tọa độ khi chia sẻ điểm xuất phát.")
        profile_id = payload.profile_origin_id if payload.share_origin else None
        manual = payload.manual_minutes if payload.share_origin else None
        if payload.day_number is not None:
            cur.execute("SELECT 1 FROM imap.trip_days WHERE trip_id = %s AND day_number = %s",
                        (trip_id, payload.day_number))
            if not cur.fetchone():
                raise HTTPException(404, "Không tìm thấy ngày.")
            cur.execute("""
                INSERT INTO imap.trip_day_origins
                    (trip_id, day_number, user_id, label, lat, lng, for_participants, profile_origin_id, manual_minutes)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (trip_id, day_number, user_id) DO UPDATE
                SET label = EXCLUDED.label, lat = EXCLUDED.lat, lng = EXCLUDED.lng,
                    for_participants = EXCLUDED.for_participants, profile_origin_id = EXCLUDED.profile_origin_id,
                    manual_minutes = EXCLUDED.manual_minutes
                """, (trip_id, payload.day_number, user["id"], label, lat, lng,
                      payload.for_participants and payload.share_origin, profile_id, manual))
        else:
            cur.execute("""
                UPDATE imap.trip_members SET origin_label = %s, origin_lat = %s, origin_lng = %s,
                    share_origin = %s, origin_for_participants = %s, profile_origin_id = %s, origin_manual_minutes = %s
                WHERE trip_id = %s AND user_id = %s
                """, (label, lat, lng, payload.share_origin, payload.for_participants and payload.share_origin,
                      profile_id, manual, trip_id, user["id"]))
            if not payload.share_origin:
                cur.execute("DELETE FROM imap.trip_day_origins WHERE trip_id = %s AND user_id = %s",
                            (trip_id, user["id"]))
    return {"ok": True}


@router.delete("/{trip_id}/members/{member_user_id}")
def remove_trip_member(trip_id: UUID, member_user_id: UUID, user: dict = Depends(require_user)):
    """Remove a member (owner only) or leave a trip (non-owner self)."""
    with get_db() as conn:
        with conn.cursor() as cur:
            trip = _require_trip_membership(cur, trip_id, user["id"], lock=True)
            if str(member_user_id) == trip["owner_id"]:
                raise HTTPException(status_code=400, detail="Không thể xóa chủ Trip.")
            if trip["my_role"] != "owner" and str(member_user_id) != user["id"]:
                raise HTTPException(status_code=403, detail="Chỉ chủ Trip mới có quyền xóa thành viên khác.")
            cur.execute(
                "DELETE FROM imap.trip_members WHERE trip_id = %s::uuid AND user_id = %s::uuid",
                (trip_id, member_user_id),
            )
            cur.execute("""
                UPDATE imap.trip_days SET participant_ids = array_remove(participant_ids, %s)
                WHERE trip_id = %s AND %s = ANY(participant_ids)
                """, (member_user_id, trip_id, member_user_id))
    return {"ok": True}


def _insert_trip_origin(cur, trip_id, payload, user_id):
    lat, lng, label = payload.lat, payload.lng, payload.label.strip()
    if payload.place_id:
        vis, params = build_visibility_clause(user_id, [])
        cur.execute(f"SELECT p.lat, p.lng, p.name FROM imap.places p WHERE p.id = %s AND {vis}",
                    [payload.place_id, *params])
        location = cur.fetchone()
        if not location:
            raise HTTPException(404, "Không tìm thấy địa điểm.")
        lat, lng, label = location
    cur.execute("""
        INSERT INTO imap.trip_origins (trip_id, label, lat, lng, day_number, is_active, place_id, added_by, pickup_people)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
        RETURNING id::text, label, lat, lng, day_number, is_active, pickup_people
        """, (trip_id, label, round(lat, 6), round(lng, 6), payload.day_number, payload.is_active,
              payload.place_id, user_id, payload.pickup_people))
    return dict_one(cur)


@router.post("/{trip_id}/origins", status_code=201)
def add_trip_origin(trip_id: UUID, payload: TripOriginCreate, user: dict = Depends(require_user)):
    """Add a public meeting or pickup point."""
    with get_db() as conn, conn.cursor() as cur:
        _require_trip_membership(cur, trip_id, user["id"], "editor", lock=True)
        return _insert_trip_origin(cur, trip_id, payload, user["id"])


@router.patch("/{trip_id}/origins/{origin_id}")
def patch_trip_origin(trip_id: UUID, origin_id: UUID, payload: TripOriginPatch, user: dict = Depends(require_user)):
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
def delete_trip_origin(trip_id: UUID, origin_id: UUID, user: dict = Depends(require_user)):
    """Delete a trip anchor origin."""
    with get_db() as conn:
        with conn.cursor() as cur:
            _require_trip_membership(cur, trip_id, user["id"], "editor")
            cur.execute("DELETE FROM imap.trip_origins WHERE id = %s::uuid AND trip_id = %s::uuid", (origin_id, trip_id))
    return {"ok": True}


@router.put("/{trip_id}/days/{day_number}")
def save_day(trip_id: UUID, day_number: int, payload: DayInput, user=Depends(require_user)):
    if not 1 <= day_number <= 60:
        raise HTTPException(422, "Ngày phải từ 1 đến 60.")
    with get_db() as conn, conn.cursor() as cur:
        _require_trip_membership(cur, trip_id, user["id"], "editor", lock=True)
        meeting_id = payload.meeting_origin_id
        if meeting_id and payload.new_meeting:
            raise HTTPException(422, "Hãy chọn một điểm tập hợp.")
        if payload.new_meeting:
            source = payload.new_meeting.model_copy(update={"day_number": day_number, "pickup_people": 0, "is_active": True})
            meeting_id = _insert_trip_origin(cur, trip_id, source, user["id"])["id"]
        elif meeting_id:
            cur.execute("""
                SELECT 1 FROM imap.trip_origins WHERE id = %s AND trip_id = %s AND is_active AND pickup_people = 0 AND
                    (day_number IS NULL OR day_number = %s)
                """, (meeting_id, trip_id, day_number))
            if not cur.fetchone():
                raise HTTPException(404, "Không tìm thấy điểm tập hợp của ngày này.")
        participant_ids = list(dict.fromkeys(payload.participant_ids)) if payload.participant_ids is not None else None
        if participant_ids:
            cur.execute("SELECT user_id FROM imap.trip_members WHERE trip_id = %s AND user_id = ANY(%s::uuid[])",
                        (trip_id, participant_ids))
            if len(cur.fetchall()) != len(participant_ids):
                raise HTTPException(422, "Người đi trong ngày cần có quyền xem Trip.")
        ensure_day(cur, trip_id, day_number)
        cur.execute("""
            UPDATE imap.trip_days SET name = %s, local_date = %s, timezone = %s, meeting_time = %s,
                meeting_origin_id = %s, together = %s, participant_ids = %s::uuid[]
            WHERE trip_id = %s AND day_number = %s
            """, (payload.name.strip(), payload.local_date, payload.timezone, payload.meeting_time,
                  meeting_id, payload.together, participant_ids, trip_id, day_number))
    return {"ok": True}


@router.put("/{trip_id}/days/{day_number}/costs")
def save_extra_costs(trip_id: UUID, day_number: int, payload: ExtraCostsInput, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        _require_trip_membership(cur, trip_id, user["id"], "editor", lock=True)
        cur.execute("SELECT extra_costs FROM imap.trip_days WHERE trip_id = %s AND day_number = %s",
                    (trip_id, day_number))
        previous = cur.fetchone()
        if not previous:
            raise HTTPException(404, "Không tìm thấy ngày.")
        if previous[0] != [cost.model_dump() for cost in payload.previous_costs]:
            raise HTTPException(409, "Chi phí đã thay đổi. Hãy tải lại trước khi lưu.")
        cur.execute("""
            UPDATE imap.trip_days SET extra_costs = %s WHERE trip_id = %s AND day_number = %s
            """, (Json([cost.model_dump() for cost in payload.costs]), trip_id, day_number))
    return {"ok": True}


@router.post("/{trip_id}/days/{day_number}/routes", status_code=201)
def create_route(trip_id: UUID, day_number: int, payload: RouteInput, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        _require_trip_membership(cur, trip_id, user["id"], "editor", lock=True)
        cur.execute("SELECT 1 FROM imap.trip_days WHERE trip_id = %s AND day_number = %s", (trip_id, day_number))
        if not cur.fetchone():
            raise HTTPException(404, "Không tìm thấy ngày.")
        cur.execute("""
            INSERT INTO imap.trip_routes (trip_id, day_number, position, name, departure_time, wait_minutes, connect_previous)
            SELECT %s, %s, COALESCE(MAX(position), 0) + 1, %s, %s, %s, %s
            FROM imap.trip_routes WHERE trip_id = %s AND day_number = %s RETURNING id::text
            """, (trip_id, day_number, payload.name.strip(), payload.departure_time, payload.wait_minutes,
                  payload.connect_previous, trip_id, day_number))
        return dict_one(cur)


@router.put("/{trip_id}/routes/{route_id}")
def update_route(trip_id: UUID, route_id: UUID, payload: RouteInput, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        _require_trip_membership(cur, trip_id, user["id"], "editor", lock=True)
        cur.execute("""
            UPDATE imap.trip_routes SET name = %s, departure_time = %s, wait_minutes = %s, connect_previous = %s
            WHERE id = %s AND trip_id = %s RETURNING id
            """, (payload.name.strip(), payload.departure_time, payload.wait_minutes,
                  payload.connect_previous, route_id, trip_id))
        if not cur.fetchone():
            raise HTTPException(404, "Không tìm thấy tuyến.")
    return {"ok": True}


@router.delete("/{trip_id}/routes/{route_id}")
def delete_route(trip_id: UUID, route_id: UUID, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        _require_trip_membership(cur, trip_id, user["id"], "editor", lock=True)
        cur.execute("SELECT day_number FROM imap.trip_routes WHERE id = %s AND trip_id = %s", (route_id, trip_id))
        row = cur.fetchone()
        if not row:
            raise HTTPException(404, "Không tìm thấy tuyến.")
        cur.execute("SELECT COUNT(*) FROM imap.trip_routes WHERE trip_id = %s AND day_number = %s", (trip_id, row[0]))
        if cur.fetchone()[0] <= 1:
            raise HTTPException(400, "Mỗi ngày cần ít nhất một tuyến.")
        cur.execute("DELETE FROM imap.trip_routes WHERE id = %s AND trip_id = %s", (route_id, trip_id))
    return {"ok": True}


@router.delete("/{trip_id}/days/{day_number}")
def delete_day(trip_id: UUID, day_number: int, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        _require_trip_membership(cur, trip_id, user["id"], "editor", lock=True)
        cur.execute("SELECT day_number FROM imap.trip_days WHERE trip_id = %s", (trip_id,))
        days = [r[0] for r in cur.fetchall()]
        if day_number not in days:
            raise HTTPException(404, "Không tìm thấy ngày.")
        if len(days) <= 1:
            raise HTTPException(400, "Chuyến đi cần ít nhất một ngày.")
        cur.execute("DELETE FROM imap.trip_days WHERE trip_id = %s AND day_number = %s", (trip_id, day_number))
        cur.execute("DELETE FROM imap.trip_origins WHERE trip_id = %s AND day_number = %s", (trip_id, day_number))
    return {"ok": True}


def _add_stop(cur, trip_id, payload, user_id):
    source_owner = user_id
    copy_price = True
    if payload.collection_id:
        collection = _require_collection(cur, payload.collection_id, user_id)
        source_owner = collection["owner_id"]
        copy_price = collection["is_owner"]
    visibility, params = build_visibility_clause(source_owner, [])
    sql = f"SELECT p.reference_price FROM imap.places p WHERE p.id = %s AND {visibility}"
    values = [payload.place_id, *params]
    if payload.collection_id:
        sql += " AND EXISTS (SELECT FROM imap.collection_places cp WHERE cp.place_id = p.id AND cp.collection_id = %s)"
        values.append(payload.collection_id)
    cur.execute(sql, values)
    place = cur.fetchone()
    if not place:
        raise HTTPException(404, "Không tìm thấy địa điểm hoặc bạn không có quyền thêm.")
    route_id = resolve_route(cur, trip_id, payload.day_number, payload.route_id)
    order = payload.sort_order
    if order is None:
        cur.execute("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM imap.trip_stops WHERE route_id = %s", (route_id,))
        order = cur.fetchone()[0]
    if "estimated_price" in payload.model_fields_set:
        price = payload.estimated_price.model_dump_json() if payload.estimated_price else None
    else:
        price = json.dumps(place[0]) if place[0] is not None and copy_price else None
    cur.execute("""
        INSERT INTO imap.trip_stops (trip_id, place_id, day_number, route_id, sort_order, added_by, note,
                                     stay_minutes, manual_minutes, participant_count, estimated_price, collection_id)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s)
        RETURNING id::text, place_id::text, day_number, route_id::text, sort_order, note, estimated_price
        """, (trip_id, payload.place_id, payload.day_number, route_id, order, user_id, payload.note.strip(),
              payload.stay_minutes, payload.manual_minutes, payload.participant_count, price, payload.collection_id))
    return dict_one(cur)


@router.post("/{trip_id}/stops", status_code=201)
def add_trip_stop(trip_id: UUID, payload: TripStopCreate, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        _require_trip_membership(cur, trip_id, user["id"], "editor", lock=True)
        return _add_stop(cur, trip_id, payload, user["id"])


@router.post("/{trip_id}/stops/batch", status_code=201)
def add_trip_stops(trip_id: UUID, payload: StopBatch, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        _require_trip_membership(cur, trip_id, user["id"], "editor", lock=True)
        return {"stops": [_add_stop(cur, trip_id, stop, user["id"]) for stop in payload.stops]}


@router.put("/{trip_id}/routes/{route_id}/order")
def save_order(trip_id: UUID, route_id: UUID, payload: StopOrder, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        _require_trip_membership(cur, trip_id, user["id"], "editor", lock=True)
        cur.execute("SELECT 1 FROM imap.trip_routes WHERE trip_id = %s AND id = %s", (trip_id, route_id))
        if not cur.fetchone():
            raise HTTPException(404, "Không tìm thấy tuyến.")
        cur.execute("""
            SELECT id FROM imap.trip_stops WHERE route_id = %s ORDER BY sort_order, created_at, id
            """, (route_id,))
        existing = [row[0] for row in cur.fetchall()]
        if existing != payload.previous_ids:
            raise HTTPException(409, "Thứ tự đã thay đổi. Hãy tải lại lịch trình trước khi lưu.")
        if len(existing) != len(payload.stop_ids) or set(existing) != set(payload.stop_ids):
            raise HTTPException(422, "Cần gửi đủ các lượt ghé của tuyến.")
        cur.execute("""
            UPDATE imap.trip_stops s SET sort_order = ordered.position
            FROM unnest(%s::uuid[]) WITH ORDINALITY AS ordered(id, position) WHERE s.id = ordered.id
            """, (payload.stop_ids,))
    return {"ok": True}


@router.patch("/{trip_id}/stops/{stop_id}")
def patch_trip_stop(trip_id: UUID, stop_id: UUID, payload: TripStopPatch, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        _require_trip_membership(cur, trip_id, user["id"], "editor", lock=True)
        cur.execute("SELECT day_number, route_id FROM imap.trip_stops WHERE id = %s AND trip_id = %s", (stop_id, trip_id))
        previous = dict_one(cur)
        if not previous:
            raise HTTPException(404, "Không tìm thấy lượt ghé.")
        updates = payload.model_dump(exclude_unset=True)
        for key in ("day_number", "route_id", "sort_order", "stay_minutes", "note"):
            if key in updates and updates[key] is None:
                del updates[key]
        if "day_number" in updates or "route_id" in updates:
            day = updates.get("day_number", previous["day_number"])
            route = updates.get("route_id", previous["route_id"] if day == previous["day_number"] else None)
            updates.update(day_number=day, route_id=resolve_route(cur, trip_id, day, route))
            if updates["route_id"] != previous["route_id"] and "sort_order" not in updates:
                cur.execute("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM imap.trip_stops WHERE route_id = %s",
                            (updates["route_id"],))
                updates["sort_order"] = cur.fetchone()[0]
        if "estimated_price" in updates and updates["estimated_price"] is not None:
            updates["estimated_price"] = Json(updates["estimated_price"])
        if updates:
            assignments = ", ".join(f"{key} = %s" for key in updates)
            values = [v.strip() if isinstance(v, str) else v for v in updates.values()]
            cur.execute(f"UPDATE imap.trip_stops SET {assignments} WHERE id = %s", [*values, stop_id])
    return {"ok": True}


@router.delete("/{trip_id}/stops/{stop_id}")
def delete_trip_stop(trip_id: UUID, stop_id: UUID, user=Depends(require_user)):
    with get_db() as conn, conn.cursor() as cur:
        _require_trip_membership(cur, trip_id, user["id"], "editor", lock=True)
        cur.execute("DELETE FROM imap.trip_stops WHERE id = %s AND trip_id = %s", (stop_id, trip_id))
    return {"ok": True}


@router.get("/{trip_id}/days/{day_number}/routing")
def get_routing(trip_id: UUID, day_number: int, offset: int = Query(default=0, ge=0), user=Depends(require_user)):
    from ..routing import resolve_legs, route_legs

    detail = get_trip_detail(trip_id, user)
    legs = route_legs(detail, day_number)
    if legs is None:
        raise HTTPException(404, "Không tìm thấy ngày.")
    page_size = 16
    page = dict(islice(legs.items(), offset, offset + page_size))
    results = resolve_legs(str(trip_id), day_number, page)
    next_offset = offset + page_size if offset + page_size < len(legs) else None
    current_legs = route_legs(get_trip_detail(trip_id, user), day_number) or {}
    return {"profile": "driving", "next_offset": next_offset, "legs": {
        key: result for key, result in results.items() if current_legs.get(key) == legs[key]
    }}
