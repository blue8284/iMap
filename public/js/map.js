import { $, escapeHTML, haversineKm } from "./api.js";
import { getActiveOrigins, getPrimaryOrigin, state } from "./state.js";

let map;
let placeLayer;
let originLayer;
let pathLayer;
let roadSeq = 0;
let itineraryPoints = [];

const MAP_THEME_KEY = "imap_map_theme";

function applyMapTheme(theme) {
  const isTwilight = theme !== "day";
  const mapEl = $("map");
  const btn = $("btn-map-theme");
  if (mapEl) mapEl.classList.toggle("map-twilight", isTwilight);
  if (btn) {
    btn.textContent = isTwilight ? "🌙" : "☀️";
    btn.title = isTwilight ? "Bản đồ đêm dịu mắt (bấm để chuyển sang sáng)" : "Bản đồ sáng gốc (bấm để chuyển sang đêm dịu)";
  }
}

export function initMap() {
  map = L.map("map", { zoomControl: false, minZoom: 2, maxZoom: 19 }).setView([10.785, 106.695], 12);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxNativeZoom: 19,
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    keepBuffer: 2,
  }).addTo(map);
  map.attributionControl.setPrefix(false);
  L.control.scale({ imperial: false, position: "bottomleft" }).addTo(map);

  applyMapTheme(localStorage.getItem(MAP_THEME_KEY) || "twilight");
  const themeBtn = $("btn-map-theme");
  if (themeBtn) {
    themeBtn.onclick = () => {
      const next = $("map").classList.contains("map-twilight") ? "day" : "twilight";
      localStorage.setItem(MAP_THEME_KEY, next);
      applyMapTheme(next);
    };
  }

  placeLayer = L.layerGroup().addTo(map);
  originLayer = L.layerGroup().addTo(map);
  pathLayer = L.layerGroup().addTo(map);

  map.on("click", (ev) => {
    if (!state.pickSession) return;
    const { lat, lng } = ev.latlng;
    const cb = state.pickSession.onPick;
    stopPick();
    cb(+lat.toFixed(6), +lng.toFixed(6));
  });

  $("btn-zoom-in").onclick = () => map.zoomIn();
  $("btn-zoom-out").onclick = () => map.zoomOut();
  $("btn-fit-map").onclick = () => fitMapToVisible();
  $("btn-cancel-pick").onclick = $("trip-cancel-pick").onclick = () => cancelPick();

}

export function invalidateMapSize() {
  if (map) requestAnimationFrame(() => map.invalidateSize());
}

export function panToCoords(lat, lng, zoom) {
  if (!map) return;
  if (zoom) map.setView([lat, lng], zoom);
  else map.panTo([lat, lng]);
}

export function fitMapToVisible() {
  if (!map) return;
  const pts = state.tripMode ? itineraryPoints : state.filteredPlaces.filter((p) => p.lat != null).map((p) => [p.lat, p.lng]);
  if (!state.tripMode) for (const o of getActiveOrigins()) pts.push([o.lat, o.lng]);
  if (pts.length) {
    map.fitBounds(pts, { padding: [46, 46], maxZoom: 14 });
  }
}

export function startPick(hintText, onPick, onCancel = null) {
  state.pickSession = { onPick, onCancel };
  const bannerId = state.tripMode ? "trip-pick-banner" : "pick-banner";
  $(bannerId + "-text").textContent = hintText;
  $(bannerId).hidden = false;
  $("map").style.cursor = "crosshair";
}

export function stopPick() {
  state.pickSession = null;
  $("pick-banner").hidden = true;
  $("trip-pick-banner").hidden = true;
  $("map").style.cursor = "";
}

export function cancelPick() {
  const onCancel = state.pickSession?.onCancel;
  stopPick();
  if (onCancel) onCancel();
}

export function getPlaceDistances(place) {
  const active = getActiveOrigins();
  if (!active.length) return [];
  if (state.distanceEngine === "road") {
    return state.roadDistances.get(place.id) || active.map(() => null);
  }
  return active.map((o) => haversineKm(o, place));
}

export function getPlaceDistanceSummary(place) {
  const active = getActiveOrigins();
  if (!active.length) return null;
  const vals = getPlaceDistances(place);
  if (!vals.length || vals.some((v) => v == null)) return null;

  if (state.originCalcMode === "anchor") {
    const primary = getPrimaryOrigin();
    const idx = Math.max(0, active.findIndex((o) => o.id === primary?.id));
    return { primaryKm: vals[idx], maxKm: Math.max(...vals), avgKm: vals.reduce((a, b) => a + b, 0) / vals.length, values: vals };
  }
  return {
    primaryKm: Math.max(...vals),
    maxKm: Math.max(...vals),
    avgKm: vals.reduce((a, b) => a + b, 0) / vals.length,
    values: vals,
  };
}

export async function syncRoadDistances(onDone) {
  const seq = ++roadSeq;
  const active = getActiveOrigins();
  if (!active.length || !state.places.length || state.distanceEngine !== "road") {
    if (state.roadState === "loading") state.roadState = "idle";
    onDone();
    return;
  }

  const key = active.map((o) => `${o.lat},${o.lng}`).join(";") + "|" + state.places.map((p) => `${p.id}:${p.lat},${p.lng}`).join(";");
  if (key === state.roadCacheKey && state.roadState === "ready") {
    onDone();
    return;
  }

  state.roadDistances = new Map();
  state.roadState = "loading";
  onDone();

  try {
    const allEntries = [];
    for (let offset = 0; offset < state.places.length; offset += 40) {
      const chunk = state.places.slice(offset, offset + 40);
      const coords = active.concat(chunk).map((pt) => `${pt.lng},${pt.lat}`).join(";");
      const sources = active.map((_, i) => i).join(";");
      const dests = chunk.map((_, i) => i + active.length).join(";");
      const url = `https://router.project-osrm.org/table/v1/driving/${coords}?sources=${sources}&destinations=${dests}&annotations=distance`;
      const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error("OSRM HTTP error");
      const data = await res.json();
      if (data.code !== "Ok" || !Array.isArray(data.distances)) throw new Error("OSRM invalid");
      chunk.forEach((p, idx) => {
        allEntries.push([
          p.id,
          data.distances.map((row) => (Number.isFinite(row[idx]) ? row[idx] / 1000 : null)),
        ]);
      });
    }
    if (seq !== roadSeq) return;
    state.roadDistances = new Map(allEntries);
    state.roadCacheKey = key;
    state.roadState = "ready";
  } catch {
    if (seq !== roadSeq) return;
    state.roadState = "error";
  }
  onDone();
}

export function renderMapMarkers(onSelectPlace) {
  if (!map) return;
  placeLayer.clearLayers();
  originLayer.clearLayers();
  pathLayer.clearLayers();

  for (const p of state.filteredPlaces) {
    if (p.lat == null) continue;
    const selected = p.id === state.selectedPlaceId || state.selectedPlaces.has(p.id);
    const pinColor = p.tags?.[0]?.color || "#f7b2a6";
    const marker = L.marker([p.lat, p.lng], {
      icon: L.divIcon({
        className: "map-pin",
        html: `<span class="place-pin${selected ? " selected" : ""}" style="background:${escapeHTML(pinColor)}"></span>`,
        iconSize: [28, 28],
        iconAnchor: [14, 24],
      }),
      title: p.name,
      zIndexOffset: selected ? 500 : 100,
    }).addTo(placeLayer);

    marker.on("click", () => {
      if (state.pickSession) {
        const cb = state.pickSession.onPick;
        stopPick();
        cb(p.lat, p.lng);
      } else {
        onSelectPlace(p.id, false);
      }
    });
  }

  const activeOrigins = getActiveOrigins();
  const selectedPlace = state.filteredPlaces.find((p) => p.id === state.selectedPlaceId);
  activeOrigins.forEach((o, i) => {
    L.marker([o.lat, o.lng], {
      icon: L.divIcon({
        className: "map-pin",
        html: `<span class="origin-pin">${i + 1}</span>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      }),
      title: o.label,
      zIndexOffset: 700,
    }).addTo(originLayer);

    if (selectedPlace) {
      L.polyline(
        [[o.lat, o.lng], [selectedPlace.lat, selectedPlace.lng]],
        { color: "#cbb6e8", weight: 2.2, opacity: 0.85, dashArray: "6 6", interactive: false }
      ).addTo(pathLayer);
    }
  });
}

export function renderItineraryMap({ pins = [], legs = [] }, onSelect) {
  placeLayer.clearLayers();
  originLayer.clearLayers();
  pathLayer.clearLayers();
  itineraryPoints = pins.map((p) => [p.lat, p.lng]);
  for (const { id, label, lat, lng, badge, kind } of pins) {
    L.marker([lat, lng], {
      title: label,
      icon: L.divIcon({
        className: "map-pin",
        html: `<span class="itinerary-pin ${kind}">${escapeHTML(badge)}</span>`,
        iconSize: [28, 28], iconAnchor: [14, 14],
      }),
    }).addTo(placeLayer).on("click", () => {
      if (state.pickSession) {
        const { onPick } = state.pickSession;
        stopPick();
        onPick(lat, lng);
      } else {
        onSelect(id);
      }
    });
  }
  for (const { id, geometry, dashed, privateLeg } of legs) {
    if (!geometry || geometry.length < 2) continue;
    L.polyline(geometry, {
      color: privateLeg ? "#cbb6e8" : "#ffb297", weight: privateLeg ? 3 : 5,
      dashArray: dashed ? "6 7" : undefined, opacity: .85,
    }).addTo(pathLayer).on("click", () => { if (!state.pickSession) onSelect(id); });
  }
}
