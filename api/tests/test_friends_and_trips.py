"""Tests for user lookup, friendships, and Trips with friends & shared origins."""
from app import config
from conftest import login_as


def test_friendship_lookup_and_trip_workflow(client_factory):
    g1 = client_factory()
    g2 = client_factory()

    g1_user = login_as(g1, "guest1", config.SEED_GUEST1_PASSCODE)
    g2_user = login_as(g2, "guest2", config.SEED_GUEST2_PASSCODE)

    # Lookup guest2 by exact user_id
    lookup = g1.get("/api/friends/lookup", params={"q": g2_user["id"]})
    assert lookup.status_code == 200
    assert lookup.json()["users"][0]["username"] == "guest2"

    # Send friend request guest1 -> guest2
    req_res = g1.post("/api/friends/request", json={"target_user_id": g2_user["id"]})
    assert req_res.status_code == 201, req_res.text
    friendship_id = req_res.json()["friendship_id"]

    try:
        # guest2 accepts
        acc_res = g2.post(f"/api/friends/{friendship_id}/respond", json={"action": "accept"})
        assert acc_res.status_code == 200
        assert acc_res.json()["status"] == "accepted"

        # guest1 creates a Trip and adds guest2 by user_id
        trip_res = g1.post(
            "/api/trips",
            json={"title": "Test Trip Bangkok", "description": "Cafe hopping"},
        )
        assert trip_res.status_code == 201
        trip_id = trip_res.json()["id"]

        try:
            add_mem = g1.post(
                f"/api/trips/{trip_id}/members",
                json={"user_id": g2_user["id"], "role": "editor"},
            )
            assert add_mem.status_code == 201

            # guest2 shares origin in the trip
            share_res = g2.patch(
                f"/api/trips/{trip_id}/members/me",
                json={
                    "origin_label": "Siam Station",
                    "origin_lat": 13.7456,
                    "origin_lng": 100.5341,
                    "share_origin": True,
                },
            )
            assert share_res.status_code == 200

            # guest1 adds a Trip origin (hotel) and a Trip stop
            orig_res = g1.post(
                f"/api/trips/{trip_id}/origins",
                json={"label": "Hotel Siam", "lat": 13.748, "lng": 100.538, "day_number": 1},
            )
            assert orig_res.status_code == 201

            places = g1.get("/api/places", params={"country_code": "TH"}).json()["places"]
            assert len(places) >= 1
            stop_res = g1.post(
                f"/api/trips/{trip_id}/stops",
                json={"place_id": places[0]["id"], "day_number": 1, "note": "Morning coffee"},
            )
            assert stop_res.status_code == 201

            detail = g2.get(f"/api/trips/{trip_id}").json()
            assert len(detail["members"]) == 2
            assert any(m["user_id"] == g2_user["id"] and m["share_origin"] for m in detail["members"])
            assert len(detail["origins"]) == 1
            assert len(detail["stops"]) == 1
        finally:
            g1.delete(f"/api/trips/{trip_id}")
    finally:
        g1.delete(f"/api/friends/{friendship_id}")
