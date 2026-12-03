export const ORIGINS_STORAGE_KEY = "imap-v2-personal-origins";

export const state = {
  user: null,
  places: [],
  filteredPlaces: [],
  facets: { countries: [], cities: [], tags: [] },
  allTags: [],
  layers: [],
  trips: [],
  collection: null,
  selectMultiple: false,
  selectedPlaces: new Map(),
  tripMode: false,
  selectedPlaceId: null,
  listMode: false,

  // Origin state: each item { id, label, lat, lng, source: 'gps'|'pin'|'saved'|'place'|'trip_member'|'trip_anchor', enabled: true, primary: false }
  origins: [],
  originCalcMode: "anchor", // 'anchor' | 'group'
  distanceEngine: "air",    // 'air' | 'road'
  radiusKm: "",
  roadDistances: new Map(), // placeId -> number[] aligned with active origins
  roadState: "idle",
  roadCacheKey: "",

  filters: {
    q: "",
    sources: new Set(["mine", "friends", "public"]),
    tags: new Set(),
    tagMode: "and",
    countryCode: "",
    regionCity: "",
    status: "",
    sort: "updated",
  },

  pickSession: null, // { onPick(lat, lng), onCancel() }
};

function originStorageKey() {
  return `${ORIGINS_STORAGE_KEY}:${state.user?.id || "guest"}`;
}

export function loadSavedPersonalOrigins(legacy = false) {
  try {
    const raw = JSON.parse(localStorage.getItem(legacy ? ORIGINS_STORAGE_KEY : originStorageKey()) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((o) => o && typeof o.label === "string" && Number.isFinite(o.lat) && Number.isFinite(o.lng));
  } catch {
    return [];
  }
}

export function persistPersonalOrigins() {
  try {
    localStorage.setItem(originStorageKey(), JSON.stringify(state.origins));
  } catch {}
}

export function getActiveOrigins() {
  return state.origins.filter((o) => o.enabled !== false);
}

export function getPrimaryOrigin() {
  const active = getActiveOrigins();
  if (!active.length) return null;
  return active.find((o) => o.primary) || active[0];
}
