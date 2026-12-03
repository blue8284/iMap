"""Places endpoints: Show Data filtering, Quick Add, batch ingestion, and CSV/JSON export."""
import csv
import io
import json
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field

from ..pricing import Price
from ..auth import get_current_user, require_user
from ..db import dict_one, dict_rows, get_db
from ..helpers import (
    build_visibility_clause,
    haversine_km,
    parse_smart_query,
    slugify_tag,
    strip_accents,
    sync_place_tags,
)

router = APIRouter(prefix="/api/places", tags=["places"])


class PlaceInput(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    lat: float = Field(ge=-90.0, le=90.0)
    lng: float = Field(ge=-180.0, le=180.0)
    address: str = Field(default="", max_length=300)
    country_code: Optional[str] = Field(default=None, min_length=2, max_length=2)
    region_city: str = Field(default="", max_length=120)
    visibility: Literal["private", "friends", "public"] = "private"
    status: Literal["want_to_go", "visited", "favorite", "archived"] = "want_to_go"
    rating: Optional[int] = Field(default=None, ge=1, le=5)
    notes: str = Field(default="", max_length=2000)
    source_type: Literal["manual", "import_file", "natural_text", "demo"] = "manual"
    source_url: Optional[str] = Field(default=None, max_length=600)
    tags: list[str] = Field(default_factory=list, max_length=30)
    reference_price: Price | None = None
    metadata: dict = Field(default_factory=dict)


class PlacePatch(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=160)
    lat: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    lng: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    address: Optional[str] = Field(default=None, max_length=300)
    country_code: Optional[str] = Field(default=None, max_length=2)
    region_city: Optional[str] = Field(default=None, max_length=120)
    visibility: Optional[Literal["private", "friends", "public"]] = None
    status: Optional[Literal["want_to_go", "visited", "favorite", "archived"]] = None
    rating: Optional[int] = Field(default=None, ge=1, le=5)
    notes: Optional[str] = Field(default=None, max_length=2000)
    source_url: Optional[str] = Field(default=None, max_length=600)
    tags: Optional[list[str]] = Field(default=None, max_length=30)
    reference_price: Price | None = None
    metadata: Optional[dict] = None


class BatchPlacesRequest(BaseModel):
    places: list[PlaceInput] = Field(min_length=1, max_length=500)


def _insert_place(cur, owner_id: str, item: PlaceInput) -> str:
    country = item.country_code.upper() if item.country_code else None
    cur.execute(
        """
        INSERT INTO imap.places (
            owner_id, visibility, status, name, address, country_code, region_city,
            lat, lng, rating, notes, source_type, source_url, metadata, reference_price
        )
        VALUES (%s::uuid, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb)
        RETURNING id
        """,
        (
            owner_id,
            item.visibility,
            item.status,
            item.name.strip(),
            item.address.strip(),
            country,
            item.region_city.strip(),
            round(item.lat, 6),
            round(item.lng, 6),
            item.rating,
            item.notes.strip(),
            item.source_type,
            item.source_url.strip() if item.source_url else None,
            json.dumps(item.metadata or {}),
            item.reference_price.model_dump_json() if item.reference_price is not None else None,
        ),
    )
    place_id = dict_one(cur)["id"]
    if item.tags:
        sync_place_tags(cur, owner_id, place_id, item.tags)
    return str(place_id)


def _fetch_place_by_id(cur, place_id: str) -> dict | None:
    cur.execute(
        """
        SELECT p.id::text, p.owner_id::text, u.username AS owner_username, u.display_name AS owner_display_name,
               p.visibility, p.status, p.name, p.address, p.country_code, p.region_city,
               p.lat, p.lng, p.rating, p.notes, p.source_type, p.source_url, p.metadata, p.reference_price,
               p.created_at, p.updated_at,
               COALESCE(
                   json_agg(
                       json_build_object(
                           'id', t.id::text, 'slug', t.slug, 'label', t.label,
                           'group_kind', t.group_kind, 'color', t.color, 'icon', t.icon
                       ) ORDER BY t.group_kind, t.label
                   ) FILTER (WHERE t.id IS NOT NULL),
                   '[]'::json
               ) AS tags
        FROM imap.places p
        JOIN imap.users u ON u.id = p.owner_id
        LEFT JOIN imap.place_tags pt ON pt.place_id = p.id
        LEFT JOIN imap.tags t ON t.id = pt.tag_id
        WHERE p.id = %s::uuid
        GROUP BY p.id, u.username, u.display_name
        """,
        (place_id,),
    )
    return dict_one(cur)


def _query_places(
    cur,
    user: Optional[dict],
    sources: list[str],
    tags: list[str],
    tag_mode: str,
    statuses: list[str],
    country_code: Optional[str],
    region_city: Optional[str],
    q: Optional[str],
    bbox: Optional[str],
) -> tuple[list[dict], dict]:
    user_id = user["id"] if user else None
    vis_sql, vis_params = build_visibility_clause(user_id, sources)

    # First query all visible places for accurate facet counts (countries/cities/tags)
    base_sql = f"""
        SELECT p.id::text, p.owner_id::text, u.username AS owner_username, u.display_name AS owner_display_name,
               p.visibility, p.status, p.name, p.address, p.country_code, p.region_city,
               p.lat, p.lng, p.rating, p.notes, p.source_type, p.source_url, p.metadata, p.reference_price,
               p.search_norm, p.created_at, p.updated_at,
               COALESCE(
                   json_agg(
                       json_build_object(
                           'id', t.id::text, 'slug', t.slug, 'label', t.label,
                           'group_kind', t.group_kind, 'color', t.color, 'icon', t.icon
                       ) ORDER BY t.group_kind, t.label
                   ) FILTER (WHERE t.id IS NOT NULL),
                   '[]'::json
               ) AS tags
        FROM imap.places p
        JOIN imap.users u ON u.id = p.owner_id
        LEFT JOIN imap.place_tags pt ON pt.place_id = p.id
        LEFT JOIN imap.tags t ON t.id = pt.tag_id
        WHERE {vis_sql}
    """
    params = list(vis_params)
    if statuses:
        base_sql += " AND p.status = ANY(%s)"
        params.append(statuses)
    if country_code:
        base_sql += " AND p.country_code = %s"
        params.append(country_code.upper())
    if region_city:
        base_sql += " AND p.region_city = %s"
        params.append(region_city)
    if bbox:
        try:
            min_lng, min_lat, max_lng, max_lat = [float(x) for x in bbox.split(",")]
            base_sql += " AND p.lng BETWEEN %s AND %s AND p.lat BETWEEN %s AND %s"
            params.extend([min_lng, max_lng, min_lat, max_lat])
        except ValueError:
            raise HTTPException(status_code=400, detail="Tham số bbox không hợp lệ.")

    base_sql += " GROUP BY p.id, u.username, u.display_name ORDER BY p.updated_at DESC, p.name ASC"
    cur.execute(base_sql, params)
    rows = dict_rows(cur)

    # Smart query parsing (#tag + Vietnamese unaccent text)
    inline_tags, text_query = parse_smart_query(q or "")
    combined_tags = []
    for raw_slug in tags + inline_tags:
        slug = slugify_tag(raw_slug)
        if slug and slug not in combined_tags:
            combined_tags.append(slug)

    norm_q = strip_accents(text_query) if text_query else ""
    filtered: list[dict] = []
    for row in rows:
        row_slugs = {t["slug"] for t in row["tags"]}
        if combined_tags:
            if tag_mode == "and" and not all(slug in row_slugs for slug in combined_tags):
                continue
            if tag_mode == "or" and not any(slug in row_slugs for slug in combined_tags):
                continue
        if norm_q:
            haystack = f"{row.pop('search_norm', '')} {' '.join(row_slugs)}"
            if norm_q not in haystack:
                continue
        else:
            row.pop("search_norm", None)
        row["is_owner"] = bool(user_id and row["owner_id"] == user_id)
        filtered.append(row)

    # Compute facets from visibility-scoped rows (or filtered? use visible base rows for dropdowns)
    countries = sorted({r["country_code"] for r in rows if r["country_code"]})
    cities = sorted({r["region_city"] for r in rows if r["region_city"]})
    tag_counts: dict[str, dict] = {}
    for r in rows:
        for t in r["tags"]:
            entry = tag_counts.setdefault(t["slug"], {**t, "count": 0})
            entry["count"] += 1

    facets = {
        "countries": countries,
        "cities": cities,
        "tags": sorted(tag_counts.values(), key=lambda x: (-x["count"], x["label"])),
    }
    return filtered, facets


@router.get("")
def list_places(
    sources: str = Query(default="mine,friends,public"),
    tags: str = Query(default=""),
    tag_mode: Literal["and", "or"] = Query(default="and"),
    statuses: str = Query(default=""),
    country_code: Optional[str] = Query(default=None),
    region_city: Optional[str] = Query(default=None),
    q: Optional[str] = Query(default=None),
    bbox: Optional[str] = Query(default=None),
    origin_lat: Optional[float] = Query(default=None, ge=-90.0, le=90.0),
    origin_lng: Optional[float] = Query(default=None, ge=-180.0, le=180.0),
    max_km: Optional[float] = Query(default=None, gt=0),
    user: Optional[dict] = Depends(get_current_user),
):
    """List visible places with multi-layer filters, tag mode, unaccent search, and origin radius."""
    source_list = [s.strip() for s in sources.split(",") if s.strip()]
    tag_list = [t.strip() for t in tags.split(",") if t.strip()]
    status_list = [s.strip() for s in statuses.split(",") if s.strip()]

    with get_db() as conn:
        with conn.cursor() as cur:
            places, facets = _query_places(
                cur, user, source_list, tag_list, tag_mode, status_list, country_code, region_city, q, bbox
            )

    if origin_lat is not None and origin_lng is not None:
        with_dist: list[dict] = []
        for p in places:
            dist = round(haversine_km(origin_lat, origin_lng, p["lat"], p["lng"]), 2)
            if max_km is not None and dist > max_km:
                continue
            p["distance_km"] = dist
            with_dist.append(p)
        places = with_dist

    return {"places": places, "total": len(places), "facets": facets}


@router.post("", status_code=201)
def create_place(payload: PlaceInput, user: dict = Depends(require_user)):
    """Create a new place with automatic personal tag resolution."""
    if payload.visibility == "public" and user["role"] != "admin":
        raise HTTPException(status_code=403, detail="Chỉ Admin mới có thể đăng địa điểm Public.")
    with get_db() as conn:
        with conn.cursor() as cur:
            place_id = _insert_place(cur, user["id"], payload)
            created = _fetch_place_by_id(cur, place_id)
            created["is_owner"] = True
            return created


@router.post("/batch", status_code=201)
def batch_create_places(payload: BatchPlacesRequest, user: dict = Depends(require_user)):
    """Unified PlaceInput batch endpoint for CSV/JSON imports, scripts, or LLM pipelines."""
    created_ids: list[str] = []
    with get_db() as conn:
        with conn.cursor() as cur:
            for item in payload.places:
                if item.visibility == "public" and user["role"] != "admin":
                    item = item.model_copy(update={"visibility": "private"})
                created_ids.append(_insert_place(cur, user["id"], item))
    return {"created": len(created_ids), "ids": created_ids}


@router.get("/export")
def export_places(
    format: Literal["json", "csv"] = Query(default="csv"),
    template_only: bool = Query(default=False),
    sources: str = Query(default="mine,friends,public"),
    user: Optional[dict] = Depends(get_current_user),
):
    """Export visible places or a blank PlaceInput template as CSV or JSON."""
    if template_only:
        sample = [
            {
                "name": "Ví dụ Quán Café",
                "lat": 10.77452,
                "lng": 106.70421,
                "address": "27 Ngô Đức Kế, Quận 1",
                "region_city": "TP.HCM",
                "country_code": "VN",
                "tags": ["cafe", "lam-viec"],
                "status": "want_to_go",
                "visibility": "private",
                "rating": 5,
                "notes": "Ghi chú ngắn gọn",
                "source_url": "",
            }
        ]
        rows = sample
    else:
        source_list = [s.strip() for s in sources.split(",") if s.strip()]
        with get_db() as conn:
            with conn.cursor() as cur:
                rows, _ = _query_places(cur, user, source_list, [], "and", [], None, None, None, None)

    if format == "json":
        clean_rows = [
            {
                "name": r["name"],
                "lat": r["lat"],
                "lng": r["lng"],
                "address": r.get("address", ""),
                "region_city": r.get("region_city", ""),
                "country_code": r.get("country_code", ""),
                "tags": [t["slug"] if isinstance(t, dict) else t for t in r.get("tags", [])],
                "status": r.get("status", "want_to_go"),
                "visibility": r.get("visibility", "private"),
                "rating": r.get("rating"),
                "notes": r.get("notes", ""),
                "source_url": r.get("source_url") or "",
            }
            for r in rows
        ]
        return Response(
            content=json.dumps({"places": clean_rows}, ensure_ascii=False, indent=2),
            media_type="application/json; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="imap-places.json"'},
        )

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        ["name", "lat", "lng", "address", "region_city", "country_code", "tags", "status", "visibility", "rating", "notes", "source_url"]
    )
    for r in rows:
        tag_str = ";".join(t["slug"] if isinstance(t, dict) else t for t in r.get("tags", []))
        writer.writerow(
            [
                r["name"],
                r["lat"],
                r["lng"],
                r.get("address", ""),
                r.get("region_city", ""),
                r.get("country_code", ""),
                tag_str,
                r.get("status", "want_to_go"),
                r.get("visibility", "private"),
                r.get("rating") or "",
                r.get("notes", ""),
                r.get("source_url") or "",
            ]
        )
    return Response(
        content="\ufeff" + buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="imap-places-template.csv"'},
    )


@router.patch("/{place_id}")
def update_place(place_id: str, payload: PlacePatch, user: dict = Depends(require_user)):
    """Update an existing place owned by the user (or public place by admin)."""
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT owner_id::text, visibility FROM imap.places WHERE id = %s::uuid", (place_id,))
            existing = dict_one(cur)
            if not existing:
                raise HTTPException(status_code=404, detail="Không tìm thấy địa điểm.")
            if existing["owner_id"] != user["id"] and not (existing["visibility"] == "public" and user["role"] == "admin"):
                raise HTTPException(status_code=403, detail="Bạn không có quyền sửa địa điểm này.")

            updates = payload.model_dump(exclude_unset=True)
            tags = updates.pop("tags", None)
            if updates.get("visibility") == "public" and user["role"] != "admin":
                raise HTTPException(status_code=403, detail="Chỉ Admin mới có thể đặt Public.")
            if "country_code" in updates and updates["country_code"]:
                updates["country_code"] = updates["country_code"].upper()

            if updates:
                assignments = []
                params = []
                for col, val in updates.items():
                    if col in ("metadata", "reference_price"):
                        assignments.append(f"{col} = %s::jsonb")
                        params.append(json.dumps(val or {}) if col == "metadata" else (json.dumps(val) if val is not None else None))
                    elif col in ("lat", "lng"):
                        assignments.append(f"{col} = %s")
                        params.append(round(val, 6))
                    else:
                        assignments.append(f"{col} = %s")
                        params.append(val.strip() if isinstance(val, str) else val)
                params.append(place_id)
                cur.execute(f"UPDATE imap.places SET {', '.join(assignments)} WHERE id = %s::uuid", params)

            if tags is not None:
                sync_place_tags(cur, existing["owner_id"], place_id, tags)

            updated = _fetch_place_by_id(cur, place_id)
            updated["is_owner"] = updated["owner_id"] == user["id"]
            return updated


@router.delete("/{place_id}")
def delete_place(place_id: str, user: dict = Depends(require_user)):
    """Delete a place owned by the user (or public place by admin)."""
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT owner_id::text, visibility FROM imap.places WHERE id = %s::uuid", (place_id,))
            existing = dict_one(cur)
            if not existing:
                raise HTTPException(status_code=404, detail="Không tìm thấy địa điểm.")
            if existing["owner_id"] != user["id"] and not (existing["visibility"] == "public" and user["role"] == "admin"):
                raise HTTPException(status_code=403, detail="Bạn không có quyền xóa địa điểm này.")
            cur.execute("DELETE FROM imap.places WHERE id = %s::uuid", (place_id,))
    return {"ok": True}
