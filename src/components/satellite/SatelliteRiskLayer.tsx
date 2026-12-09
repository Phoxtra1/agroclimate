import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CircleMarker, Popup, useMap, useMapEvents } from "react-leaflet";
import { ChevronDown, ChevronUp, CloudRain, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSatelliteWeather } from "@/hooks/useSatelliteWeather";
import { assessSatelliteWeatherRisk, currentObservationIsFresh, highestWeatherRisk, type SatelliteWeatherEvidence, type WeatherRiskLevel } from "@/services/satellite/weatherRisk";
import { assessLandClimate, type LandClimateAssessment } from "@/services/satellite/landSuitability";
import { useGeolocation } from "@/hooks/useGeolocation";

const riskClass: Record<WeatherRiskLevel, string> = { low: "text-primary", moderate: "text-warning", high: "text-destructive", unavailable: "text-muted-foreground" };
const riskColor: Record<WeatherRiskLevel, string> = { low: "hsl(var(--primary))", moderate: "hsl(var(--warning))", high: "hsl(var(--destructive))", unavailable: "hsl(var(--muted-foreground))" };
const climateCache = new Map<string, LandClimateAssessment>();

export function SatelliteRiskLayer({ onEvidence, interactive = true }: { onEvidence: (evidence: SatelliteWeatherEvidence | null) => void; interactive?: boolean }) {
  const map = useMap();
  const { position: gpsPosition, loading: gpsLoading } = useGeolocation();
  const [point, setPoint] = useState<{ lat: number; lon: number } | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [climate, setClimate] = useState<LandClimateAssessment | null>(null);
  const [climateError, setClimateError] = useState("");
  const [climateLoading, setClimateLoading] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const settle = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const center = map.getCenter();
      setPoint({ lat: Number(center.lat.toFixed(3)), lon: Number(center.lng.toFixed(3)) });
    }, 1000);
  }, [map]);
  useMapEvents({
    click(event) {
      clearTimeout(timer.current);
      setPoint({ lat: Number(event.latlng.lat.toFixed(5)), lon: Number(event.latlng.lng.toFixed(5)) });
    },
    dragend: settle,
    zoomend: settle,
  });
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (gpsPosition.districtVerified && Number.isFinite(gpsPosition.lat) && Number.isFinite(gpsPosition.lon)) {
      setPoint({ lat: gpsPosition.lat, lon: gpsPosition.lon });
    }
  }, [gpsPosition.lat, gpsPosition.lon, gpsPosition.districtVerified]);
  const weather = useSatelliteWeather(point?.lat ?? Number.NaN, point?.lon ?? Number.NaN);
  const risks = useMemo(() => assessSatelliteWeatherRisk(weather.evidence, weather.now), [weather.evidence, weather.now]);
  const level = highestWeatherRisk(risks.filter((risk) => risk.key !== "flood"));
  const currentObservationFresh = weather.evidence ? currentObservationIsFresh(weather.evidence, weather.now) : false;
  useEffect(() => { onEvidence(weather.fresh ? weather.evidence : null); }, [weather.evidence, weather.fresh, onEvidence]);
  useEffect(() => {
    const controller = new AbortController();
    if (!point) {
      setClimate(null);
      setClimateError("");
      setClimateLoading(false);
      return () => controller.abort();
    }
    const key = `${point.lat.toFixed(2)},${point.lon.toFixed(2)}`;
    const cached = climateCache.get(key);
    const cacheIsFresh = !!cached && Date.now() - Date.parse(cached.assessedAt) < 7 * 24 * 60 * 60 * 1000;
    setClimate(cacheIsFresh ? cached : null);
    setClimateError("");
    if (!cacheIsFresh) {
      setClimateLoading(true);
      void assessLandClimate(point, controller.signal).then(result => {
        if (controller.signal.aborted) return;
        if (climateCache.size >= 30) climateCache.clear();
        climateCache.set(key, result);
        setClimate(result);
      }).catch(error => {
        if (!controller.signal.aborted) setClimateError(error instanceof Error ? error.message : "Long-term climate data unavailable");
      }).finally(() => { if (!controller.signal.aborted) setClimateLoading(false); });
    } else {
      setClimateLoading(false);
    }
    return () => controller.abort();
  }, [point?.lat, point?.lon]);

  return <>
    {point && <CircleMarker center={[point.lat, point.lon]} radius={14} interactive={interactive} pathOptions={{ color: riskColor[level], fillColor: riskColor[level], fillOpacity: 0.25, weight: 3 }}>
      <Popup><strong>Weather risk · {level}</strong><p>{point.lat.toFixed(3)}, {point.lon.toFixed(3)}</p>{risks.map(risk => <p key={risk.key}>{risk.label}: {risk.level}<br />{risk.evidence}</p>)}<p>Point forecast screening, not a parcel hazard map.</p></Popup>
    </CircleMarker>}
    <div className="satellite-risk-panel absolute bottom-8 left-2 z-[1000] max-h-[min(65vh,440px)] w-[min(300px,calc(100%-72px))] overflow-y-auto rounded-md border border-border bg-background text-foreground shadow-lg"
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      <div className="flex items-center gap-2 p-3">
        <CloudRain className="h-4 w-4 shrink-0 text-primary" />
        <div className="min-w-0 flex-1"><div className="text-xs font-semibold">Weather exposure screening</div><div className={`text-xs capitalize ${riskClass[level]}`}>{weather.loading ? "Updating…" : weather.fresh ? `${level} weather screening` : "Current risk unavailable"}</div></div>
        <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" aria-label="Refresh risk data" title="Refresh risk data" disabled={weather.loading} onClick={weather.refresh}><RefreshCw className="h-3.5 w-3.5" /></Button>
        <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" aria-label={collapsed ? "Expand risk details" : "Collapse risk details"} onClick={() => setCollapsed(value => !value)}>{collapsed ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}</Button>
      </div>
      {!collapsed && <div className="space-y-2 border-t border-border p-3 text-xs">
        {!point ? <p className="text-muted-foreground">{gpsLoading ? "Verifying your current GPS location…" : "No location selected. Allow precise GPS access or click a map point to request local weather risk."}</p> : <p className="text-muted-foreground">{gpsPosition.districtVerified && Math.abs(point.lat - gpsPosition.lat) < 0.00001 && Math.abs(point.lon - gpsPosition.lon) < 0.00001 ? "Your verified GPS location" : "Selected map point"} · {point.lat.toFixed(5)}, {point.lon.toFixed(5)}</p>}
        <p className="text-muted-foreground">Forecast grid point, not a field sensor reading</p>
        {weather.error && <p role="status" className="text-destructive">{weather.error}</p>}
        {point && climateLoading && <p className="text-muted-foreground">Loading location climate normals…</p>}
        {weather.evidence && !weather.fresh && <p className="text-warning">Saved weather is stale; current risk levels withheld.</p>}
        {risks.map(risk => <div key={risk.key} className="border-b border-border pb-2"><div className="flex justify-between gap-2 font-medium"><span>{risk.label}</span><span className={`capitalize ${riskClass[risk.level]}`}>{risk.level}</span></div><p className="mt-1 text-muted-foreground">{risk.evidence}</p></div>)}
        <div><p className="font-medium">Long-term climate normals · NASA POWER</p><p className="mt-1 text-muted-foreground">{climateLoading ? "Loading climate normals…" : climate ? `${climate.annualMeanTemperatureC ?? "Unavailable"} °C annual mean · ${climate.estimatedAnnualRainfallMm ?? "Unavailable"} mm estimated annual rainfall` : climateError || "Climate normals unavailable"}</p>{climate && <p className="mt-1 text-muted-foreground">Assessed {new Date(climate.assessedAt).toLocaleDateString()} · low-confidence preliminary climate screen</p>}<p className="mt-1 text-muted-foreground">These are long-term averages, not live weather. Flood, landslide, soil-moisture and drainage risks require local terrain, soil, river or sensor data and are not assessed here.</p></div>
        <p className="text-muted-foreground">Screening thresholds only · not official warnings, parcel hazard maps or measured field conditions</p>
        {weather.evidence && <p className="text-muted-foreground">{weather.evidence.provider} · fetched {new Date(weather.evidence.fetchedAt).toLocaleString()}<br />Current observation {weather.evidence.observedAt ? new Date(weather.evidence.observedAt).toLocaleString() : "unavailable"} · {currentObservationFresh ? "fresh" : "stale or unavailable"}<br />Forecast freshness is assessed separately.</p>}
      </div>}
    </div>
  </>;
}