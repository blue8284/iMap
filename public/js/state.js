export const ORIGINS_STORAGE_KEY = "imap-v2-personal-origins";

export const state = {
  user: null,
  places: [],
  filteredPlaces: [],
  facets: { countries: [], cities: [], tags: [] },
  allTags: [],
  trips: [],
  selectMultiple: false,
  selectedPlaces: new Map(),
  tripMode: false,
  selectedPlaceId: null,
  listMode: false,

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

export function loadLegacyPersonalOrigins() {
  try {
    const userKey = `${ORIGINS_STORAGE_KEY}:${state.user?.id || "guest"}`;
    const lists = [localStorage.getItem(userKey), localStorage.getItem(ORIGINS_STORAGE_KEY)]
      .flatMap((raw) => {
        const parsed = JSON.parse(raw || "[]");
        return Array.isArray(parsed) ? parsed : [];
      });
    return lists.filter((o) => o && typeof o.label === "string" && Number.isFinite(o.lat) && Number.isFinite(o.lng));
  } catch {
    return [];
  }
}
