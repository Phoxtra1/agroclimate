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

export function useGeolocation() {
  const [position, setPosition] = useState<GeoPosition>(UNAVAILABLE_POSITION);
  const [loading, setLoading] = useState(true);
  const [retryTrigger, setRetryTrigger] = useState(0);

  useEffect(() => {
    let active = true;
    let completed = false;
    let resolving = false;
    let watchId: number | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let failure = locationFailure("GPS location timed out. Move to an area with a clearer signal and retry.");

    const stop = () => {
      if (deadline !== undefined) clearTimeout(deadline);
      if (watchId !== undefined) navigator.geolocation.clearWatch(watchId);
    };
    const finish = (nextPosition: GeoPosition) => {
      if (!active || completed) return;
      completed = true;
      stop();
      setPosition(nextPosition);
      setLoading(false);
    };

    setLoading(true);
    if (!navigator.geolocation) {
      finish(locationFailure("This device or browser does not provide GPS location. Enable location services to identify your district."));
      return () => { active = false; stop(); };
    }

    // A first timeout or coarse fix is not final: keep listening while the
    // device warms up its GPS, rather than abandoning acquisition after 15 s.
    deadline = setTimeout(() => finish(failure), ACQUISITION_WINDOW_MS);
    watchId = navigator.geolocation.watchPosition(
      async (result) => {
        if (!active || completed || resolving) return;
        const { latitude, longitude, accuracy } = result.coords;
        const age = Date.now() - result.timestamp;
        if (!Number.isFinite(result.timestamp) || age < -5000 || age > ACQUISITION_WINDOW_MS) return;
        if (!isAcceptableGpsAccuracy(accuracy)) {
          failure = locationFailure(
            `GPS accuracy is currently ${Number.isFinite(accuracy) ? Math.round(accuracy) + " m" : "unknown"}. AgroClimate requires a GPS fix within 150 m before confirming your district. Move to an area with a clearer GPS signal and retry.`,
            Number.isFinite(accuracy) ? accuracy : null,
          );
          return;
        }

        resolving = true;
        try {
          const resolved = await reverseGeocodeLocation(latitude, longitude, accuracy);
          if (!active || completed) return;
          if (!resolved.district) {
            failure = locationFailure(
              "The location service could not identify an administrative district at your GPS coordinates. AgroClimate has withheld local weather and alerts rather than guessing from a suburb or city.",
              accuracy,
            );
            return;
          }
          finish({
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
        } catch {
          failure = locationFailure(
            "AgroClimate could not verify your administrative district from GPS. Weather and location-based alerts are withheld until the district can be confirmed.",
            accuracy,
          );
        } finally {
          resolving = false;
        }
      },
      (error) => {
        if (!active || completed) return;
        if (error.code === error.PERMISSION_DENIED) {
          finish(locationFailure("Location permission was denied. Allow precise location access to identify your district."));
        } else if (error.code === error.POSITION_UNAVAILABLE) {
          failure = locationFailure("Your device could not obtain a GPS location. Check device location services and retry.");
        }
        // Transient POSITION_UNAVAILABLE and TIMEOUT errors do not cancel
        // the browser's watcher; it can still deliver an accurate fix.
      },
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
    if (completed) stop();
    return () => { active = false; stop(); };
  }, [retryTrigger]);

  const retry = useCallback(() => {
    setPosition(UNAVAILABLE_POSITION);
    setLoading(true);
    setRetryTrigger((previous) => previous + 1);
  }, []);

  return { position, loading, retry };
}
