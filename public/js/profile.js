import { $, apiFetch, parseCoordsInput, showToast } from "./api.js";
import { startPick } from "./map.js";
import { loadLegacyPersonalOrigins, state } from "./state.js";
import { h, openForm, option, report } from "./workspace_dialog.js";

function closeProfile() {
  if ($("auth-dialog").open) $("auth-dialog").close();
}

async function showFriends() {
  const [friends, points] = await Promise.all([apiFetch("/friends"), apiFetch("/profile-origins")]);
  const action = (id, value, label) => `<button type="button" class="btn-xs" data-friend="${h(id)}" data-respond="${value}">${label}</button>`;
  $("friends-incoming").innerHTML = friends.incoming.map((f) => `<li>
    <span><strong>${h(f.display_name)}</strong> (@${h(f.username)})</span>
    <span class="chip-wrap">${action(f.friendship_id, "accept", "Chấp nhận")}${action(f.friendship_id, "decline", "Từ chối")}</span>
  </li>`).join("") || '<li class="muted">Không có lời mời.</li>';
  $("friends-accepted").innerHTML = friends.accepted.map((f) => `<li>
    <span><strong>${h(f.display_name)}</strong> (@${h(f.username)})</span>
    <button type="button" class="btn-xs" data-grant="${h(f.friend_id)}">Chia sẻ điểm xuất phát</button>
  </li>`).join("") || '<li class="muted">Chưa có bạn bè.</li>';
  $("friends-origins").innerHTML = points.shared.map((o) => `<li>
    <span><strong>${h(o.label)}</strong><br><span class="muted small">${h(o.display_name)} · ${o.lat}, ${o.lng}</span></span>
  </li>`).join("") || '<li class="muted">Chưa có mốc được chia sẻ.</li>';
  if (!$("social-dialog").open) $("social-dialog").showModal();
  return { friends, points };
}

async function grantForm(friend) {
  const res = await apiFetch("/profile-origins");
  const form = openForm(`Chia sẻ điểm xuất phát với ${friend.display_name}`,
    `<p>Mốc ở ga, quán hoặc điểm đón gần nhà phù hợp để chia sẻ.</p>
    ${res.origins.length ? `<label>Chọn mốc <select name="origin">${res.origins.map((o) => option(o.id, o.label)).join("")}</select></label>`
      : '<p class="muted">Bạn chưa có mốc đã lưu.</p>'}
    <button type="button" id="grant-new-origin" class="btn btn-ghost">Ghim mốc mới</button>`,
    res.origins.length ? async (data) => {
      await apiFetch(`/profile-origins/${data.get("origin")}/grants/${friend.friend_id}`, { method: "PUT" });
      showToast("Đã chia sẻ mốc với " + friend.display_name);
      await showFriends();
    } : null, "Chia sẻ mốc");
  form.querySelector("#grant-new-origin").onclick = () => editOrigin(null, async (id) => {
    await apiFetch(`/profile-origins/${id}/grants/${friend.friend_id}`, { method: "PUT" });
    showToast("Đã lưu và chia sẻ mốc với " + friend.display_name);
    await showFriends();
  }, "Lưu và chia sẻ");
}

function editOrigin(origin, done, saveLabel = "Lưu mốc") {
  const pos = origin ? `${origin.lat}, ${origin.lng}` : "";
  const form = openForm(origin?.id ? "Sửa điểm xuất phát" : "Lưu điểm xuất phát",
    `<label>Tên mốc <input name="label" required maxlength="100" value="${h(origin?.label)}"></label>
    <label>Tọa độ <input name="coords" required placeholder="vĩ độ, kinh độ" value="${h(pos)}"></label>
    <button type="button" class="btn btn-ghost" id="profile-pick">Ghim trên bản đồ</button>
    <label class="check-row"><input type="checkbox" name="is_default" ${origin?.is_default ? "checked" : ""}> Dùng làm mốc mặc định</label>
    ${origin?.id ? '<p class="muted small">Các chuyến đi đã xác nhận giữ mốc cũ. Bạn có thể cập nhật hoặc thu hồi trong chuyến đi.</p>' : ""}`,
    async (data) => {
      const point = parseCoordsInput(data.get("coords"));
      if (!point) throw new Error("Tọa độ mốc không hợp lệ.");
      const saved = await apiFetch(origin?.id ? `/profile-origins/${origin.id}` : "/profile-origins", {
        method: origin?.id ? "PUT" : "POST", body: { ...point, label: data.get("label"), is_default: data.has("is_default") },
      });
      return done(saved.id);
    }, saveLabel);
  form.querySelector("#profile-pick").onclick = () => {
    const dialog = $("workspace-dialog");
    const restoreList = !state.tripMode && state.listMode;
    $("workspace").classList.remove("list-mode");
    $("workspace").classList.add("profile-map-pick");
    const social = $("social-dialog");
    const returnToFriends = social.open;
    dialog.close();
    if (returnToFriends) social.close();
    window.dispatchEvent(new Event("resize"));
    const resume = () => {
      $("workspace").classList.remove("profile-map-pick");
      $("workspace").classList.toggle("list-mode", restoreList);
      if (returnToFriends) social.showModal();
      dialog.showModal();
    };
    startPick("Bấm bản đồ để chọn một mốc riêng.", (lat, lng) => {
      form.elements.coords.value = `${lat}, ${lng}`;
      resume();
    }, resume);
  };
}

async function showProfileOrigins() {
  const [res, friends, layersRes] = await Promise.all([
    apiFetch("/profile-origins"),
    apiFetch("/friends"),
    apiFetch("/layers").catch(() => ({ layers: [] })),
  ]);
  const legacy = [
    ...loadLegacyPersonalOrigins(),
    ...(layersRes.layers || []).filter((l) => l.layer_type === "origin_set").flatMap((l) => l.config?.origins || []),
  ].filter((o) => Number.isFinite(Number(o.lat)) && Number.isFinite(Number(o.lng)))
    .filter((o, i, all) => all.findIndex((item) => item.label === o.label && item.lat === o.lat && item.lng === o.lng) === i);
  const form = openForm("Điểm xuất phát của tôi", `
    <p class="muted small">Mốc mới đặt riêng tư. Bạn tự chọn người có quyền dùng.</p>
    <button id="new-profile-origin" class="btn btn-primary" type="button">Lưu mốc mới</button>
    <ul class="clean-list">${res.origins.map((o) => `<li class="profile-origin">
      <span><strong>${h(o.label)}</strong>${o.is_default ? " · Mặc định" : ""}<br><span class="muted small">${o.lat}, ${o.lng}</span></span>
      <div class="chip-wrap"><button type="button" class="btn-xs" data-edit="${h(o.id)}">Sửa</button>
      <button type="button" class="btn-xs" data-delete="${h(o.id)}">Xóa mốc</button></div>
      <div class="profile-grants"><p class="muted small">Người được dùng</p>
        ${o.grants.length ? o.grants.map((g) => `<div class="chip-wrap"><span>${h(g.name)}</span>
          <button type="button" class="btn-xs" data-revoke-origin="${h(o.id)}" data-user="${h(g.id)}">Thu hồi</button></div>`).join("")
          : '<p class="muted small">Chỉ mình tôi</p>'}
        ${friends.accepted.length ? `<div class="chip-wrap">
          <select aria-label="Chọn bạn để chia sẻ" id="grant-${h(o.id)}">${friends.accepted.map((f) => option(f.friend_id, f.display_name)).join("")}</select>
          <button class="btn-xs" type="button" data-new-grant="${h(o.id)}">Chia sẻ</button></div>` : ""}
      </div>
    </li>`).join("")}</ul>
    ${legacy.length ? `<details><summary>Mốc trên bản đồ cũ</summary>
      <p class="muted small">Kiểm tra tên và tọa độ trước khi lưu vào hồ sơ.</p>
      ${legacy.map((o, i) => `<button class="btn-xs" type="button" data-import="${i}">${h(o.label)}</button>`).join("")}</details>` : ""}`, null);
  const reload = async () => { await showProfileOrigins(); return false; };
  form.querySelector("#new-profile-origin").onclick = () => editOrigin(null, reload);
  form.querySelectorAll("[data-edit]").forEach((b) => {
    b.onclick = () => editOrigin(res.origins.find((o) => o.id === b.dataset.edit), reload);
  });
  form.querySelectorAll("[data-import]").forEach((b) => {
    b.onclick = () => {
      const { label, lat, lng } = legacy[Number(b.dataset.import)];
      editOrigin({ label, lat, lng }, reload);
    };
  });
  form.querySelectorAll("[data-delete]").forEach((b) => {
    b.onclick = () => report(async () => {
      if (!confirm("Xóa mốc khỏi hồ sơ và thu hồi quyền dùng mốc hồ sơ?")) return;
      await apiFetch(`/profile-origins/${b.dataset.delete}`, { method: "DELETE" });
      await reload();
    });
  });
  form.querySelectorAll("[data-new-grant], [data-revoke-origin]").forEach((b) => {
    b.onclick = () => report(async () => {
      const id = b.dataset.newGrant || b.dataset.revokeOrigin;
      const friend = b.dataset.user || $(`grant-${id}`).value;
      await apiFetch(`/profile-origins/${id}/grants/${friend}`, { method: b.dataset.user ? "DELETE" : "PUT" });
      await reload();
    });
  });
}

export function initProfile() {
  $("btn-social").onclick = () => report(async () => { closeProfile(); await showFriends(); });
  $("btn-profile-origins").onclick = () => report(async () => { closeProfile(); await showProfileOrigins(); });
  $("friend-search-form").onsubmit = (ev) => {
    ev.preventDefault();
    const q = ev.currentTarget.elements.q.value.trim();
    report(async () => {
      const { users } = await apiFetch(`/friends/lookup?q=${encodeURIComponent(q)}`);
      $("friend-search-results").innerHTML = users.map((u) => `<li>
        <span>${h(u.display_name)} (@${h(u.username)})</span>
        <button type="button" class="btn-xs active" data-request="${h(u.id)}">Kết bạn</button></li>`).join("")
        || '<li class="muted">Không tìm thấy người dùng.</li>';
    });
  };
  $("friend-search-results").onclick = (ev) => {
    const btn = ev.target.closest("[data-request]");
    if (!btn) return;
    report(async () => {
      const res = await apiFetch("/friends/request", { method: "POST", body: { target_user_id: btn.dataset.request } });
      if (res.status === "accepted") await grantForm({ ...res.friend, friend_id: res.friend.id });
      else showToast("Đã gửi lời mời kết bạn");
    });
  };
  $("friends-incoming").onclick = (ev) => {
    const btn = ev.target.closest("[data-respond]");
    if (!btn) return;
    report(async () => {
      await apiFetch(`/friends/${btn.dataset.friend}/respond`, { method: "POST", body: { action: btn.dataset.respond } });
      const { friends } = await showFriends();
      if (btn.dataset.respond === "accept") {
        const friend = friends.accepted.find((f) => f.friendship_id === btn.dataset.friend);
        if (friend) await grantForm(friend);
      }
    });
  };
  $("friends-accepted").onclick = (ev) => {
    const btn = ev.target.closest("[data-grant]");
    if (!btn) return;
    report(async () => {
      const { accepted } = await apiFetch("/friends");
      const friend = accepted.find((f) => f.friend_id === btn.dataset.grant);
      if (friend) await grantForm(friend);
    });
  };
}
