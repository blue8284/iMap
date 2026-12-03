"""Regression coverage for collections, visit identity and scoped departure routing."""
from app import config
from app import routing
from conftest import login_as


def success(response):
    assert response.is_success, response.text
    return response.json()


def test_collections_and_repeated_visits(client_factory):
    owner, viewer, outsider = (client_factory() for _ in range(3))
    login_as(owner, "guest1", config.SEED_GUEST1_PASSCODE)
    viewer_user = login_as(viewer, "guest2", config.SEED_GUEST2_PASSCODE)
    login_as(outsider, "admin", config.SEED_ADMIN_PASSCODE)
    price = {"minimum": 60_000, "maximum": 80_000, "unit": "person", "currency": "VND", "note": "Vé"}
    place = success(owner.post("/api/places", json={
        "name": "Chi phí Đà Lạt", "lat": 11.94, "lng": 108.44, "reference_price": price,
        "notes": "ghi chú cá nhân", "tags": ["cafe", "view-dep", "chill"],
    }))
    place_id = place["id"]
    collections = []
    trips = []
    try:
        for name in ("Đà Lạt", "Café"):
            collection = success(owner.post("/api/collections", json={"name": name, "place_ids": [place_id]}))
            collections.append("/api/collections/" + collection["id"])
        first, second = collections
        for path in collections:
            assert success(owner.get(path))["places"][0]["id"] == place_id
        success(owner.post(first + "/viewers", json={"username": "guest2"}))
        shared = success(viewer.get(first))["places"][0]
        assert set(shared) == {"id", "name", "address", "lat", "lng", "unavailable"}
        assert viewer.put(first, json={"name": "Bị từ chối"}).status_code == 403
        assert outsider.get(first).status_code == 404
        assert viewer.get(second).status_code == 404

        trip = "/api/trips/" + success(owner.post("/api/trips", json={"title": "Đà Lạt cuối tuần"}))["id"]
        trips.append((owner, trip))
        success(owner.post(trip + "/members", json={"username": "guest2"}))
        assert success(viewer.get(trip))["trip"]["my_role"] == "viewer"
        assert viewer.put(trip + "/days/1", json={"name": "Bị từ chối"}).status_code == 403
        assert viewer.post(trip + "/stops", json={"place_id": place_id}).status_code == 403
        success(owner.put(trip + "/days/2", json={"name": "Sáng Chủ nhật", "local_date": "2026-12-13"}))
        second_route = success(owner.post(trip + "/days/1/routes", json={"name": "Chiều", "connect_previous": True}))
        payload = {"stops": [
            {"place_id": place_id, "stay_minutes": 20},
            {"place_id": place_id, "stay_minutes": 35},
            {"place_id": place_id, "day_number": 2, "stay_minutes": 45},
            {"place_id": place_id, "route_id": second_route["id"]},
        ]}
        visits = success(owner.post(trip + "/stops/batch", json=payload))["stops"]
        assert len({stop["id"] for stop in visits}) == 4
        success(owner.patch("/api/places/" + place_id, json={"reference_price": {"minimum": 0}}))
        first_route = trip + "/routes/" + visits[0]["route_id"] + "/order"
        before = [visits[0]["id"], visits[1]["id"]]
        after = list(reversed(before))
        success(owner.put(first_route, json={"stop_ids": after, "previous_ids": before}))
        assert owner.put(first_route, json={"stop_ids": after, "previous_ids": before}).status_code == 409
        stops = success(viewer.get(trip))["stops"]
        assert [stop["id"] for stop in stops[:2]] == after
        assert [stop["stay_minutes"] for stop in stops[:3]] == [35, 20, 0]
        assert stops[0]["estimated_price"] == price
        assert "tags" not in stops[0] and "rating" not in stops[0]
        assert outsider.get(trip).status_code == 404
        assert viewer.delete(trip + "/stops/" + stops[0]["id"]).status_code == 403
        success(owner.delete(trip + "/stops/" + stops[0]["id"]))
        assert len(success(owner.get(trip))["stops"]) == 3
        success(owner.delete(trip + "/routes/" + second_route["id"]))
        assert owner.delete(trip + "/routes/" + visits[0]["route_id"]).status_code == 400
        success(owner.delete(trip + "/days/2"))
        assert owner.delete(trip + "/days/1").status_code == 400

        borrowed_trip = "/api/trips/" + success(viewer.post("/api/trips", json={"title": "Địa điểm mượn"}))["id"]
        trips.append((viewer, borrowed_trip))
        assert viewer.post(borrowed_trip + "/stops", json={"place_id": place_id}).status_code == 404
        success(viewer.post(borrowed_trip + "/stops", json={"place_id": place_id, "collection_id": collections[0].rsplit("/", 1)[1]}))
        assert success(viewer.get(borrowed_trip))["stops"][0]["name"] == place["name"]
        success(owner.delete(first + "/viewers/" + viewer_user["id"]))
        unavailable = success(viewer.get(borrowed_trip))["stops"][0]
        assert unavailable["unavailable"] and unavailable["lat"] is None and unavailable["estimated_price"] is None
    finally:
        for client, trip in reversed(trips):
            success(client.delete(trip))
        for path in collections:
            success(owner.delete(path))
        success(owner.delete("/api/places/" + place_id))


def test_profile_grants_and_trip_private_leg_revocation(client_factory, monkeypatch):
    owner, member, viewer = (client_factory() for _ in range(3))
    owner_user = login_as(owner, "admin", config.SEED_ADMIN_PASSCODE)
    member_user = login_as(member, "guest1", config.SEED_GUEST1_PASSCODE)
    login_as(viewer, "guest2", config.SEED_GUEST2_PASSCODE)
    monkeypatch.setattr(routing.config, "OSRM_ALLOW_PRIVATE_ORIGINS", True)
    monkeypatch.setattr(routing, "_provider_route",
                        lambda start, end: {"geometry": [start, end], "km": 4, "seconds": 900})
    origin = success(member.post("/api/profile-origins", json={
        "label": "Ga Đà Lạt", "lat": 11.9412, "lng": 108.4551, "is_default": True,
    }))
    path = "/api/profile-origins/" + origin["id"]
    trip = "/api/trips/" + success(owner.post("/api/trips", json={"title": "Thử quyền chia sẻ"}))["id"]
    private_leg = "member:" + member_user["id"]
    try:
        assert success(owner.get("/api/profile-origins"))["shared"] == []
        assert member.put(path + "/grants/" + member_user["id"]).status_code == 404
        success(member.put(path + "/grants/" + owner_user["id"]))
        assert success(owner.get("/api/profile-origins"))["shared"][0]["id"] == origin["id"]
        assert success(viewer.get("/api/profile-origins"))["shared"] == []
        success(owner.post(trip + "/members", json={"username": "guest1", "attending": True}))
        success(owner.post(trip + "/members", json={"username": "guest2"}))
        assert next(m for m in success(owner.get(trip))["members"] if m["user_id"] == member_user["id"])["has_shared_profile_origin"]
        meeting = success(owner.post(trip + "/origins", json={"label": "Điểm hẹn", "lat": 11.9428, "lng": 108.4384}))
        success(owner.put(trip + "/days/1", json={"meeting_time": "08:00", "meeting_origin_id": meeting["id"]}))
        success(member.patch(trip + "/members/me", json={"profile_origin_id": origin["id"]}))
        read_as_viewer = success(viewer.get(trip))
        assert next(m for m in read_as_viewer["members"] if m["user_id"] == member_user["id"])["origin_lat"] is None
        assert private_leg not in success(viewer.get(trip + "/days/1/routing"))["legs"]
        assert success(owner.get(trip + "/days/1/routing"))["legs"][private_leg]["seconds"] == 900
        success(member.put(path, json={"label": "Ga đã đổi", "lat": 11.95, "lng": 108.47}))
        assert next(m for m in success(owner.get(trip))["members"] if m["user_id"] == member_user["id"])["origin_label"] == "Ga Đà Lạt"
        success(member.patch(trip + "/members/me", json={
            "profile_origin_id": origin["id"], "day_number": 1, "for_participants": True,
        }))
        assert private_leg not in success(viewer.get(trip + "/days/1/routing"))["legs"]
        success(viewer.patch(trip + "/members/me", json={"attending": True}))
        assert success(viewer.get(trip + "/days/1/routing"))["legs"][private_leg]["geometry"][0] == [11.95, 108.47]
        success(member.patch(trip + "/members/me", json={"share_origin": False}))
        assert success(owner.get(trip))["day_origins"] == []
        assert success(owner.get(trip + "/days/1/routing"))["legs"] == {}
        pickup = success(owner.post(trip + "/origins", json={
            "label": "Đón ở ga", "lat": 11.9412, "lng": 108.4551, "day_number": 1, "pickup_people": 1,
        }))
        assert "pickup:" + pickup["id"] in success(viewer.get(trip + "/days/1/routing"))["legs"]
        extra_cost = {"label": "Giữ xe", "estimated_price": {"minimum": 120_000, "unit": "group"}}
        costs_path = trip + "/days/1/costs"
        success(owner.put(costs_path, json={"costs": [extra_cost], "previous_costs": []}))
        assert owner.put(costs_path, json={"costs": [], "previous_costs": []}).status_code == 409
        assert viewer.put(costs_path, json={"costs": [], "previous_costs": []}).status_code == 403
        assert success(viewer.get(trip))["days"][0]["extra_costs"][0]["estimated_price"]["minimum"] == 120_000
        success(member.delete(path + "/grants/" + owner_user["id"]))
        assert success(owner.get("/api/profile-origins"))["shared"] == []
        success(owner.delete(trip + "/members/" + member_user["id"]))
        assert member.get(trip).status_code == 404
    finally:
        success(owner.delete(trip))
        success(member.delete(path))
