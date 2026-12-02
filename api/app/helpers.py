"""Shared normalization, geo math, tag resolution, and visibility helpers."""
import math
import re
import unicodedata
import uuid
from typing import Optional

from .db import dict_one


def strip_accents(value: str) -> str:
    """Lowercase text and strip Vietnamese/Unicode diacritics."""
    text = value.strip().lower().replace("đ", "d")
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(ch for ch in decomposed if not unicodedata.combining(ch))


def slugify_tag(raw: str) -> str:
    """Convert arbitrary tag input (#Cà Phê -> ca-phe) into a valid tag slug."""
    cleaned = strip_accents(raw).lstrip("#")
    slug = re.sub(r"[^a-z0-9-]+", "-", cleaned).strip("-")
    return slug[:48]


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Calculate great-circle distance in kilometers between two WGS84 points."""
    rad = math.pi / 180.0
    dlat = (lat2 - lat1) * rad
    dlng = (lng2 - lng1) * rad
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(lat1 * rad) * math.cos(lat2 * rad) * math.sin(dlng / 2) ** 2
    )
    return 12742.0 * math.asin(math.sqrt(min(1.0, a)))


def parse_smart_query(raw_query: str) -> tuple[list[str], str]:
    """Split a search string into extracted #tag slugs and remaining free-text query."""
    if not raw_query:
        return [], ""
    inline_tags: list[str] = []
    text_parts: list[str] = []
    for token in raw_query.strip().split():
        if token.startswith("#") and len(token) > 1:
            slug = slugify_tag(token)
            if slug and slug not in inline_tags:
                inline_tags.append(slug)
        else:
            text_parts.append(token)
    return inline_tags, " ".join(text_parts)


def resolve_or_create_tag(cur, owner_id: str, raw_tag: str) -> Optional[uuid.UUID]:
    """Find an existing system/user tag by slug, or create a personal tag for owner_id."""
    slug = slugify_tag(raw_tag)
    if not slug:
        return None
    cur.execute(
        """
        SELECT id FROM imap.tags
        WHERE slug = %s AND (owner_id = %s::uuid OR owner_id IS NULL)
        ORDER BY owner_id NULLS LAST
        LIMIT 1
        """,
        (slug, owner_id),
    )
    row = dict_one(cur)
    if row:
        return row["id"]

    label = raw_tag.strip().lstrip("#")[:48] or slug
    cur.execute(
        """
        INSERT INTO imap.tags (owner_id, slug, label, group_kind, color, icon)
        VALUES (%s::uuid, %s, %s, 'custom', '#6366f1', 'tag')
        ON CONFLICT (COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid), slug)
        DO UPDATE SET label = imap.tags.label
        RETURNING id
        """,
        (owner_id, slug, label),
    )
    return dict_one(cur)["id"]


def sync_place_tags(cur, owner_id: str, place_id, raw_tags: list[str]) -> None:
    """Replace place_tags for a place from a list of tag names/slugs."""
    cur.execute("DELETE FROM imap.place_tags WHERE place_id = %s", (place_id,))
    seen: set[str] = set()
    for raw in raw_tags:
        slug = slugify_tag(raw)
        if not slug or slug in seen:
            continue
        seen.add(slug)
        tag_id = resolve_or_create_tag(cur, owner_id, raw)
        if tag_id:
            cur.execute(
                "INSERT INTO imap.place_tags (place_id, tag_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                (place_id, tag_id),
            )


def build_visibility_clause(user_id: Optional[str], sources: list[str]) -> tuple[str, list]:
    """Return SQL predicate and bind params enforcing ownership & friend visibility."""
    selected = set(sources) if sources else {"mine", "friends", "public"}
    if not user_id:
        if "public" in selected:
            return "p.visibility = 'public'", []
        return "FALSE", []

    clauses: list[str] = []
    params: list = []
    if "mine" in selected:
        clauses.append("p.owner_id = %s::uuid")
        params.append(user_id)
    if "friends" in selected:
        clauses.append(
            """(p.visibility IN ('friends', 'public') AND EXISTS (
                SELECT 1 FROM imap.friendships f
                WHERE f.status = 'accepted'
                  AND ((f.requester_id = %s::uuid AND f.addressee_id = p.owner_id)
                    OR (f.addressee_id = %s::uuid AND f.requester_id = p.owner_id))
            ))"""
        )
        params.extend([user_id, user_id])
    if "public" in selected:
        clauses.append("p.visibility = 'public'")

    if not clauses:
        return "FALSE", []
    return "(" + " OR ".join(clauses) + ")", params
