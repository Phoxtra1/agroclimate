// Risk Scoring Engine — deterministic, fast, dependable. Used as a fallback to AI predictions
// and to feed structured signals to the Dipa for second-pass refinement.
import { levelFromScore, type RiskAssessment } from "./aiProviders";

interface WeatherSignals {
  rainProb?: number; // 0..100
  windKph?: number;
  tempC?: number;
  humidity?: number;
}

export function floodRisk(s: WeatherSignals & { riverLevelPct?: number }): RiskAssessment {
  if (s.rainProb === undefined && s.riverLevelPct === undefined) throw new Error("Flood screening requires provider rainfall probability or a measured river level.");
  let score = 0;
  if (s.rainProb !== undefined && s.rainProb > 70) score += 35;
  else if (s.rainProb !== undefined && s.rainProb > 40) score += 18;
  if (s.riverLevelPct !== undefined && s.riverLevelPct > 80) score += 45;
  else if (s.riverLevelPct !== undefined && s.riverLevelPct > 60) score += 25;
  if (s.humidity !== undefined && s.humidity > 85) score += 10;
  return {
    category: "flood",
    score: Math.min(100, score),
    level: levelFromScore(score),
    rationale: `Rain ${s.rainProb ?? "?"}%, river ${s.riverLevelPct ?? "?"}%`,
    recommendations: score > 50 ? ["Open drainage", "Move stored grain to higher ground", "Postpone river transport"] : ["Monitor conditions"],
  };
}

export function droughtRisk(s: WeatherSignals & { rainfallMmWeek?: number }): RiskAssessment {
  if (s.rainfallMmWeek === undefined) throw new Error("Drought screening requires measured or provider-derived weekly rainfall accumulation.");
  let score = 0;
  if (s.rainfallMmWeek < 5) score += 40;
  else if (s.rainfallMmWeek < 15) score += 20;
  if (s.tempC !== undefined && s.tempC > 36) score += 30;
  else if (s.tempC !== undefined && s.tempC > 32) score += 15;
  if (s.humidity !== undefined && s.humidity < 30) score += 20;
  return {
    category: "drought",
    score: Math.min(100, score),
    level: levelFromScore(score),
    rationale: `Rainfall ${s.rainfallMmWeek ?? "?"}mm/wk, temp ${s.tempC ?? "?"}°C`,
    recommendations: score > 50 ? ["Schedule irrigation", "Mulch beds", "Prioritize drought-tolerant crops"] : ["Continue normal watering"],
  };
}

export function aquacultureOxygenRisk(s: { tempC?: number; ph?: number; dissolvedO2?: number }): RiskAssessment {
  if (s.dissolvedO2 === undefined) throw new Error("Aquaculture oxygen risk requires a measured dissolved-oxygen reading.");
  let score = 0;
  if (s.dissolvedO2 < 3) score += 60;
  else if (s.dissolvedO2 < 5) score += 30;
  if (s.tempC !== undefined && s.tempC > 32) score += 20;
  if (s.ph !== undefined && (s.ph < 6 || s.ph > 9)) score += 15;
  return {
    category: "aquaculture-oxygen",
    score: Math.min(100, score),
    level: levelFromScore(score),
    rationale: `O₂ ${s.dissolvedO2 ?? "?"}mg/L, pH ${s.ph ?? "?"}, ${s.tempC ?? "?"}°C`,
    recommendations: score > 50 ? ["Aerate ponds immediately", "Reduce feeding", "Move fingerlings"] : ["Routine monitoring"],
  };
}

export function inventorySpoilageRisk(s: { humidity?: number; tempC?: number; daysStored?: number; perishability?: "low" | "med" | "high" }): RiskAssessment {
  if (s.daysStored === undefined || !Number.isFinite(s.daysStored) || s.daysStored < 0) throw new Error("Spoilage screening requires a valid recorded storage duration.");
  let score = 0;
  const pBoost = s.perishability === "high" ? 25 : s.perishability === "med" ? 10 : s.perishability === "low" ? 0 : 0;
  score += pBoost;
  if (s.humidity !== undefined && s.humidity > 75) score += 25;
  if (s.tempC !== undefined && s.tempC > 30) score += 20;
  if (s.daysStored > 14) score += 20;
  return {
    category: "spoilage",
    score: Math.min(100, score),
    level: levelFromScore(score),
    rationale: `RH ${s.humidity ?? "?"}%, ${s.tempC ?? "?"}°C, ${s.daysStored ?? 0}d stored`,
    recommendations: score > 50 ? ["Move stock to cool storage", "Sell or process within 48h", "Inspect for mold"] : ["Routine checks"],
  };
}

export interface LocalAgroRiskResult {
  dataStatus: "available" | "insufficient";
  floodScore: number | null;
  waterloggingScore: number | null;
  erosionScore: number | null;
  landslideScore: number | null;
  climateScore: number | null;
  vulnerabilityScore: number | null;
  terrainAnalysis: string;
  suitability: { crop: string; suitability: "high" | "medium" | "low"; notes: string }[];
  recommendations: string[];
  missingEvidence: string[];
}

/**
 * Conservative local screening. Coordinates alone do not establish slope,
 * elevation, soil saturation, river level or crop suitability. Missing provider
 * values are never replaced with invented regional defaults.
 */
export function calculateAgroRiskLocal(
  _lat: number,
  _lon: number,
  _boundary: [number, number][] | undefined,
  forecast: any[],
  _incidents: { lat: number; lon: number; type: string; date: string }[] = [],
  fieldMeasurements: { soilMoisturePct?: number; slopeDegrees?: number; riverLevelPct?: number } = {},
): LocalAgroRiskResult {
  const day = forecast?.[0];
  const missingEvidence: string[] = [];
  const rainProb = typeof day?.rainProb === "number" ? day.rainProb : null;
  const rainMm = typeof day?.rainMm === "number" && day?.rainSource === "provider" ? day.rainMm : null;
  const temp = typeof day?.tempHigh === "number" ? day.tempHigh : null;
  const humidity = typeof day?.humidity === "number" ? day.humidity : null;
  const wind = typeof day?.wind === "number" ? day.wind : null;
  const soilMoisture = typeof fieldMeasurements.soilMoisturePct === "number"
    ? fieldMeasurements.soilMoisturePct
    : typeof day?.soilMoisture === "number" && day?.soilMoistureSource === "provider" ? day.soilMoisture : null;
  const slope = typeof fieldMeasurements.slopeDegrees === "number" ? fieldMeasurements.slopeDegrees : null;
  const riverLevel = typeof fieldMeasurements.riverLevelPct === "number" ? fieldMeasurements.riverLevelPct : null;

  if (!day?.isoDate || !Number.isFinite(Date.parse(day.isoDate))) missingEvidence.push("Dated weather forecast");
  if (rainProb === null) missingEvidence.push("Provider rain probability");
  if (rainMm === null) missingEvidence.push("Provider rainfall accumulation");
  if (temp === null) missingEvidence.push("Provider temperature");
  if (humidity === null) missingEvidence.push("Provider humidity");
  if (wind === null) missingEvidence.push("Provider wind speed");
  if (soilMoisture === null) missingEvidence.push("Measured field soil moisture");
  if (slope === null) missingEvidence.push("Measured terrain slope/elevation");
  if (riverLevel === null) missingEvidence.push("Measured river/water level");

  const clamp = (score: number) => Math.round(Math.max(0, Math.min(100, score)));
  const floodScore = rainProb !== null && rainMm !== null && riverLevel !== null
    ? clamp((rainProb * 0.25) + (rainMm * 0.5) + (riverLevel * 0.25))
    : null;
  const waterloggingScore = rainMm !== null && soilMoisture !== null
    ? clamp((rainMm * 0.6) + (soilMoisture * 0.4))
    : null;
  const erosionScore = rainMm !== null && wind !== null && slope !== null
    ? clamp((rainMm * 0.35) + (wind * 0.8) + (slope * 1.8))
    : null;
  const landslideScore = rainMm !== null && soilMoisture !== null && slope !== null
    ? clamp((rainMm * 0.4) + (soilMoisture * 0.3) + (slope * 2.2))
    : null;
  const climateScore = temp !== null
    ? clamp(Math.max(0, temp - 33) * 8 + (soilMoisture !== null ? Math.max(0, 25 - soilMoisture) * 2 : 0))
    : null;

  const availableScores = [floodScore, waterloggingScore, erosionScore, landslideScore, climateScore]
    .filter((value): value is number => value !== null);
  const allDomainsAvailable = floodScore !== null && waterloggingScore !== null &&
    erosionScore !== null && landslideScore !== null && climateScore !== null;
  const vulnerabilityScore = allDomainsAvailable
    ? clamp((floodScore! + waterloggingScore! + erosionScore! + landslideScore! + climateScore!) / 5)
    : null;

  const recommendations: string[] = [];
  if (rainProb !== null && rainProb >= 70 && rainMm !== null && rainMm >= 20) recommendations.push("High rainfall is forecast. Inspect field drains and protect exposed inputs; confirm local water levels before flood-response decisions.");
  if (temp !== null && temp >= 35) recommendations.push("High temperature is forecast. Check actual field soil moisture and ensure livestock have shade and drinking water.");
  if (wind !== null && wind >= 30) recommendations.push("Elevated wind is forecast. Secure light structures and check equipment operating limits.");
  if (soilMoisture !== null && soilMoisture >= 75) recommendations.push("Measured field soil moisture is high. Inspect drainage and crop root zones.");
  if (soilMoisture !== null && soilMoisture <= 20 && temp !== null && temp >= 32) recommendations.push("Measured soil moisture is low alongside high forecast temperatures. Assess crop water needs before irrigating.");
  if (recommendations.length === 0 && availableScores.length > 0) recommendations.push("No configured weather threshold was crossed by the available evidence. Continue field monitoring.");
  if (availableScores.length === 0) recommendations.push("No risk score or crop-suitability conclusion is issued until current weather and required field measurements are available.");

  return {
    dataStatus: allDomainsAvailable ? "available" : "insufficient",
    floodScore,
    waterloggingScore,
    erosionScore,
    landslideScore,
    climateScore,
    vulnerabilityScore,
    terrainAnalysis: slope === null
      ? "Terrain slope and elevation have not been measured for this field. Coordinates or an approximate region are not terrain measurements."
      : `Measured terrain slope: ${slope.toFixed(1)}°. This does not replace a site-specific geotechnical assessment.`,
    suitability: [],
    recommendations,
    missingEvidence,
  };
}
