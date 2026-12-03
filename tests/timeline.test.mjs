import assert from "node:assert/strict";
import test from "node:test";

import { clock, costSummary, dayTimeline } from "../public/js/timeline.js";

const day = { day_number: 1, meeting_time: "08:00", meeting_origin_id: "meeting", together: false };
const meeting = { id: "meeting", day_number: 1, is_active: true, lat: 1, lng: 1, label: "Ga" };
const detail = {
  origins: [meeting],
  day_origins: [],
  members: [
    { user_id: "an", attending: true, origin_lat: 1, origin_lng: 2 },
    { user_id: "binh", attending: true, origin_lat: 1, origin_lng: 3 },
    { user_id: "viewer", attending: false },
  ],
  routes: [{ id: "morning", day_number: 1, wait_minutes: 0, departure_time: "08:00" }],
  stops: [
    { id: "breakfast", route_id: "morning", lat: 2, lng: 1, stay_minutes: 35 },
    { id: "park", route_id: "morning", lat: 3, lng: 1, stay_minutes: 60 },
  ],
};
const routing = {
  "member:an": { km: 4, seconds: 900 },
  "member:binh": { km: 9, seconds: 1800 },
  breakfast: { km: 8, seconds: 1500 },
  park: { km: 14, seconds: 2400 },
};

test("independent departures and shared travel produce the example day totals", () => {
  const result = dayTimeline(detail, day, routing, false);
  assert.deepEqual(result.departure.map((row) => clock(row.leave, true)), ["07:45", "07:30"]);
  assert.equal(result.totals.km, 22);
  assert.equal(result.totals.drive, 65 * 60);
  assert.equal(result.totals.stay, 95 * 60);
  assert.equal(clock(result.totals.end, result.totals.absolute), "10:40");
});

test("connection ETA is counted before a fixed afternoon departure", () => {
  const afternoon = { id: "afternoon", day_number: 1, wait_minutes: 0, departure_time: "10:45", connect_previous: true };
  const returning = { id: "return", route_id: afternoon.id, lat: 1, lng: 1, stay_minutes: 0 };
  const twoRoutes = { ...detail, routes: [...detail.routes, afternoon], stops: [...detail.stops, returning] };
  const results = { ...routing, return: { km: 3, seconds: 600 } };
  const timeline = dayTimeline(twoRoutes, day, results, false);
  assert.equal(timeline.routes[1].delay, 300);
  assert.equal(timeline.totals.km, 25);
  assert.equal(clock(timeline.totals.end, true), "10:50");

  afternoon.connect_previous = false;
  const skipped = dayTimeline(twoRoutes, day, results, false);
  assert.equal(skipped.routes[1].rows[0].skipped, true);
  assert.equal(skipped.totals.km, 22);
  assert.equal(skipped.totals.missing, 1);
});

test("unavailable road lengths remain unknown while manual duration can drive the schedule", () => {
  const changed = { ...detail, stops: [{ ...detail.stops[0], manual_minutes: 25 }, detail.stops[1]] };
  const result = dayTimeline(changed, day, { park: routing.park }, false);
  assert.equal(result.totals.km, 14);
  assert.equal(result.totals.missing, 1);
  assert.equal(result.routes[0].rows[0].travel.km, null);
  assert.equal(clock(result.totals.end, true), "10:40");
});

test("per-person ranges, separate currencies and missing prices", () => {
  const items = [
    { estimated_price: { minimum: 60000, maximum: 80000, currency: "VND", unit: "person" } },
    { estimated_price: { minimum: 120000, currency: "VND", unit: "group" } },
    { estimated_price: { minimum: 50, currency: "THB", unit: "person" }, participant_count: 2 },
    { estimated_price: null },
  ];
  assert.equal(costSummary(items, 4), "360.000–440.000 VND · 100 THB · còn 1 điểm chưa có giá");
});
