import { $, escapeHTML } from "./api.js";
import { state } from "./state.js";

let map;
let placeLayer;
let pathLayer;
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
  $("trip-cancel-pick").onclick = () => cancelPick();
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
  const pts = state.tripMode
    ? itineraryPoints
    : state.filteredPlaces.filter((p) => p.lat != null).map((p) => [p.lat, p.lng]);
  if (pts.length) {
    map.fitBounds(pts, { padding: [46, 46], maxZoom: 14 });
  }
}

export function startPick(hintText, onPick, onCancel = null) {
  state.pickSession = { onPick, onCancel };
  $("trip-pick-banner-text").textContent = hintText;
  $("trip-pick-banner").hidden = false;
  $("map").style.cursor = "crosshair";
}

export function stopPick() {
  state.pickSession = null;
  $("trip-pick-banner").hidden = true;
  $("map").style.cursor = "";
}

export function cancelPick() {
  const onCancel = state.pickSession?.onCancel;
  stopPick();
  if (onCancel) onCancel();
}

export function renderMapMarkers(onSelectPlace) {
  if (!map) return;
  placeLayer.clearLayers();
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
}

export function renderItineraryMap({ pins = [], legs = [] }, onSelect) {
  if (!map) return;
  placeLayer.clearLayers();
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
