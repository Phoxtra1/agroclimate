import { useState, useEffect, useCallback } from "react";
import { reverseGeocodeLocation, isAcceptableGpsAccuracy } from "@/lib/location";

export interface GeoPosition {
  lat: number;
  lon: number;
  locationName: string;
  community: string;
  district: string;
  region: string;
  country: string;
  source: "gps" | "unavailable";
  districtVerified: boolean;
  accuracyMeters: number | null;
  updatedAt?: number;
  error: string;
}

const UNAVAILABLE_POSITION: GeoPosition = {
  lat: Number.NaN,
  lon: Number.NaN,
  locationName: "District not confirmed",
  community: "",
  district: "",
  region: "",
  country: "",
  source: "unavailable",
  districtVerified: false,
  accuracyMeters: null,
  error: "",
};

function locationFailure(message: string, accuracyMeters: number | null = null): GeoPosition {
  return { ...UNAVAILABLE_POSITION, accuracyMeters, error: message };
}

const ACQUISITION_WINDOW_MS = 60_000;
const REVERSE_GEOCODE_MIN_INTERVAL_MS = 30_000;
const REVERSE_GEOCODE_MIN_DISTANCE_METERS = 1_000;

function distanceMeters(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const radians = (value: number) => value * Math.PI / 180;
  const dLat = radians(bLat - aLat);
  const dLon = radians(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(radians(aLat)) * Math.cos(radians(bLat)) * Math.sin(dLon / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function useGeolocation() {
  const [position, setPosition] = useState<GeoPosition>(UNAVAILABLE_POSITION);
  const [loading, setLoading] = useState(true);
  const [retryTrigger, setRetryTrigger] = useState(0);

  useEffect(() => {
    let active = true;
    let hasVerifiedFix = false;
    let resolving = false;
    let watchId: number | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let lastGeocodedAt = 0;
    let lastGeocodedLat = Number.NaN;
    let lastGeocodedLon = Number.NaN;
    let failure = locationFailure("GPS location timed out. Move to an area with a clearer signal and retry.");

    const stop = () => {
      if (deadline !== undefined) clearTimeout(deadline);
      if (watchId !== undefined && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
    };
    const finishUnavailable = () => {
      if (!active || hasVerifiedFix) return;
      setPosition(failure);
      setLoading(false);
      if (deadline !== undefined) clearTimeout(deadline);
      deadline = undefined;
      // Keep watching after the initial acquisition window. A temporary GPS
      // or geocoding outage must not permanently disable location recovery.
    };

    setLoading(true);
    if (!navigator.geolocation) {
      setPosition(locationFailure("This device or browser does not provide GPS location. Enable location services to identify your district."));
      setLoading(false);
      return;
    }

    // Keep the watch alive after the first verified fix so the dashboard receives
    // changing device coordinates instead of a one-time location snapshot.
    deadline = setTimeout(finishUnavailable, ACQUISITION_WINDOW_MS);
    watchId = navigator.geolocation.watchPosition(
      async (result) => {
        if (!active) return;
        const { latitude, longitude, accuracy } = result.coords;
        const age = Date.now() - result.timestamp;
        if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
          || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
          || !Number.isFinite(result.timestamp) || age < -5_000 || age > ACQUISITION_WINDOW_MS) return;

        if (!isAcceptableGpsAccuracy(accuracy)) {
          if (!hasVerifiedFix) {
            failure = locationFailure(
              `GPS accuracy is currently ${Number.isFinite(accuracy) ? Math.round(accuracy) + " m" : "unknown"}. AgroClimate requires a GPS fix within 150 m before confirming your district. Move to an area with a clearer GPS signal and retry.`,
              Number.isFinite(accuracy) ? accuracy : null,
            );
          }
          return;
        }

        const now = Date.now();
        const movedMeters = Number.isFinite(lastGeocodedLat)
          ? distanceMeters(lastGeocodedLat, lastGeocodedLon, latitude, longitude)
          : Number.POSITIVE_INFINITY;
        const shouldResolveDistrict = !hasVerifiedFix
          || (now - lastGeocodedAt >= REVERSE_GEOCODE_MIN_INTERVAL_MS
            && movedMeters >= REVERSE_GEOCODE_MIN_DISTANCE_METERS);

        // Fresh GPS coordinates are published immediately. Keep the last
        // verified district while movement remains within the same local area.
        if (hasVerifiedFix) {
          setPosition((previous) => ({
            ...previous,
            lat: latitude,
            lon: longitude,
            accuracyMeters: accuracy,
            updatedAt: result.timestamp,
            error: "",
          }));
        }

        if (!shouldResolveDistrict || resolving) return;
        resolving = true;
        try {
          const resolved = await reverseGeocodeLocation(latitude, longitude, accuracy);
          if (!active) return;
          if (!resolved.district) {
            if (!hasVerifiedFix) {
              failure = locationFailure(
                "The location service could not identify an administrative district at your GPS coordinates. AgroClimate has withheld local weather and alerts rather than guessing from a suburb or city.",
                accuracy,
              );
            }
            return;
          }

          hasVerifiedFix = true;
          lastGeocodedAt = Date.now();
          lastGeocodedLat = latitude;
          lastGeocodedLon = longitude;
          if (deadline !== undefined) clearTimeout(deadline);
          deadline = undefined;
          setPosition({
            lat: latitude,
            lon: longitude,
            locationName: resolved.locationName,
            community: resolved.community,
            district: resolved.district,
            region: resolved.region,
            country: resolved.country,
            source: "gps",
            districtVerified: true,
            accuracyMeters: accuracy,
            updatedAt: result.timestamp,
            error: "",
          });
          setLoading(false);
        } catch {
          if (!hasVerifiedFix) {
            failure = locationFailure(
              "AgroClimate could not verify your administrative district from GPS. Weather and location-based alerts are withheld until the district can be confirmed.",
              accuracy,
            );
          }
        } finally {
          resolving = false;
        }
      },
      (error) => {
        if (!active) return;
        if (error.code === error.PERMISSION_DENIED) {
          if (!hasVerifiedFix) {
            failure = locationFailure("Location permission was denied. Allow precise location access to identify your district.");
            finishUnavailable();
          }
        } else if (error.code === error.POSITION_UNAVAILABLE && !hasVerifiedFix) {
          failure = locationFailure("Your device could not obtain a GPS location. Check device location services and retry.");
        }
        // TIMEOUT and POSITION_UNAVAILABLE are transient; the watcher remains
        // active and can still deliver a later precise fix.
      },
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );

    return () => {
      active = false;
      stop();
    };
  }, [retryTrigger]);

  const retry = useCallback(() => {
    setPosition(UNAVAILABLE_POSITION);
    setLoading(true);
    setRetryTrigger((previous) => previous + 1);
  }, []);

  return { position, loading, retry };
}
