import { describe, expect, it } from "vitest";
import {
  assessSatelliteWeatherRisk,
  currentObservationIsFresh,
  highestWeatherRisk,
  parseSatelliteWeather,
  weatherEvidenceIsFresh,
} from "@/services/satellite/weatherRisk";

const now = Date.parse("2026-11-20T15:36:00Z");
const point = { lat: 5.6037, lon: -0.187 };
const payload = {
  provider: "Tomorrow.io",
  fetchedAt: "2026-11-20T15:35:00Z",
  realtime: {
    location: { lat: point.lat, lon: point.lon },
    data: { time: "2026-11-20T15:30:00Z", values: { temperature: 30, windSpeed: 5, humidity: 70 } },
  },
  forecast: {
    location: { lat: point.lat, lon: point.lon },
    timelines: {
      daily: [{
        time: "2026-11-20T00:00:00Z",
        values: { temperatureMax: 36, windSpeedMax: 12, windGustMax: 16, rainAccumulationSum: 50, precipitationProbabilityMax: 80 },
      }],
    },
  },
};

describe("Satellite evidence-based weather risk", () => {
  it("uses dated provider data at the selected map coordinate and converts m/s wind to km/h", () => {
    const evidence = parseSatelliteWeather(payload, point);
    const risks = assessSatelliteWeatherRisk(evidence, now);
    expect(evidence.requestedPoint).toEqual(point);
    expect(evidence.providerPoint).toEqual(point);
    expect(risks.slice(0, 3).map(r => r.level)).toEqual(["high", "high", "high"]);
    expect(risks[1].evidence).toContain("57.6 km/h");
    expect(evidence.windKmh).toBe(18);
  });

  it("does not invent rainfall, wind or humidity when provider values are absent", () => {
    const evidence = parseSatelliteWeather({
      ...payload,
      forecast: { location: { lat: point.lat, lon: point.lon }, timelines: { daily: [{ time: "2026-11-20T00:00:00Z", values: {} }] } },
    }, point);
    expect(evidence.humidityPct).toBe(70);
    expect(assessSatelliteWeatherRisk(evidence, now).every(r => r.level === "unavailable")).toBe(true);
  });

  it("rejects a provider response that resolves to a different map coordinate", () => {
    const wrongLocation = { ...payload, realtime: { ...payload.realtime, location: { lat: 6.1, lon: -0.5 } } };
    expect(() => parseSatelliteWeather(wrongLocation, point)).toThrow(/different coordinate/);
  });

  it("rejects a provider coordinate that is outside the selected point tolerance", () => {
    const slightlyWrong = { ...payload, realtime: { ...payload.realtime, location: { lat: point.lat + 0.003, lon: point.lon } } };
    expect(() => parseSatelliteWeather(slightlyWrong, point)).toThrow(/different coordinate/);
  });

  it("withdraws forecast risk when the retrieval timestamp is stale", () => {
    const evidence = parseSatelliteWeather(payload, point);
    expect(weatherEvidenceIsFresh(evidence, now + 31 * 60000)).toBe(false);
    expect(assessSatelliteWeatherRisk(evidence, now + 31 * 60000).every(r => r.level === "unavailable")).toBe(true);
  });

  it("marks current observations stale independently from a still-current forecast", () => {
    const evidence = parseSatelliteWeather({
      ...payload,
      realtime: { ...payload.realtime, data: { ...payload.realtime.data, time: "2026-11-20T12:00:00Z" } },
    }, point);
    expect(currentObservationIsFresh(evidence, now)).toBe(false);
    expect(weatherEvidenceIsFresh(evidence, now)).toBe(true);
  });

  it("never claims parcel flood or landslide risk from weather alone", () => {
    const risks = assessSatelliteWeatherRisk(parseSatelliteWeather(payload, point), now);
    expect(risks[3].level).toBe("unavailable");
    expect(risks[3].evidence).toContain("local river levels");
  });

  it("withholds forecast exposure levels when daily forecast data is absent", () => {
    const evidence = parseSatelliteWeather({ ...payload, forecast: null }, point);
    expect(evidence.temperatureC).toBe(30);
    expect(evidence.forecast).toEqual([]);
    expect(assessSatelliteWeatherRisk(evidence, now).every(r => r.level === "unavailable")).toBe(true);
  });

  it("does not summarize one low weather signal as low overall risk when other signals are unavailable", () => {
    const evidence = parseSatelliteWeather({
      ...payload,
      forecast: { ...payload.forecast, timelines: { daily: [{ time: "2026-11-20T00:00:00Z", values: { rainAccumulationSum: 0 } }] } },
    }, point);
    expect(highestWeatherRisk(assessSatelliteWeatherRisk(evidence, now))).toBe("unavailable");
  });
});
