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

export function useGeolocation() {
  const [position, setPosition] = useState<GeoPosition>(UNAVAILABLE_POSITION);
  const [hasResolved, setHasResolved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [retryTrigger, setRetryTrigger] = useState(0);

  useEffect(() => {
    let active = true;
    const finish = (nextPosition: GeoPosition) => {
      if (!active) return;
      setPosition(nextPosition);
      setHasResolved(true);
      setLoading(false);
    };

    if (hasResolved) {
      setLoading(false);
      return () => { active = false; };
    }

    if (!navigator.geolocation) {
      finish(locationFailure("This device or browser does not provide GPS location. Enable location services to identify your district."));
      return () => { active = false; };
    }

    navigator.geolocation.getCurrentPosition(
      async (result) => {
        if (!active) return;
        const latitude = result.coords.latitude;
        const longitude = result.coords.longitude;
        const accuracy = result.coords.accuracy;

        if (!isAcceptableGpsAccuracy(accuracy)) {
          finish(locationFailure(
            `GPS accuracy is currently ${Number.isFinite(accuracy) ? Math.round(accuracy) + " m" : "unknown"}. AgroClimate requires a GPS fix within 150 m before confirming your district. Move to an area with a clearer GPS signal and retry.`,
            Number.isFinite(accuracy) ? accuracy : null,
          ));
          return;
        }

        try {
          const resolved = await reverseGeocodeLocation(latitude, longitude, accuracy);
          if (!active) return;
          if (!resolved.district) {
            finish(locationFailure(
              "The location service could not identify an administrative district at your GPS coordinates. AgroClimate has withheld local weather and alerts rather than guessing from a suburb or city.",
              accuracy,
            ));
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
            updatedAt: Date.now(),
            error: "",
          });
        } catch {
          finish(locationFailure(
            "AgroClimate could not verify your administrative district from GPS. Weather and location-based alerts are withheld until the district can be confirmed.",
            accuracy,
          ));
        }
      },
      (error) => {
        const message = error.code === error.PERMISSION_DENIED
          ? "Location permission was denied. Allow precise location access to identify your district."
          : error.code === error.POSITION_UNAVAILABLE
            ? "Your device could not obtain a GPS location. Check device location services and retry."
            : "GPS location timed out. Move to an area with a clearer signal and retry.";
        finish(locationFailure(message));
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );

    return () => { active = false; };
  }, [hasResolved, retryTrigger]);

  const retry = useCallback(() => {
    setPosition(UNAVAILABLE_POSITION);
    setLoading(true);
    setHasResolved(false);
    setRetryTrigger((previous) => previous + 1);
  }, []);

  return { position, loading, retry };
}
