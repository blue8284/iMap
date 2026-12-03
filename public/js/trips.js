import { $, apiFetch, formatKm, parseCoordsInput, showToast } from "./api.js";
import { openAuthDialog } from "./auth.js";
import { savedPlacePicker } from "./collections.js";
import { cancelPick, fitMapToVisible, invalidateMapSize, panToCoords, renderItineraryMap, startPick } from "./map.js";
import { state } from "./state.js";
import { clock, costSummary, dayParticipants, dayTimeline, departureOrigin, duration, meetingPoint, pickupsForDay, point } from "./timeline.js";
import { formatUnitPrice, h, openForm, option, priceFields, readPrice, report } from "./workspace_dialog.js";

let detail = null;
let dayNumber = 1;
let tripId = "";
let mapView = false;
let requestVersion = 0;
let routing = new Map();
let drafts = new Map();
let lastDestination = null;
let refreshMap;
let reloadCore;
let dragging = null;
let activeStopId = null;

const TRIP_STATUS_LABELS = {
  planning: "Đang lên lịch",
  active: "Đang đi",
  completed: "Đã hoàn tất",
};

const call = (path, method, body) => apiFetch(`/trips/${tripId}${path}`, { method, body });
const activeDay = () => detail?.days.find((d) => d.day_number === dayNumber);
const dayName = (day) => day.name || `Ngày ${day.day_number}`;
const canEdit = () => detail && detail.trip.my_role !== "viewer";
const button = (action, label, attrs = "", cls = "btn-xs") =>
  `<button type="button" class="${cls}" data-action="${action}" ${attrs}>${h(label)}</button>`;

export async function loadTrips() {
  const user = state.user;
  const res = user ? await apiFetch("/trips") : { trips: [] };
  if (user === state.user) state.trips = res.trips;
}

function writeLink(id, day) {
  const url = new URL(location.href);
  if (id) {
    url.searchParams.set("trip", id);
    url.searchParams.set("day", day);
  } else {
    url.searchParams.delete("trip");
    url.searchParams.delete("day");
  }
  history.replaceState(null, "", url);
}

function showSection(toTrips) {
  state.tripMode = toTrips;
  $("workspace").classList.toggle("trip-mode", toTrips);
  $("collections-workspace").hidden = toTrips;
  $("trip-workspace").hidden = !toTrips;
  $("trip-toggle-map").parentElement.hidden = !toTrips;
  $("trip-toggle-map").disabled = !detail;
  $("trip-toggle-map").setAttribute("aria-checked", String(mapView));
  $("workspace").classList.toggle("trip-map-view", toTrips && mapView);
  $("workspace").classList.toggle("list-mode", !toTrips && state.listMode);
  $("nav-collections").setAttribute("aria-current", toTrips ? "false" : "page");
  $("nav-trips").setAttribute("aria-current", toTrips ? "page" : "false");
  $("toggle-map").hidden = toTrips;
  $("search-input").closest(".search-box").hidden = toTrips;
  $("btn-add-place").hidden = toTrips;
  $("trip-map-legend").hidden = !toTrips || !detail;
  $("place-detail").hidden = true;
  $("place-detail-backdrop").hidden = true;
  if (toTrips) render();
  else refreshMap();
  invalidateMapSize();
}

function clearTrip() {
  requestVersion++;
  tripId = "";
  detail = null;
  mapView = false;
  routing = new Map();
  drafts = new Map();
  activeStopId = null;
  $("trip-workspace").replaceChildren();
  if ($("trip-map-legend")) $("trip-map-legend").hidden = true;
  if (state.tripMode) renderItineraryMap({}, () => {});
}

export function resetTripSession() {
  clearTrip();
  lastDestination = null;
  showSection(false);
}

async function selectTrip(id, day = 1) {
  if (!state.user) {
    openAuthDialog();
    return;
  }
  clearTrip();
  tripId = id;
  dayNumber = day;
  showSection(true);
  try {
    await refreshTrip(true);
  } catch (err) {
    clearTrip();
    writeLink("", "");
    render();
    throw err;
  }
}

async function refreshTrip(fit = false) {
  if (!tripId || !state.tripMode) return;
  const id = tripId;
  const version = ++requestVersion;
  let next;
  try {
    next = await call("");
  } catch (err) {
    if (version !== requestVersion) return;
    if (err.status === 404 || err.status === 401) {
      clearTrip();
      writeLink("", "");
      render();
    }
    throw err;
  }
  if (version !== requestVersion || !state.tripMode) return;
  if (JSON.stringify(next) !== JSON.stringify(detail)) {
    detail = next;
    routing = new Map();
    for (const [routeId, draft] of drafts) {
      const present = next.stops.filter((s) => s.route_id === routeId).map((s) => s.id);
      if (present.join() !== draft.previous_ids.join()) drafts.delete(routeId);
    }
  }
  if (!activeDay()) dayNumber = detail.days[0]?.day_number || 1;
  writeLink(id, dayNumber);
  render();
  if (fit) requestAnimationFrame(fitMapToVisible);
  calculateDirections(version);
}

async function calculateDirections(version) {
  const days = [activeDay(), ...detail.days.filter((d) => d.day_number !== dayNumber)].filter(Boolean);
  for (const day of days) {
    if (version !== requestVersion || !state.tripMode) return;
    const number = day.day_number;
    if (routing.has(number)) continue;
    let offset = 0;
    const legs = {};
    do {
      const result = await call(`/days/${number}/routing?offset=${offset}`).catch(() => ({ legs: {}, next_offset: null }));
      if (version !== requestVersion || !state.tripMode) return;
      Object.assign(legs, result.legs);
      offset = result.next_offset;
    } while (offset != null);
    routing.set(number, legs);
    render();
  }
}

function changeDay(number) {
  if (!detail.days.some((day) => day.day_number === number)) return;
  dayNumber = number;
  activeStopId = null;
  writeLink(tripId, dayNumber);
  render();
  fitMapToVisible();
  calculateDirections(++requestVersion);
}

function tripList() {
  const groups = [
    ["Chuyến của tôi", state.trips.filter((t) => t.my_role === "owner")],
    ["Được chia sẻ với tôi", state.trips.filter((t) => t.my_role !== "owner")],
  ];
  return `
    <section class="trip-list-hero">
      <img src="assets/illustrations/trip-night-banner.jpg" alt="Minh họa chuyến đi nhóm">
      <div class="trip-hero-scrim"></div>
      <div class="trip-list-hero-body">
        <span class="mood-pill">✦ Nhật ký hành trình nhóm</span>
        <h1>Thiết kế chuyến đi</h1>
        <p>Sắp xếp lịch trình theo ngày, tính giờ xuất phát cho từng bạn và phổ biến nhanh cho cả đoàn.</p>
        ${button("create", "+ Tạo chuyến mới", "", "btn btn-primary")}
      </div>
    </section>
    ${groups.map(([label, rows]) => `<section class="planner-panel">
      <div class="panel-head"><h2>${label}</h2><span class="count-pill">${rows.length}</span></div>
      ${rows.length ? rows.map((t) => `<button type="button" class="planner-trip-card" data-action="open" data-id="${h(t.id)}">
        <div class="trip-card-top">
          <strong>${h(t.title)}</strong>
          <span class="tag-pill trip-status-${h(t.status)}">${h(TRIP_STATUS_LABELS[t.status] || t.status)}</span>
        </div>
        ${t.description ? `<span class="muted small trip-card-desc">${h(t.description)}</span>` : ""}
        <span class="muted small">📍 ${t.stop_count} lượt ghé · 👥 ${t.member_count} thành viên</span>
      </button>`).join("")
        : '<p class="muted small">Chưa có chuyến đi nào trong mục này.</p>'}</section>`).join("")}`;
}

function summary(totals, costs, opts = {}) {
  return `<dl class="trip-totals">
    <div class="bento-metric bento-sky"><dt>🚗 Đi cùng nhau</dt><dd>${opts.empty ? "Chưa có chặng" : totals.km || !totals.missing ? formatKm(totals.km) : "—"} · ${totals.drive || !totals.missing ? duration(totals.drive) : "—"}${totals.missing ? " · Còn thiếu" : ""}</dd></div>
    <div class="bento-metric bento-lavender"><dt>⏱ Dừng / chờ</dt><dd>${duration(totals.stay)} / ${duration(totals.wait)}</dd></div>
    ${opts.day ? `<div class="bento-metric bento-butter"><dt>🏁 Dự kiến xong</dt><dd>${opts.empty ? "—" : clock(totals.end, totals.absolute)}</dd></div>` : ""}
    <div class="bento-metric bento-mint cost-total"><dt>💰 Dự toán${opts.day ? " ngày" : " cả chuyến"}</dt><dd>${h(costs)}</dd></div>
  </dl>`;
}

function renderDeparture(day, timeline) {
  const me = detail.members.find((m) => m.is_self);
  const meetingTime = day.meeting_time?.slice(0, 5);
  const timings = timeline.departure.map((r) => r.travel?.seconds);
  const maxGathering = timings.length && timings.every((t) => t != null) ? Math.max(...timings) : null;
  let content = "";
  if (day.together) {
    content = '<p class="muted small">Cả đoàn xuất phát cùng nhau tại điểm tập hợp.</p>';
  } else {
    content = timeline.departure.map(({ id, member, origin, travel, leave, pickup }) => {
      const initial = (member.display_name || "?").trim().slice(0, 1).toUpperCase();
      return `<li class="planner-row departure-row" data-row="${h(id)}" tabindex="-1">
        <div class="departure-head">
          <span class="member-avatar">${h(initial)}</span>
          <div class="departure-info">
            <strong>${h(member.display_name)}</strong>
            <span class="muted small">${point(origin) ? h(origin.label) : member.has_shared_profile_origin ? "Có mốc đã chia sẻ · chờ xác nhận"
              : member.is_self || detail.trip.my_role === "owner" ? "Chưa có điểm xuất phát" : "Điểm xuất phát riêng"}</span>
          </div>
          ${leave != null ? `<span class="leave-pill">Đi lúc ${clock(leave, true)}</span>` : ""}
        </div>
        ${travel ? `<span class="muted small">Ô tô · ${h(travel.label)}</span>` : ""}
        ${travel?.km != null && !timeline.totals.missing
          ? `<span class="muted small">Tổng quãng đường cá nhân: ${formatKm(travel.km + timeline.totals.km)}</span>` : ""}
        ${pickup && canEdit() ? `<div class="chip-wrap">${button("delete-pickup", "✕ Gỡ điểm đón", `data-id="${h(pickup.id)}"`, "btn-xs btn-xs-danger")}</div>` : ""}
      </li>`;
    }).join("");
    content = content ? `<ul class="planner-rows">${content}</ul>` : '<p class="muted small">Chưa có người tham gia ngày này.</p>';
  }
  return `<section class="planner-panel">
    <div class="panel-head"><h2>📍 Tập hợp &amp; Xuất phát</h2>${canEdit() ? button("meeting", timeline.meeting ? "Đổi điểm hẹn" : "Chọn điểm hẹn") : ""}</div>
    <div class="meeting-card">
      <strong>${timeline.meeting ? h(timeline.meeting.label) : "Chưa chọn điểm tập hợp"}</strong>
      <span class="muted small">${meetingTime ? `Giờ hẹn ${h(meetingTime)} · ${h(day.timezone)}` : "Chưa đặt giờ hẹn"}</span>
      ${maxGathering != null ? `<span class="muted small">Thời gian tập hợp tối đa khoảng ${duration(maxGathering)} nếu đi cùng giờ.</span>` : ""}
    </div>
    ${content}
    <div class="chip-wrap">
      ${canEdit() && !day.together ? button("pickup", "+ Điểm đón công cộng") : ""}
      ${button("attendance", me.attending ? "✓ Tôi có đi (Đổi thành không đi)" : "+ Tôi sẽ đi", "", me.attending ? "btn-xs active" : "btn-xs")}
      ${me.attending ? button("my-origin", point(departureOrigin(detail, day, me)) ? "✎ Đổi điểm xuất phát" : "📍 Bạn xuất phát từ đâu?") : ""}
    </div>
  </section>`;
}

function renderRoute({ route, rows, draft, delay }) {
  const editing = canEdit();
  return `<section class="planner-route">
    <div class="panel-head">
      <div>
        <h3>${h(route.name)}</h3>
        <p class="muted small" style="margin:2px 0 0">Ô tô${route.departure_time ? ` · Khởi hành ${h(route.departure_time.slice(0, 5))}` : ""}${route.wait_minutes ? ` · Chờ ${route.wait_minutes} phút` : ""}</p>
      </div>
      <div class="chip-wrap">
        ${editing ? button("edit-route", "✎ Sửa tuyến", `data-id="${h(route.id)}"`) : ""}
        ${editing ? button("add-stops", "+ Thêm điểm", `data-id="${h(route.id)}"`, "btn-xs active") : ""}
      </div>
    </div>
    ${delay != null ? `<p class="route-alert small">⚠ Dự kiến trễ ${duration(delay)} so với giờ khởi hành</p>` : ""}
    ${rows.length ? `<ol class="planner-rows timeline-list">${rows.map((row, index) => {
      const stop = row.stop;
      return `<li class="planner-row timeline-stop ${activeStopId === stop.id ? "selected" : ""}" data-row="${h(stop.id)}" tabindex="-1"
        data-route="${h(route.id)}" ${editing ? 'draggable="true"' : ""}>
        ${row.skipped ? '<div class="leg-chip route-alert">⚠ Chưa lên lịch đoạn nối từ tuyến trước</div>'
          : row.travel ? `<div class="leg-chip">🚗 ${h(row.travel.label)}</div>` : ""}
        <div class="stop-main">
          <button class="stop-link" type="button" data-action="pin" data-id="${h(stop.id)}" ${stop.unavailable ? "disabled" : ""}>
            <span class="stop-number">${row.index}</span>
            <span class="stop-title-wrap">
              <strong>${h(stop.name)}</strong>
              ${stop.address ? `<span class="muted small">${h(stop.address)}</span>` : ""}
            </span>
          </button>
        </div>
        <div class="chip-wrap small-gap">
          <span class="time-pill">Tới ${clock(row.arrival, row.arrivalAbsolute)} → Rời ${clock(row.leave, row.absolute)}</span>
          <span class="tag-pill">Dừng ${stop.stay_minutes} phút</span>
          ${stop.estimated_price ? `<span class="price-pill">${h(formatUnitPrice(stop.estimated_price))}${stop.estimated_price.note ? " · " + h(stop.estimated_price.note) : ""}</span>` : ""}
        </div>
        ${stop.note ? `<p class="stop-note small">${h(stop.note)}</p>` : ""}
        ${editing ? `<div class="chip-wrap stop-actions">
          ${button("up", "↑ Lên", `data-id="${h(stop.id)}" data-route="${h(route.id)}" ${index === 0 ? "disabled" : ""}`)}
          ${button("down", "↓ Xuống", `data-id="${h(stop.id)}" data-route="${h(route.id)}" ${index === rows.length - 1 ? "disabled" : ""}`)}
          ${button("edit-stop", "✎ Sửa", `data-id="${h(stop.id)}"`)}
          ${button("delete-stop", "✕ Bớt", `data-id="${h(stop.id)}"`, "btn-xs btn-xs-danger")}
        </div>` : ""}
      </li>`;
    }).join("")}</ol>` : `
      <div class="empty-route-box">
        <p class="muted small" style="margin:0">Tuyến này chưa có địa điểm nào.</p>
        ${editing ? button("add-stops", "+ Thêm điểm đã lưu vào tuyến", `data-id="${h(route.id)}"`, "btn-xs active") : ""}
      </div>`}
    ${draft ? `<div class="draft-controls"><span class="muted small">Đang có thứ tự nháp chưa lưu</span>
      ${button("save-order", "✓ Lưu thứ tự", `data-id="${h(route.id)}"`, "btn-xs active")}
      ${button("discard-order", "Hủy nháp", `data-id="${h(route.id)}"`)}</div>` : ""}
  </section>`;
}

function render() {
  const box = $("trip-workspace");
  $("trip-toggle-map").disabled = !detail;
  $("trip-map-legend").hidden = !state.tripMode || !detail;
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset : null;
  if (!detail) {
    box.innerHTML = tripId ? '<p class="planner-panel" role="status">Đang tải chuyến đi…</p>' : tripList();
    renderItineraryMap({}, () => {});
    return;
  }
  const day = activeDay();
  const base = `
    <section class="planner-panel trip-banner">
      <div class="trip-hero-art">
        <img src="assets/illustrations/trip-night-banner.jpg" alt="Minh họa chuyến đi">
        <div class="trip-hero-scrim"></div>
        <div class="trip-hero-top">
          ${button("all-trips", "‹ Tất cả chuyến đi", "", "btn-xs trip-glass-btn")}
          <span class="tag-pill trip-status-${h(detail.trip.status)}">${h(TRIP_STATUS_LABELS[detail.trip.status] || detail.trip.status)}</span>
        </div>
        <div class="trip-hero-overlay">
          <h1>${h(detail.trip.title)}</h1>
        </div>
      </div>
      ${detail.trip.description ? `<p class="muted small" style="margin:0">${h(detail.trip.description)}</p>` : ""}
      <div class="chip-wrap">
        ${button("share", detail.trip.my_role === "owner" ? "🔗 Chia sẻ đoàn" : "🔗 Liên kết đoàn", "", "btn-xs active")}
        ${button("brief", "📋 Chép lịch gửi nhóm")}
        ${detail.trip.my_role === "owner" ? button("settings", "⚙ Cài đặt") : ""}
      </div>
    </section>`;
  if (!day) {
    box.innerHTML = base + (canEdit() ? button("new-day", "+ Thêm ngày") : "");
    return;
  }
  const timeline = dayTimeline(detail, day, routing.get(dayNumber) || {}, !routing.has(dayNumber), drafts);
  const tripTotals = { km: 0, drive: 0, stay: 0, wait: 0, missing: 0 };
  for (const item of detail.days) {
    const totals = item === day ? timeline.totals : dayTimeline(detail, item, routing.get(item.day_number) || {}, false, drafts).totals;
    for (const key of Object.keys(tripTotals)) tripTotals[key] += totals[key];
  }
  const people = detail.members.filter((m) => m.attending).length;
  const dayStops = detail.stops.filter((s) => s.day_number === dayNumber);
  const totalsOpen = box.querySelector(".planner-summary details")?.open;
  const peopleByDay = new Map(detail.days.map((d) => [d.day_number, dayParticipants(detail, d).length
    + pickupsForDay(detail, d).reduce((sum, o) => sum + o.pickup_people, 0)]));
  const dayCosts = [...dayStops, ...(day.extra_costs || [])];
  const tripCosts = [...detail.stops, ...detail.days.flatMap((d) => (d.extra_costs || []).map((cost) => ({ ...cost, day_number: d.day_number })))];
  box.innerHTML = base + `<div class="planner-summary">
      <details ${totalsOpen ? "open" : ""}><summary>Tổng quan cả chuyến · ${detail.days.length} ngày · ${people} người tham gia</summary>
        ${summary(tripTotals, costSummary(tripCosts, (stop) => peopleByDay.get(stop.day_number) || 0), { empty: !detail.stops.length })}</details>
      <div class="trip-days" aria-label="Ngày trong chuyến đi">
        ${detail.days.map((item) => button("day", dayName(item), `data-id="${item.day_number}" aria-pressed="${item === day}"`)).join("")}
        ${canEdit() ? button("new-day", "+ Ngày") : ""}
      </div>
      <div class="panel-head"><h2>${h(dayName(day))}${day.local_date ? ` · ${h(day.local_date.split("-").reverse().join("/"))}` : ""}</h2>
        ${canEdit() ? button("edit-day", "✎ Sửa ngày") : ""}</div>
      ${summary(timeline.totals, costSummary(dayCosts, peopleByDay.get(dayNumber) || 0), { day: true, empty: !dayStops.length })}
      ${day.extra_costs?.length || canEdit() ? `<div style="margin-top:8px">${button("costs", "💵 Chi phí di chuyển & vé chung")}</div>` : ""}
    </div>
    <div class="planner-timeline">
      ${renderDeparture(day, timeline)}
      <section class="planner-panel"><div class="panel-head"><h2>🧭 Đi cùng nhau</h2>${canEdit() ? button("create-route", "+ Tuyến") : ""}</div>
        ${timeline.routes.map(renderRoute).join("")}</section>
    </div>`;
  if (focused?.action) {
    const match = [...box.querySelectorAll("[data-action]")].find((el) =>
      el.dataset.action === focused.action && el.dataset.id === focused.id);
    if (match && !match.disabled) match.focus({ preventScroll: true });
  }
  drawMap(timeline);
}

function drawMap(timeline) {
  const pins = [];
  const legs = [];
  const meeting = point(timeline.meeting);
  if (meeting) pins.push({ ...meeting, id: "meeting", label: timeline.meeting.label, badge: "H", kind: "meeting" });
  for (const { id, origin, travel, pickup } of timeline.departure) {
    const coords = point(origin);
    if (coords) pins.push({ ...coords, id, label: origin.label, badge: "↗", kind: "departure" });
    if (travel?.geometry) legs.push({ ...travel, id, privateLeg: !pickup });
  }
  for (const { rows } of timeline.routes) for (const { stop, index, travel } of rows) {
    const coords = point(stop);
    if (coords) pins.push({ ...coords, id: stop.id, label: stop.name, badge: index, kind: "stop" });
    if (travel?.geometry) legs.push({ ...travel, id: stop.id });
  }
  renderItineraryMap({ pins, legs }, (id) => {
    if (mapView && matchMedia("(max-width: 860px)").matches) {
      mapView = false;
      showSection(true);
    }
    const row = id === "meeting" ? $("trip-workspace").querySelector(".planner-timeline")
      : $("trip-workspace").querySelector(`[data-row="${CSS.escape(id)}"]`);
    if (row) {
      row.scrollIntoView({ block: "nearest" });
      row.focus({ preventScroll: true });
    }
  });
}

function buildGroupBriefText() {
  const day = activeDay();
  const timeline = dayTimeline(detail, day, routing.get(dayNumber) || {}, false, drafts);
  const peopleCount = dayParticipants(detail, day).length
    + pickupsForDay(detail, day).reduce((sum, o) => sum + o.pickup_people, 0);
  const dayStops = detail.stops.filter((s) => s.day_number === dayNumber);
  const dayCosts = [...dayStops, ...(day.extra_costs || [])];
  const lines = [
    `🗺️ ${detail.trip.title.toUpperCase()} — ${dayName(day)}${day.local_date ? ` (${day.local_date.split("-").reverse().join("/")})` : ""}`,
  ];
  if (detail.trip.description) lines.push(detail.trip.description);
  lines.push("");
  if (timeline.meeting) {
    const mt = day.meeting_time ? ` lúc ${day.meeting_time.slice(0, 5)}` : "";
    lines.push(`📍 Điểm tập hợp: ${timeline.meeting.label}${mt} (${day.timezone})`);
  }
  if (!day.together && timeline.departure.length) {
    lines.push("🚦 Giờ xuất phát gợi ý:");
    for (const item of timeline.departure) {
      const originLabel = point(item.origin)?.lat != null ? item.origin.label : "Chưa có mốc";
      const leaveText = item.leave != null ? ` → đi lúc ${clock(item.leave, true)}` : "";
      lines.push(`  • ${item.member.display_name}: từ ${originLabel}${leaveText}`);
    }
  }
  lines.push("");
  for (const r of timeline.routes) {
    const dep = r.route.departure_time ? ` (khởi hành ${r.route.departure_time.slice(0, 5)})` : "";
    lines.push(`🧭 ${r.route.name}${dep}:`);
    if (!r.rows.length) {
      lines.push("  (Chưa có điểm dừng)");
    } else {
      for (const row of r.rows) {
        const s = row.stop;
        const t = `${clock(row.arrival, row.arrivalAbsolute)}–${clock(row.leave, row.absolute)}`;
        const p = s.estimated_price ? ` · ${formatUnitPrice(s.estimated_price)}` : "";
        const n = s.note ? ` · ${s.note}` : "";
        lines.push(`  ${row.index}. ${s.name} [${t}, dừng ${s.stay_minutes}p]${p}${n}`);
      }
    }
  }
  lines.push("");
  lines.push(`📊 Tổng hợp: ${formatKm(timeline.totals.km)} · chạy ${duration(timeline.totals.drive)} · dừng ${duration(timeline.totals.stay)}`);
  lines.push(`💰 Dự toán ngày: ${costSummary(dayCosts, peopleCount)}`);
  lines.push(`🔗 Xem bản đồ trực tiếp: ${location.href}`);
  return lines.join("\n");
}

function briefForm() {
  const text = buildGroupBriefText();
  openForm("Bản tóm tắt phổ biến cho đoàn", `
    <p class="muted small" style="margin:0">Sao chép lịch trình dưới đây để gửi nhanh vào nhóm Zalo / Telegram / Messenger.</p>
    <textarea id="group-brief-text" readonly rows="13" style="font-size:12.5px;line-height:1.5">${h(text)}</textarea>`,
    async () => {
      await navigator.clipboard.writeText(text);
      showToast("Đã sao chép lịch trình gửi đoàn");
    }, "📋 Sao chép lịch trình");
}

function createTrip(onCreated) {
  return openForm("Tạo chuyến mới", `
    <label>Tên chuyến <input name="title" required maxlength="120" placeholder="vd: Đà Lạt cuối tuần"></label>
    <label>Mô tả <textarea name="description" maxlength="1000" rows="3" placeholder="Mục tiêu chuyến đi, ghi chú chung cho đoàn..."></textarea></label>`, async (data) => {
    const trip = await apiFetch("/trips", { method: "POST", body: {
      title: data.get("title").trim(), description: data.get("description").trim(),
    } });
    await loadTrips();
    return onCreated(trip);
  }, "Tạo chuyến");
}

function dayForm(day) {
  const number = day?.day_number || Math.max(...detail.days.map((d) => d.day_number), 0) + 1;
  if (number > 60) throw new Error("Một chuyến đi có tối đa 60 ngày.");
  const meeting = day && meetingPoint(detail, day);
  const canDeleteDay = Boolean(day && detail.days.length > 1);
  const form = openForm(day ? "Sửa ngày" : "Thêm ngày", `
    <label>Tên ngày <input name="name" maxlength="120" placeholder="Ngày ${number}" value="${h(day?.name)}"></label>
    <div class="field-grid">
      <label>Ngày trên lịch <input type="date" name="local_date" value="${h(day?.local_date)}"></label>
      <label>Múi giờ <input required name="timezone" maxlength="80" value="${h(day?.timezone || "Asia/Ho_Chi_Minh")}"></label>
      <label>Giờ hẹn <input type="time" name="meeting_time" value="${h(day?.meeting_time?.slice(0, 5))}"></label>
    </div>
    <label class="check-row"><input type="checkbox" name="together" ${day?.together ? "checked" : ""}> Xuất phát cùng nhau</label>
    <label class="check-row"><input type="checkbox" name="restrict_people" ${day?.participant_ids != null ? "checked" : ""}> Chọn riêng người đi ngày này</label>
    <div id="day-participants" class="choice-list" ${day?.participant_ids == null ? "hidden" : ""}>
      ${detail.members.filter((member) => member.attending).map((m) =>
        `<label class="check-row"><input type="checkbox" name="person" value="${h(m.user_id)}"
          ${day?.participant_ids == null || day.participant_ids.includes(m.user_id) ? "checked" : ""}>${h(m.display_name)}</label>`).join("")}
    </div>
    ${canDeleteDay ? '<button type="button" id="delete-day" class="btn btn-danger">🗑 Xóa ngày này</button>' : ""}`, async (data) => {
    await call(`/days/${number}`, "PUT", {
      name: data.get("name"), local_date: data.get("local_date") || null, timezone: data.get("timezone"),
      meeting_time: data.get("meeting_time") || null, together: data.has("together"), meeting_origin_id: meeting?.id || null,
      participant_ids: data.has("restrict_people") ? data.getAll("person") : null,
    });
    dayNumber = number;
    await refreshTrip(true);
  });
  form.elements.restrict_people.onchange = () => { $("day-participants").hidden = !form.elements.restrict_people.checked; };
  if (canDeleteDay) {
    form.querySelector("#delete-day").onclick = () => report(async () => {
      if (!confirm(`Xóa "${dayName(day)}" cùng toàn bộ tuyến và lượt ghé trong ngày này?`)) return;
      await call(`/days/${day.day_number}`, "DELETE");
      $("workspace-dialog").close();
      dayNumber = detail.days.find((d) => d.day_number !== day.day_number)?.day_number || 1;
      await refreshTrip(true);
      showToast("Đã xóa ngày khỏi chuyến đi");
    });
  }
}

function routeForm(route) {
  const day = activeDay();
  const dayRoutes = detail.routes.filter((r) => r.day_number === day.day_number);
  const canDeleteRoute = Boolean(route && dayRoutes.length > 1);
  const form = openForm(route ? "Sửa tuyến" : "Thêm tuyến", `
    <label>Tên tuyến <input name="name" required maxlength="120" value="${h(route?.name)}" placeholder="Tuyến buổi sáng"></label>
    <div class="field-grid">
      <label>Khởi hành <input type="time" name="departure_time" value="${h(route?.departure_time?.slice(0, 5))}"></label>
      <label>Chờ (phút) <input type="number" min="0" max="1440" name="wait_minutes" value="${route?.wait_minutes ?? 0}"></label>
    </div>
    <p class="muted small">Phương tiện · Ô tô</p>
    ${route?.position === 1 ? "" : `<label class="check-row"><input type="checkbox" name="connect_previous" ${route?.connect_previous ? "checked" : ""}> Tính đoạn nối từ tuyến trước</label>`}
    ${canDeleteRoute ? '<button type="button" id="delete-route" class="btn btn-danger">🗑 Xóa tuyến này</button>' : ""}`,
  async (data) => {
    await call(route ? `/routes/${route.id}` : `/days/${day.day_number}/routes`, route ? "PUT" : "POST", {
      name: data.get("name"), departure_time: data.get("departure_time") || null,
      wait_minutes: Number(data.get("wait_minutes")), connect_previous: data.has("connect_previous"),
    });
    await refreshTrip();
  });
  if (canDeleteRoute) {
    form.querySelector("#delete-route").onclick = () => report(async () => {
      if (!confirm(`Xóa tuyến "${route.name}" và các lượt ghé bên trong?`)) return;
      await call(`/routes/${route.id}`, "DELETE");
      drafts.delete(route.id);
      $("workspace-dialog").close();
      await refreshTrip(true);
      showToast("Đã xóa tuyến");
    });
  }
}

function stopForm(stop) {
  const routeOptions = detail.routes.map((r) => {
    const day = detail.days.find((d) => d.day_number === r.day_number);
    return option(r.id, `${dayName(day)} · ${r.name}`, r.id === stop.route_id);
  }).join("");
  const form = openForm(stop.name, `
    <label>Ngày và tuyến <select name="route">${routeOptions}</select></label>
    <div class="field-grid">
      <label>Dừng (phút) <input required type="number" min="0" max="1440" name="stay_minutes" value="${stop.stay_minutes}"></label>
      <label>Thời gian chạy nhập tay (phút) <input type="number" min="0" max="1440" name="manual_minutes" value="${h(stop.manual_minutes)}"></label>
      <label>Số người ở lượt ghé <input type="number" min="0" max="1000" name="participant_count" value="${h(stop.participant_count)}" placeholder="Tất cả người tham gia"></label>
    </div>
    <label>Ghi chú lịch trình <textarea name="note" maxlength="400">${h(stop.note)}</textarea></label>
    <fieldset class="price-fields">${priceFields(stop.estimated_price, "Dự toán lượt ghé")}</fieldset>
    <button type="button" id="delete-stop" class="btn btn-danger">✕ Bớt lượt ghé này</button>`, async (data) => {
    const route = detail.routes.find((r) => r.id === data.get("route"));
    const body = {
      route_id: route.id, day_number: route.day_number, stay_minutes: Number(data.get("stay_minutes")),
      manual_minutes: data.get("manual_minutes") === "" ? null : Number(data.get("manual_minutes")),
      participant_count: data.get("participant_count") === "" ? null : Number(data.get("participant_count")),
      note: data.get("note"), estimated_price: readPrice(data),
    };
    await call(`/stops/${stop.id}`, "PATCH", body);
    await refreshTrip();
  });
  form.querySelector("#delete-stop").onclick = () => report(async () => {
    if (!confirm(`Bớt lượt ghé "${stop.name}" khỏi lịch?`)) return;
    await call(`/stops/${stop.id}`, "DELETE");
    drafts.delete(stop.route_id);
    $("workspace-dialog").close();
    await refreshTrip(true);
    showToast("Đã bớt điểm khỏi lịch trình");
  });
}

function editOrder(routeId, stopId, target) {
  const original = detail.stops.filter((s) => s.route_id === routeId).map((s) => s.id);
  const draft = drafts.get(routeId) || { stop_ids: [...original], previous_ids: original };
  const old = draft.stop_ids.indexOf(stopId);
  const next = typeof target === "number" ? old + target : draft.stop_ids.indexOf(target);
  if (old < 0 || next < 0 || next >= draft.stop_ids.length || old === next) return;
  draft.stop_ids.splice(old, 1);
  draft.stop_ids.splice(next, 0, stopId);
  if (draft.stop_ids.join() === original.join()) drafts.delete(routeId);
  else drafts.set(routeId, draft);
  render();
  if (!document.activeElement.closest("[data-row]")) {
    $("trip-workspace").querySelector(`[data-row="${CSS.escape(stopId)}"]`)?.focus({ preventScroll: true });
  }
}

async function addStops(id, day, route, places) {
  const stops = places.map((p) => ({ place_id: p.id, collection_id: p.collection_id, day_number: day, route_id: route }));
  await apiFetch(`/trips/${id}/stops/batch`, { method: "POST", body: { stops } });
  lastDestination = { id, day, route };
  state.selectedPlaces.clear();
  state.selectMultiple = false;
  await loadTrips();
}

export async function openTripPicker(places) {
  if (!state.user) {
    openAuthDialog();
    return;
  }
  await loadTrips();
  const editable = state.trips.filter((t) => t.my_role !== "viewer");
  const selected = editable.find((t) => t.id === lastDestination?.id) || editable[0];
  if (!selected) {
    createTrip(async () => { await openTripPicker(places); return false; });
    return;
  }
  const form = openForm("Thêm vào chuyến đi", `
    <p>${places.length === 1 ? h(places[0].name) : `${places.length} địa điểm đã chọn`}</p>
    <label>Chuyến đi <select name="trip">${editable.map((t) => option(t.id, t.title, t.id === selected.id)).join("")}</select></label>
    <label>Ngày <select name="day" required></select></label>
    <label>Tuyến <select name="route" required></select></label>
    <button type="button" id="picker-create-trip" class="btn btn-ghost">+ Tạo chuyến mới</button>`, async (data) => {
      const choice = { id: data.get("trip"), day: Number(data.get("day")), route: data.get("route") };
      await addStops(choice.id, choice.day, choice.route, places);
      refreshMap();
      openForm("Đã thêm vào chuyến đi", `<p>Đã lưu ${places.length} lượt ghé.</p>`, async () => {
        await selectTrip(choice.id, choice.day);
      }, "Xem lịch trình");
      return false;
    }, "Thêm vào chuyến đi");
  $("picker-create-trip").onclick = () => createTrip(async (trip) => {
    lastDestination = { id: trip.id, day: 1, route: null };
    await openTripPicker(places);
    return false;
  });
  let selectedTrip;
  let version = 0;
  function loadRoutes() {
    const day = Number(form.elements.day.value);
    form.elements.route.innerHTML = selectedTrip.routes.filter((r) => r.day_number === day)
      .map((r) => option(r.id, r.name, r.id === lastDestination?.route)).join("");
  }
  async function loadTargets() {
    const request = ++version;
    const { trip, day, route } = form.elements;
    day.replaceChildren();
    route.replaceChildren();
    const id = trip.value;
    const response = await apiFetch(`/trips/${id}`);
    if (request !== version || !trip.isConnected) return;
    selectedTrip = response;
    day.innerHTML = response.days.map((d) => option(d.day_number, dayName(d),
      id === lastDestination?.id && d.day_number === lastDestination.day)).join("");
    loadRoutes();
  }
  form.elements.trip.onchange = () => report(loadTargets);
  form.elements.day.onchange = loadRoutes;
  await loadTargets();
}

function pickMapPoint(input, hint) {
  const dialog = $("workspace-dialog");
  const lastView = mapView;
  dialog.close();
  mapView = true;
  showSection(true);
  const finish = () => {
    mapView = lastView;
    showSection(true);
    dialog.showModal();
  };
  startPick(hint, (lat, lng) => {
    input.value = `${lat}, ${lng}`;
    finish();
  }, finish);
}

function meetingForm() {
  const day = activeDay();
  const origins = detail.origins.filter((o) => o.is_active && !o.pickup_people && [null, day.day_number].includes(o.day_number));
  const form = openForm("Điểm tập hợp", `
    <label>Nguồn <select name="source">
      ${origins.length ? option("anchor", "Mốc chung đã lưu") : ""}
      ${option("place", "Địa điểm đã lưu", !origins.length && state.places.length > 0)}
      ${option("pin", "Ghim mới")}
      ${option("none", "Bỏ điểm tập hợp", false)}
    </select></label>
    <label data-source="anchor">Mốc chung <select name="anchor">${origins.map((o) => option(o.id, o.label, o.id === day.meeting_origin_id)).join("")}</select></label>
    <label data-source="place">Địa điểm <select name="place">${state.places.map((p) => option(p.id, p.name)).join("")}</select></label>
    <div class="form-stack" data-source="pin">
      <label>Tên điểm hẹn <input name="label" maxlength="120"></label>
      <label>Tọa độ <input name="coords" placeholder="vĩ độ, kinh độ"></label>
      <button type="button" id="meeting-pick" class="btn btn-ghost">Ghim trên bản đồ</button>
    </div>
    <label>Giờ hẹn <input type="time" name="meeting_time" value="${h(day.meeting_time?.slice(0, 5))}"></label>
    <label class="check-row"><input type="checkbox" name="together" ${day.together ? "checked" : ""}> Xuất phát cùng nhau</label>
    <p class="muted small">Mọi người có quyền xem chuyến đi đều thấy điểm tập hợp.</p>`, async (data) => {
    const source = data.get("source");
    const saved = state.places.find((p) => p.id === data.get("place"));
    const meeting = source === "anchor" ? data.get("anchor") : null;
    let newMeeting;
    if (source === "pin" || source === "place") {
      const pt = source === "pin" ? parseCoordsInput(data.get("coords")) : point(saved);
      const label = source === "pin" ? data.get("label").trim() : saved?.name;
      if (!pt || !label) throw new Error("Hãy chọn vị trí và tên điểm tập hợp.");
      newMeeting = { ...pt, label, place_id: source === "place" ? saved.id : undefined };
    }
    await call(`/days/${day.day_number}`, "PUT", {
      name: day.name, local_date: day.local_date, timezone: day.timezone,
      meeting_time: data.get("meeting_time") || null, together: data.has("together"), meeting_origin_id: meeting, new_meeting: newMeeting, participant_ids: day.participant_ids,
    });
    await refreshTrip(true);
  });
  const update = () => {
    for (const el of form.querySelectorAll("[data-source]")) el.hidden = el.dataset.source !== form.elements.source.value;
  };
  form.elements.source.onchange = update;
  update();
  $("meeting-pick").onclick = () => pickMapPoint(form.elements.coords, "Bấm bản đồ để chọn điểm tập hợp.");
}

function pickupForm() {
  const day = activeDay();
  const form = openForm("Thêm điểm đón công cộng", `
    <p class="muted">Mọi người xem chuyến đi đều thấy ghim này. Chọn địa điểm công cộng như ga hoặc bến xe.</p>
    <label>Tên điểm đón <input name="label" maxlength="120" required placeholder="Ga Đà Lạt"></label>
    <label>Tọa độ <input name="coords" required placeholder="vĩ độ, kinh độ"></label>
    <button type="button" id="public-pickup-pin" class="btn btn-ghost">Ghim trên bản đồ</button>
    <label>Số người đón <input type="number" name="people" min="1" max="1000" value="1" required></label>`, async (data) => {
      const coords = parseCoordsInput(data.get("coords"));
      if (!coords) throw new Error("Tọa độ không hợp lệ.");
      await call("/origins", "POST", { ...coords, label: data.get("label"), pickup_people: Number(data.get("people")), day_number: day.day_number });
      await refreshTrip(true);
    });
  $("public-pickup-pin").onclick = () => pickMapPoint(form.elements.coords, "Bấm bản đồ để chọn điểm đón công cộng.");
}

function costsForm() {
  const day = activeDay();
  const costs = day.extra_costs || [];
  const editing = canEdit();
  const url = `/days/${day.day_number}/costs`;
  const form = openForm("Chi phí di chuyển và vé chung", `
    <ul class="clean-list">${costs.length ? costs.map((cost, index) => `<li>
      <span>${h(cost.label)} · ${h(formatUnitPrice(cost.estimated_price))}</span>
      ${editing ? `<button type="button" class="btn-xs btn-xs-danger" data-remove-cost="${index}">Gỡ</button>` : ""}
    </li>`).join("") : '<li class="muted">Chưa có khoản chi thêm.</li>'}</ul>
    ${editing ? `<label>Tên khoản chi <input name="label" maxlength="120" required placeholder="Gửi xe"></label>
      <fieldset class="price-fields">${priceFields({ unit: "group" }, "Số tiền")}</fieldset>` : ""}`,
    editing ? async (data) => {
      const price = readPrice(data);
      if (!price) throw new Error("Hãy nhập số tiền.");
      await call(url, "PUT", { previous_costs: costs, costs: [...costs, { label: data.get("label").trim(), estimated_price: price }] });
      await refreshTrip();
      costsForm();
      return false;
    } : null, "Thêm khoản chi");
  form.querySelectorAll("[data-remove-cost]").forEach((btn) => {
    btn.onclick = () => report(async () => {
      await call(url, "PUT", { previous_costs: costs, costs: costs.filter((_, index) => index !== Number(btn.dataset.removeCost)) });
      await refreshTrip();
      costsForm();
    });
  });
}

async function originForm() {
  const me = detail.members.find((m) => m.is_self);
  const day = activeDay();
  const response = await apiFetch("/profile-origins");
  const dayOverride = detail.day_origins.find((o) => o.day_number === day.day_number && o.user_id === me.user_id);
  const saved = response.origins.find((o) => o.id === me.profile_origin_id);
  const current = departureOrigin(detail, day, me);
  const others = detail.members.filter((m) => m.attending && !m.is_self && m.role !== "owner").map((m) => m.display_name);
  const owner = detail.members.find((m) => m.role === "owner");
  const form = openForm("Bạn xuất phát từ đâu?", `
    <label>Áp dụng cho <select name="scope">
      ${option("trip", "Mặc định cho cả chuyến", !dayOverride)}
      ${option("day", `Chỉ ${dayName(day)}`, Boolean(dayOverride))}
    </select></label>
    <label>Cách chọn <select name="source">
      ${response.origins.length ? option("saved", "Dùng mốc đã lưu") : ""}
      ${option("pin", "Ghim mốc cho chuyến này", !saved && Boolean(point(current)))}
      ${option("default", "Dùng lại mốc mặc định của chuyến")}
      ${option("remove", "Thu hồi mốc đã chia sẻ")}
      ${option("later", "Để sau")}
    </select></label>
    <label data-origin-source="saved">Mốc đã lưu <select name="saved">
      ${response.origins.map((o) => option(o.id, o.label, me.profile_origin_id === o.id)).join("")}
    </select></label>
    <div class="form-stack" data-origin-source="pin">
      <label>Tên mốc <input name="label" maxlength="100" value="${h(current?.label)}"></label>
      <label>Tọa độ <input name="coords" placeholder="vĩ độ, kinh độ" value="${point(current) ? `${current.lat}, ${current.lng}` : ""}"></label>
      <div class="chip-wrap"><button type="button" id="departure-pick" class="btn btn-ghost">Ghim trên bản đồ</button>
      <button type="button" id="departure-gps" class="btn btn-ghost">Dùng định vị</button></div>
    </div>
    <div data-origin-preview>
      <p id="origin-preview" class="small"></p>
      <label>Thời gian tới điểm hẹn nhập tay (phút) <input name="manual_minutes" type="number" min="0" max="1440" value="${h(current?.manual_minutes)}"></label>
      <label class="check-row"><input type="checkbox" name="for_participants"> Cho người tham gia chuyến đi xem mốc này</label>
      ${others.length ? `<p class="muted small">Người đang tham gia ${h(others.join(", "))}</p>` : ""}
    </div>`, async (data) => {
    const source = data.get("source");
    if (source === "later") return;
    const onlyDay = data.get("scope") === "day" || source === "default";
    const body = { day_number: onlyDay ? day.day_number : null };
    if (source === "default") body.use_trip_default = true;
    else if (source === "remove") body.share_origin = false;
    else {
      body.share_origin = true;
      body.for_participants = data.has("for_participants");
      body.manual_minutes = data.get("manual_minutes") === "" ? null : Number(data.get("manual_minutes"));
      if (source === "saved") body.profile_origin_id = data.get("saved");
      else {
        const pos = parseCoordsInput(data.get("coords"));
        if (!pos || !data.get("label").trim()) throw new Error("Hãy xác nhận tên và tọa độ mốc.");
        Object.assign(body, { origin_label: data.get("label"), origin_lat: pos.lat, origin_lng: pos.lng });
      }
    }
    await call("/members/me", "PATCH", body);
    await refreshTrip();
  });
  const setScope = () => {
    const onlyDay = form.elements.scope.value === "day";
    form.elements.for_participants.checked = Boolean(onlyDay ? dayOverride?.for_participants : me.for_participants);
    form.elements.manual_minutes.value = (onlyDay ? dayOverride?.origin?.manual_minutes : me.origin_manual_minutes) ?? "";
    update();
  };
  function update() {
    const { source, saved, label, for_participants } = form.elements;
    form.querySelectorAll("[data-origin-source]").forEach((el) => { el.hidden = el.dataset.originSource !== source.value; });
    form.querySelector("[data-origin-preview]").hidden = !["saved", "pin"].includes(source.value);
    const name = source.value === "saved" ? response.origins.find((o) => o.id === saved.value)?.label : label.value.trim();
    const viewers = ["Bạn", ...(!owner.is_self ? [owner.display_name + " (chủ chuyến)"] : []),
      ...(for_participants.checked ? ["người tham gia chuyến đi"] : [])];
    $("origin-preview").textContent = `Mốc ${name || "chưa đặt tên"} · Người có thể xem là ${viewers.join(", ")}.`;
  }
  form.elements.scope.onchange = setScope;
  for (const field of ["source", "saved", "label", "for_participants"]) form.elements[field].oninput = update;
  $("departure-pick").onclick = () => pickMapPoint(form.elements.coords, "Bấm bản đồ để chọn điểm xuất phát của bạn.");
  $("departure-gps").onclick = () => {
    if (!navigator.geolocation) return showToast("Trình duyệt không hỗ trợ định vị.");
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      form.elements.coords.value = `${coords.latitude.toFixed(6)}, ${coords.longitude.toFixed(6)}`;
    }, () => showToast("Không lấy được vị trí. Bạn có thể ghim tay."), { timeout: 10000 });
  };
  setScope();
}

function shareForm() {
  const owner = detail.trip.my_role === "owner";
  const day = activeDay();
  const meeting = meetingPoint(detail, day);
  const form = openForm(owner ? "Chia sẻ chuyến đi" : "Liên kết chuyến đi", `
    <p class="muted small">Liên kết mở ${h(dayName(day))}. Tài khoản có quyền sẽ thấy lịch chung, gồm ${h(meeting?.label || "điểm tập hợp khi được chọn")} và danh sách lượt ghé.</p>
    <ul class="preview-list">${detail.stops.filter((s) => s.day_number === dayNumber).map((s) => `<li>${h(s.name)} ${h(s.address)}</li>`).join("")}</ul>
    ${owner ? `<label>Tên tài khoản <input name="username" placeholder="@tên_đăng_nhập" maxlength="64" required></label>
      <label class="check-row"><input type="checkbox" name="attending"> Mời đi cùng</label>` : ""}
    <ul class="clean-list">${detail.members.map((m) => `<li>
      <span>${h(m.display_name)} · @${h(m.username)} · ${m.role === "owner" ? "Chủ chuyến" : m.role === "editor" ? "Được chỉnh lịch" : "Được xem"}${m.attending ? " · Có tham gia" : ""}</span>
      ${owner && !m.is_self ? `<button type="button" class="btn-xs btn-xs-danger" data-revoke="${h(m.user_id)}">Thu hồi</button>` : ""}
    </li>`).join("")}</ul>
    <button type="button" class="btn btn-ghost" id="trip-copy-link">Sao chép liên kết ngày này</button>
    ${owner ? "" : '<button type="button" class="btn btn-danger" id="leave-trip">Rời chuyến đi</button>'}`,
    owner ? async (data) => {
      await call("/members", "POST", { username: data.get("username"), attending: data.has("attending") });
      await refreshTrip();
      shareForm();
      return false;
    } : null, "Cấp quyền xem");
  $("trip-copy-link").onclick = () => report(async () => {
    await navigator.clipboard.writeText(location.href);
    showToast("Đã sao chép liên kết lịch trình");
  });
  form.querySelectorAll("[data-revoke]").forEach((el) => {
    el.onclick = () => report(async () => {
      await call(`/members/${el.dataset.revoke}`, "DELETE");
      await refreshTrip();
      shareForm();
    });
  });
  if (!owner) $("leave-trip").onclick = () => report(async () => {
    if (!confirm("Rời chuyến đi này?")) return;
    await call(`/members/${state.user.id}`, "DELETE");
    $("workspace-dialog").close();
    await showList();
  });
}

function tripSettings() {
  const trip = detail.trip;
  openForm("Cài đặt chuyến đi", `
    <label>Tên chuyến <input name="title" required maxlength="120" value="${h(trip.title)}"></label>
    <label>Mô tả <textarea name="description" maxlength="1000" rows="3">${h(trip.description)}</textarea></label>
    <label>Trạng thái <select name="status">${Object.entries(TRIP_STATUS_LABELS)
      .map(([value, label]) => option(value, label, trip.status === value)).join("")}</select></label>
    <button type="button" class="btn btn-danger" id="delete-trip">🗑 Xóa chuyến đi</button>`, async (data) => {
    await call("", "PATCH", Object.fromEntries(data));
    await loadTrips();
    await refreshTrip();
  });
  $("delete-trip").onclick = () => report(async () => {
    if (!confirm(`Xóa chuyến "${trip.title}"?`)) return;
    await call("", "DELETE");
    $("workspace-dialog").close();
    await showList();
  });
}

async function showList() {
  clearTrip();
  writeLink("", "");
  await loadTrips();
  showSection(true);
}

const actions = {
  create: () => createTrip((trip) => selectTrip(trip.id)),
  open: (id) => selectTrip(id),
  "all-trips": showList,
  share: shareForm,
  brief: briefForm,
  settings: tripSettings,
  day: (id) => changeDay(Number(id)),
  "new-day": () => dayForm(null),
  "edit-day": () => dayForm(activeDay()),
  "create-route": () => routeForm(null),
  "edit-route": (id) => routeForm(detail.routes.find((r) => r.id === id)),
  meeting: meetingForm,
  pickup: pickupForm,
  costs: costsForm,
  "delete-pickup": async (id) => {
    if (!confirm("Gỡ điểm đón công cộng khỏi lịch?")) return;
    await call(`/origins/${id}`, "DELETE");
    await refreshTrip();
  },
  "my-origin": originForm,
  attendance: async () => {
    const attending = detail.members.find((m) => m.is_self).attending;
    await call("/members/me", "PATCH", { attending: !attending });
    await refreshTrip();
    if (!attending && !detail.members.find((m) => m.is_self).share_origin) await originForm();
  },
  "add-stops": (routeId) => savedPlacePicker(async (places) => {
    await addStops(tripId, dayNumber, routeId, places);
    await refreshTrip(true);
  }, reloadCore),
  "edit-stop": (id) => stopForm(detail.stops.find((s) => s.id === id)),
  "delete-stop": async (id) => {
    const stop = detail.stops.find((s) => s.id === id);
    if (!stop) return;
    if (!confirm(`Bớt "${stop.name}" khỏi lịch trình?`)) return;
    await call(`/stops/${stop.id}`, "DELETE");
    drafts.delete(stop.route_id);
    if (activeStopId === stop.id) activeStopId = null;
    await refreshTrip(true);
    showToast("Đã bớt điểm khỏi lịch trình");
  },
  pin: (id) => {
    const stop = detail.stops.find((s) => s.id === id);
    activeStopId = id;
    if (matchMedia("(max-width: 860px)").matches && !mapView) {
      mapView = true;
      showSection(true);
    } else render();
    requestAnimationFrame(() => panToCoords(stop.lat, stop.lng, 15));
  },
  up: (id, routeId) => editOrder(routeId, id, -1),
  down: (id, routeId) => editOrder(routeId, id, 1),
  "save-order": async (id) => {
    const draft = drafts.get(id);
    if (!draft) return;
    try {
      await call(`/routes/${id}/order`, "PUT", draft);
    } catch (err) {
      if (err.status === 409) await refreshTrip();
      throw err;
    }
    drafts.delete(id);
    await refreshTrip();
    showToast("Đã lưu thứ tự lượt ghé");
  },
  "discard-order": (id) => { drafts.delete(id); render(); },
};

export function initTrips(onRefreshMap, onReloadCore = null) {
  refreshMap = onRefreshMap;
  reloadCore = onReloadCore;
  $("nav-trips").onclick = () => report(async () => {
    if (!state.user) return openAuthDialog();
    cancelPick();
    if (!state.tripMode) await showList();
  });
  $("nav-collections").onclick = () => {
    if (!state.tripMode) return;
    cancelPick();
    clearTrip();
    writeLink("", "");
    showSection(false);
  };
  $("trip-toggle-map").onclick = () => {
    if (!detail) return;
    mapView = !mapView;
    showSection(true);
    if (mapView) requestAnimationFrame(fitMapToVisible);
  };
  const box = $("trip-workspace");
  box.onclick = (event) => {
    const btn = event.target.closest("[data-action]");
    if (btn) report(() => actions[btn.dataset.action]?.(btn.dataset.id, btn.dataset.route));
  };
  box.ondragstart = (event) => {
    const row = event.target.closest("[data-row][draggable]");
    if (!row) return;
    dragging = { route: row.dataset.route, id: row.dataset.row };
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", dragging.id);
  };
  box.ondragover = (event) => {
    const row = event.target.closest("[data-row][draggable]");
    if (dragging && row?.dataset.route === dragging.route) event.preventDefault();
  };
  box.ondrop = (event) => {
    const row = event.target.closest("[data-row][draggable]");
    if (dragging && row?.dataset.route === dragging.route) {
      event.preventDefault();
      editOrder(dragging.route, dragging.id, row.dataset.row);
    }
    dragging = null;
  };
  box.ondragend = () => { dragging = null; };
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && tripId) report(refreshTrip);
  });
  setInterval(() => {
    if (tripId && !document.hidden && !$("workspace-dialog").open && !dragging) report(refreshTrip);
  }, 30000);
  return async (id, day) => {
    if (!state.user) openAuthDialog();
    else await selectTrip(id, Number(day) || 1);
  };
}
