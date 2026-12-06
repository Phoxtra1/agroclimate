export type WeatherRiskLevel = "low" | "moderate" | "high" | "unavailable";
export interface WeatherRiskSignal {
  key: string;
  label: string;
  level: WeatherRiskLevel;
  evidence: string;
}
export interface SatelliteWeatherEvidence {
  provider: string;
  fetchedAt: string;
  observedAt: string | null;
  requestedPoint: { lat: number; lon: number };
  providerPoint: { lat: number; lon: number } | null;
  temperatureC: number | null;
  windKmh: number | null;
  humidityPct: number | null;
  forecast: Array<{
    time: string;
    maxC: number | null;
    rainMm: number | null;
    rainProbabilityPct: number | null;
    windKmh: number | null;
    windGustKmh: number | null;
  }>;
}

const numeric = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const timestamp = (value: unknown): string | null =>
  typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;

function readProviderPoint(payload: any): { lat: number; lon: number } | null {
  const location = payload?.realtime?.location ?? payload?.forecast?.location;
  const lat = numeric(location?.lat);
  const lon = numeric(location?.lon);
  return lat !== null && lon !== null && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180
    ? { lat, lon }
    : null;
}

function coordinatesAreConsistent(
  requested: { lat: number; lon: number },
  returned: { lat: number; lon: number },
  toleranceDegrees = 0.002,
): boolean {
  return Math.abs(requested.lat - returned.lat) <= toleranceDegrees &&
    Math.abs(requested.lon - returned.lon) <= toleranceDegrees;
}

/** Read raw Tomorrow.io values; never substitute estimated soil/rain metrics. */
export function parseSatelliteWeather(
  payload: any,
  requestedPoint: { lat: number; lon: number },
): SatelliteWeatherEvidence {
  if (!Number.isFinite(requestedPoint.lat) || requestedPoint.lat < -90 || requestedPoint.lat > 90 ||
    !Number.isFinite(requestedPoint.lon) || requestedPoint.lon < -180 || requestedPoint.lon > 180) {
    throw new Error("A valid selected map coordinate is required before weather can be assessed.");
  }

  const values = payload?.realtime?.data?.values;
  const forecast = (Array.isArray(payload?.forecast?.timelines?.daily) ? payload.forecast.timelines.daily : [])
    .filter((day: any) => timestamp(day?.time))
    .slice(0, 7)
    .map((day: any) => ({
      time: day.time as string,
      maxC: numeric(day.values?.temperatureMax),
      rainMm: numeric(day.values?.rainAccumulationSum),
      rainProbabilityPct: numeric(day.values?.precipitationProbabilityMax),
      // Tomorrow.io metric wind speed values are metres/second; display as km/h.
      windKmh: numeric(day.values?.windSpeedMax) === null ? null : day.values.windSpeedMax * 3.6,
      windGustKmh: numeric(day.values?.windGustMax) === null ? null : day.values.windGustMax * 3.6,
    }));

  if (forecast.length === 0 && !timestamp(payload?.realtime?.data?.time)) {
    throw new Error("Tomorrow.io returned no dated current observations or forecast for the selected map point.");
  }
  const fetchedAt = timestamp(payload?.fetchedAt);
  if (!fetchedAt) throw new Error("Weather retrieval time is missing; this response cannot be treated as current.");

  const providerPoint = readProviderPoint(payload);
  if (providerPoint && !coordinatesAreConsistent(requestedPoint, providerPoint)) {
    throw new Error(
      `Tomorrow.io returned weather for a different coordinate (${providerPoint.lat.toFixed(4)}, ${providerPoint.lon.toFixed(4)}) than the selected map point. Local risk results have been withheld.`,
    );
  }

  return {
    provider: typeof payload?.provider === "string" ? payload.provider : "Weather provider",
    fetchedAt,
    observedAt: timestamp(payload?.realtime?.data?.time),
    requestedPoint: { lat: requestedPoint.lat, lon: requestedPoint.lon },
    providerPoint,
    temperatureC: numeric(values?.temperature),
    windKmh: numeric(values?.windSpeed) === null ? null : values.windSpeed * 3.6,
    humidityPct: numeric(values?.humidity),
    forecast,
  };
}

export function currentObservationIsFresh(evidence: SatelliteWeatherEvidence, now = Date.now()): boolean {
  if (!evidence.observedAt) return false;
  const age = now - Date.parse(evidence.observedAt);
  return age >= -10 * 60 * 1000 && age <= 90 * 60 * 1000;
}

export function weatherEvidenceIsFresh(evidence: SatelliteWeatherEvidence, now = Date.now()) {
  const age = now - Date.parse(evidence.fetchedAt);
  const firstDay = Date.parse(evidence.forecast[0]?.time ?? "");
  return age >= -5 * 60 * 1000 &&
    age <= 30 * 60 * 1000 &&
    evidence.forecast.length > 0 &&
    Number.isFinite(firstDay) &&
    firstDay >= now - 36 * 60 * 60 * 1000 &&
    firstDay <= now + 36 * 60 * 60 * 1000;
}

/** Weather thresholds are advisory screening rules, not calibrated crop-loss or hazard probabilities. */
export function assessSatelliteWeatherRisk(evidence: SatelliteWeatherEvidence | null, now = Date.now()): WeatherRiskSignal[] {
  const usable = evidence && weatherEvidenceIsFresh(evidence, now) ? evidence : null;
  const nextDays = usable?.forecast.slice(0, 3) ?? [];
  const maxima = (values: Array<number | null>) => {
    const valid = values.filter((value): value is number => value !== null);
    return valid.length ? Math.max(...valid) : null;
  };
  const temp = maxima(nextDays.map(day => day.maxC));
  const wind = maxima(nextDays.map(day => day.windKmh));
  const rain = maxima(nextDays.map(day => day.rainMm));
  const rainProbability = maxima(nextDays.map(day => day.rainProbabilityPct));
  const windGust = maxima(nextDays.map(day => day.windGustKmh));
  const level = (value: number | null, moderate: number, high: number): WeatherRiskLevel =>
    value === null ? "unavailable" : value >= high ? "high" : value >= moderate ? "moderate" : "low";

  const rainLevel = rain === null && rainProbability === null
    ? "unavailable"
    : level(rain, 20, 50) === "unavailable"
      ? level(rainProbability, 40, 70)
      : level(rain, 20, 50);
  const windLevel = level(windGust ?? wind, 35, 55);

  return [
    {
      key: "heat",
      label: "Heat exposure",
      level: level(temp, 32, 36),
      evidence: temp === null ? "Daily maximum temperature forecast unavailable" : `Next 3 days: maximum ${temp.toFixed(1)} °C`,
    },
    {
      key: "wind",
      label: "Wind exposure",
      level: windLevel,
      evidence: wind === null
        ? "Wind forecast unavailable"
        : windGust === null
          ? `Next 3 days: maximum sustained wind ${wind.toFixed(1)} km/h; gusts unavailable`
          : `Next 3 days: peak wind gust ${windGust.toFixed(1)} km/h`,
    },
    {
      key: "rain",
      label: "Heavy rain potential",
      level: rainLevel,
      evidence: rain !== null
        ? `Next 3 days: maximum daily rainfall ${rain.toFixed(1)} mm`
        : rainProbability !== null
          ? `Next 3 days: peak daily rain probability ${rainProbability.toFixed(0)}%; rainfall amount unavailable`
          : "Rainfall amount and probability forecasts unavailable",
    },
    {
      key: "flood",
      label: "Flood / landslide",
      level: "unavailable",
      evidence: "Requires local river levels, terrain, drainage, soil saturation and rainfall accumulation evidence; weather forecast alone is insufficient",
    },
  ];
}

export function highestWeatherRisk(signals: WeatherRiskSignal[]): WeatherRiskLevel {
  if (signals.some(signal => signal.level === "high")) return "high";
  if (signals.some(signal => signal.level === "moderate")) return "moderate";
  if (signals.length === 0 || signals.some(signal => signal.level === "unavailable")) return "unavailable";
  return "low";
}
