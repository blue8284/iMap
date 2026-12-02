import { $, apiFetch, escapeHTML, parseCoordsInput, showToast } from "./api.js";
import { openAuthDialog } from "./auth.js";
import { fitMapToVisible, startPick, syncRoadDistances } from "./map.js";
import { loadSavedPersonalOrigins, state } from "./state.js";

let managedTripId = "";
let managedTripDetail = null;

export function renderTripContextDropdown() {
  const ctxSel = $("context-trip");
  const prev = state.activeTripId;
  ctxSel.innerHTML = '<option value="">Bản đồ cá nhân</option>' +
    state.trips.map((t) => `<option value="${escapeHTML(t.id)}">Trip: ${escapeHTML(t.title)}</option>`).join("");
  ctxSel.value = prev;

  const manageSel = $("manage-trip-select");
  manageSel.innerHTML = '<option value="">-- Chọn Trip --</option>' +
    state.trips.map((t) => `<option value="${escapeHTML(t.id)}">${escapeHTML(t.title)} (${t.member_count} tv · ${t.stop_count} điểm)</option>`).join("");
  if (managedTripId) manageSel.value = managedTripId;
}

export function renderTripBanner(onSelectStop) {
  const banner = $("trip-banner");
  const detail = state.activeTripDetail;
  if (!state.activeTripId || !detail) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  $("trip-banner-title").textContent = detail.trip.title;
  $("trip-banner-meta").textContent = `${detail.members.length} thành viên · ${detail.origins.length} điểm neo · ${detail.stops.length} điểm dừng`;

  const box = $("trip-stops-preview");
  if (!detail.stops.length) {
    box.innerHTML = '<span class="muted small">Chưa có điểm dừng. Bấm vào 1 địa điểm rồi chọn "+ Thêm vào Trip".</span>';
    return;
  }
  box.innerHTML = detail.stops.map((s) => `
    <button type="button" class="stop-mini" data-trip-stop-place="${escapeHTML(s.place_id)}" style="border:0;color:inherit;cursor:pointer;text-align:left">
      <span>Ngày ${s.day_number}: <strong>${escapeHTML(s.name)}</strong></span>
      <span class="muted">${escapeHTML(s.region_city || "")}</span>
    </button>
  `).join("");
  box.onclick = (ev) => {
    const btn = ev.target.closest("[data-trip-stop-place]");
    if (btn) onSelectStop(btn.dataset.tripStopPlace);
  };
}

export async function activateTrip(tripId, onRefreshUi, onSelectStop) {
  state.activeTripId = tripId || "";
  if (!state.activeTripId) {
    state.activeTripDetail = null;
    state.origins = loadSavedPersonalOrigins();
    renderTripContextDropdown();
    renderTripBanner(onSelectStop);
    syncRoadDistances(onRefreshUi);
    return;
  }
  const detail = await apiFetch(`/trips/${state.activeTripId}`);
  state.activeTripDetail = detail;

  const tripOrigins = [];
  for (const o of detail.origins) {
    if (o.is_active) {
      tripOrigins.push({
        id: `trip-anchor-${o.id}`,
        label: o.label,
        lat: o.lat,
        lng: o.lng,
        source: "trip_anchor",
        enabled: true,
        primary: tripOrigins.length === 0,
      });
    }
  }
  for (const m of detail.members) {
    if (m.share_origin && m.origin_lat != null && m.origin_lng != null) {
      tripOrigins.push({
        id: `trip-member-${m.user_id}`,
        label: `${m.display_name}: ${m.origin_label || "Điểm xuất phát"}`,
        lat: m.origin_lat,
        lng: m.origin_lng,
        source: "trip_member",
        enabled: true,
        primary: tripOrigins.length === 0,
      });
    }
  }
  state.origins = tripOrigins;
  renderTripContextDropdown();
  renderTripBanner(onSelectStop);
  syncRoadDistances(() => {
    onRefreshUi();
    if (!state.listMode) fitMapToVisible();
  });
}

export async function addPlaceToActiveTrip(place, onRefreshUi, onSelectStop) {
  if (!state.user || !state.activeTripId) return;
  const dayStr = prompt(`Thêm "${place.name}" vào ngày thứ mấy của Trip?`, "1");
  if (dayStr === null) return;
  const day = Math.max(1, parseInt(dayStr, 10) || 1);
  await apiFetch(`/trips/${state.activeTripId}/stops`, {
    method: "POST",
    body: { place_id: place.id, day_number: day, note: "" },
  });
  await activateTrip(state.activeTripId, onRefreshUi, onSelectStop);
  showToast(`Đã thêm "${place.name}" vào Ngày ${day}`);
}

async function loadManagedTrip(tripId) {
  managedTripId = tripId || "";
  $("btn-activate-trip").disabled = !managedTripId;
  if (!managedTripId) {
    $("trip-manage-body").hidden = true;
    managedTripDetail = null;
    return;
  }
  managedTripDetail = await apiFetch(`/trips/${managedTripId}`);
  $("trip-manage-body").hidden = false;

  const myMember = managedTripDetail.members.find((m) => m.is_self);
  if (myMember) {
    const f = $("my-trip-origin-form");
    f.elements.origin_label.value = myMember.origin_label || "";
    f.elements.coords.value = myMember.origin_lat != null ? `${myMember.origin_lat}, ${myMember.origin_lng}` : "";
  }

  $("trip-members-list").innerHTML = managedTripDetail.members.map((m) => `
    <li>
      <span><strong>${escapeHTML(m.display_name)}</strong> (@${escapeHTML(m.username)}) · <em>${escapeHTML(m.role)}</em>
      ${m.share_origin && m.origin_lat != null ? `<br><span class="muted small">📍 ${escapeHTML(m.origin_label || "")} (${m.origin_lat}, ${m.origin_lng})</span>` : ""}</span>
      <span class="muted small">${escapeHTML(m.user_id.slice(0, 8))}…</span>
    </li>
  `).join("");

  $("trip-origins-list").innerHTML = managedTripDetail.origins.length
    ? managedTripDetail.origins.map((o) => `
      <li>
        <span>📍 ${escapeHTML(o.label)} <span class="muted small">(${o.lat}, ${o.lng})</span></span>
        <button type="button" class="btn-xs" data-del-trip-origin="${escapeHTML(o.id)}">Xóa</button>
      </li>
    `).join("")
    : '<li><span class="muted small">Chưa có điểm neo.</span></li>';

  $("trip-stops-list").innerHTML = managedTripDetail.stops.length
    ? managedTripDetail.stops.map((s) => `
      <li>
        <span>Ngày ${s.day_number}: <strong>${escapeHTML(s.name)}</strong> <span class="muted small">${escapeHTML(s.region_city || "")}</span></span>
        <button type="button" class="btn-xs" data-del-trip-stop="${escapeHTML(s.id)}">Gỡ</button>
      </li>
    `).join("")
    : '<li><span class="muted small">Chưa có điểm dừng nào.</span></li>';
}

async function loadFriendsPane() {
  const data = await apiFetch("/friends");
  $("friends-incoming").innerHTML = data.incoming.length
    ? data.incoming.map((f) => `
      <li>
        <span><strong>${escapeHTML(f.display_name)}</strong> (@${escapeHTML(f.username)})</span>
        <span class="chip-wrap">
          <button type="button" class="btn-xs active" data-friend-act="accept" data-fid="${escapeHTML(f.friendship_id)}">Chấp nhận</button>
          <button type="button" class="btn-xs" data-friend-act="decline" data-fid="${escapeHTML(f.friendship_id)}">Từ chối</button>
        </span>
      </li>
    `).join("")
    : '<li><span class="muted small">Không có lời mời nào.</span></li>';

  $("friends-accepted").innerHTML = data.accepted.length
    ? data.accepted.map((f) => `
      <li>
        <span><strong>${escapeHTML(f.display_name)}</strong> (@${escapeHTML(f.username)})<br><span class="muted small">ID: ${escapeHTML(f.friend_id)}</span></span>
        <button type="button" class="btn-xs" data-copy-fid="${escapeHTML(f.friend_id)}">Copy ID</button>
      </li>
    `).join("")
    : '<li><span class="muted small">Chưa kết bạn với ai.</span></li>';
}

export function initSocialAndTrips(reloadTrips, onRefreshUi, onSelectStop) {
  $("context-trip").onchange = async (ev) => {
    await activateTrip(ev.target.value, onRefreshUi, onSelectStop);
  };
  $("btn-exit-trip").onclick = async () => {
    await activateTrip("", onRefreshUi, onSelectStop);
  };

  $("btn-social").onclick = async () => {
    if (!state.user) {
      openAuthDialog();
      showToast("Đăng nhập để quản lý Bạn bè & Trip.");
      return;
    }
    $("social-status").textContent = "";
    await reloadTrips();
    await loadFriendsPane();
    if (state.activeTripId) await loadManagedTrip(state.activeTripId);
    $("social-dialog").showModal();
  };

  $("tab-trips").onclick = () => {
    $("tab-trips").classList.add("active");
    $("tab-friends").classList.remove("active");
    $("pane-trips").hidden = false;
    $("pane-friends").hidden = true;
  };
  $("tab-friends").onclick = () => {
    $("tab-friends").classList.add("active");
    $("tab-trips").classList.remove("active");
    $("pane-friends").hidden = false;
    $("pane-trips").hidden = true;
  };

  $("manage-trip-select").onchange = async (ev) => {
    await loadManagedTrip(ev.target.value);
  };
  $("btn-activate-trip").onclick = async () => {
    if (!managedTripId) return;
    $("social-dialog").close();
    await activateTrip(managedTripId, onRefreshUi, onSelectStop);
  };

  $("create-trip-form").onsubmit = async (ev) => {
    ev.preventDefault();
    $("social-status").textContent = "";
    const form = ev.currentTarget;
    try {
      const created = await apiFetch("/trips", {
        method: "POST",
        body: { title: form.elements.title.value.trim(), description: form.elements.description.value.trim() },
      });
      form.reset();
      await reloadTrips();
      await loadManagedTrip(created.id);
      $("manage-trip-select").value = created.id;
      showToast(`Đã tạo Trip "${created.title}"`);
    } catch (err) {
      $("social-status").textContent = err.message;
    }
  };

  $("add-trip-member-form").onsubmit = async (ev) => {
    ev.preventDefault();
    if (!managedTripId) return;
    $("social-status").textContent = "";
    const val = ev.currentTarget.elements.target.value.trim();
    const isUuid = /^[0-9a-f-]{36}$/i.test(val);
    try {
      await apiFetch(`/trips/${managedTripId}/members`, {
        method: "POST",
        body: isUuid ? { user_id: val } : { username: val },
      });
      ev.currentTarget.reset();
      await loadManagedTrip(managedTripId);
      showToast("Đã thêm thành viên vào Trip");
    } catch (err) {
      $("social-status").textContent = err.message;
    }
  };

  $("btn-pick-trip-member-origin").onclick = () => {
    $("social-dialog").close();
    startPick(
      "Click lên bản đồ để chọn điểm xuất phát của bạn trong Trip...",
      (lat, lng) => {
        $("my-trip-origin-form").elements.coords.value = `${lat}, ${lng}`;
        $("social-dialog").showModal();
      },
      () => $("social-dialog").showModal()
    );
  };

  $("my-trip-origin-form").onsubmit = async (ev) => {
    ev.preventDefault();
    if (!managedTripId) return;
    const f = ev.currentTarget;
    const pt = parseCoordsInput(f.elements.coords.value);
    if (!pt) {
      $("social-status").textContent = "Tọa độ không hợp lệ.";
      return;
    }
    await apiFetch(`/trips/${managedTripId}/members/me`, {
      method: "PATCH",
      body: {
        origin_label: f.elements.origin_label.value.trim() || state.user.display_name,
        origin_lat: pt.lat,
        origin_lng: pt.lng,
        share_origin: true,
      },
    });
    await loadManagedTrip(managedTripId);
    if (state.activeTripId === managedTripId) await activateTrip(managedTripId, onRefreshUi, onSelectStop);
    showToast("Đã cập nhật điểm xuất phát trong Trip");
  };

  $("btn-pick-trip-anchor").onclick = () => {
    $("social-dialog").close();
    startPick(
      "Click lên bản đồ để chọn điểm neo Trip (khách sạn, ga...)...",
      (lat, lng) => {
        $("add-trip-origin-form").elements.coords.value = `${lat}, ${lng}`;
        $("social-dialog").showModal();
      },
      () => $("social-dialog").showModal()
    );
  };

  $("add-trip-origin-form").onsubmit = async (ev) => {
    ev.preventDefault();
    if (!managedTripId) return;
    const f = ev.currentTarget;
    const pt = parseCoordsInput(f.elements.coords.value);
    if (!pt) {
      $("social-status").textContent = "Tọa độ điểm neo không hợp lệ.";
      return;
    }
    await apiFetch(`/trips/${managedTripId}/origins`, {
      method: "POST",
      body: { label: f.elements.label.value.trim(), lat: pt.lat, lng: pt.lng, is_active: true },
    });
    f.reset();
    await loadManagedTrip(managedTripId);
    if (state.activeTripId === managedTripId) await activateTrip(managedTripId, onRefreshUi, onSelectStop);
  };

  $("trip-origins-list").onclick = async (ev) => {
    const btn = ev.target.closest("[data-del-trip-origin]");
    if (!btn || !managedTripId) return;
    await apiFetch(`/trips/${managedTripId}/origins/${btn.dataset.delTripOrigin}`, { method: "DELETE" });
    await loadManagedTrip(managedTripId);
    if (state.activeTripId === managedTripId) await activateTrip(managedTripId, onRefreshUi, onSelectStop);
  };

  $("trip-stops-list").onclick = async (ev) => {
    const btn = ev.target.closest("[data-del-trip-stop]");
    if (!btn || !managedTripId) return;
    await apiFetch(`/trips/${managedTripId}/stops/${btn.dataset.delTripStop}`, { method: "DELETE" });
    await loadManagedTrip(managedTripId);
    if (state.activeTripId === managedTripId) await activateTrip(managedTripId, onRefreshUi, onSelectStop);
  };

  $("friend-search-form").onsubmit = async (ev) => {
    ev.preventDefault();
    const q = ev.currentTarget.elements.q.value.trim();
    const res = await apiFetch(`/friends/lookup?q=${encodeURIComponent(q)}`);
    $("friend-search-results").innerHTML = res.users.length
      ? res.users.map((u) => `
        <li>
          <span><strong>${escapeHTML(u.display_name)}</strong> (@${escapeHTML(u.username)})</span>
          <button type="button" class="btn-xs active" data-send-friend="${escapeHTML(u.id)}">Kết bạn</button>
        </li>
      `).join("")
      : '<li><span class="muted small">Không tìm thấy người dùng.</span></li>';
  };

  $("friend-search-results").onclick = async (ev) => {
    const btn = ev.target.closest("[data-send-friend]");
    if (!btn) return;
    try {
      await apiFetch("/friends/request", { method: "POST", body: { target_user_id: btn.dataset.sendFriend } });
      showToast("Đã gửi lời mời kết bạn");
      await loadFriendsPane();
    } catch (err) {
      $("social-status").textContent = err.message;
    }
  };

  $("friends-incoming").onclick = async (ev) => {
    const btn = ev.target.closest("[data-friend-act]");
    if (!btn) return;
    await apiFetch(`/friends/${btn.dataset.fid}/respond`, {
      method: "POST",
      body: { action: btn.dataset.friendAct },
    });
    await loadFriendsPane();
    showToast("Đã cập nhật kết bạn");
  };

  $("friends-accepted").onclick = async (ev) => {
    const btn = ev.target.closest("[data-copy-fid]");
    if (!btn) return;
    try {
      await navigator.clipboard.writeText(btn.dataset.copyFid);
      showToast("Đã sao chép User ID của bạn bè");
    } catch {}
  };
}
