"""Shared storage operations for trip days and routes."""
from fastapi import HTTPException


def ensure_day(cur, trip_id, day_number):
    cur.execute("INSERT INTO imap.trip_days (trip_id, day_number) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                (trip_id, day_number))
    cur.execute("""
        INSERT INTO imap.trip_routes (trip_id, day_number, position, name)
        VALUES (%s, %s, 1, 'Tuyến 1') ON CONFLICT DO NOTHING
        """, (trip_id, day_number))


def resolve_route(cur, trip_id, day_number, route_id=None):
    if route_id is None:
        ensure_day(cur, trip_id, day_number)
        cur.execute("""
            SELECT id FROM imap.trip_routes WHERE trip_id = %s AND day_number = %s ORDER BY position LIMIT 1
            """, (trip_id, day_number))
    else:
        cur.execute("""
            SELECT id FROM imap.trip_routes WHERE trip_id = %s AND day_number = %s AND id = %s
            """, (trip_id, day_number, route_id))
    row = cur.fetchone()
    if not row:
        raise HTTPException(404, "Không tìm thấy tuyến trong ngày đã chọn.")
    return row[0]
