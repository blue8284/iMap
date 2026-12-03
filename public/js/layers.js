import { $, apiFetch, escapeHTML, formatKm, showToast, stripAccents } from "./api.js";
import { fitMapToVisible, getPlaceDistanceSummary, panToCoords, renderMapMarkers, startPick, syncRoadDistances } from "./map.js";
import { formatPrice } from "./workspace_dialog.js";
import { getActiveOrigins, persistPersonalOrigins, state } from "./state.js";

const STATUS_LABELS = {
  want_to_go: "Muốn đi",
  visited: "Đã đi",
  favorite: "Yêu thích",
  archived: "Lưu trữ",
};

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

export function applyFiltersAndRender(onEditPlace, onAddPlaceToTrip) {
  const { inlineTags, normText } = parseSmartSearch(state.filters.q);
  const activeTags = [...new Set([...state.filters.tags, ...inlineTags])];
  const radiusLimit = state.radiusKm ? Number(state.radiusKm) : null;
  const activeOrigins = getActiveOrigins();

  const items = [];
  const collection = state.collection;
  const candidates = collection ? collection.places.map((p) => {
    const saved = collection.is_owner ? state.places.find((row) => row.id === p.id) : null;
    return saved || { ...p, collectionOnly: true };
  }) : state.places;
  for (const p of candidates) {
    // Source check
    let srcBucket = "public";
    if (state.user && p.owner_id === state.user.id) srcBucket = "mine";
    else if (p.visibility === "friends") srcBucket = "friends";
    if (!p.collectionOnly && !state.filters.sources.has(srcBucket)) continue;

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

    const distInfo = p.lat == null ? null : getPlaceDistanceSummary(p);
    if (!p.collectionOnly && radiusLimit && activeOrigins.length && state.originCalcMode === "anchor") {
      if (!distInfo || distInfo.primaryKm > radiusLimit) continue;
    }

    items.push({ place: p, distInfo });
  }

  items.sort((a, b) => {
    const mode = state.filters.sort;
    if (mode === "distance" && activeOrigins.length) {
      const da = a.distInfo ? a.distInfo.primaryKm : Infinity;
      const db = b.distInfo ? b.distInfo.primaryKm : Infinity;
      if (da !== db) return da - db;
    }
    if (mode === "rating") {
      const ra = a.place.rating || 0;
      const rb = b.place.rating || 0;
      if (ra !== rb) return rb - ra;
    }
    if (mode === "name") {
      return a.place.name.localeCompare(b.place.name, "vi");
    }
    return String(b.place.updated_at || "").localeCompare(String(a.place.updated_at || ""));
  });

  state.filteredPlaces = items.map((x) => x.place);

  renderSavedLayers(onEditPlace, onAddPlaceToTrip);
  renderOriginsList(onEditPlace, onAddPlaceToTrip);
  renderTagChips(onEditPlace, onAddPlaceToTrip);
  renderResults(items, onEditPlace, onAddPlaceToTrip);
  if (!state.tripMode) {
    renderMapMarkers((id, fromList) => selectPlace(id, fromList, onEditPlace, onAddPlaceToTrip));
    renderPlaceDetail(onEditPlace, onAddPlaceToTrip);
  }
}

export function selectPlace(placeId, fromList, onEditPlace, onAddPlaceToTrip) {
  if (state.selectMultiple) {
    const place = state.filteredPlaces.find((p) => p.id === placeId);
    if (!place || place.unavailable) return;
    if (state.selectedPlaces.has(placeId)) state.selectedPlaces.delete(placeId);
    else state.selectedPlaces.set(placeId, {
      ...place, collection_id: state.collection?.is_owner ? undefined : state.collection?.id,
    });
  } else {
    state.selectedPlaceId = placeId;
  }
  applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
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

function renderSavedLayers(onEditPlace, onAddPlaceToTrip) {
  const filters = $("saved-layers-list");
  const origins = $("legacy-origins-list");
  const layerButton = (l) => {
    const badge = l.layer_type === "origin_set" ? "📍 " : "🏷️ ";
    return `<button type="button" class="chip-btn" data-layer-id="${escapeHTML(l.id)}">${badge}${escapeHTML(l.name)}</button>`;
  };
  const filterButtons = state.layers.filter((l) => l.layer_type === "destination_filter").map(layerButton).join("");
  const originButtons = state.layers.filter((l) => l.layer_type === "origin_set").map(layerButton).join("");
  filters.innerHTML = filterButtons || '<span class="muted small">Chưa có bộ lọc đã lưu.</span>';
  origins.innerHTML = originButtons ? '<span class="muted small">Bộ mốc bản đồ</span>' + originButtons : "";

  filters.onclick = origins.onclick = (ev) => {
    const btn = ev.target.closest("[data-layer-id]");
    if (!btn) return;
    const layer = state.layers.find((x) => x.id === btn.dataset.layerId);
    if (!layer) return;
    if (layer.layer_type === "destination_filter") {
      const cfg = layer.config || {};
      state.filters.tags = new Set(cfg.tags || []);
      state.filters.tagMode = cfg.tag_mode || "and";
      state.filters.countryCode = cfg.country_code || "";
      state.filters.regionCity = cfg.region_city || "";
      state.filters.status = cfg.status || "";
      $("filter-country").value = state.filters.countryCode;
      $("filter-city").value = state.filters.regionCity;
      $("filter-status").value = state.filters.status;
      updateTagModeButton();
      applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
      if (!state.listMode) fitMapToVisible();
      showToast(`Đã bật layer "${layer.name}"`);
    } else if (layer.layer_type === "origin_set") {
      const pts = (layer.config?.origins || []).map((o, idx) => ({
        id: `saved-${layer.id}-${idx}`,
        label: o.label || `Mốc ${idx + 1}`,
        lat: Number(o.lat),
        lng: Number(o.lng),
        source: "saved",
        enabled: true,
        primary: idx === 0,
      }));
      if (pts.length) {
        state.origins = pts;
        persistPersonalOrigins();
        syncRoadDistances(() => applyFiltersAndRender(onEditPlace, onAddPlaceToTrip));
        if (!state.listMode) fitMapToVisible();
        showToast(`Đã nạp ${pts.length} điểm xuất phát từ "${layer.name}"`);
      }
    }
  };
}

function renderOriginsList(onEditPlace, onAddPlaceToTrip) {
  const active = getActiveOrigins();
  $("origin-count").textContent = String(active.length);
  $("origin-options").hidden = !state.origins.length;
  $("radius-wrap").hidden = state.originCalcMode !== "anchor";

  const list = $("origins-list");
  if (!state.origins.length) {
    list.innerHTML = '<p class="muted small" style="margin:0">Chưa có điểm xuất phát. Dùng GPS, ghim map hoặc bật Trip Mode.</p>';
    return;
  }

  let activeIdx = 0;
  list.innerHTML = state.origins.map((o, i) => {
    const num = o.enabled !== false ? ++activeIdx : "·";
    const isPrimary = state.originCalcMode === "anchor" && (o.primary || (active[0]?.id === o.id));
    const canRemove = o.source !== "trip_member" && o.source !== "trip_anchor";
    return `
      <div class="origin-item">
        <input type="checkbox" data-toggle-origin="${i}" ${o.enabled !== false ? "checked" : ""} title="Bật/tắt điểm này">
        <span class="origin-num">${num}</span>
        <span class="origin-name" title="${escapeHTML(o.label)}">${escapeHTML(o.label)}</span>
        <span class="origin-badge">${escapeHTML(o.source)}</span>
        ${state.originCalcMode === "anchor" ? `<button type="button" class="btn-xs ${isPrimary ? "active" : ""}" data-primary-origin="${i}" title="Chọn làm tâm đo">Tâm</button>` : ""}
        ${canRemove ? `<button type="button" class="btn-xs" data-del-origin="${i}" title="Xóa">✕</button>` : ""}
      </div>
    `;
  }).join("");

  list.onchange = (ev) => {
    const chk = ev.target.closest("[data-toggle-origin]");
    if (!chk) return;
    const idx = Number(chk.dataset.toggleOrigin);
    state.origins[idx].enabled = chk.checked;
    persistPersonalOrigins();
    syncRoadDistances(() => applyFiltersAndRender(onEditPlace, onAddPlaceToTrip));
  };

  list.onclick = (ev) => {
    const pri = ev.target.closest("[data-primary-origin]");
    if (pri) {
      const idx = Number(pri.dataset.primaryOrigin);
      state.origins.forEach((o, j) => { o.primary = j === idx; });
      state.origins[idx].enabled = true;
      persistPersonalOrigins();
      applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
      return;
    }
    const del = ev.target.closest("[data-del-origin]");
    if (del) {
      state.origins.splice(Number(del.dataset.delOrigin), 1);
      persistPersonalOrigins();
      syncRoadDistances(() => applyFiltersAndRender(onEditPlace, onAddPlaceToTrip));
    }
  };

  const statusMsg = {
    loading: "Đang tính khoảng cách ô tô (OSRM)...",
    ready: "Đang đo bằng OSRM (đường ô tô ước tính).",
    error: "OSRM không phản hồi — hãy chuyển sang Đường chim bay.",
  };
  $("route-status").textContent = state.distanceEngine === "air"
    ? (state.originCalcMode === "group" ? "Xếp hạng theo khoảng cách xa nhất của nhóm." : "Đo khoảng cách đường chim bay từ tâm.")
    : (statusMsg[state.roadState] || "");
}

function renderTagChips(onEditPlace, onAddPlaceToTrip) {
  const box = $("tag-chips");
  const tags = state.facets.tags || [];
  if (!tags.length) {
    box.innerHTML = '<span class="muted small">Chưa có tag.</span>';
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
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
  };
}

function renderResults(items, onEditPlace, onAddPlaceToTrip) {
  $("results-count").textContent = String(items.length);
  const countries = new Set(items.map((x) => x.place.country_code).filter(Boolean)).size;
  $("results-summary").textContent = countries ? `${countries} quốc gia` : "";

  $("btn-pick-places").setAttribute("aria-pressed", String(state.selectMultiple));
  $("btn-batch-trip").hidden = !state.selectedPlaces.size;
  $("btn-batch-trip").textContent = `Thêm vào Trip (${state.selectedPlaces.size})`;
  const box = $("results-list");
  if (!items.length) {
    box.innerHTML = `
      <div class="empty-state">
        <img src="assets/illustrations/empty-places.jpg" alt="Chưa có địa điểm phù hợp">
        <strong>Chưa tìm thấy góc nào ở đây</strong>
        <p>Thử nới bộ lọc, đổi #tag hoặc bấm "+ Ghim mới" để lưu điểm hẹn tiếp theo nhé.</p>
      </div>`;
    return;
  }

  box.innerHTML = items.map(({ place: p, distInfo }) => {
    const selected = p.id === state.selectedPlaceId || state.selectedPlaces.has(p.id);
    const distLabel = distInfo
      ? (state.originCalcMode === "group" ? `Max ${formatKm(distInfo.maxKm)}` : formatKm(distInfo.primaryKm))
      : "";
    const tagHtml = (p.tags || []).slice(0, 4).map((t) => `<span class="tag-pill">#${escapeHTML(t.slug)}</span>`).join("");
    return `
      <button type="button" class="place-card${selected ? " active" : ""}" data-place-id="${escapeHTML(p.id)}" ${p.unavailable ? "disabled" : ""} ${state.selectMultiple ? `aria-pressed="${selected}"` : ""}>
        <div class="place-card-top">
          <span class="place-card-title">${escapeHTML(p.name)}</span>
          ${distLabel ? `<span class="dist-pill">${distLabel}</span>` : ""}
        </div>
        <span class="place-card-loc">${escapeHTML([p.region_city, p.country_code, STATUS_LABELS[p.status]].filter(Boolean).join(" · "))}</span>
        <div class="chip-wrap small-gap">${tagHtml}</div>
      </button>
    `;
  }).join("");

  box.onclick = (ev) => {
    const card = ev.target.closest("[data-place-id]");
    if (card) selectPlace(card.dataset.placeId, true, onEditPlace, onAddPlaceToTrip);
  };
}

function renderPlaceDetail(onEditPlace, onAddPlaceToTrip) {
  const panel = $("place-detail");
  const p = state.filteredPlaces.find((row) => row.id === state.selectedPlaceId);
  if (!p || p.unavailable) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  const activeOrigins = getActiveOrigins();
  const distInfo = getPlaceDistanceSummary(p);
  const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`;

  const routeRows = activeOrigins.length
    ? `<table class="route-table"><thead><tr><th>Điểm xuất phát</th><th>${state.distanceEngine === "road" ? "Ô tô" : "Chim bay"}</th><th>Chỉ đường</th></tr></thead><tbody>` +
      activeOrigins.map((o, idx) => {
        const km = distInfo ? distInfo.values[idx] : null;
        const dir = `https://www.google.com/maps/dir/?api=1&origin=${o.lat},${o.lng}&destination=${p.lat},${p.lng}`;
        return `<tr><td>${escapeHTML(o.label)}</td><td>${formatKm(km)}</td><td><a href="${dir}" target="_blank" rel="noopener">Mở Maps</a></td></tr>`;
      }).join("") +
      "</tbody></table>"
    : "";

  const price = p.reference_price;
  const canEdit = Boolean(state.user && (p.owner_id === state.user.id || (p.visibility === "public" && state.user.role === "admin")));

  panel.innerHTML = `
    <div class="place-detail-head">
      <div>
        <h2>${escapeHTML(p.name)}</h2>
        <div class="muted small">${escapeHTML([p.address, p.region_city, p.country_code].filter(Boolean).join(" · "))}</div>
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
    ${price ? `<p class="small">Chi phí tham khảo · ${price.minimum === 0 && !price.maximum
      ? "Miễn phí" : `${formatPrice(price.minimum, price.maximum, price.currency)} / ${price.unit === "person" ? "người" : "nhóm"}`}
      ${price.note ? " · " + escapeHTML(price.note) : ""}</p>` : ""}
    ${routeRows}
    <div class="chip-wrap">
      <a class="btn-xs" href="${escapeHTML(gmapsUrl)}" target="_blank" rel="noopener">Google Maps</a>
      ${p.source_url ? `<a class="btn-xs" href="${escapeHTML(p.source_url)}" target="_blank" rel="noopener">Link nguồn</a>` : ""}
      <button id="btn-set-as-origin" class="btn-xs" type="button">Đặt làm Origin</button>
      ${state.user ? `<button id="btn-add-to-trip" class="btn-xs active" type="button">+ Thêm vào Trip</button>` : ""}
      ${canEdit ? `<button id="btn-edit-place" class="btn-xs" type="button">Sửa</button>` : ""}
    </div>
  `;

  $("btn-close-detail").onclick = () => {
    state.selectedPlaceId = null;
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
  };
  $("btn-set-as-origin").onclick = () => {
    state.origins.push({
      id: `place-${p.id}-${Date.now()}`,
      label: p.name,
      lat: p.lat,
      lng: p.lng,
      source: "place",
      enabled: true,
      primary: state.origins.length === 0,
    });
    persistPersonalOrigins();
    syncRoadDistances(() => applyFiltersAndRender(onEditPlace, onAddPlaceToTrip));
    showToast(`Đã thêm "${p.name}" vào Layer Origin`);
  };
  $("btn-add-to-trip")?.addEventListener("click", () => onAddPlaceToTrip({ ...p, collection_id: state.collection?.is_owner ? undefined : state.collection?.id }));
  $("btn-edit-place")?.addEventListener("click", () => onEditPlace(p));
}

export function updateTagModeButton() {
  const btn = $("btn-tag-mode");
  btn.dataset.mode = state.filters.tagMode;
  btn.textContent = state.filters.tagMode === "and" ? "Khớp tất cả (AND)" : "Khớp bất kỳ (OR)";
}

export function initLayerControls(onEditPlace, onAddPlaceToTrip, reloadLayers) {
  $("search-input").oninput = (ev) => {
    state.filters.q = ev.target.value;
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
  };

  for (const chk of document.querySelectorAll("[data-source]")) {
    chk.onchange = () => {
      if (chk.checked) state.filters.sources.add(chk.dataset.source);
      else state.filters.sources.delete(chk.dataset.source);
      applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
    };
  }

  $("filter-country").onchange = (ev) => {
    state.filters.countryCode = ev.target.value;
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
    if (!state.listMode && state.filteredPlaces.length) fitMapToVisible();
  };
  $("filter-city").onchange = (ev) => {
    state.filters.regionCity = ev.target.value;
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
    if (!state.listMode && state.filteredPlaces.length) fitMapToVisible();
  };
  $("filter-status").onchange = (ev) => {
    state.filters.status = ev.target.value;
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
  };
  $("sort-mode").onchange = (ev) => {
    state.filters.sort = ev.target.value;
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
  };

  $("btn-tag-mode").onclick = () => {
    state.filters.tagMode = state.filters.tagMode === "and" ? "or" : "and";
    updateTagModeButton();
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
  };

  $("btn-clear-filters").onclick = () => {
    state.filters.q = "";
    state.filters.tags.clear();
    state.filters.countryCode = "";
    state.filters.regionCity = "";
    state.filters.status = "";
    state.radiusKm = "";
    $("search-input").value = "";
    $("filter-country").value = "";
    $("filter-city").value = "";
    $("filter-status").value = "";
    $("radius-filter").value = "";
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
  };

  $("origin-calc-mode").onchange = (ev) => {
    state.originCalcMode = ev.target.value;
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
  };
  $("distance-engine").onchange = (ev) => {
    state.distanceEngine = ev.target.value;
    syncRoadDistances(() => applyFiltersAndRender(onEditPlace, onAddPlaceToTrip));
  };
  $("radius-filter").onchange = (ev) => {
    state.radiusKm = ev.target.value;
    applyFiltersAndRender(onEditPlace, onAddPlaceToTrip);
  };

  $("btn-origin-gps").onclick = () => {
    if (!navigator.geolocation) {
      showToast("Trình duyệt không hỗ trợ GPS.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        state.origins.push({
          id: `gps-${Date.now()}`,
          label: "Vị trí hiện tại (GPS)",
          lat: +pos.coords.latitude.toFixed(6),
          lng: +pos.coords.longitude.toFixed(6),
          source: "gps",
          enabled: true,
          primary: state.origins.length === 0,
        });
        persistPersonalOrigins();
        syncRoadDistances(() => applyFiltersAndRender(onEditPlace, onAddPlaceToTrip));
        panToCoords(pos.coords.latitude, pos.coords.longitude, 13);
      },
      () => showToast("Không lấy được tọa độ GPS."),
      { timeout: 8000 }
    );
  };

  $("btn-origin-pick").onclick = () => {
    startPick("Click lên bản đồ để thêm Điểm xuất phát...", (lat, lng) => {
      const label = prompt("Tên điểm xuất phát (vd: Nhà, Khách sạn):", `Điểm ghim #${state.origins.length + 1}`);
      if (label === null) return;
      state.origins.push({
        id: `pin-${Date.now()}`,
        label: label.trim() || `Điểm ghim #${state.origins.length + 1}`,
        lat,
        lng,
        source: "pin",
        enabled: true,
        primary: state.origins.length === 0,
      });
      persistPersonalOrigins();
      syncRoadDistances(() => applyFiltersAndRender(onEditPlace, onAddPlaceToTrip));
    });
  };

  $("btn-save-filter-layer").onclick = async () => {
    if (!state.user) return showToast("Hãy đăng nhập để lưu Layer.");
    const name = prompt("Đặt tên Layer bộ lọc:");
    if (!name || !name.trim()) return;
    await apiFetch("/layers", {
      method: "POST",
      body: {
        name: name.trim(),
        layer_type: "destination_filter",
        config: {
          tags: [...state.filters.tags],
          tag_mode: state.filters.tagMode,
          country_code: state.filters.countryCode,
          region_city: state.filters.regionCity,
          status: state.filters.status,
        },
      },
    });
    await reloadLayers();
    showToast("Đã lưu Layer bộ lọc");
  };

  $("btn-save-origin-layer").onclick = async () => {
    if (!state.user) return showToast("Hãy đăng nhập để lưu bộ mốc.");
    const active = getActiveOrigins();
    if (!active.length) return showToast("Chưa có điểm xuất phát đang bật.");
    const name = prompt("Đặt tên bộ điểm xuất phát:");
    if (!name || !name.trim()) return;
    await apiFetch("/layers", {
      method: "POST",
      body: {
        name: name.trim(),
        layer_type: "origin_set",
        config: { origins: active.map((o) => ({ label: o.label, lat: o.lat, lng: o.lng })) },
      },
    });
    await reloadLayers();
    showToast("Đã lưu bộ mốc xuất phát");
  };
}
