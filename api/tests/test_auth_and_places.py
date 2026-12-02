"""Tests for cookie auth, global places, unaccent+#tag search, layers, batch, and export."""
from app import config
from conftest import login_as


def test_health_and_anonymous_public_places(client_factory):
    anon = client_factory()
    r = anon.get("/api/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"

    me = anon.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json()["signed_in"] is False

    # Anonymous sees only public demo places (Tokyo, Bangkok, Đà Lạt, TP.HCM)
    places = anon.get("/api/places").json()["places"]
    assert len(places) >= 10
    assert all(p["visibility"] == "public" for p in places)
    assert any(p["country_code"] == "JP" for p in places)


def test_cookie_login_and_visibility_isolation(client_factory):
    admin_c = client_factory()
    guest2_c = client_factory()

    admin_user = login_as(admin_c, "admin", config.SEED_ADMIN_PASSCODE)
    assert admin_user["role"] == "admin"
    assert admin_c.get("/api/auth/me").json()["signed_in"] is True

    guest2_user = login_as(guest2_c, "guest2", config.SEED_GUEST2_PASSCODE)
    assert guest2_user["role"] == "user"

    # guest2 creates a private global place (Paris) with custom tag
    created = guest2_c.post(
        "/api/places",
        json={
            "name": "Café de Flore Test",
            "lat": 48.8540,
            "lng": 2.3325,
            "country_code": "FR",
            "region_city": "Paris",
            "visibility": "private",
            "tags": ["cafe", "paris-test"],
            "notes": "Quán cà phê cổ điển ở Paris",
        },
    )
    assert created.status_code == 201, created.text
    place_id = created.json()["id"]

    try:
        # guest2 sees it; admin does not see guest2's private place
        g2_ids = {p["id"] for p in guest2_c.get("/api/places?sources=mine").json()["places"]}
        assert place_id in g2_ids

        admin_ids = {p["id"] for p in admin_c.get("/api/places").json()["places"]}
        assert place_id not in admin_ids

        # Vietnamese unaccent + #tag smart search
        search_res = guest2_c.get("/api/places", params={"q": "#paris-test co dien"}).json()["places"]
        assert len(search_res) == 1
        assert search_res[0]["id"] == place_id
    finally:
        del_res = guest2_c.delete(f"/api/places/{place_id}")
        assert del_res.status_code == 200


def test_tag_and_or_filter_radius_batch_and_export(client_factory):
    c = client_factory()
    login_as(c, "admin", config.SEED_ADMIN_PASSCODE)

    # AND mode vs OR mode on tags
    and_places = c.get("/api/places", params={"tags": "cafe,lam-viec", "tag_mode": "and"}).json()["places"]
    or_places = c.get("/api/places", params={"tags": "cafe,lam-viec", "tag_mode": "or"}).json()["places"]
    assert len(and_places) >= 2
    assert len(or_places) >= len(and_places)
    for p in and_places:
        slugs = {t["slug"] for t in p["tags"]}
        assert {"cafe", "lam-viec"}.issubset(slugs)

    # Radius filter from Chợ Bến Thành (10.7725, 106.6980)
    near_q1 = c.get(
        "/api/places",
        params={"origin_lat": 10.7725, "origin_lng": 106.6980, "max_km": 3.0},
    ).json()["places"]
    assert len(near_q1) >= 2
    assert all(p["distance_km"] <= 3.0 for p in near_q1)

    # Batch create + cleanup
    batch_res = c.post(
        "/api/places/batch",
        json={
            "places": [
                {
                    "name": "Batch Test Spot",
                    "lat": 16.0544,
                    "lng": 108.2022,
                    "region_city": "Đà Nẵng",
                    "country_code": "VN",
                    "tags": ["quan-an"],
                    "source_type": "import_file",
                }
            ]
        },
    )
    assert batch_res.status_code == 201
    batch_id = batch_res.json()["ids"][0]
    try:
        csv_res = c.get("/api/places/export", params={"format": "csv", "template_only": "true"})
        assert csv_res.status_code == 200
        assert "name,lat,lng,address" in csv_res.text

        json_res = c.get("/api/places/export", params={"format": "json"})
        assert json_res.status_code == 200
        assert "places" in json_res.json()
    finally:
        c.delete(f"/api/places/{batch_id}")


def test_saved_layers_crud(client_factory):
    c = client_factory()
    login_as(c, "admin", config.SEED_ADMIN_PASSCODE)

    res = c.post(
        "/api/layers",
        json={
            "name": "Test Layer Tokyo",
            "layer_type": "destination_filter",
            "config": {"country_code": "JP", "tags": ["cafe"]},
            "is_pinned": False,
        },
    )
    assert res.status_code == 201
    layer_id = res.json()["id"]
    try:
        layers = c.get("/api/layers").json()["layers"]
        assert any(l["id"] == layer_id for l in layers)
    finally:
        assert c.delete(f"/api/layers/{layer_id}").status_code == 200
