import { $, apiFetch } from "./api.js";
import { initAuth, refreshSession } from "./auth.js";
import { applyFiltersAndRender, initLayerControls, renderFacetDropdowns, selectPlace } from "./layers.js";
import { cancelPick, fitMapToVisible, initMap, invalidateMapSize } from "./map.js";
import { initPlaceModal, openPlaceModal } from "./places_modal.js";
import { loadSavedPersonalOrigins, state } from "./state.js";
import { addPlaceToActiveTrip, initSocialAndTrips, renderTripBanner, renderTripContextDropdown } from "./trips.js";

async function loadCoreData(fit = false) {
  const [placesRes, tagsRes, layersRes] = await Promise.all([
    apiFetch("/places"),
    apiFetch("/tags"),
    apiFetch("/layers"),
  ]);
  state.places = placesRes.places || [];
  state.facets = placesRes.facets || { countries: [], cities: [], tags: [] };
  state.allTags = tagsRes.tags || [];
  state.layers = layersRes.layers || [];
  renderFacetDropdowns();

  if (state.user) {
    const tripsRes = await apiFetch("/trips");
    state.trips = tripsRes.trips || [];
  } else {
    state.trips = [];
  }
  renderTripContextDropdown();
  renderTripBanner(handleSelectFromStop);
  rerender();
  if (fit && !state.listMode && state.filteredPlaces.length) fitMapToVisible();
}

async function reloadLayersOnly() {
  const res = await apiFetch("/layers");
  state.layers = res.layers || [];
  rerender();
}

async function reloadTripsOnly() {
  if (!state.user) return;
  const res = await apiFetch("/trips");
  state.trips = res.trips || [];
  renderTripContextDropdown();
}

function handleEditPlace(place) {
  openPlaceModal(place);
}

function handleAddToTrip(place) {
  addPlaceToActiveTrip(place, rerender, handleSelectFromStop);
}

function handleSelectFromStop(placeId) {
  selectPlace(placeId, true, handleEditPlace, handleAddToTrip);
}

function rerender() {
  applyFiltersAndRender(handleEditPlace, handleAddToTrip);
}

function setViewMode(toList) {
  state.listMode = toList;
  $("workspace").classList.toggle("list-mode", toList);
  $("view-map").setAttribute("aria-pressed", String(!toList));
  $("view-list").setAttribute("aria-pressed", String(toList));
  if (!toList) invalidateMapSize();
}

async function bootstrap() {
  state.origins = loadSavedPersonalOrigins();

  for (const btn of document.querySelectorAll("[data-close]")) {
    btn.onclick = () => $(btn.dataset.close).close();
  }

  $("view-map").onclick = () => setViewMode(false);
  $("view-list").onclick = () => { cancelPick(); setViewMode(true); };

  initMap((placeId, fromList) => selectPlace(placeId, fromList, handleEditPlace, handleAddToTrip));
  initAuth(async () => {
    state.origins = loadSavedPersonalOrigins();
    await loadCoreData(true);
  });
  initLayerControls(handleEditPlace, handleAddToTrip, reloadLayersOnly);
  initPlaceModal(async (savedId) => {
    if (savedId) state.selectedPlaceId = savedId;
    await loadCoreData(false);
  });
  initSocialAndTrips(reloadTripsOnly, rerender, handleSelectFromStop);

  await refreshSession();
  await loadCoreData(true);
}

bootstrap();
