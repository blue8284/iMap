"""Resolve road legs from the current authorized itinerary."""
import json
import math
from concurrent.futures import ThreadPoolExecutor
from threading import BoundedSemaphore, Lock
from time import monotonic
from urllib.error import URLError
from urllib.request import urlopen

from . import config

_cache = {}
_cache_lock = Lock()
_provider_slots = BoundedSemaphore(4)
_workers = ThreadPoolExecutor(max_workers=4)


def stop_point(stop):
    return (float(stop["lat"]), float(stop["lng"])) if stop and stop["lat"] is not None else None


def route_legs(detail, day_number):
    day = next((d for d in detail["days"] if d["day_number"] == day_number), None)
    if day is None:
        return None
    meeting = next((o for o in detail["origins"] if o["id"] == str(day["meeting_origin_id"])
                    and o["is_active"] and o["day_number"] in (None, day_number)), None)
    meeting_point = stop_point(meeting)
    legs = {}
    if meeting_point and not day["together"]:
        overrides = {o["user_id"]: o["origin"] for o in detail["day_origins"] if o["day_number"] == day_number}
        for member in detail["members"]:
            origin = overrides.get(member["user_id"], {"lat": member["origin_lat"], "lng": member["origin_lng"]})
            if member["attending"] and (day["participant_ids"] is None or member["user_id"] in day["participant_ids"]) \
                    and (point := stop_point(origin)):
                legs["member:" + member["user_id"]] = (point, meeting_point, True)
    if meeting_point and not day["together"]:
        for origin in detail["origins"]:
            if origin["is_active"] and origin["pickup_people"] and origin["day_number"] in (None, day_number):
                legs["pickup:" + origin["id"]] = (stop_point(origin), meeting_point, False)
    previous = meeting_point
    earlier_route = False
    for route in detail["routes"]:
        if route["day_number"] != day_number:
            continue
        stops = [s for s in detail["stops"] if s["route_id"] == route["id"]]
        if not stops:
            continue
        for index, stop in enumerate(stops):
            point = stop_point(stop)
            if previous and point and (index or not earlier_route or route["connect_previous"] or previous == point):
                legs[stop["id"]] = (previous, point, False)
            previous = point
        earlier_route = True
    return legs


def _provider_route(start, end):
    if start == end:
        return {"km": 0, "seconds": 0, "geometry": [start, end]}
    if not config.OSRM_BASE_URL or not _provider_slots.acquire(blocking=False):
        return None
    try:
        coords = ";".join(f"{lng:.6f},{lat:.6f}" for lat, lng in (start, end))
        url = f"{config.OSRM_BASE_URL}/route/v1/driving/{coords}?overview=full&geometries=geojson"
        with urlopen(url, timeout=4) as response:
            data = json.loads(response.read(2_000_000))
        route = data["routes"][0]
        distance, duration = route["distance"], route["duration"]
        if not all(math.isfinite(x) and x >= 0 for x in (distance, duration)):
            return None
        geometry = [[lat, lng] for lng, lat in route["geometry"]["coordinates"]]
        return {"km": distance / 1000, "seconds": duration, "geometry": geometry}
    except (URLError, OSError, ValueError, KeyError, IndexError, TypeError):
        return None
    finally:
        _provider_slots.release()


def _resolve_leg(scope, leg):
    start, end, private = leg
    if private:
        return _provider_route(start, end) if config.OSRM_ALLOW_PRIVATE_ORIGINS else None
    key = (config.OSRM_BASE_URL, scope, start, end)
    with _cache_lock:
        entry = _cache.get(key)
        if entry and entry[0] > monotonic():
            return entry[1]
    result = _provider_route(start, end)
    if result is not None:
        with _cache_lock:
            if len(_cache) >= 512:
                del _cache[next(iter(_cache))]
            _cache[key] = (monotonic() + 600, result)
    return result


def resolve_legs(trip_id, day_number, legs):
    scope = (trip_id, day_number)
    resolved = {}
    # Bound queued work and reuse identical legs within a calculation.
    items = list(legs.items())
    for offset in range(0, len(items), 4):
        batch = items[offset:offset + 4]
        pending = {leg: _workers.submit(_resolve_leg, scope, leg) for leg in set(leg for _, leg in batch)}
        for key, leg in batch:
            resolved[key] = pending[leg].result()
    return resolved
