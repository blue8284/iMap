"""Idempotent seed data for initial users, tags, demo global places, layers, and trip."""
import json
import uuid

from . import config
from .auth import hash_secret
from .db import dict_one, get_db
from .itinerary_store import resolve_route

# Deterministic UUIDs so re-running seed never duplicates demo data
DEMO_NAMESPACE = uuid.UUID("776109e2-7482-468d-8e23-2c913b870000")


def _demo_uuid(key: str) -> uuid.UUID:
    return uuid.uuid5(DEMO_NAMESPACE, key)


SYSTEM_TAGS = [
    ("cafe", "Café", "category", "#f59e0b", "coffee"),
    ("quan-an", "Quán ăn", "category", "#ef4444", "utensils"),
    ("tham-quan", "Tham quan", "category", "#3b82f6", "compass"),
    ("san-cau-long", "Sân cầu lông", "category", "#10b981", "court"),
    ("view-dep", "View đẹp", "vibe", "#8b5cf6", "sparkles"),
    ("lam-viec", "Làm việc", "vibe", "#06b6d4", "laptop"),
    ("chill", "Chill", "vibe", "#ec4899", "moon"),
    ("mua-sam", "Mua sắm", "category", "#f97316", "bag"),
]

DEMO_PLACES = [
    {
        "key": "place-laviet-dalat",
        "owner": "admin",
        "visibility": "public",
        "status": "favorite",
        "name": "Là Việt Coffee",
        "address": "200 Nguyễn Công Trứ, Phường 8, Đà Lạt",
        "country_code": "VN",
        "region_city": "Đà Lạt",
        "lat": 11.95168,
        "lng": 108.44192,
        "rating": 5,
        "notes": "Không gian xưởng rang rộng rãi, cà phê specialty chất lượng.",
        "tags": ["cafe", "lam-viec", "chill"],
        "metadata": {"price_level": "$$", "google_maps_url": "https://maps.google.com/?q=11.95168,108.44192"},
    },
    {
        "key": "place-tui-mo-to",
        "owner": "admin",
        "visibility": "public",
        "status": "want_to_go",
        "name": "Tiệm Cà Phê Túi Mơ To",
        "address": "Hẻm 31 Sào Nam, Phường 11, Đà Lạt",
        "country_code": "VN",
        "region_city": "Đà Lạt",
        "lat": 11.94421,
        "lng": 108.47305,
        "rating": 4,
        "notes": "Vườn cúc họa mi và view thung lũng rất chill buổi chiều.",
        "tags": ["cafe", "view-dep", "chill"],
        "metadata": {"price_level": "$$"},
    },
    {
        "key": "place-banh-uot-long-ga-trang",
        "owner": "guest1",
        "visibility": "friends",
        "status": "visited",
        "name": "Bánh Ướt Lòng Gà Trang",
        "address": "15F Tăng Bạt Hổ, Phường 1, Đà Lạt",
        "country_code": "VN",
        "region_city": "Đà Lạt",
        "lat": 11.94389,
        "lng": 108.43572,
        "rating": 5,
        "notes": "Quán ăn sáng quen thuộc, nước mắm pha rất vừa.",
        "tags": ["quan-an"],
        "metadata": {"price_level": "$"},
    },
    {
        "key": "place-quang-truong-lam-vien",
        "owner": "admin",
        "visibility": "public",
        "status": "visited",
        "name": "Quảng trường Lâm Viên",
        "address": "Đường Trần Quốc Toản, Phường 1, Đà Lạt",
        "country_code": "VN",
        "region_city": "Đà Lạt",
        "lat": 11.94036,
        "lng": 108.44269,
        "rating": 4,
        "notes": "Điểm dạo bộ buổi tối ngay bên Hồ Xuân Hương.",
        "tags": ["tham-quan", "view-dep", "chill"],
        "metadata": {},
    },
    {
        "key": "place-the-workshop-q1",
        "owner": "admin",
        "visibility": "public",
        "status": "favorite",
        "name": "The Workshop Coffee",
        "address": "27 Ngô Đức Kế, Bến Nghé, Quận 1, TP.HCM",
        "country_code": "VN",
        "region_city": "TP.HCM",
        "lat": 10.77452,
        "lng": 106.70421,
        "rating": 5,
        "notes": "Pour-over rất ngon, bàn dài dễ ngồi làm việc laptop.",
        "tags": ["cafe", "lam-viec"],
        "metadata": {"price_level": "$$"},
    },
    {
        "key": "place-okio-q1",
        "owner": "admin",
        "visibility": "private",
        "status": "visited",
        "name": "Okkio Caffe — Lê Lợi",
        "address": "120-122 Lê Lợi, Bến Thành, Quận 1, TP.HCM",
        "country_code": "VN",
        "region_city": "TP.HCM",
        "lat": 10.77281,
        "lng": 106.69896,
        "rating": 5,
        "notes": "Cửa sổ nhìn thẳng ra Chợ Bến Thành, retro rất đẹp.",
        "tags": ["cafe", "view-dep", "chill"],
        "metadata": {"price_level": "$$"},
    },
    {
        "key": "place-pho-hoa-pasteur",
        "owner": "admin",
        "visibility": "public",
        "status": "visited",
        "name": "Phở Hòa Pasteur",
        "address": "260C Pasteur, Phường 8, Quận 3, TP.HCM",
        "country_code": "VN",
        "region_city": "TP.HCM",
        "lat": 10.78714,
        "lng": 106.68941,
        "rating": 4,
        "notes": "Nước dùng đậm, tiện ghé buổi sáng hoặc trưa.",
        "tags": ["quan-an"],
        "metadata": {"price_level": "$$"},
    },
    {
        "key": "place-com-tam-ba-ghien",
        "owner": "guest1",
        "visibility": "friends",
        "status": "favorite",
        "name": "Cơm Tấm Ba Ghiền",
        "address": "84 Đặng Văn Ngữ, Phường 10, Phú Nhuận, TP.HCM",
        "country_code": "VN",
        "region_city": "TP.HCM",
        "lat": 10.79391,
        "lng": 106.67255,
        "rating": 5,
        "notes": "Sườn to, mỡ hành thơm, đông vào giờ trưa.",
        "tags": ["quan-an"],
        "metadata": {"price_level": "$"},
    },
    {
        "key": "place-san-cau-long-t79",
        "owner": "admin",
        "visibility": "public",
        "status": "visited",
        "name": "CLB Cầu Lông T79",
        "address": "248/1 Nguyễn Thái Bình, Tân Bình, TP.HCM",
        "country_code": "VN",
        "region_city": "TP.HCM",
        "lat": 10.79665,
        "lng": 106.64785,
        "rating": 4,
        "notes": "Dữ liệu kế thừa từ iMap v1: thảm tiêu chuẩn, gửi xe rộng.",
        "tags": ["san-cau-long"],
        "metadata": {"extra": {"court_count": 8, "legacy_imap_v1": True}},
    },
    {
        "key": "place-san-cau-long-khang-an",
        "owner": "admin",
        "visibility": "public",
        "status": "want_to_go",
        "name": "Sân Cầu Lông Khang An",
        "address": "18A Phan Văn Trị, Gò Vấp, TP.HCM",
        "country_code": "VN",
        "region_city": "TP.HCM",
        "lat": 10.82914,
        "lng": 106.68812,
        "rating": 4,
        "notes": "Sân sáng, trần cao, thuận tiện hẹn nhóm khu Bắc SG.",
        "tags": ["san-cau-long"],
        "metadata": {"extra": {"court_count": 10}},
    },
    {
        "key": "place-thao-dien-cafe",
        "owner": "admin",
        "visibility": "public",
        "status": "want_to_go",
        "name": "Mầm Coffee & Tea",
        "address": "42 Xuân Thủy, Thảo Điền, Thủ Đức, TP.HCM",
        "country_code": "VN",
        "region_city": "TP.HCM",
        "lat": 10.80351,
        "lng": 106.73362,
        "rating": 4,
        "notes": "Nhiều cây xanh, yên tĩnh ngồi đọc sách.",
        "tags": ["cafe", "lam-viec", "chill"],
        "metadata": {},
    },
    {
        "key": "place-hanoi-tran-quoc",
        "owner": "admin",
        "visibility": "public",
        "status": "want_to_go",
        "name": "Cà Phê Giảng — Nguyễn Hữu Huân",
        "address": "39 Nguyễn Hữu Huân, Hoàn Kiếm, Hà Nội",
        "country_code": "VN",
        "region_city": "Hà Nội",
        "lat": 21.03385,
        "lng": 105.85432,
        "rating": 5,
        "notes": "Cà phê trứng kinh điển trong ngõ nhỏ phố cổ.",
        "tags": ["cafe", "tham-quan"],
        "metadata": {"price_level": "$"},
    },
    {
        "key": "place-hanoi-bun-cha",
        "owner": "guest1",
        "visibility": "friends",
        "status": "want_to_go",
        "name": "Bún Chả Đắc Kim",
        "address": "1 Hàng Mành, Hoàn Kiếm, Hà Nội",
        "country_code": "VN",
        "region_city": "Hà Nội",
        "lat": 21.03294,
        "lng": 105.84739,
        "rating": 4,
        "notes": "Nem cua bể và chả nướng đậm vị.",
        "tags": ["quan-an"],
        "metadata": {},
    },
    {
        "key": "place-tokyo-koffee-mameya",
        "owner": "admin",
        "visibility": "public",
        "status": "want_to_go",
        "name": "Koffee Mameya",
        "address": "4-15-3 Jingumae, Shibuya-ku, Tokyo",
        "country_code": "JP",
        "region_city": "Tokyo",
        "lat": 35.66739,
        "lng": 139.71072,
        "rating": 5,
        "notes": "Quầy barista tư vấn hạt cà phê như phòng thí nghiệm tối giản.",
        "tags": ["cafe", "tham-quan"],
        "metadata": {"price_level": "$$$"},
    },
    {
        "key": "place-tokyo-sensoji",
        "owner": "admin",
        "visibility": "public",
        "status": "want_to_go",
        "name": "Chùa Senso-ji (Asakusa)",
        "address": "2-3-1 Asakusa, Taito-ku, Tokyo",
        "country_code": "JP",
        "region_city": "Tokyo",
        "lat": 35.71476,
        "lng": 139.79665,
        "rating": 5,
        "notes": "Nên đi sáng sớm trước 8h để tránh đông đúc.",
        "tags": ["tham-quan", "view-dep"],
        "metadata": {},
    },
    {
        "key": "place-tokyo-tsukiji-sushi",
        "owner": "admin",
        "visibility": "private",
        "status": "want_to_go",
        "name": "Tsukiji Outer Market",
        "address": "4-16-2 Tsukiji, Chuo-ku, Tokyo",
        "country_code": "JP",
        "region_city": "Tokyo",
        "lat": 35.66549,
        "lng": 139.77067,
        "rating": 5,
        "notes": "Ăn sáng hải sản tươi sống và tamagoyaki.",
        "tags": ["quan-an", "tham-quan"],
        "metadata": {},
    },
    {
        "key": "place-bangkok-factory-coffee",
        "owner": "admin",
        "visibility": "public",
        "status": "want_to_go",
        "name": "Factory Coffee Bangkok",
        "address": "49 Phaya Thai Rd, Ratchathewi, Bangkok",
        "country_code": "TH",
        "region_city": "Bangkok",
        "lat": 13.75741,
        "lng": 100.53498,
        "rating": 5,
        "notes": "Signature Phaya Thai & Moscow coffee rất nổi tiếng.",
        "tags": ["cafe", "chill"],
        "metadata": {"price_level": "$$"},
    },
    {
        "key": "place-bangkok-wat-arun",
        "owner": "admin",
        "visibility": "public",
        "status": "want_to_go",
        "name": "Wat Arun (Chùa Bình Minh)",
        "address": "158 Thanon Wang Doem, Bangkok Yai, Bangkok",
        "country_code": "TH",
        "region_city": "Bangkok",
        "lat": 13.74369,
        "lng": 100.48891,
        "rating": 5,
        "notes": "Đẹp nhất lúc hoàng hôn nhìn từ bờ đối diện sông Chao Phraya.",
        "tags": ["tham-quan", "view-dep"],
        "metadata": {},
    },
]


def seed_initial_data() -> None:
    """Idempotently populate starter accounts, system tags, demo places, layers, and sample trip."""
    users_spec = [
        ("admin", "Admin", "admin", config.SEED_ADMIN_PASSCODE),
        ("guest1", "Guest 1", "user", config.SEED_GUEST1_PASSCODE),
        ("guest2", "Guest 2", "user", config.SEED_GUEST2_PASSCODE),
    ]

    with get_db() as conn:
        with conn.cursor() as cur:
            user_ids: dict[str, uuid.UUID] = {}
            for username, display_name, role, passcode in users_spec:
                cur.execute(
                    """
                    INSERT INTO imap.users (id, username, display_name, auth_provider, passcode_hash, role)
                    VALUES (%s, %s, %s, 'passcode', %s, %s)
                    ON CONFLICT (username) DO UPDATE
                      SET display_name = COALESCE(imap.users.display_name, EXCLUDED.display_name)
                    RETURNING id
                    """,
                    (_demo_uuid(f"user-{username}"), username, display_name, hash_secret(passcode), role),
                )
                row = dict_one(cur)
                user_ids[username] = row["id"]

            # Seed friendship between admin and guest1
            cur.execute(
                """
                INSERT INTO imap.friendships (id, requester_id, addressee_id, status)
                VALUES (%s, %s, %s, 'accepted')
                ON CONFLICT DO NOTHING
                """,
                (_demo_uuid("friend-admin-guest1"), user_ids["admin"], user_ids["guest1"]),
            )

            # Seed system tags (owner_id IS NULL)
            tag_ids: dict[str, uuid.UUID] = {}
            for slug, label, group_kind, color, icon in SYSTEM_TAGS:
                cur.execute(
                    """
                    INSERT INTO imap.tags (id, owner_id, slug, label, group_kind, color, icon)
                    VALUES (%s, NULL, %s, %s, %s, %s, %s)
                    ON CONFLICT (COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid), slug)
                    DO UPDATE SET label = EXCLUDED.label, color = EXCLUDED.color, icon = EXCLUDED.icon
                    RETURNING id
                    """,
                    (_demo_uuid(f"tag-{slug}"), slug, label, group_kind, color, icon),
                )
                tag_ids[slug] = dict_one(cur)["id"]

            # Seed demo places only if demo places don't exist yet (so user edits/deletes stick)
            cur.execute("SELECT COUNT(*) FROM imap.places WHERE source_type = 'demo'")
            existing_demo_count = cur.fetchone()[0]
            if existing_demo_count == 0:
                place_ids: dict[str, uuid.UUID] = {}
                for p in DEMO_PLACES:
                    pid = _demo_uuid(p["key"])
                    place_ids[p["key"]] = pid
                    cur.execute(
                        """
                        INSERT INTO imap.places (
                            id, owner_id, visibility, status, name, address,
                            country_code, region_city, lat, lng, rating, notes,
                            source_type, metadata
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'demo', %s::jsonb)
                        ON CONFLICT (id) DO NOTHING
                        """,
                        (
                            pid,
                            user_ids[p["owner"]],
                            p["visibility"],
                            p["status"],
                            p["name"],
                            p["address"],
                            p["country_code"],
                            p["region_city"],
                            p["lat"],
                            p["lng"],
                            p["rating"],
                            p["notes"],
                            json.dumps(p["metadata"]),
                        ),
                    )
                    for slug in p["tags"]:
                        if slug in tag_ids:
                            cur.execute(
                                """
                                INSERT INTO imap.place_tags (place_id, tag_id)
                                VALUES (%s, %s)
                                ON CONFLICT DO NOTHING
                                """,
                                (pid, tag_ids[slug]),
                            )

                # Seed saved map layers for admin
                layers = [
                    (
                        "layer-cafe-sg",
                        "Cafe làm việc SG",
                        "destination_filter",
                        {"tags": ["cafe", "lam-viec"], "region_city": "TP.HCM", "tag_mode": "and"},
                        True,
                        1,
                    ),
                    (
                        "layer-sg-origins",
                        "Mốc quen thuộc SG",
                        "origin_set",
                        {
                            "origins": [
                                {"label": "Chợ Bến Thành (Trung tâm Q1)", "lat": 10.7725, "lng": 106.6980},
                                {"label": "Công viên Gia Định", "lat": 10.8168, "lng": 106.6759},
                            ]
                        },
                        True,
                        2,
                    ),
                ]
                for key, name, ltype, cfg, pinned, order in layers:
                    cur.execute(
                        """
                        INSERT INTO imap.map_layers (id, owner_id, name, layer_type, config, is_pinned, sort_order)
                        VALUES (%s, %s, %s, %s, %s::jsonb, %s, %s)
                        ON CONFLICT (id) DO NOTHING
                        """,
                        (_demo_uuid(key), user_ids["admin"], name, ltype, json.dumps(cfg), pinned, order),
                    )

                # Seed sample Trip: Đà Lạt Cuối Tuần
                trip_id = _demo_uuid("trip-dalat-weekend")
                cur.execute(
                    """
                    INSERT INTO imap.trips (id, owner_id, title, description, start_date, end_date, status)
                    VALUES (%s, %s, %s, %s, '2026-12-12', '2026-12-14', 'planning')
                    ON CONFLICT (id) DO NOTHING
                    """,
                    (trip_id, user_ids["admin"], "Đà Lạt Cuối Tuần", "Lịch trình café, ăn sáng và ngắm cảnh quanh Hồ Xuân Hương."),
                )
                cur.execute(
                    """
                    INSERT INTO imap.trip_members (trip_id, user_id, role, origin_label, origin_lat, origin_lng, share_origin, attending)
                    VALUES
                      (%s, %s, 'owner', 'Ga Đà Lạt', 11.9412, 108.4551, TRUE, TRUE),
                      (%s, %s, 'editor', 'Bến xe Liên Tỉnh Đà Lạt', 11.9261, 108.4452, TRUE, TRUE)
                    ON CONFLICT DO NOTHING
                    """,
                    (trip_id, user_ids["admin"], trip_id, user_ids["guest1"]),
                )
                cur.execute(
                    """
                    INSERT INTO imap.trip_origins (id, trip_id, label, lat, lng, day_number, is_active)
                    VALUES (%s, %s, 'Khách sạn Trung tâm Đà Lạt', 11.9428, 108.4384, 1, TRUE)
                    ON CONFLICT (id) DO NOTHING
                    """,
                    (_demo_uuid("trip-origin-dalat-hotel"), trip_id),
                )
                stops = [
                    ("stop-1", "place-banh-uot-long-ga-trang", 1, 1, "Ăn sáng ngày 1"),
                    ("stop-2", "place-laviet-dalat", 1, 2, "Ngồi café sáng"),
                    ("stop-3", "place-tui-mo-to", 1, 3, "Chụp ảnh hoàng hôn"),
                    ("stop-4", "place-quang-truong-lam-vien", 2, 1, "Dạo bộ quanh hồ"),
                ]
                for stop_key, place_key, day_no, order, note in stops:
                    route_id = resolve_route(cur, trip_id, day_no)
                    cur.execute(
                        """
                        INSERT INTO imap.trip_stops (id, trip_id, place_id, day_number, sort_order, added_by, note, route_id)
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT DO NOTHING
                        """,
                        (_demo_uuid(stop_key), trip_id, place_ids[place_key], day_no, order, user_ids["admin"], note, route_id),
                    )
