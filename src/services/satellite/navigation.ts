
const DEFAULT_OSRM_BASE_URL = "https://router.project-osrm.org";
const configuredOsrmBaseUrl = (import.meta as unknown as { env?: { VITE_OSRM_BASE_URL?: string } }).env?.VITE_OSRM_BASE_URL;

function resolveOsrmBaseUrl(value?: string): string {
  if (!value?.trim()) return DEFAULT_OSRM_BASE_URL;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return DEFAULT_OSRM_BASE_URL;
    return url.toString().replace(/\/+$/, "");
  } catch {
    return DEFAULT_OSRM_BASE_URL;
  }
}

const OSRM_BASE_URL = resolveOsrmBaseUrl(configuredOsrmBaseUrl);
const OSRM_PROVIDER = OSRM_BASE_URL === DEFAULT_OSRM_BASE_URL
  ? "OSRM public demo routing service"
  : "Configured OSRM-compatible routing service";

export type GeoPoint = {
  lat: number;
  lon: number;
};

export type SearchResult = {
  placeId: string;
  name: string;
  displayName: string;
  lat: number;
  lon: number;
  type: string;
  category?: string;
};

export type RouteStep = {
  instruction: string;
  distanceMeters: number;
  durationSeconds: number;
  name: string;
  maneuverType: string;
  maneuverModifier?: string;
  location: [number, number]; // [lon, lat]
};

export type TravelMode = "driving" | "freight" | "tractor" | "walking";

export type RouteData = {
  distanceKm: number;
  durationMinutes: number;
  geometry: [number, number][]; // [lat, lon]
  steps: RouteStep[];
  startAddress: string;
  endAddress: string;
  provider: string;
  trafficAware: false;
  modeNote: string | null;
};

export type RouteProgress = {
  nearestGeometryIndex: number;
  distanceFromRouteMeters: number;
  remainingDistanceKm: number;
  progressPercent: number;
  stepIndex: number;
};

function isValidPoint(point: GeoPoint): boolean {
  return Number.isFinite(point.lat) && point.lat >= -90 && point.lat <= 90 &&
    Number.isFinite(point.lon) && point.lon >= -180 && point.lon <= 180;
}

function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const radians = (value: number) => value * Math.PI / 180;
  const dLat = radians(b.lat - a.lat);
  const dLon = radians(b.lon - a.lon);
  const lat1 = radians(a.lat);
  const lat2 = radians(b.lat);
  const hav = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(Math.min(1, hav)));
}

function routeLengthMeters(geometry: [number, number][]): number {
  let length = 0;
  for (let i = 1; i < geometry.length; i += 1) {
    length += haversineMeters(
      { lat: geometry[i - 1][0], lon: geometry[i - 1][1] },
      { lat: geometry[i][0], lon: geometry[i][1] },
    );
  }
  return length;
}

/**
 * Match a fresh GPS fix to the nearest point along the routed geometry.
 * A route step becomes active once the GPS fix has passed its maneuver point.
 */
function projectPointToRoute(
  point: GeoPoint,
  geometry: [number, number][],
  cumulativeDistances: number[],
): { distanceMeters: number; alongRouteMeters: number; segmentIndex: number; nearestGeometryIndex: number } {
  if (geometry.length === 1) {
    return {
      distanceMeters: haversineMeters(point, { lat: geometry[0][0], lon: geometry[0][1] }),
      alongRouteMeters: 0,
      segmentIndex: 0,
      nearestGeometryIndex: 0,
    };
  }

  const radians = (value: number) => value * Math.PI / 180;
  const latitudeScale = 110574;
  const longitudeScale = 111320 * Math.max(0.01, Math.cos(radians(point.lat)));
  let best = {
    distanceMeters: Number.POSITIVE_INFINITY,
    alongRouteMeters: 0,
    segmentIndex: 0,
    nearestGeometryIndex: 0,
  };

  for (let i = 0; i < geometry.length - 1; i += 1) {
    const start = geometry[i];
    const end = geometry[i + 1];
    const ax = (start[1] - point.lon) * longitudeScale;
    const ay = (start[0] - point.lat) * latitudeScale;
    const bx = (end[1] - point.lon) * longitudeScale;
    const by = (end[0] - point.lat) * latitudeScale;
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared));
    const projectedX = ax + t * dx;
    const projectedY = ay + t * dy;
    const distanceMeters = Math.hypot(projectedX, projectedY);
    if (distanceMeters >= best.distanceMeters) continue;

    const segmentLength = cumulativeDistances[i + 1] - cumulativeDistances[i];
    best = {
      distanceMeters,
      alongRouteMeters: cumulativeDistances[i] + segmentLength * t,
      segmentIndex: i,
      nearestGeometryIndex: t < 0.5 ? i : i + 1,
    };
  }
  return best;
}

/**
 * Match a fresh GPS fix to the nearest road segment, not just a geometry vertex.
 * Segment projection avoids false off-route readings between detailed route points.
 */
export function getRouteProgress(route: RouteData, position: GeoPoint): RouteProgress {
  if (!route.geometry.length) {
    return {
      nearestGeometryIndex: 0,
      distanceFromRouteMeters: Number.POSITIVE_INFINITY,
      remainingDistanceKm: 0,
      progressPercent: 0,
      stepIndex: 0,
    };
  }

  const segmentDistances: number[] = [0];
  for (let i = 1; i < route.geometry.length; i += 1) {
    const previous = route.geometry[i - 1];
    const current = route.geometry[i];
    segmentDistances.push(
      segmentDistances[i - 1] + haversineMeters(
        { lat: previous[0], lon: previous[1] },
        { lat: current[0], lon: current[1] },
      ),
    );
  }

  const totalLength = segmentDistances[segmentDistances.length - 1] || 0;
  const gpsProjection = projectPointToRoute(position, route.geometry, segmentDistances);
  const travelled = gpsProjection.alongRouteMeters;

  let stepIndex = 0;
  for (let index = 0; index < route.steps.length; index += 1) {
    const step = route.steps[index];
    const [stepLon, stepLat] = step.location;
    let stepAlongRoute: number;

    if (!Number.isFinite(stepLat) || !Number.isFinite(stepLon) || (stepLat === 0 && stepLon === 0)) {
      stepAlongRoute = totalLength * (index / Math.max(1, route.steps.length - 1));
    } else {
      stepAlongRoute = projectPointToRoute(
        { lat: stepLat, lon: stepLon },
        route.geometry,
        segmentDistances,
      ).alongRouteMeters;
    }

    if (stepAlongRoute <= travelled + 2) stepIndex = index;
  }

  return {
    nearestGeometryIndex: gpsProjection.nearestGeometryIndex,
    distanceFromRouteMeters: gpsProjection.distanceMeters,
    remainingDistanceKm: Math.max(0, (totalLength - travelled) / 1000),
    progressPercent: totalLength > 0 ? Math.min(100, Math.max(0, travelled / totalLength * 100)) : 0,
    stepIndex,
  };
}
/** Searches places worldwide using OpenStreetMap Nominatim. */
export async function searchPlaces(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length < 2) return [];

  const coordMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (coordMatch) {
    const lat = Number(coordMatch[1]);
    const lon = Number(coordMatch[2]);
    if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return [{
        placeId: `coords-${lat}-${lon}`,
        name: `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
        displayName: `Exact coordinates: ${lat.toFixed(5)}, ${lon.toFixed(5)}`,
        lat,
        lon,
        type: "coordinate",
      }];
    }
    return [];
  }

  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(trimmed)}&limit=7&addressdetails=1`;
    const response = await fetch(url, { signal, headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`Place search returned HTTP ${response.status}.`);
    const data: unknown = await response.json();
    if (!Array.isArray(data)) return [];
    return data.flatMap((raw, index) => {
      const item = raw as Record<string, unknown>;
      const lat = Number(item.lat);
      const lon = Number(item.lon);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) return [];
      const displayName = typeof item.display_name === "string" ? item.display_name : "";
      const name = typeof item.name === "string" && item.name ? item.name : displayName.split(",")[0] || "Selected location";
      return [{
        placeId: String(item.place_id ?? `place-${index}-${lat}-${lon}`),
        name,
        displayName: displayName || name,
        lat,
        lon,
        type: typeof item.type === "string" ? item.type : "location",
        ...(typeof item.category === "string" ? { category: item.category } : {}),
      }];
    });
  } catch (error) {
    if (signal?.aborted) return [];
    console.warn("Place search failed:", error);
    throw error instanceof Error ? error : new Error("Place search failed.");
  }
}

export async function reverseGeocode(point: GeoPoint, signal?: AbortSignal): Promise<string> {
  if (!isValidPoint(point)) throw new Error("Valid coordinates are required for reverse geocoding.");
  const fallback = `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${point.lat}&lon=${point.lon}&zoom=16&addressdetails=1`;
    const response = await fetch(url, { signal, headers: { Accept: "application/json" } });
    if (!response.ok) return fallback;
    const data = await response.json();
    const address = data?.address ?? {};
    const short = data?.name ||
      [address.road, address.suburb, address.village, address.town, address.city, address.country]
        .filter(Boolean).slice(0, 3).join(", ");
    return short || data?.display_name || fallback;
  } catch {
    if (signal?.aborted) throw new DOMException("Geocoding request was aborted.", "AbortError");
    return fallback;
  }
}

/**
 * Builds a route using the configured OSRM-compatible road network.
 * OSRM road-network duration estimates are not live traffic and do not verify freight or tractor restrictions.
 */
export async function calculateRoute(
  start: GeoPoint,
  end: GeoPoint,
  mode: TravelMode = "driving",
  signal?: AbortSignal,
): Promise<RouteData> {
  if (!isValidPoint(start) || !isValidPoint(end)) {
    throw new Error("Valid origin and destination coordinates are required.");
  }
  if (haversineMeters(start, end) < 5) {
    throw new Error("Origin and destination are too close to calculate a useful route.");
  }

  const profile = mode === "walking" ? "foot" : "driving";
  const url = `${OSRM_BASE_URL}/route/v1/${profile}/${start.lon},${start.lat};${end.lon},${end.lat}?overview=full&geometries=geojson&steps=true&alternatives=false&continue_straight=true`;
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`OSRM routing service returned HTTP ${response.status}. No route was calculated.`);
  }

  const data = await response.json();
  const primaryRoute = data?.routes?.[0];
  const rawCoordinates = primaryRoute?.geometry?.coordinates;
  if (!primaryRoute || !Array.isArray(rawCoordinates) || rawCoordinates.length < 2 ||
    !Number.isFinite(primaryRoute.distance) || primaryRoute.distance <= 0 ||
    !Number.isFinite(primaryRoute.duration) || primaryRoute.duration < 0) {
    throw new Error("The routing service returned no valid navigable road geometry for these points.");
  }

  const coordinates = rawCoordinates.flatMap((coordinate: unknown) => {
    if (!Array.isArray(coordinate) || coordinate.length < 2) return [];
    const lon = Number(coordinate[0]);
    const lat = Number(coordinate[1]);
    return Number.isFinite(lat) && lat >= -90 && lat <= 90 && Number.isFinite(lon) && lon >= -180 && lon <= 180
      ? [[lat, lon] as [number, number]]
      : [];
  });
  if (coordinates.length < 2) throw new Error("The routing service returned invalid route coordinates.");

  const rawSteps = Array.isArray(primaryRoute.legs?.[0]?.steps) ? primaryRoute.legs[0].steps : [];
  const steps: RouteStep[] = rawSteps.map((step: any, index: number) => {
    const maneuverLocation = step?.maneuver?.location;
    const location: [number, number] =
      Array.isArray(maneuverLocation) && Number.isFinite(maneuverLocation[0]) && Number.isFinite(maneuverLocation[1])
        ? [Number(maneuverLocation[0]), Number(maneuverLocation[1])]
        : [coordinates[index === rawSteps.length - 1 ? coordinates.length - 1 : 0][1], coordinates[index === rawSteps.length - 1 ? coordinates.length - 1 : 0][0]];
    return {
      instruction: formatStepInstruction(step),
      distanceMeters: Number.isFinite(step?.distance) ? Math.max(0, step.distance) : 0,
      durationSeconds: Number.isFinite(step?.duration) ? Math.max(0, step.duration) : 0,
      name: typeof step?.name === "string" && step.name ? step.name : "Unnamed road",
      maneuverType: typeof step?.maneuver?.type === "string" ? step.maneuver.type : "continue",
      ...(typeof step?.maneuver?.modifier === "string" ? { maneuverModifier: step.maneuver.modifier } : {}),
      location,
    };
  });

  const [startAddress, endAddress] = await Promise.all([
    reverseGeocode(start, signal),
    reverseGeocode(end, signal),
  ]);

  return {
    distanceKm: Number((primaryRoute.distance / 1000).toFixed(2)),
    durationMinutes: Math.max(1, Math.round(primaryRoute.duration / 60)),
    geometry: coordinates,
    steps,
    startAddress,
    endAddress,
    provider: OSRM_PROVIDER,
    trafficAware: false,
    modeNote: mode === "freight"
      ? "Freight restrictions, bridge limits, axle loads, road width and truck-specific routing are not verified. This is a standard driving-road route."
      : mode === "tractor"
        ? "Tractor suitability, farm tracks and vehicle restrictions are not verified. This is a standard driving-road route."
        : null,
  };
}

function formatStepInstruction(step: any): string {
  const maneuver = step?.maneuver ?? {};
  const type = typeof maneuver.type === "string" ? maneuver.type : "continue";
  const modifier = typeof maneuver.modifier === "string" ? maneuver.modifier.replace(/_/g, " ") : "";
  const name = typeof step?.name === "string" && step.name ? ` onto ${step.name}` : "";
  const exit = Number.isFinite(maneuver.exit) ? ` and take exit ${maneuver.exit}` : "";

  if (type === "depart") return `Start${name}`;
  if (type === "arrive") return "Arrive at destination";
  if (type === "turn") return `Turn ${modifier || "ahead"}${name}`;
  if (type === "new name" || type === "continue") return `Continue${name}`;
  if (type === "fork") return `Keep ${modifier || "straight"} at the fork${name}`;
  if (type === "roundabout" || type === "rotary") return `Enter the roundabout${exit}${name}`;
  if (type === "merge") return `Merge ${modifier || "ahead"}${name}`;
  if (type === "on ramp") return `Take the ramp ${modifier}${name}`;
  if (type === "off ramp") return `Take the exit ${modifier}${name}`;
  if (type === "end of road") return `At the end of the road, turn ${modifier || "ahead"}${name}`;
  if (type === "notification") return `Continue ${modifier}${name}`;
  return modifier ? `Head ${modifier}${name}` : `Continue${name}`;
}
