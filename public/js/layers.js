import { $, escapeHTML, stripAccents } from "./api.js";
import { fitMapToVisible, panToCoords, renderMapMarkers } from "./map.js";
import { state } from "./state.js";
import { formatUnitPrice, report } from "./workspace_dialog.js";

const STATUS_LABELS = {
  want_to_go: "Muốn đi",
  visited: "Đã đi",
  favorite: "Yêu thích",
  archived: "Lưu trữ",
};

function canEditPlace(place) {
  return Boolean(
    state.user && (place.owner_id === state.user.id || (place.visibility === "public" && state.user.role === "admin"))
  );
}

function parseSmartSearch(raw) {
  const inlineTags = [];
  const textParts = [];
  for (const tok of String(raw || "").trim().split(/\s+/)) {
    if (!tok) continue;
    if (tok.startsWith("#") && tok.length > 1) {
      const slug = stripAccents(tok.slice(1)).replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
      if (slug) inlineTags.push(slug);
    } else {
      textParts.push(tok);
    }
  }
  return { inlineTags, normText: stripAccents(textParts.join(" ")) };
}

export function applyFiltersAndRender(onEditPlace, onAddPlaceToTrip, onDeletePlace) {
  const { inlineTags, normText } = parseSmartSearch(state.filters.q);
  const activeTags = [...new Set([...state.filters.tags, ...inlineTags])];

  const items = [];
  for (const p of state.places) {
    let srcBucket = "public";
    if (state.user && p.owner_id === state.user.id) srcBucket = "mine";
    else if (p.visibility === "friends") srcBucket = "friends";
    if (!state.filters.sources.has(srcBucket)) continue;

    if (state.filters.countryCode && p.country_code !== state.filters.countryCode) continue;
    if (state.filters.regionCity && p.region_city !== state.filters.regionCity) continue;
    if (state.filters.status && p.status !== state.filters.status) continue;

    const pSlugs = new Set((p.tags || []).map((t) => t.slug));
    if (activeTags.length) {
      if (state.filters.tagMode === "and" && !activeTags.every((s) => pSlugs.has(s))) continue;
      if (state.filters.tagMode === "or" && !activeTags.some((s) => pSlugs.has(s))) continue;
    }

    if (normText) {
      const hay = stripAccents(`${p.name} ${p.address} ${p.region_city} ${p.notes} ${[...pSlugs].join(" ")}`);
      if (!hay.includes(normText)) continue;
    }

    items.push(p);
  }

  items.sort((a, b) => {
    const mode = state.filters.sort;
    if (mode === "rating") {
      const ra = a.rating || 0;
      const rb = b.rating || 0;
      if (ra !== rb) return rb - ra;
    }
    if (mode === "name") {
      return a.name.localeCompare(b.name, "vi");
    }
    return String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
  });

  state.filteredPlaces = items;

  $("place-selection").hidden = !state.user;
  renderTagChips(onEditPlace, onAddPlaceToTrip, onDeletePlace);
  renderResults(items, onEditPlace, onAddPlaceToTrip, onDeletePlace);
  if (!state.tripMode) {
    renderMapMarkers((id, fromList) => selectPlace(id, fromList, onEditPlace, onAddPlaceToTrip, onDeletePlace));
    renderPlaceDetail(onEditPlace, onAddPlaceToTrip, onDeletePlace);
  }
}

export function selectPlace(placeId, fromList, onEditPlace, onAddPlaceToTrip, onDeletePlace) {
  if (state.selectMultiple) {
    const place = state.filteredPlaces.find((p) => p.id === placeId);
    if (!place) return;
    if (state.selectedPlaces.has(placeId)) state.selectedPlaces.delete(placeId);
    else state.selectedPlaces.set(placeId, place);
  } else {
    state.selectedPlaceId = placeId;
  }
  applyFiltersAndRender(onEditPlace, onAddPlaceToTrip, onDeletePlace);
  const p = state.filteredPlaces.find((row) => row.id === placeId);
  if (p?.lat != null && !state.listMode && fromList) panToCoords(p.lat, p.lng);
  if (!fromList) {
    $("results-list").querySelector(`[data-place-id="${placeId}"]`)?.scrollIntoView({ block: "nearest" });
  }
}

export function renderFacetDropdowns() {
  const cSelect = $("filter-country");
  const prevCountry = state.filters.countryCode;
  cSelect.innerHTML = '<option value="">Tất cả</option>' +
    (state.facets.countries || []).map((c) => `<option value="${escapeHTML(c)}">${escapeHTML(c)}</option>`).join("");
  cSelect.value = prevCountry;

  const citySelect = $("filter-city");
  const prevCity = state.filters.regionCity;
  citySelect.innerHTML = '<option value="">Tất cả</option>' +
    (state.facets.cities || []).map((c) => `<option value="${escapeHTML(c)}">${escapeHTML(c)}</option>`).join("");
  citySelect.value = prevCity;
}

function renderTagChips(onEditPlace, onAddPlaceToTrip, onDeletePlace) {
  const box = $("tag-chips");
  const tags = state.facets.tags || [];
  if (!tags.length) {
    box.innerHTML = '<span class="muted small">Chưa có thẻ.</span>';
    return;
  }
  box.innerHTML = tags.map((t) => {
    const active = state.filters.tags.has(t.slug);
    return `<button type="button" class="chip-btn${active ? " active" : ""}" data-filter-tag="${escapeHTML(t.slug)}">
      <span class="dot" style="background:${escapeHTML(t.color)}"></span>#${escapeHTML(t.slug)} <span class="muted">(${t.count})</span>
    </button>`;
  }).join("");

  box.onclick = (ev) => {
    const btn = ev.target.closest("[data-filter-tag]");
    if (!btn) return;
    const slug = btn.dataset.filterTag;
    if (state.filters.tags.has(slug)) state.filters.tags.delete(slug);
    else state.filters.tags.add(slug);
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip, onDeletePlace);
  };
}

function renderResults(items, onEditPlace, onAddPlaceToTrip, onDeletePlace) {
  $("results-count").textContent = String(items.length);
  const countries = new Set(items.map((p) => p.country_code).filter(Boolean)).size;
  $("results-summary").textContent = countries ? `${countries} quốc gia` : "";

  $("btn-pick-places").setAttribute("aria-pressed", String(state.selectMultiple));
  $("btn-batch-trip").hidden = !state.selectedPlaces.size;
  $("btn-batch-trip").textContent = `Thêm vào chuyến đi (${state.selectedPlaces.size})`;
  const box = $("results-list");
  if (!items.length) {
    box.innerHTML = `
      <div class="empty-state">
        <img src="assets/illustrations/empty-places.jpg" alt="Chưa có địa điểm phù hợp">
        <strong>Chưa tìm thấy địa điểm nào ở đây</strong>
        <p>Thử nới bộ lọc, đổi #thẻ hoặc bấm "+ Ghim mới" để lưu địa điểm tiếp theo nhé.</p>
      </div>`;
    return;
  }

  box.innerHTML = items.map((p) => {
    const selected = p.id === state.selectedPlaceId || state.selectedPlaces.has(p.id);
    const editable = canEditPlace(p);
    const price = p.reference_price;
    const tagHtml = (p.tags || []).slice(0, 4).map((t) => `<span class="tag-pill">#${escapeHTML(t.slug)}</span>`).join("");
    const actionsHtml = !state.selectMultiple && state.user ? `
      <div class="place-card-actions">
        <button type="button" class="btn-xs" data-card-action="trip" title="Thêm vào chuyến đi">+ Chuyến đi</button>
        ${editable ? `<button type="button" class="btn-xs" data-card-action="edit" title="Sửa thông tin địa điểm">✎ Sửa</button>` : ""}
        ${editable ? `<button type="button" class="btn-xs btn-xs-danger" data-card-action="delete" title="Xóa địa điểm">✕ Xóa</button>` : ""}
      </div>` : "";
    return `
      <article class="place-card${selected ? " active" : ""}" data-place-id="${escapeHTML(p.id)}" tabindex="0" ${state.selectMultiple ? `aria-pressed="${selected}"` : ""}>
        <div class="place-card-top">
          <span class="place-card-title">${escapeHTML(p.name)}</span>
          ${price ? `<span class="price-pill">${escapeHTML(formatUnitPrice(price))}</span>` : ""}
        </div>
        <span class="place-card-loc">${escapeHTML([p.region_city, p.country_code, STATUS_LABELS[p.status]].filter(Boolean).join(" · "))}</span>
        ${tagHtml ? `<div class="chip-wrap small-gap">${tagHtml}</div>` : ""}
        ${actionsHtml}
      </article>
    `;
  }).join("");

  box.onclick = (ev) => {
    const card = ev.target.closest("[data-place-id]");
    if (!card) return;
    const place = state.filteredPlaces.find((row) => row.id === card.dataset.placeId);
    if (!place) return;
    const actionBtn = ev.target.closest("[data-card-action]");
    if (actionBtn) {
      ev.stopPropagation();
      const action = actionBtn.dataset.cardAction;
      if (action === "edit") onEditPlace(place);
      else if (action === "trip") onAddPlaceToTrip(place);
      else if (action === "delete") report(() => onDeletePlace(place));
      return;
    }
    selectPlace(place.id, true, onEditPlace, onAddPlaceToTrip, onDeletePlace);
  };
  box.onkeydown = (ev) => {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    if (ev.target.closest("button")) return;
    const card = ev.target.closest("[data-place-id]");
    if (card) {
      ev.preventDefault();
      selectPlace(card.dataset.placeId, true, onEditPlace, onAddPlaceToTrip, onDeletePlace);
    }
  };
}

export function renderPlaceDetail(onEditPlace, onAddPlaceToTrip, onDeletePlace) {
  const panel = $("place-detail");
  const backdrop = $("place-detail-backdrop");
  const p = !state.tripMode ? state.filteredPlaces.find((row) => row.id === state.selectedPlaceId) : null;
  if (!p) {
    panel.hidden = true;
    backdrop.hidden = true;
    return;
  }
  panel.hidden = false;
  backdrop.hidden = !state.listMode && !matchMedia("(max-width: 900px)").matches;
  const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`;
  const price = p.reference_price;
  const canEdit = canEditPlace(p);

  panel.innerHTML = `
    <div class="place-detail-head">
      <div>
        <h2>${escapeHTML(p.name)}</h2>
        <div class="muted small">${escapeHTML([p.address, p.region_city, p.country_code].filter(Boolean).join(" · "))}</div>
        <div class="muted small mono-coords">${p.lat}, ${p.lng}</div>
      </div>
      <button id="btn-close-detail" class="icon-close" type="button" aria-label="Đóng">✕</button>
    </div>
    <div class="chip-wrap small-gap">
      <span class="tag-pill status-${escapeHTML(p.status)}">${escapeHTML(STATUS_LABELS[p.status] || p.status)}</span>
      <span class="tag-pill">@${escapeHTML(p.owner_username)}</span>
      ${p.rating ? `<span class="tag-pill">★ ${p.rating}/5</span>` : ""}
      ${(p.tags || []).map((t) => `<span class="tag-pill" style="border-color:${escapeHTML(t.color)}">#${escapeHTML(t.slug)}</span>`).join("")}
    </div>
    ${p.notes ? `<p style="margin:0;font-size:13px">${escapeHTML(p.notes)}</p>` : ""}
    ${price ? `<p class="small" style="margin:0">Chi phí tham khảo · <strong>${escapeHTML(formatUnitPrice(price))}</strong>${price.note ? " · " + escapeHTML(price.note) : ""}</p>` : ""}
    <div class="chip-wrap">
      <a class="btn-xs" href="${escapeHTML(gmapsUrl)}" target="_blank" rel="noopener">Bản đồ Google</a>
      ${p.source_url ? `<a class="btn-xs" href="${escapeHTML(p.source_url)}" target="_blank" rel="noopener">Liên kết nguồn</a>` : ""}
      ${state.user ? `<button id="btn-add-to-trip" class="btn-xs active" type="button">+ Thêm vào chuyến đi</button>` : ""}
      ${canEdit ? `<button id="btn-edit-place" class="btn-xs" type="button">✎ Sửa thông tin</button>` : ""}
      ${canEdit ? `<button id="btn-detail-delete" class="btn-xs btn-xs-danger" type="button">✕ Xóa điểm</button>` : ""}
    </div>
    ${state.user && !canEdit ? `<p class="muted small" style="margin:0">Địa điểm của @${escapeHTML(p.owner_username)} — chỉ người tạo mới sửa hoặc xóa được.</p>` : ""}
  `;

  const closeDetail = () => {
    state.selectedPlaceId = null;
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip, onDeletePlace);
  };
  $("btn-close-detail").onclick = closeDetail;
  backdrop.onclick = closeDetail;
  $("btn-add-to-trip")?.addEventListener("click", () => onAddPlaceToTrip(p));
  $("btn-edit-place")?.addEventListener("click", () => onEditPlace(p));
  $("btn-detail-delete")?.addEventListener("click", () => report(() => onDeletePlace(p)));
}

export function updateTagModeButton() {
  const btn = $("btn-tag-mode");
  btn.dataset.mode = state.filters.tagMode;
  btn.textContent = state.filters.tagMode === "and" ? "Khớp tất cả thẻ" : "Khớp bất kỳ thẻ";
}

export function initLayerControls(onEditPlace, onAddPlaceToTrip, onDeletePlace) {
  $("search-input").oninput = (ev) => {
    state.filters.q = ev.target.value;
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip, onDeletePlace);
  };

  for (const chk of document.querySelectorAll("[data-source]")) {
    chk.onchange = () => {
      if (chk.checked) state.filters.sources.add(chk.dataset.source);
      else state.filters.sources.delete(chk.dataset.source);
      applyFiltersAndRender(onEditPlace, onAddPlaceToTrip, onDeletePlace);
    };
  }

  $("filter-country").onchange = (ev) => {
    state.filters.countryCode = ev.target.value;
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip, onDeletePlace);
    if (!state.listMode && state.filteredPlaces.length) fitMapToVisible();
  };
  $("filter-city").onchange = (ev) => {
    state.filters.regionCity = ev.target.value;
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip, onDeletePlace);
    if (!state.listMode && state.filteredPlaces.length) fitMapToVisible();
  };
  $("filter-status").onchange = (ev) => {
    state.filters.status = ev.target.value;
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip, onDeletePlace);
  };
  $("sort-mode").onchange = (ev) => {
    state.filters.sort = ev.target.value;
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip, onDeletePlace);
  };

  $("btn-tag-mode").onclick = () => {
    state.filters.tagMode = state.filters.tagMode === "and" ? "or" : "and";
    updateTagModeButton();
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip, onDeletePlace);
  };

  $("btn-clear-filters").onclick = () => {
    state.filters.q = "";
    state.filters.tags.clear();
    state.filters.countryCode = "";
    state.filters.regionCity = "";
    state.filters.status = "";
    $("search-input").value = "";
    $("filter-country").value = "";
    $("filter-city").value = "";
    $("filter-status").value = "";
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip, onDeletePlace);
  };

  $("btn-pick-places").onclick = () => {
    state.selectMultiple = !state.selectMultiple;
    state.selectedPlaces.clear();
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip, onDeletePlace);
  };
  $("btn-batch-trip").onclick = () => onAddPlaceToTrip([...state.selectedPlaces.values()]);
}
