import { stripAccents } from "./api.js";
import { openPlaceModal } from "./places_modal.js";
import { state } from "./state.js";
import { h, openForm, option } from "./workspace_dialog.js";

function placesChecklist(places, selectedIds) {
  if (!places.length) return '<p class="muted">Chưa có địa điểm phù hợp.</p>';
  return `<div class="choice-list">${places.map((place) => `<label class="check-row">
    <input type="checkbox" name="place" value="${h(place.id)}" ${selectedIds.has(place.id) ? "checked" : ""}>
    <span>${h(place.name)} <small>${h([place.region_city, place.address].filter(Boolean).join(" · "))}</small></span></label>`).join("")}</div>`;
}

export async function savedPlacePicker(onPick, onReloadPlaces = null, initialSelected = []) {
  const selectedIds = new Set(initialSelected);
  const tags = state.facets?.tags || [];
  const form = openForm("Thêm điểm đã lưu", `
    <div class="field-grid">
      <label>Lọc theo thẻ <select name="tag">${option("", "Tất cả thẻ")}${tags.map((t) => option(t.slug, `#${t.slug} (${t.count})`)).join("")}</select></label>
      <label>Tìm địa điểm <input name="place_search" type="search" placeholder="Tên hoặc thành phố..."></label>
    </div>
    <div class="chip-wrap">
      <button type="button" id="picker-new-place" class="btn-xs active">+ Tạo địa điểm mới</button>
    </div>
    <div id="place-picker-choices">${placesChecklist(state.places, selectedIds)}</div>`, () => {
      if (!selectedIds.size) throw new Error("Hãy chọn ít nhất một địa điểm.");
      return onPick([...selectedIds].map((id) => ({ id })));
    }, "Thêm vào tuyến");

  function refreshChoices() {
    const tag = form.elements.tag.value;
    const q = stripAccents(form.elements.place_search.value.trim());
    const filtered = state.places.filter((p) => {
      if (tag && !(p.tags || []).some((t) => t.slug === tag)) return false;
      if (q) {
        const hay = stripAccents(`${p.name} ${p.address} ${p.region_city}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const box = form.querySelector("#place-picker-choices");
    box.innerHTML = placesChecklist(filtered, selectedIds);
  }

  const box = form.querySelector("#place-picker-choices");
  box.onchange = (ev) => {
    const chk = ev.target.closest('input[name="place"]');
    if (!chk) return;
    if (chk.checked) selectedIds.add(chk.value);
    else selectedIds.delete(chk.value);
  };
  form.elements.tag.onchange = refreshChoices;
  form.elements.place_search.oninput = refreshChoices;

  form.querySelector("#picker-new-place").onclick = () => {
    openPlaceModal(null, async (newId) => {
      if (onReloadPlaces) await onReloadPlaces(false);
      if (newId) selectedIds.add(newId);
      savedPlacePicker(onPick, onReloadPlaces, [...selectedIds]);
    });
  };
}
