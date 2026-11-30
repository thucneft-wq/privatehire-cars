// =============================================================
// locations.ts — Manchester location catalogue with verified WGS84 coordinates
// Used by JourneyDetailsPage, LocationPicker, StaffBookingPage, and backend validation.
// =============================================================
export type LocationIconName = "train" | "house" | "building" | "planeLanding" | "planeTakeoff" | "bed" | "mapPin";

export interface LatLng {
  lat: number;
  lng: number;
}

export interface MockLocation {
  id: string;
  name: string;
  address: string;
  postcode: string;
  lat: number;
  lng: number;
  category: "station" | "airport" | "hotel" | "district" | "stadium" | "landmark" | "home" | "work";
  note?: string;
  isRecent?: boolean;
  group: "recent" | "hub";
  tag?: string;
  icon: LocationIconName;
}

export const PICKUP_SUGGESTIONS: MockLocation[] = [
  {
    id: "man-piccadilly",
    name: "Manchester Piccadilly Station",
    address: "Station Approach, M1 2PB",
    postcode: "M1 2PB",
    lat: 53.4774,
    lng: -2.2309,
    category: "station",
    note: "Driver will meet passenger at Station Car Park Pick-up Zone",
    isRecent: true,
    group: "recent",
    icon: "train",
  },
  {
    id: "park-avenue",
    name: "42 Park Avenue",
    address: "Manchester, M14 5RT",
    postcode: "M14 5RT",
    lat: 53.448,
    lng: -2.2125,
    category: "home",
    note: "Pick-up from the front door",
    group: "recent",
    tag: "HOME",
    icon: "house",
  },
  {
    id: "mediacity",
    name: "MediaCityUK",
    address: "Salford, M50 2EQ",
    postcode: "M50 2EQ",
    lat: 53.4719,
    lng: -2.2974,
    category: "work",
    note: "Pick-up at the Orange Tower drop-off bay",
    group: "recent",
    tag: "WORK",
    icon: "building",
  },
  {
    id: "man-airport-hub",
    name: "Manchester Airport Terminal",
    address: "Ringway, M90 3WN",
    postcode: "M90 3WN",
    lat: 53.3626,
    lng: -2.2733,
    category: "airport",
    note: "Curbside collection directly outside the terminal forecourt",
    group: "hub",
    tag: "MAN",
    icon: "planeLanding",
  },
  {
    id: "man-victoria",
    name: "Manchester Victoria Station",
    address: "Station Approach, M3 1WY",
    postcode: "M3 1WY",
    lat: 53.4875,
    lng: -2.2425,
    category: "station",
    note: "Driver will meet passenger at the Todd Street entrance",
    group: "hub",
    tag: "Rail",
    icon: "train",
  },
];

export const DESTINATION_SUGGESTIONS: MockLocation[] = [
  {
    id: "man-t2",
    name: "Manchester Airport Terminal 2",
    address: "Ringway, M90 4FP",
    postcode: "M90 4FP",
    lat: 53.3656,
    lng: -2.2797,
    category: "airport",
    note: "Drop-off located directly outside Departures Upper Forecourt",
    isRecent: true,
    group: "recent",
    icon: "planeTakeoff",
  },
  {
    id: "lowry-hotel",
    name: "The Lowry Hotel",
    address: "50 Dearmans Place, Salford, M3 5LH",
    postcode: "M3 5LH",
    lat: 53.4832,
    lng: -2.2539,
    category: "hotel",
    note: "Drop-off at the hotel main entrance",
    group: "recent",
    icon: "bed",
  },
  {
    id: "etihad",
    name: "Etihad Stadium",
    address: "Ashton New Rd, Manchester, M11 3FF",
    postcode: "M11 3FF",
    lat: 53.4831,
    lng: -2.2004,
    category: "stadium",
    note: "Drop-off at the Joe Mercer Way coach bay",
    group: "recent",
    icon: "building",
  },
  {
    id: "man-airport-t1",
    name: "Manchester Airport (MAN)",
    address: "Terminal 1",
    postcode: "M90 1QX",
    lat: 53.3628,
    lng: -2.2736,
    category: "airport",
    note: "Drop-off at Terminal 1 departures forecourt",
    group: "hub",
    icon: "planeLanding",
  },
  {
    id: "man-piccadilly-dest",
    name: "Manchester Piccadilly Station",
    address: "Station Approach, M1 2PB",
    postcode: "M1 2PB",
    lat: 53.4774,
    lng: -2.2309,
    category: "station",
    note: "Drop-off at the Station Approach taxi rank",
    group: "hub",
    icon: "train",
  },
];

export const ALL_CATALOG_LOCATIONS: MockLocation[] = [
  ...PICKUP_SUGGESTIONS,
  ...DESTINATION_SUGGESTIONS,
];

export function searchLocations(query: string, mode: "pickup" | "destination" = "pickup"): MockLocation[] {
  const baseList = mode === "pickup" ? PICKUP_SUGGESTIONS : DESTINATION_SUGGESTIONS;
  const q = (query || "").trim().toLowerCase();
  if (!q) return baseList;
  return baseList.filter(
    (loc) =>
      loc.name.toLowerCase().includes(q) ||
      loc.address.toLowerCase().includes(q) ||
      loc.postcode.toLowerCase().includes(q) ||
      loc.category.toLowerCase().includes(q),
  );
}

/**
 * Resolves a supported catalogue address, postcode, or map-pin coordinate string
 * into verified WGS84 coordinates. Returns null for unresolved addresses.
 */
export function resolveLocationCoordinates(
  address: string,
): (LatLng & { matchedLocation?: MockLocation }) | null {
  const trimmed = (address || "").trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  // 1. Exact or substring match against supported catalogue names/postcodes
  const exact = ALL_CATALOG_LOCATIONS.find(
    (loc) =>
      lower === `${loc.name}, ${loc.postcode}`.toLowerCase() ||
      lower === loc.name.toLowerCase() ||
      lower === loc.postcode.toLowerCase() ||
      lower.includes(loc.postcode.toLowerCase()) ||
      lower.includes(loc.name.toLowerCase()),
  );
  if (exact) {
    return { lat: exact.lat, lng: exact.lng, matchedLocation: exact };
  }

  // 2. Map-pin coordinate string format: e.g. "Manchester (53.4420° N, 2.2650° W)"
  const pinMatch = trimmed.match(/(\d+(?:\.\d+)?)\s*°\s*([NS])\s*,\s*(\d+(?:\.\d+)?)\s*°\s*([EW])/i);
  if (pinMatch) {
    const lat = Number(pinMatch[1]) * (pinMatch[2].toUpperCase() === "S" ? -1 : 1);
    const lng = Number(pinMatch[3]) * (pinMatch[4].toUpperCase() === "W" ? -1 : 1);
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
    }
  }

  return null;
}
