import { $, apiFetch } from "./api.js";
import { initAuth, refreshSession } from "./auth.js";
import { initCollections, loadCollections, refreshCollection } from "./collections.js";
import { applyFiltersAndRender, initLayerControls, renderFacetDropdowns, selectPlace } from "./layers.js";
import { cancelPick, fitMapToVisible, initMap, invalidateMapSize } from "./map.js";
import { initPlaceModal, openPlaceModal } from "./places_modal.js";
import { initProfile } from "./profile.js";
import { loadSavedPersonalOrigins, state } from "./state.js";
import { initTrips, loadTrips, openTripPicker, resetTripSession } from "./trips.js";
import { report } from "./workspace_dialog.js";

let openCollection;
let openTrip;

async function loadCoreData(fit = false) {
  const [placesRes, tagsRes, layersRes] = await Promise.all([
    apiFetch("/places"),
    apiFetch("/tags"),
    apiFetch("/layers"),
    loadCollections(),
    loadTrips(),
  ]);
  state.places = placesRes.places || [];
  state.facets = placesRes.facets || { countries: [], cities: [], tags: [] };
  state.allTags = tagsRes.tags || [];
  state.layers = layersRes.layers || [];
  renderFacetDropdowns();
  rerender();
  if (fit && !state.listMode && state.filteredPlaces.length) fitMapToVisible();
}

async function reloadLayersOnly() {
  const res = await apiFetch("/layers");
  state.layers = res.layers || [];
  rerender();
}

function handleAddToTrip(place) {
  return report(() => openTripPicker(Array.isArray(place) ? place : [place]));
}

function rerender() {
  applyFiltersAndRender(openPlaceModal, handleAddToTrip);
}

function setViewMode(toList) {
  state.listMode = toList;
  $("workspace").classList.toggle("list-mode", toList);
  $("view-map").setAttribute("aria-pressed", String(!toList));
  $("view-list").setAttribute("aria-pressed", String(toList));
  if (!toList) invalidateMapSize();
}

async function openDeepLink() {
  const query = new URLSearchParams(location.search);
  if (query.has("trip")) await openTrip(query.get("trip"), query.get("day"));
  else if (query.has("collection")) {
    if (!state.user) $("btn-auth").click();
    else await openCollection(query.get("collection"));
  }
}

async function bootstrap() {
  for (const btn of document.querySelectorAll("[data-close]")) {
    btn.onclick = () => $(btn.dataset.close).close();
  }
  $("view-map").onclick = () => setViewMode(false);
  $("view-list").onclick = () => { cancelPick(); setViewMode(true); };

  initMap();
  initAuth(async () => {
    state.origins = loadSavedPersonalOrigins();
    state.collection = null;
    state.selectedPlaces.clear();
    state.selectMultiple = false;
    state.selectedPlaceId = null;
    if (!state.user) {
      state.places = [];
      state.layers = [];
      state.allTags = [];
      state.roadDistances.clear();
      state.roadCacheKey = "";
      resetTripSession();
      history.replaceState(null, "", location.pathname);
    }
    await loadCoreData(true);
    if (state.user) await report(openDeepLink);
  });
  initLayerControls(openPlaceModal, handleAddToTrip, reloadLayersOnly);
  initPlaceModal(async (savedId) => {
    if (savedId) state.selectedPlaceId = savedId;
    await loadCoreData(false);
    await refreshCollection(rerender);
  });
  openTrip = initTrips(rerender);
  openCollection = initCollections(rerender, handleAddToTrip);
  initProfile();

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.user && !state.tripMode && state.collection) report(() => refreshCollection(rerender));
  });
  setInterval(() => {
    if (!document.hidden && state.user && !state.tripMode && state.collection && !$("workspace-dialog").open) {
      report(() => refreshCollection(rerender));
    }
  }, 30000);
  await refreshSession();
  state.origins = loadSavedPersonalOrigins();
  await loadCoreData(true);
  await openDeepLink();
}

report(bootstrap);
