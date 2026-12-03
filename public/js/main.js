import { $, apiFetch } from "./api.js";
import { initAuth, refreshSession } from "./auth.js";
import { applyFiltersAndRender, initLayerControls, renderFacetDropdowns } from "./layers.js";
import { cancelPick, fitMapToVisible, initMap, invalidateMapSize } from "./map.js";
import { deletePlaceWithConfirm, initPlaceModal, openPlaceModal } from "./places_modal.js";
import { initProfile } from "./profile.js";
import { state } from "./state.js";
import { initTrips, loadTrips, openTripPicker, resetTripSession } from "./trips.js";
import { report } from "./workspace_dialog.js";

let openTrip;

export async function loadCoreData(fit = false) {
  const [placesRes, tagsRes] = await Promise.all([
    apiFetch("/places"),
    apiFetch("/tags"),
    loadTrips(),
  ]);
  state.places = placesRes.places || [];
  state.facets = placesRes.facets || { countries: [], cities: [], tags: [] };
  state.allTags = tagsRes.tags || [];
  renderFacetDropdowns();
  rerender();
  if (fit && !state.listMode && state.filteredPlaces.length) fitMapToVisible();
}

function handleAddToTrip(place) {
  return report(() => openTripPicker(Array.isArray(place) ? place : [place]));
}

function handleDeletePlace(place) {
  return deletePlaceWithConfirm(place, () => loadCoreData(false));
}

function rerender() {
  applyFiltersAndRender(openPlaceModal, handleAddToTrip, handleDeletePlace);
}

function setViewMode(toList) {
  state.listMode = toList;
  $("workspace").classList.toggle("list-mode", toList);
  $("toggle-map").setAttribute("aria-checked", String(!toList));
  if (toList) cancelPick();
  else invalidateMapSize();
  rerender();
}

async function openDeepLink() {
  const query = new URLSearchParams(location.search);
  if (query.has("trip")) await openTrip(query.get("trip"), query.get("day"));
}

async function bootstrap() {
  for (const btn of document.querySelectorAll("[data-close]")) {
    btn.onclick = () => $(btn.dataset.close).close();
  }
  $("toggle-map").onclick = () => setViewMode(!state.listMode);

  initMap();
  initAuth(async () => {
    state.selectedPlaces.clear();
    state.selectMultiple = false;
    state.selectedPlaceId = null;
    if (!state.user) {
      state.places = [];
      state.allTags = [];
      resetTripSession();
      history.replaceState(null, "", location.pathname);
    }
    await loadCoreData(true);
    if (state.user) await report(openDeepLink);
  });
  initLayerControls(openPlaceModal, handleAddToTrip, handleDeletePlace);
  initPlaceModal(async (savedId) => {
    if (savedId) state.selectedPlaceId = savedId;
    await loadCoreData(false);
  });
  openTrip = initTrips(rerender, loadCoreData);
  initProfile();

  await refreshSession();
  await loadCoreData(true);
  await openDeepLink();
}

report(bootstrap);
