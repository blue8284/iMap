import { formatKm, haversineKm } from "./api.js";
import { formatPrice } from "./workspace_dialog.js";

export function point(item) {
  return item?.lat == null ? null : { lat: Number(item.lat), lng: Number(item.lng) };
}

export function meetingPoint(detail, day) {
  return detail.origins.find((origin) => origin.id === day.meeting_origin_id && origin.is_active
    && (origin.day_number == null || origin.day_number === day.day_number));
}

export function departureOrigin(detail, day, member) {
  const override = detail.day_origins.find((o) => o.day_number === day.day_number && o.user_id === member.user_id);
  return override ? override.origin : {
    label: member.origin_label, lat: member.origin_lat, lng: member.origin_lng, manual_minutes: member.origin_manual_minutes,
  };
}

function secondsAt(time) {
  if (!time) return null;
  const [hours, minutes, seconds = 0] = time.split(":").map(Number);
  return hours * 3600 + minutes * 60 + seconds;
}

export function clock(seconds, absolute) {
  if (seconds == null) return "—";
  const minutes = Math.round(seconds / 60);
  const day = Math.floor(minutes / 1440);
  const withinDay = ((minutes % 1440) + 1440) % 1440;
  if (!absolute) return "+" + duration(seconds);
  return `${String(Math.floor(withinDay / 60)).padStart(2, "0")}:${String(withinDay % 60).padStart(2, "0")}${day ? ` (${day > 0 ? "+" : ""}${day} ngày)` : ""}`;
}

export function duration(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} phút`;
  return `${Math.floor(minutes / 60)} giờ ${minutes % 60} phút`;
}

function leg(from, to, road, loading, manual = null) {
  const fallback = from && to ? [[from.lat, from.lng], [to.lat, to.lng]] : null;
  const samePoint = from && to && from.lat === to.lat && from.lng === to.lng;
  const km = road?.km ?? (samePoint ? 0 : null);
  const seconds = manual != null ? manual * 60 : road?.seconds ?? (samePoint ? 0 : null);
  return {
    km, seconds, geometry: road?.geometry || fallback, dashed: !road,
    label: [
      km != null ? `${formatKm(km)} theo đường` : loading && fallback ? "Đang tính" : "Chưa tính được đường",
      km == null && fallback ? `${formatKm(haversineKm(from, to))} đường chim bay` : "",
      seconds != null ? `${duration(seconds)} ${manual != null ? "nhập tay" : "ước tính"}` : "",
    ].filter(Boolean).join(" · "),
  };
}

export function pickupsForDay(detail, day) {
  return detail.origins.filter((o) => o.is_active && o.pickup_people && [null, day.day_number].includes(o.day_number));
}

export function dayParticipants(detail, day) {
  return detail.members.filter((m) => m.attending && (day.participant_ids == null || day.participant_ids.includes(m.user_id)));
}

export function dayTimeline(detail, day, routing, loading, drafts = new Map()) {
  const totals = { km: 0, drive: 0, stay: 0, wait: 0, missing: 0, end: null, absolute: false };
  const members = dayParticipants(detail, day);
  const meeting = meetingPoint(detail, day);
  const meetingTime = secondsAt(day.meeting_time);
  const groupStart = point(meeting);
  const departure = !day.together ? members.map((member) => {
    const origin = departureOrigin(detail, day, member);
    const from = point(origin);
    const id = "member:" + member.user_id;
    const travel = groupStart && from ? leg(from, groupStart, routing[id], loading, origin.manual_minutes) : null;
    return { id, member, origin, travel,
      leave: meetingTime != null && travel?.seconds != null ? meetingTime - travel.seconds : null };
  }) : [];
  if (!day.together) for (const origin of pickupsForDay(detail, day)) {
    const id = "pickup:" + origin.id;
    const travel = groupStart ? leg(point(origin), groupStart, routing[id], loading) : null;
    departure.push({ id, origin, travel, pickup: origin, member: { display_name: `Điểm đón · ${origin.pickup_people} người` },
      leave: meetingTime != null && travel?.seconds != null ? meetingTime - travel.seconds : null });
  }
  const daysRoutes = detail.routes.filter((r) => r.day_number === day.day_number);
  let current = meetingTime ?? 0;
  let absolute = meetingTime != null;
  let previous = groupStart;
  let hasPrevious = Boolean(meeting) || Boolean(day.meeting_origin_id);
  let hasEarlierRoute = false;
  let index = 0;

  const routes = daysRoutes.map((route) => {
    const original = detail.stops.filter((s) => s.route_id === route.id);
    const draft = drafts.get(route.id);
    const sorted = draft ? draft.stop_ids.map((id) => original.find((s) => s.id === id)).filter(Boolean) : original;
    const scheduled = secondsAt(route.departure_time);
    let delay = null;
    function applySchedule() {
      if (scheduled == null) return;
      if (absolute && current != null) {
        if (current > scheduled) delay = current - scheduled;
        else totals.wait += scheduled - current;
        current = Math.max(current, scheduled);
      } else {
        current = scheduled;
      }
      absolute = true;
    }
    if (!hasEarlierRoute || !sorted.length) applySchedule();
    totals.wait += route.wait_minutes * 60;
    if (current != null) current += route.wait_minutes * 60;
    const rows = sorted.map((stop, i) => {
      const to = point(stop);
      const transition = i === 0 && hasEarlierRoute;
      const different = !previous || !to || previous.lat !== to.lat || previous.lng !== to.lng;
      const skipped = transition && different && !route.connect_previous;
      const requiresLeg = !skipped && hasPrevious;
      const travel = requiresLeg || (stop.manual_minutes != null && !skipped)
        ? leg(previous, to, draft || (hasEarlierRoute && i === 0 && drafts.size) ? null : routing[stop.id],
          loading, stop.manual_minutes) : null;
      if (travel?.km != null) totals.km += travel.km;
      if (travel?.seconds != null) totals.drive += travel.seconds;
      if (skipped || stop.unavailable || (travel && travel.km == null)) totals.missing++;
      if (skipped || (travel && travel.seconds == null) || (stop.unavailable && !travel)) current = null;
      else if (current != null && travel) current += travel.seconds;
      const arrival = current;
      const arrivalAbsolute = absolute;
      if (transition) applySchedule();
      if (current != null) current += stop.stay_minutes * 60;
      totals.stay += stop.stay_minutes * 60;
      previous = to;
      hasPrevious = true;
      index++;
      return { stop, index, travel, skipped, arrival, leave: current, absolute, arrivalAbsolute };
    });
    if (rows.length) hasEarlierRoute = true;
    return { route, original, draft, rows, delay };
  });
  totals.end = current;
  totals.absolute = absolute;
  return { meeting, departure, routes, totals };
}

export function costSummary(stops, people) {
  const byCurrency = new Map();
  let missing = 0;
  for (const stop of stops) {
    const price = stop.estimated_price;
    if (!price) {
      missing++;
      continue;
    }
    const units = price.unit === "person"
      ? (stop.participant_count ?? (typeof people === "function" ? people(stop) : people)) : 1;
    const sum = byCurrency.get(price.currency) || [0n, 0n];
    sum[0] += BigInt(price.minimum) * BigInt(units);
    sum[1] += BigInt(price.maximum ?? price.minimum) * BigInt(units);
    byCurrency.set(price.currency, sum);
  }
  const prices = Array.from(byCurrency, ([currency, [min, max]]) => formatPrice(min, max, currency));
  return [prices.length ? prices.join(" · ") : "Chưa có dự toán",
    missing ? `còn ${missing} điểm chưa có giá` : ""].filter(Boolean).join(" · ");
}
