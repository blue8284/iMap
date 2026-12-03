import { $, apiFetch, escapeHTML, parseCoordsInput, showToast, slugifyTag } from "./api.js";
import { openAuthDialog } from "./auth.js";
import { invalidateMapSize, startPick } from "./map.js";
import { priceFields, readPrice } from "./workspace_dialog.js";
import { state } from "./state.js";

let editingPlace = null;
let selectedTagSlugs = [];
let defaultOnSaved = async () => {};
let activeOnSaved = null;

function renderTagPicker() {
  const suggBox = $("place-tag-suggestions");
  const avail = state.allTags || [];
  suggBox.innerHTML = avail.slice(0, 14).map((t) => {
    const active = selectedTagSlugs.includes(t.slug);
    return `<button type="button" class="chip-btn${active ? " active" : ""}" data-pick-tag="${escapeHTML(t.slug)}">#${escapeHTML(t.slug)}</button>`;
  }).join("");

  suggBox.onclick = (ev) => {
    const btn = ev.target.closest("[data-pick-tag]");
    if (!btn) return;
    const slug = btn.dataset.pickTag;
    if (selectedTagSlugs.includes(slug)) {
      selectedTagSlugs = selectedTagSlugs.filter((s) => s !== slug);
    } else {
      selectedTagSlugs.push(slug);
    }
    renderTagPicker();
  };

  const selBox = $("place-selected-tags");
  selBox.innerHTML = selectedTagSlugs.map((slug) =>
    `<button type="button" class="chip-btn active" data-remove-tag="${escapeHTML(slug)}">#${escapeHTML(slug)} ✕</button>`
  ).join("");
  selBox.onclick = (ev) => {
    const btn = ev.target.closest("[data-remove-tag]");
    if (!btn) return;
    selectedTagSlugs = selectedTagSlugs.filter((s) => s !== btn.dataset.removeTag);
    renderTagPicker();
  };
}

function addFreeTags(rawText) {
  for (const part of String(rawText || "").split(/[,;]/)) {
    const slug = slugifyTag(part);
    if (slug && !selectedTagSlugs.includes(slug)) selectedTagSlugs.push(slug);
  }
  $("place-tag-input").value = "";
  renderTagPicker();
}

export async function deletePlaceWithConfirm(place, onDone = defaultOnSaved) {
  if (!place) return false;
  if (!confirm(`Xóa địa điểm "${place.name}" khỏi bản đồ?\nCác lượt ghé dùng địa điểm này trong chuyến đi cũng sẽ bị gỡ.`)) {
    return false;
  }
  await apiFetch(`/places/${place.id}`, { method: "DELETE" });
  if (state.selectedPlaceId === place.id) state.selectedPlaceId = null;
  state.selectedPlaces.delete(place.id);
  showToast(`Đã xóa "${place.name}"`);
  await onDone(null);
  return true;
}

export function openPlaceModal(place = null, onSavedOverride = null) {
  if (!state.user) {
    openAuthDialog();
    showToast("Đăng nhập để lưu địa điểm.");
    return;
  }
  editingPlace = place;
  activeOnSaved = onSavedOverride || defaultOnSaved;
  const form = $("place-form");
  form.reset();
  $("place-price").innerHTML = priceFields(place?.reference_price, "Chi phí tham khảo");
  $("place-error").textContent = "";
  $("place-dialog-title").textContent = place ? "Sửa thông tin địa điểm" : "Lưu địa điểm mới";
  $("btn-delete-place").hidden = !place;
  $("opt-public").hidden = state.user?.role !== "admin";

  if (place) {
    form.elements.name.value = place.name || "";
    form.elements.coords.value = `${place.lat}, ${place.lng}`;
    form.elements.address.value = place.address || "";
    form.elements.region_city.value = place.region_city || "";
    form.elements.country_code.value = place.country_code || "";
    form.elements.status.value = place.status || "want_to_go";
    form.elements.visibility.value = place.visibility || "private";
    form.elements.rating.value = place.rating || "";
    form.elements.source_url.value = place.source_url || "";
    form.elements.notes.value = place.notes || "";
    selectedTagSlugs = (place.tags || []).map((t) => t.slug);
  } else {
    selectedTagSlugs = [];
  }
  renderTagPicker();
  $("place-dialog").showModal();
}

export function initPlaceModal(onSaved) {
  defaultOnSaved = onSaved;
  $("btn-add-place").onclick = () => openPlaceModal(null);

  $("btn-add-tag-chip").onclick = () => addFreeTags($("place-tag-input").value);
  $("place-tag-input").onkeydown = (ev) => {
    if (ev.key === "Enter" || ev.key === ",") {
      ev.preventDefault();
      addFreeTags($("place-tag-input").value);
    }
  };

  $("btn-pick-place").onclick = () => {
    const dlg = $("place-dialog");
    const restoreList = !state.tripMode && state.listMode;
    const inTrip = state.tripMode;
    $("workspace").classList.remove("list-mode");
    if (inTrip) $("workspace").classList.add("profile-map-pick");
    invalidateMapSize();
    dlg.close();
    const resume = () => {
      $("workspace").classList.toggle("list-mode", restoreList);
      $("workspace").classList.remove("profile-map-pick");
      invalidateMapSize();
      dlg.showModal();
    };
    startPick(
      "Bấm lên bản đồ để ghim tọa độ địa điểm...",
      (lat, lng) => {
        $("place-form").elements.coords.value = `${lat}, ${lng}`;
        resume();
      },
      resume
    );
  };

  $("place-form").onsubmit = async (ev) => {
    ev.preventDefault();
    $("place-error").textContent = "";
    const form = ev.currentTarget;
    if ($("place-tag-input").value.trim()) addFreeTags($("place-tag-input").value);

    const pt = parseCoordsInput(form.elements.coords.value);
    if (!pt) {
      $("place-error").textContent = "Tọa độ không hợp lệ. Nhập 'vĩ độ, kinh độ' hoặc dán liên kết bản đồ Google.";
      return;
    }

    const body = {
      name: form.elements.name.value.trim(),
      lat: pt.lat,
      lng: pt.lng,
      address: form.elements.address.value.trim(),
      region_city: form.elements.region_city.value.trim(),
      country_code: form.elements.country_code.value.trim().toUpperCase() || null,
      status: form.elements.status.value,
      visibility: form.elements.visibility.value,
      rating: form.elements.rating.value ? Number(form.elements.rating.value) : null,
      source_url: form.elements.source_url.value.trim() || null,
      notes: form.elements.notes.value.trim(),
      tags: selectedTagSlugs,
    };

    try {
      body.reference_price = readPrice(new FormData(form));
      const saved = editingPlace
        ? await apiFetch(`/places/${editingPlace.id}`, { method: "PATCH", body })
        : await apiFetch("/places", { method: "POST", body });
      $("place-dialog").close();
      showToast(editingPlace ? "Đã cập nhật địa điểm" : "Đã lưu địa điểm mới");
      await (activeOnSaved || defaultOnSaved)(saved.id);
    } catch (err) {
      $("place-error").textContent = err.message;
    }
  };

  $("btn-delete-place").onclick = async () => {
    if (!editingPlace) return;
    try {
      const deleted = await deletePlaceWithConfirm(editingPlace, async (id) => {
        $("place-dialog").close();
        await (activeOnSaved || defaultOnSaved)(id);
      });
      if (!deleted) return;
    } catch (err) {
      $("place-error").textContent = err.message;
    }
  };
}
