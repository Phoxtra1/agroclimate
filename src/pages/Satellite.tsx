import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CircleMarker, GeoJSON, MapContainer, Marker, Polygon, Popup, ScaleControl, TileLayer, useMap, useMapEvents } from "react-leaflet";
import { SatelliteMapControls } from "@/components/satellite/SatelliteMapControls";
import { SatelliteRiskLayer } from "@/components/satellite/SatelliteRiskLayer";
import type { SatelliteWeatherEvidence } from "@/services/satellite/weatherRisk";
import L from "leaflet";
import {
  Activity,
  Anchor,
  AlertCircle,
  Bell,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Crosshair,
  Droplets,
  Eye,
  Globe,
  Layers,
  ListFilter,
  LocateFixed,
  Loader2,
  Maximize2,
  MapPin,
  Minus,
  Navigation,
  Play,
  Plus,
  RefreshCw,
  Ruler,
  Satellite as SatelliteIcon,
  Search,
  Sliders,
  Sparkles,
  Sprout,
  Truck,
  Volume2,
  Waves,
  Wind,
  X,
  Zap,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Button } from "@/components/ui/button";
import { LandSuitabilityPanel } from "@/components/satellite/LandSuitabilityPanel";
import { MaritimeSafetyPanel, type MaritimeMapPosition } from "@/components/satellite/MaritimeSafetyPanel";
import { PortsMapLayer } from "@/components/satellite/PortsMapLayer";
import { GeoFeaturesMapLayer } from "@/components/satellite/GeoFeaturesMapLayer";
import { createGeoFeature, toPointGeometry, type GeoFeatureType } from "@/services/satellite/geospatial";
import { cacheNavigationRoute, getCachedNavigationRoute, routeCacheAgeMinutes, type CachedNavigationRoute } from "@/services/satellite/offlineNavigation";
import { saveSharedRoadRoute } from "@/services/satellite/geospatial";
import type { MaritimeSosEvent } from "@/services/satellite/maritime";
import type { PortSearchFeature } from "@/services/satellite/ports";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { interpretFieldIndices, interpretVegetationAlert } from "@/services/satellite/interpretation";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import {
  calculatePolygonAreaHectares,
  buildFieldPolygon,
  describeNdmi,
  describeNdvi,
  getFieldIndexStatistics,
  getIndexAtPoint,
  getSentinelTileTemplate,
  searchSentinelScenes,
  type FieldIndexStatistics,
  type GeoPoint,
  type SentinelScene,
  type SpectralIndex,
} from "@/services/satellite/sentinel";
import {
  STRATEGIC_BOARDS,
  type StationNode,
  type StrategicBoard,
  type TelemetryPoint,
} from "@/services/satellite/stations";
import {
  calculateRoute,
  getRouteProgress,
  reverseGeocode,
  searchPlaces,
  type RouteData,
  type RouteStep,
  type SearchResult,
  type TravelMode,
} from "@/services/satellite/navigation";
import {
  MapCameraController,
  NavigationRouteOverlay,
  RouteBoundsController,
  StrategicCorridorOverlay,
} from "@/components/satellite/SatelliteMapHUD";
import "leaflet/dist/leaflet.css";

type Place = GeoPoint & { label: string };
type SatelliteField = Database["public"]["Tables"]["satellite_fields"]["Row"];
type SatelliteAlert = Database["public"]["Tables"]["satellite_field_alerts"]["Row"];
type ImageryLayer = "true-color" | "false-color" | SpectralIndex | "nasa-true" | "nasa-false" | "nasa-ndvi";
type BasemapStyle = "esri-satellite" | "tactical-dark" | "sentinel" | "hybrid" | "osm";

const BASEMAP_TILES: Record<BasemapStyle, { url: string; attribution: string; maxZoom: number }> = {
  "esri-satellite": {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Tiles &copy; Esri &mdash; Source: Esri, Maxar, USDA, USGS",
    maxZoom: 19,
  },
  "tactical-dark": {
    url: "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
    maxZoom: 19,
  },
  "hybrid": {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Imagery &copy; Esri, Earthstar Geographics",
    maxZoom: 19,
  },
  "sentinel": {
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
  },
  "osm": {
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    maxZoom: 19,
  },
};

const nasaLayers: Record<string, string> = {
  "nasa-true": "MODIS_Terra_CorrectedReflectance_TrueColor",
  "nasa-false": "MODIS_Terra_CorrectedReflectance_Bands721",
  "nasa-ndvi": "MODIS_Terra_NDVI_8Day",
};

const fmtDate = (date: Date) =>
  [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");

function haversineDistanceMeters(a: GeoPoint, b: GeoPoint) {
  const radians = (value: number) => value * Math.PI / 180;
  const dLat = radians(b.lat - a.lat);
  const dLon = radians(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(Math.min(1, h)));
}

function MapEventsHandler({
  drawing,
  navPickMode,
  onMapClick,
  onSample,
  onPickNavPoint,
  captureFeature,
  onCaptureFeaturePoint,
}: {
  drawing: boolean;
  navPickMode: "start" | "end" | null;
  onMapClick: (point: GeoPoint) => void;
  onSample: (point: GeoPoint) => void;
  onPickNavPoint: (point: GeoPoint) => void;
  captureFeature: boolean;
  onCaptureFeaturePoint: (point: GeoPoint) => void;
}) {
  useMapEvents({
    click(event) {
      const point = { lat: event.latlng.lat, lon: event.latlng.lng };
      if (navPickMode) {
        onPickNavPoint(point);
      } else if (captureFeature) {
        onCaptureFeaturePoint(point);
      } else if (drawing) {
        onMapClick(point);
      } else {
        onSample(point);
      }
    },
  });
  return null;
}

export default function Satellite() {
  const { user } = useAuth();
  const [weatherEvidence, setWeatherEvidence] = useState<SatelliteWeatherEvidence | null>(null);

  // Mode: TRACK (intelligence boards) vs QUERY (search & navigation)
  const [activeMode, setActiveMode] = useState<"TRACK" | "QUERY">("TRACK");
  const [activeCategory, setActiveCategory] = useState<string>("ALL");

  // Selected Strategic Board & Station
  const [selectedBoardId, setSelectedBoardId] = useState<string>("bab-el-mandeb");
  const activeBoard = useMemo(
    () => STRATEGIC_BOARDS.find((b) => b.id === selectedBoardId) || STRATEGIC_BOARDS[0],
    [selectedBoardId]
  );
  const [selectedStationId, setSelectedStationId] = useState<string>(activeBoard.primaryStationId);
  const selectedStation = useMemo(
    () => activeBoard.stations.find((s) => s.id === selectedStationId) || activeBoard.stations[0],
    [activeBoard, selectedStationId]
  );

  // Time Series Range for Chart: "30d" | "90d" | "1y"
  const [chartRange, setChartRange] = useState<"30d" | "90d" | "1y">("90d");
  const chartData = useMemo(() => {
    if (chartRange === "30d") return activeBoard.history30d;
    if (chartRange === "1y") return activeBoard.history1y;
    return activeBoard.history90d;
  }, [activeBoard, chartRange]);

  // Basemap style & imagery
  const [basemap, setBasemap] = useState<BasemapStyle>("esri-satellite");
  const [imageryOverlay, setImageryOverlay] = useState<ImageryLayer>("true-color");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [telemetryOpen, setTelemetryOpen] = useState(true);
  const [fullBoardModal, setFullBoardModal] = useState(false);

  // Map Camera Center & Zoom
  const [mapCenter, setMapCenter] = useState<[number, number]>(activeBoard.center);
  const [mapZoom, setMapZoom] = useState<number>(activeBoard.zoom);

  // Resolve location hand-offs from AG Trans, Post-Harvest Tracker and Flight Advisory.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const query = params.get("q") || params.get("query");
    const latValue = params.get("lat");
    const lonValue = params.get("lon");
    if (query?.trim()) setSearchQuery(query.trim());
    if (latValue !== null && lonValue !== null) {
      const lat = Number(latValue);
      const lon = Number(lonValue);
      if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
        const label = params.get("label") || `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
        const requestedZoom = Number(params.get("zoom") || 15);
        setMapCenter([lat, lon]);
        setMapZoom(Number.isFinite(requestedZoom) ? Math.max(2, Math.min(22, requestedZoom)) : 15);
        setCurrentLocation({ lat, lon, label });
      }
    }
  }, []);

  // Google Earth Place Search state
  const [searchQuery, setSearchQuery] = useState("");
  const [dipaQuestion, setDipaQuestion] = useState("");
  const [dipaAnswer, setDipaAnswer] = useState("");
  const [dipaLoading, setDipaLoading] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [showSearchResults, setShowSearchResults] = useState(false);
  const searchAbortRef = useRef<AbortController | null>(null);

  // Real-time Navigation / Directions state
  const [navOpen, setNavOpen] = useState(false);
  const [navStartText, setNavStartText] = useState("");
  const [navEndText, setNavEndText] = useState("");
  const [navStartPoint, setNavStartPoint] = useState<GeoPoint | null>(null);
  const [navEndPoint, setNavEndPoint] = useState<GeoPoint | null>(null);
  const [routeStartSuggestions, setRouteStartSuggestions] = useState<SearchResult[]>([]);
  const [routeEndSuggestions, setRouteEndSuggestions] = useState<SearchResult[]>([]);
  const [travelMode, setTravelMode] = useState<TravelMode>("driving");
  const [navPickMode, setNavPickMode] = useState<"start" | "end" | null>(null);
  const [routeData, setRouteData] = useState<RouteData | null>(null);
  const [routingLoading, setRoutingLoading] = useState(false);
  const [routingError, setRoutingError] = useState("");
  const [isNavigating, setIsNavigating] = useState(false);
  const [liveGpsPosition, setLiveGpsPosition] = useState<GeoPoint | null>(null);
  const [liveGpsAccuracy, setLiveGpsAccuracy] = useState<number | null>(null);
  const [liveGpsHeading, setLiveGpsHeading] = useState(0);
  const [liveGpsSpeedKmh, setLiveGpsSpeedKmh] = useState<number | null>(null);
  const [gpsError, setGpsError] = useState("");
  const [routeProgress, setRouteProgress] = useState<ReturnType<typeof getRouteProgress> | null>(null);
  const [activeRouteStepIndex, setActiveRouteStepIndex] = useState(0);
  const navPickRequestRef = useRef(0);

  // Sentinel-2 Live Scene & Polygon Field Drawing states
  const [currentLocation, setCurrentLocation] = useState<Place>({
    lat: activeBoard.center[0],
    lon: activeBoard.center[1],
    label: activeBoard.title,
  });
  const [daysBack, setDaysBack] = useState("30");
  const [maxCloud, setMaxCloud] = useState("40");
  const [scenes, setScenes] = useState<SentinelScene[]>([]);
  const [sceneId, setSceneId] = useState("");
  const [tileTemplate, setTileTemplate] = useState("");
  const [sceneLoading, setSceneLoading] = useState(false);
  const [tileLoading, setTileLoading] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [fieldPoints, setFieldPoints] = useState<GeoPoint[]>([]);
  const [fieldStats, setFieldStats] = useState<Partial<Record<SpectralIndex, FieldIndexStatistics>>>({});
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState("");
  const [sample, setSample] = useState<{ point: GeoPoint; values: Partial<Record<SpectralIndex, number | null>> } | null>(null);
  const [sampleLoading, setSampleLoading] = useState(false);
  const [sampleError, setSampleError] = useState("");
  const sampleRequestRef = useRef(0);

  // Saved Fields & Alerts from Supabase
  const [savedFields, setSavedFields] = useState<SatelliteField[]>([]);
  const [savedAlerts, setSavedAlerts] = useState<SatelliteAlert[]>([]);
  const savedFieldsRequest = useRef(0);
  const [savingMonitoredField, setSavingMonitoredField] = useState(false);
  const [alertsDrawerOpen, setAlertsDrawerOpen] = useState(false);
  const [maritimePanelOpen, setMaritimePanelOpen] = useState(false);
  const [geoFeaturePanelOpen, setGeoFeaturePanelOpen] = useState(false);
  const [geoFeatureType, setGeoFeatureType] = useState<GeoFeatureType>("warehouse");
  const [geoFeatureName, setGeoFeatureName] = useState("");
  const [geoFeatureNotes, setGeoFeatureNotes] = useState("");
  const [geoFeaturePoint, setGeoFeaturePoint] = useState<GeoPoint | null>(null);
  const [captureGeoFeaturePoint, setCaptureGeoFeaturePoint] = useState(false);
  const [geoFeatureSaving, setGeoFeatureSaving] = useState(false);
  const [maritimeEvents, setMaritimeEvents] = useState<MaritimeSosEvent[]>([]);
  const [maritimePositions, setMaritimePositions] = useState<MaritimeMapPosition[]>([]);
  const [portsLayerEnabled, setPortsLayerEnabled] = useState(false);
  const [mappedPorts, setMappedPorts] = useState<PortSearchFeature[]>([]);
  const [offlineRouteInfo, setOfflineRouteInfo] = useState<CachedNavigationRoute | null>(null);

  const selectedScene = useMemo(() => scenes.find((s) => s.id === sceneId) ?? null, [scenes, sceneId]);
  const suitabilityPoint = useMemo<GeoPoint>(() => {
    if (fieldPoints.length > 0) {
      const total = fieldPoints.reduce((acc, point) => ({ lat: acc.lat + point.lat, lon: acc.lon + point.lon }), { lat: 0, lon: 0 });
      return { lat: total.lat / fieldPoints.length, lon: total.lon / fieldPoints.length };
    }
    return { lat: currentLocation.lat, lon: currentLocation.lon };
  }, [fieldPoints, currentLocation]);
  const suitabilityGeometry = useMemo<GeoJSON.Polygon | null>(() => {
    if (fieldPoints.length < 3) return null;
    const ring: number[][] = fieldPoints.map((point) => [point.lon, point.lat]);
    ring.push([...ring[0]]);
    return { type: "Polygon", coordinates: [ring] };
  }, [fieldPoints]);
  const isNasa = imageryOverlay.startsWith("nasa-");
  const maxDate = fmtDate(new Date(Date.now() - 86400000));
  const nasaUrl = isNasa
    ? `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${nasaLayers[imageryOverlay]}/default/${maxDate}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`
    : "";
  const fieldArea = useMemo(() => calculatePolygonAreaHectares(fieldPoints), [fieldPoints]);

  // Sync board change with camera and stations
  const handleSelectBoard = (board: StrategicBoard) => {
    setSelectedBoardId(board.id);
    setSelectedStationId(board.primaryStationId);
    setMapCenter(board.center);
    setMapZoom(board.zoom);
    setCurrentLocation({ lat: board.center[0], lon: board.center[1], label: board.title });
  };

  const handleSelectStation = (station: StationNode) => {
    setSelectedStationId(station.id);
    setMapCenter([station.lat, station.lon]);
  };

  // Google Earth Live Search debounce
  useEffect(() => {
    if (!searchQuery.trim() || searchQuery.trim().length < 2) {
      setSearchResults([]);
      setShowSearchResults(false);
      return;
    }

    if (searchAbortRef.current) searchAbortRef.current.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;

    setSearching(true);
    const timeout = setTimeout(async () => {
      const results = await searchPlaces(searchQuery, controller.signal);
      if (!controller.signal.aborted) {
        setSearchResults(results);
        setShowSearchResults(results.length > 0);
        setSearching(false);
      }
    }, 320);

    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [searchQuery]);

  const handleSelectSearchResult = (result: SearchResult) => {
    setShowSearchResults(false);
    setSearchQuery(result.name);
    setMapCenter([result.lat, result.lon]);
    setMapZoom(13);
    setCurrentLocation({ lat: result.lat, lon: result.lon, label: result.displayName });
    toast.success(`Flying to ${result.name}`, {
      description: `${result.lat.toFixed(4)}, ${result.lon.toFixed(4)}`,
    });
  };

  const handleAskDipa = async (event: FormEvent) => {
    event.preventDefault();
    const question = dipaQuestion.trim();
    if (!question || dipaLoading) return;
    setDipaLoading(true);
    setDipaAnswer("");
    try {
      const { data, error } = await supabase.functions.invoke("dipa-intelligence", {
        body: {
          action: "summary",
          payload: {
            topic: "Satellite geospatial and agricultural assessment",
            audience: "farmer, field officer or agricultural logistics operator",
            data: {
              question,
              selectedLocation: currentLocation,
              mapCenter: { lat: mapCenter[0], lon: mapCenter[1] },
              selectedImageryProvider: basemap,
              selectedObservationDate: selectedScene?.acquiredAt || null,
              selectedSceneCloudCover: selectedScene?.cloudCover ?? null,
              selectedFieldAreaHectares: fieldArea || null,
              fieldSpectralStatistics: fieldStats,
              mapCentreWeather: weatherEvidence,
              dataLimitations: [
                "Use only the supplied observations and context.",
                "Do not infer soil laboratory results, land ownership, crop identity or live conditions from coordinates alone.",
                "State when evidence is missing, old, coarse-resolution or uncertain.",
              ],
            },
          },
        },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      setDipaAnswer(typeof data?.text === "string" ? data.text : "Dipa did not return an assessment. Please try again.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Dipa could not complete this assessment.";
      setDipaAnswer(message);
      toast.error("Dipa analysis unavailable", { description: message });
    } finally {
      setDipaLoading(false);
    }
  };

  // Locate the device for centring the map.
  const locateMe = () => {
    if (!navigator.geolocation) { toast.error("Geolocation is not supported by this browser."); return; }
    toast.loading("Acquiring GPS fix…", { id: "gps" });
    navigator.geolocation.getCurrentPosition(async (pos) => {
      toast.dismiss("gps");
      const point = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      const label = await reverseGeocode(point);
      setCurrentLocation({ ...point, label });
      setMapCenter([point.lat, point.lon]);
      setMapZoom(16);
      toast.success("GPS position acquired", { description: label + " · reported accuracy ±" + Math.round(pos.coords.accuracy) + " m" });
    }, (error) => { toast.dismiss("gps"); toast.error("Could not obtain GPS location: " + error.message); },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
  };

  const handleSetGpsOrigin = () => {
    if (!navigator.geolocation) { toast.error("GPS is not supported by this browser."); return; }
    toast.loading("Getting a precise GPS origin…", { id: "route-origin-gps" });
    navigator.geolocation.getCurrentPosition(async (pos) => {
      toast.dismiss("route-origin-gps");
      const point = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      const accuracy = pos.coords.accuracy;
      if (!Number.isFinite(accuracy) || accuracy > 75) { toast.error("GPS accuracy is too low for route guidance", { description: "Current reported accuracy is ±" + Math.round(accuracy) + " m. Improve GPS reception and retry." }); return; }
      setNavStartPoint(point);
      setRouteStartSuggestions([]);
      setNavStartText("GPS origin · ±" + Math.round(accuracy) + " m");
      setMapCenter([point.lat, point.lon]);
      setMapZoom(16);
      try { const label = await reverseGeocode(point); setNavStartText(label + " · GPS ±" + Math.round(accuracy) + " m"); } catch { /* coordinates remain selected */ }
      toast.success("GPS origin selected", { description: "Accuracy ±" + Math.round(accuracy) + " m" });
    }, (error) => { toast.dismiss("route-origin-gps"); toast.error("Could not acquire GPS origin: " + error.message); },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
  };

  const chooseRouteSuggestion = (result: SearchResult, endpoint: "start" | "end") => {
    const point = { lat: result.lat, lon: result.lon };
    if (endpoint === "start") { setNavStartPoint(point); setNavStartText(result.displayName); setRouteStartSuggestions([]); }
    else { setNavEndPoint(point); setNavEndText(result.displayName); setRouteEndSuggestions([]); }
  };

  const handleCalculateRoute = async () => {
    if (routingLoading) return;
    setRoutingLoading(true);
    setRoutingError("");
    setOfflineRouteInfo(null);
    try {
      let startPoint = navStartPoint;
      let endPoint = navEndPoint;
      if (!startPoint) {
        if (!navStartText.trim()) throw new Error("Enter an origin, use GPS, or pick the origin on the map.");
        const matches = await searchPlaces(navStartText);
        if (!matches.length) throw new Error("No origin was found. Try a more precise place name or pick it on the map.");
        if (matches.length > 1) { setRouteStartSuggestions(matches); setRoutingError("Choose the exact origin from the matching places below."); return; }
        startPoint = { lat: matches[0].lat, lon: matches[0].lon };
        setNavStartPoint(startPoint);
        setNavStartText(matches[0].displayName);
      }
      if (!endPoint) {
        if (!navEndText.trim()) throw new Error("Enter a destination or pick it on the map.");
        const matches = await searchPlaces(navEndText);
        if (!matches.length) throw new Error("No destination was found. Try a more precise place name or pick it on the map.");
        if (matches.length > 1) { setRouteEndSuggestions(matches); setRoutingError("Choose the exact destination from the matching places below."); return; }
        endPoint = { lat: matches[0].lat, lon: matches[0].lon };
        setNavEndPoint(endPoint);
        setNavEndText(matches[0].displayName);
      }
      if (!startPoint || !endPoint) throw new Error("Both route endpoints must resolve to coordinates.");
      const routeType = travelMode === "walking" ? "walking" : travelMode === "tractor" ? "tractor" : travelMode === "freight" ? "freight" : "road";
      const loadCachedRoute = async () => {
        const cached = await getCachedNavigationRoute(startPoint!, endPoint!, travelMode);
        if (!cached) throw new Error("No saved route is available for these exact endpoints and travel mode.");
        setRouteData(cached.route);
        setOfflineRouteInfo(cached);
        setIsNavigating(false);
        setLiveGpsPosition(null);
        setRouteProgress(null);
        setActiveRouteStepIndex(0);
        toast.message("Showing a saved route", { description: "Cached " + routeCacheAgeMinutes(cached) + " minutes ago. This route is not live and has no traffic information." });
      };
      if (!navigator.onLine) { await loadCachedRoute(); return; }
      const route = await calculateRoute(startPoint, endPoint, travelMode);
      setRouteData(route);
      setIsNavigating(false);
      setLiveGpsPosition(null);
      setRouteProgress(null);
      setActiveRouteStepIndex(0);
      try { await cacheNavigationRoute({ origin: startPoint, destination: endPoint, mode: travelMode, route, provider: route.provider }); }
      catch (error) { console.warn("Route could not be saved to the offline browser cache:", error); }
      try { await saveSharedRoadRoute({ routeType, origin: startPoint, destination: endPoint, geometry: route.geometry, distanceM: route.distanceKm * 1000, durationS: route.durationMinutes * 60, provider: route.provider }); }
      catch (error) { console.warn("Route could not be saved to the shared route registry:", error); }
      toast.success("Road route calculated", { description: route.distanceKm.toFixed(2) + " km · routing estimate " + route.durationMinutes + " min · traffic not included." });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not calculate this route.";
      setRoutingError(message);
      toast.error("Routing unavailable", { description: message });
    } finally { setRoutingLoading(false); }
  };

  const handleStartGpsNavigation = () => {
    if (!routeData || !navEndPoint) { toast.error("Calculate a route and select its destination before starting GPS navigation."); return; }
    if (!navigator.geolocation) { toast.error("This browser does not support live GPS navigation."); return; }
    setRoutingLoading(true);
    setGpsError("");
    toast.loading("Acquiring live navigation GPS…", { id: "live-navigation" });
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const start = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      const accuracy = pos.coords.accuracy;
      if (!Number.isFinite(accuracy) || accuracy > 75) {
        toast.dismiss("live-navigation");
        setRoutingLoading(false);
        toast.error("GPS accuracy is not sufficient to start navigation", { description: "Reported accuracy ±" + Math.round(accuracy) + " m. Improve GPS reception and try again." });
        return;
      }
      try {
        const refreshedRoute = await calculateRoute(start, navEndPoint, travelMode);
        setNavStartPoint(start);
        setNavStartText("Current GPS position · ±" + Math.round(accuracy) + " m");
        setRouteData(refreshedRoute);
        setOfflineRouteInfo(null);
        setLiveGpsPosition(start);
        setLiveGpsAccuracy(accuracy);
        setRouteProgress(getRouteProgress(refreshedRoute, start));
        setActiveRouteStepIndex(0);
        setIsNavigating(true);
        setMapCenter([start.lat, start.lon]);
        setMapZoom(17);
        toast.success("GPS navigation started", { description: "Route progress will follow the device live GPS fixes." });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not refresh the route from your GPS position.";
        setGpsError(message);
        toast.error("Live navigation could not start", { description: message });
      } finally { toast.dismiss("live-navigation"); setRoutingLoading(false); }
    }, (error) => {
      toast.dismiss("live-navigation");
      setRoutingLoading(false);
      setGpsError(error.message);
      toast.error("Live GPS unavailable", { description: error.message });
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
  };

  useEffect(() => {
    if (!isNavigating || !routeData) return;
    if (!navigator.geolocation) { setGpsError("This browser does not provide GPS tracking."); setIsNavigating(false); return; }
    const watchId = navigator.geolocation.watchPosition((pos) => {
      const point = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      const accuracy = pos.coords.accuracy;
      setLiveGpsAccuracy(accuracy);
      setLiveGpsPosition(point);
      setCurrentLocation({ ...point, label: "Live GPS position" });
      setMapCenter([point.lat, point.lon]);
      setMapZoom((zoom) => Math.max(zoom, 16));
      if (Number.isFinite(pos.coords.heading)) setLiveGpsHeading(pos.coords.heading || 0);
      if (Number.isFinite(pos.coords.speed) && pos.coords.speed !== null) setLiveGpsSpeedKmh(Math.max(0, pos.coords.speed * 3.6));
      else setLiveGpsSpeedKmh(null);
      if (!Number.isFinite(accuracy) || accuracy > 75) { setGpsError("GPS accuracy is ±" + Math.round(accuracy) + " m. Turn guidance is paused until accuracy improves to 75 m or better."); return; }
      const progress = getRouteProgress(routeData, point);
      setRouteProgress(progress);
      setActiveRouteStepIndex(progress.stepIndex);
      if (progress.distanceFromRouteMeters > 80) setGpsError("You are about " + Math.round(progress.distanceFromRouteMeters) + " m from the planned route. Recalculate from your current GPS position before continuing.");
      else setGpsError("");
      if (haversineDistanceMeters(point, navEndPoint || point) <= 35) { setIsNavigating(false); toast.success("You have reached the route destination."); }
    }, (error) => { setGpsError("GPS tracking stopped: " + error.message); setIsNavigating(false); },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
    return () => navigator.geolocation.clearWatch(watchId);
  }, [isNavigating, routeData, navEndPoint]);

  const handlePickNavPoint = (point: GeoPoint) => {
    const endpoint = navPickMode;
    if (!endpoint) return;
    const requestId = ++navPickRequestRef.current;
    const provisional = point.lat.toFixed(6) + ", " + point.lon.toFixed(6);
    if (endpoint === "start") { setNavStartPoint(point); setNavStartText(provisional); setRouteStartSuggestions([]); }
    else { setNavEndPoint(point); setNavEndText(provisional); setRouteEndSuggestions([]); }
    setRouteData(null);
    setOfflineRouteInfo(null);
    setNavPickMode(null);
    toast.success(endpoint === "start" ? "Origin point selected" : "Destination point selected", { description: provisional });
    void reverseGeocode(point).then((label) => {
      if (requestId !== navPickRequestRef.current) return;
      if (endpoint === "start") setNavStartText(label);
      else setNavEndText(label);
    });
  };


  // Sentinel Scene Search on location change
  useEffect(() => {
    if (basemap !== "sentinel") return;
    const controller = new AbortController();
    setSceneLoading(true);
    // Never leave a scene from the previous map location selectable while a new search is pending.
    setScenes([]);
    setSceneId("");
    searchSentinelScenes({
      point: { lat: mapCenter[0], lon: mapCenter[1] },
      daysBack: Number(daysBack),
      maxCloudCover: Number(maxCloud),
      signal: controller.signal,
    })
      .then((results) => {
        setScenes(results);
        setSceneId(results[0]?.id ?? "");
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setScenes([]);
          setSceneId("");
          toast.error("Sentinel scene search failed", {
            description: error instanceof Error ? error.message : "No verified scene metadata was returned for this location.",
          });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setSceneLoading(false);
      });
    return () => controller.abort();
  }, [mapCenter, daysBack, maxCloud, basemap]);

  // Sentinel Tile Layer URL
  useEffect(() => {
    if (!selectedScene || isNasa || basemap !== "sentinel") {
      setTileTemplate("");
      return;
    }
    const controller = new AbortController();
    setTileLoading(true);
    getSentinelTileTemplate(
      selectedScene.itemUrl,
      imageryOverlay as "true-color" | "false-color" | SpectralIndex,
      controller.signal
    )
      .then(setTileTemplate)
      .catch(() => setTileTemplate(""))
      .finally(() => {
        if (!controller.signal.aborted) setTileLoading(false);
      });
    return () => controller.abort();
  }, [selectedScene, imageryOverlay, isNasa, basemap]);

  // Field Analysis
  const runFieldAnalysis = async () => {
    if (!selectedScene || fieldPoints.length < 3) return;
    setAnalysisLoading(true);
    setAnalysisError("");
    const geometry: GeoJSON.Polygon = {
      type: "Polygon",
      coordinates: [[...fieldPoints.map((p) => [p.lon, p.lat]), [fieldPoints[0].lon, fieldPoints[0].lat]]],
    };
    try {
      const [ndvi, ndmi, ndwi] = await Promise.all([
        getFieldIndexStatistics(selectedScene.itemUrl, geometry, "ndvi"),
        getFieldIndexStatistics(selectedScene.itemUrl, geometry, "ndmi"),
        getFieldIndexStatistics(selectedScene.itemUrl, geometry, "ndwi"),
      ]);
      setFieldStats({ ndvi, ndmi, ndwi });
      toast.success("Field spectral analysis completed", {
        description: `NDVI: ${ndvi.mean?.toFixed(3) ?? "—"} | NDMI: ${ndmi.mean?.toFixed(3) ?? "—"}`,
      });
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : "Field analysis could not be completed.";
      setAnalysisError(errorMessage);
      toast.error("Spectral analysis failed: " + errorMessage);
    } finally {
      setAnalysisLoading(false);
    }
  };

  const inspectPoint = async (point: GeoPoint) => {
    if (drawing || navPickMode || captureGeoFeaturePoint) return;
    const requestId = ++sampleRequestRef.current;
    const coordinateLabel = point.lat.toFixed(6) + ", " + point.lon.toFixed(6);
    setMapCenter([point.lat, point.lon]);
    setCurrentLocation({ ...point, label: coordinateLabel });
    setSample({ point, values: {} });
    setSampleError("");
    if (!selectedScene || isNasa || basemap !== "sentinel") {
      setSampleLoading(false);
      const label = await reverseGeocode(point);
      if (requestId === sampleRequestRef.current) setCurrentLocation({ ...point, label });
      return;
    }
    setSampleLoading(true);
    try {
      const indices: SpectralIndex[] = ["ndvi", "ndmi", "ndwi"];
      const entries = await Promise.all(indices.map(async (index) => [index, await getIndexAtPoint(selectedScene.itemUrl, point, index)] as const));
      if (requestId === sampleRequestRef.current) {
        setSample({ point, values: Object.fromEntries(entries) });
        const label = await reverseGeocode(point);
        if (requestId === sampleRequestRef.current) setCurrentLocation({ ...point, label });
      }
    } catch (error) {
      if (requestId === sampleRequestRef.current) setSampleError(error instanceof Error ? error.message : "Satellite pixel sampling failed.");
    } finally {
      if (requestId === sampleRequestRef.current) setSampleLoading(false);
    }
  };

  // Supabase Monitored Fields & Alerts Loading
  const saveMonitoredField = async () => {
    if (!user) {
      toast.error("Sign in to save a monitored field.");
      return;
    }
    if (fieldPoints.length < 3) {
      toast.error("Draw a field boundary with at least three points first.");
      return;
    }
    const name = window.prompt("Name this monitored field:");
    if (!name?.trim()) return;
    const cropType = window.prompt("Crop type (optional):")?.trim() || null;
    let fieldGeojson: GeoJSON.Polygon;
    try {
      fieldGeojson = buildFieldPolygon(fieldPoints);
    } catch (error) {
      toast.error("Invalid field boundary", { description: error instanceof Error ? error.message : "Review the boundary points." });
      return;
    }
    const areaHectares = calculatePolygonAreaHectares(fieldPoints);
    setSavingMonitoredField(true);
    try {
      const { error } = await supabase.from("satellite_fields").insert({
        user_id: user.id,
        name: name.trim(),
        crop_type: cropType,
        field_geojson: fieldGeojson as any,
        area_hectares: areaHectares,
        monitoring_enabled: true,
        max_cloud_cover: Number(maxCloud),
        ndvi_drop_threshold: 0.15,
      });
      if (error) throw error;
      toast.success("Field boundary saved for satellite monitoring", {
        description: "The field is saved. Monitoring alerts will appear when the satellite monitor is configured and processes new imagery.",
      });
      await refreshSavedFields();
    } catch (error) {
      toast.error("Could not save monitored field", {
        description: error instanceof Error ? error.message : "Please retry.",
      });
    } finally {
      setSavingMonitoredField(false);
    }
  };

  const setFieldMonitoring = async (field: SatelliteField, enabled: boolean) => {
    if (!user) return;
    const { error } = await supabase.from("satellite_fields")
      .update({ monitoring_enabled: enabled })
      .eq("id", field.id).eq("user_id", user.id);
    if (error) {
      toast.error("Could not update field monitoring", { description: error.message });
      return;
    }
    toast.success(enabled ? "Field monitoring enabled" : "Field monitoring paused");
    await refreshSavedFields();
  };

  const deleteMonitoredField = async (field: SatelliteField) => {
    if (!user || !window.confirm(`Delete monitored field "${field.name}" and its saved observations and alerts?`)) return;
    const { error } = await supabase.from("satellite_fields")
      .delete().eq("id", field.id).eq("user_id", user.id);
    if (error) {
      toast.error("Could not delete monitored field", { description: error.message });
      return;
    }
    toast.success("Monitored field deleted");
    await refreshSavedFields();
  };

  const updateSatelliteAlertStatus = async (alert: SatelliteAlert, status: "acknowledged" | "resolved") => {
    if (!user) return;
    const ownedField = savedFields.some((field) => field.id === alert.field_id);
    if (!ownedField) {
      toast.error("This alert is not associated with one of your monitored fields.");
      return;
    }
    const { error } = await supabase.from("satellite_field_alerts")
      .update({ status }).eq("id", alert.id);
    if (error) {
      toast.error("Could not update alert status", { description: error.message });
      return;
    }
    await refreshSavedFields();
  };

  const refreshSavedFields = useCallback(async () => {
    const request = ++savedFieldsRequest.current;
    if (!user) {
      setSavedFields([]);
      setSavedAlerts([]);
      return;
    }
    // Clear the previous account's private field boundaries and alerts before loading.
    setSavedFields([]);
    setSavedAlerts([]);
    const { data: fields, error: fieldsError } = await supabase
      .from("satellite_fields")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });
    if (request !== savedFieldsRequest.current) return;
    if (fieldsError) {
      setSavedFields([]);
      setSavedAlerts([]);
      toast.error("Could not load monitored fields", { description: fieldsError.message });
      return;
    }
    setSavedFields(fields ?? []);
    if (fields?.length) {
      const { data: alerts, error: alertsError } = await supabase
        .from("satellite_field_alerts")
        .select("*")
        .in("field_id", fields.map((f) => f.id))
        .order("created_at", { ascending: false })
        .limit(20);
      if (request !== savedFieldsRequest.current) return;
      if (alertsError) {
        setSavedAlerts([]);
        toast.error("Could not load field alerts", { description: alertsError.message });
        return;
      }
      setSavedAlerts(alerts ?? []);
    } else {
      setSavedAlerts([]);
    }
  }, [user?.id]);

  useEffect(() => {
    void refreshSavedFields();
    if (!user) return;
    const channel = supabase
      .channel(`satellite-monitor-${user.id}-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "satellite_fields", filter: `user_id=eq.${user.id}` }, () => { void refreshSavedFields(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "satellite_field_alerts" }, () => { void refreshSavedFields(); })
      .subscribe();
    const interval = window.setInterval(() => { void refreshSavedFields(); }, 60000);
    const refresh = () => { void refreshSavedFields(); };
    window.addEventListener("online", refresh);
    return () => {
      savedFieldsRequest.current += 1;
      void supabase.removeChannel(channel);
      window.clearInterval(interval);
      window.removeEventListener("online", refresh);
    };
  }, [refreshSavedFields, user]);

  const handleCaptureGeoFeaturePoint = useCallback((point: GeoPoint) => {
    setGeoFeaturePoint(point);
    setCaptureGeoFeaturePoint(false);
    setMapCenter([point.lat, point.lon]);
    setMapZoom(17);
    toast.success("Map position selected", { description: `${point.lat.toFixed(6)}, ${point.lon.toFixed(6)}` });
  }, [user]);

  const handleSaveGeoFeature = async () => {
    if (!user) {
      toast.error("Sign in to save a shared map record.");
      return;
    }
    if (!geoFeatureName.trim() || !geoFeaturePoint) {
      toast.error("Enter a name and select a position on the map.");
      return;
    }
    setGeoFeatureSaving(true);
    try {
      const feature = await createGeoFeature({
        featureType: geoFeatureType,
        name: geoFeatureName.trim(),
        description: geoFeatureNotes.trim() || undefined,
        visibility: "private",
        geometry: toPointGeometry(geoFeaturePoint),
        properties: {
          registration_method: "manual_map_pin",
          source_context: "AgroClimate Satellite",
        },
        sourceName: "User-pinned location in AgroClimate Satellite",
        dataQuality: "unverified",
      });
      toast.success("Map record saved privately", { description: `${feature.name} · ${feature.feature_type}` });
      setGeoFeatureName("");
      setGeoFeatureNotes("");
      setGeoFeaturePoint(null);
      setCaptureGeoFeaturePoint(false);
    } catch (error) {
      toast.error("Could not save this map record", { description: error instanceof Error ? error.message : "Try again." });
    } finally {
      setGeoFeatureSaving(false);
    }
  };

  const handleInspectMapLocation = useCallback((point: GeoPoint, label: string) => {
    setMapCenter([point.lat, point.lon]);
    setMapZoom(15);
    setCurrentLocation({ ...point, label });
    setSearchQuery(label);
    setShowSearchResults(false);
  }, []);

  const handleMaritimeMapData = useCallback((events: MaritimeSosEvent[], positions: MaritimeMapPosition[]) => {
    setMaritimeEvents(events);
    setMaritimePositions(positions);
  }, []);

  const handleSelectPort = useCallback((port: PortSearchFeature) => {
    const label = `${port.name} · OpenStreetMap mapped port`;
    handleInspectMapLocation({ lat: port.lat, lon: port.lon }, label);
    toast.message(port.name, { description: "Mapped location only. Operational status, cargo capabilities and customs services are not verified." });
  }, [handleInspectMapLocation]);

  // Filtered Boards by Category
  const filteredBoards = useMemo(() => {
    if (activeCategory === "ALL") return STRATEGIC_BOARDS;
    return STRATEGIC_BOARDS.filter((b) => b.category === activeCategory);
  }, [activeCategory]);

  return (
    <div className="relative flex h-[calc(100vh-4rem)] w-full flex-col overflow-hidden bg-[#070b14] text-slate-100 font-sans selection:bg-amber-500 selection:text-black">
      {/* ─────────────────────────────────────────────────────────────
          TOP COMMAND & TELEMETRY BAR (Matching Attached Screenshot)
      ───────────────────────────────────────────────────────────── */}
      <header className="z-30 flex h-14 shrink-0 items-center justify-between border-b border-slate-800/80 bg-[#0a101f]/95 px-3 backdrop-blur-md">
        {/* Left: Mode Tabs & Back */}
        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-lg bg-slate-900/90 p-0.5 border border-slate-800">
            <button
              type="button"
              onClick={() => {
                setActiveMode("QUERY");
                setNavOpen(true);
              }}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-mono font-bold tracking-wider transition ${
                activeMode === "QUERY"
                  ? "bg-sky-600 text-white shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              &lt; QUERY
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveMode("TRACK");
              }}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-mono font-bold tracking-wider transition ${
                activeMode === "TRACK"
                  ? "bg-amber-500 text-slate-950 font-extrabold shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              TRACK
            </button>
          </div>

          <button
            type="button"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            className="flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900/60 px-2.5 py-1.5 text-xs font-mono text-slate-300 hover:bg-slate-800"
            title="Toggle Boards Dossier"
          >
            <span>BOARDS {STRATEGIC_BOARDS.length}</span>
            <ChevronDown className={`h-3 w-3 transition-transform ${sidebarOpen ? "rotate-180" : ""}`} />
          </button>
        </div>

        {/* Center: Strategic Layers Pill Bar */}
        <div className="hidden items-center gap-1.5 md:flex">
          <span className="text-[11px] font-mono uppercase tracking-widest text-slate-400 mr-1">LAYERS</span>
          {[
            { id: "ALL", label: "ALL", color: "bg-slate-400" },
            { id: "maritime", label: "maritime", color: "bg-sky-400" },
            { id: "commodity", label: "commodity", color: "bg-amber-400" },
            { id: "energy", label: "energy", color: "bg-rose-400" },
            { id: "battery", label: "battery", color: "bg-purple-400" },
            { id: "agriculture", label: "agriculture", color: "bg-emerald-400" },
          ].map((cat) => (
            <button
              key={cat.id}
              onClick={() => setActiveCategory(cat.id)}
              className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-mono transition border ${
                activeCategory === cat.id
                  ? "border-slate-500 bg-slate-800 text-white shadow-sm"
                  : "border-transparent bg-slate-900/50 text-slate-400 hover:text-slate-200 hover:bg-slate-800/60"
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${cat.color}`} />
              <span>{cat.label}</span>
            </button>
          ))}

          {/* Other Layers Basemap & Spectral Index Dropdown */}
          <div className="relative group ml-1">
            <button className="flex items-center gap-1 rounded-full border border-slate-800 bg-slate-900/70 px-2.5 py-1 text-[11px] font-mono text-slate-300 hover:border-slate-700">
              <span>OTHER LAYERS</span>
              <ChevronDown className="h-3 w-3 text-slate-400" />
            </button>
            <div className="absolute right-0 top-full mt-1 hidden w-56 rounded-lg border border-slate-800 bg-[#0b1325] p-2 shadow-2xl group-hover:block z-50">
              <div className="text-[10px] font-mono uppercase text-slate-400 px-2 py-1">Basemap Imagery</div>
              <button
                onClick={() => setBasemap("esri-satellite")}
                className={`w-full text-left px-2 py-1 text-xs rounded font-mono ${
                  basemap === "esri-satellite" ? "text-amber-400 bg-slate-800/80" : "text-slate-300 hover:bg-slate-800/40"
                }`}
              >
                Esri High-Res Satellite
              </button>
              <button
                onClick={() => setBasemap("tactical-dark")}
                className={`w-full text-left px-2 py-1 text-xs rounded font-mono ${
                  basemap === "tactical-dark" ? "text-amber-400 bg-slate-800/80" : "text-slate-300 hover:bg-slate-800/40"
                }`}
              >
                Tactical Deep Dark (AIS/SAR)
              </button>
              <button
                onClick={() => setBasemap("sentinel")}
                className={`w-full text-left px-2 py-1 text-xs rounded font-mono ${
                  basemap === "sentinel" ? "text-amber-400 bg-slate-800/80" : "text-slate-300 hover:bg-slate-800/40"
                }`}
              >
                Sentinel-2 STAC 10m
              </button>

              <div className="my-1 border-t border-slate-800" />
              <div className="text-[10px] font-mono uppercase text-slate-400 px-2 py-1">Spectral Indices</div>
              <button
                onClick={() => setImageryOverlay("ndvi")}
                className="w-full text-left px-2 py-1 text-xs rounded font-mono text-slate-300 hover:bg-slate-800/40 flex items-center justify-between"
              >
                <span>NDVI Crop Greenness</span>
                <span className="text-[10px] text-emerald-400">10m</span>
              </button>
              <button
                onClick={() => setImageryOverlay("ndmi")}
                className="w-full text-left px-2 py-1 text-xs rounded font-mono text-slate-300 hover:bg-slate-800/40 flex items-center justify-between"
              >
                <span>NDMI Canopy Moisture</span>
                <span className="text-[10px] text-sky-400">20m</span>
              </button>
              <button
                onClick={() => setImageryOverlay("ndwi")}
                className="w-full text-left px-2 py-1 text-xs rounded font-mono text-slate-300 hover:bg-slate-800/40 flex items-center justify-between"
              >
                <span>NDWI Surface Water</span>
                <span className="text-[10px] text-cyan-400">10m</span>
              </button>
              <button
                onClick={() => setImageryOverlay("nasa-true")}
                className="w-full text-left px-2 py-1 text-xs rounded font-mono text-slate-300 hover:bg-slate-800/40 flex items-center justify-between"
              >
                <span>NASA GIBS Global Day</span>
                <span className="text-[10px] text-slate-400">MODIS</span>
              </button>
            </div>
          </div>
        </div>

        {/* Right: Feed Status, Full Board, and Tools */}
        <div className="flex items-center gap-3">
          <div className="hidden lg:flex items-center gap-2 font-mono text-[10px] text-amber-300">
            <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1">STRATEGIC REFERENCE BOARD</span>
            <span className="text-slate-400">Illustrative board values are not verified live telemetry.</span>
          </div>

          <Button
            size="sm"
            variant="outline"
            onClick={() => setFullBoardModal(true)}
            className="hidden sm:flex h-8 gap-1 border-slate-700 bg-slate-900 text-xs font-mono text-slate-200 hover:bg-slate-800"
          >
            <Maximize2 className="h-3.5 w-3.5 text-amber-400" />
            <span>FULL BOARD VIEW</span>
          </Button>

          <Button size="sm" variant={geoFeaturePanelOpen ? "default" : "outline"}
            onClick={() => setGeoFeaturePanelOpen((open) => !open)}
            className={`h-8 gap-1.5 text-xs font-mono ${geoFeaturePanelOpen ? "bg-emerald-700 text-white" : "border-slate-700 bg-slate-900 text-slate-300"}`}>
            <MapPin className="h-3.5 w-3.5" /><span className="hidden sm:inline">Add location</span>
          </Button>

          <Button size="sm" variant={portsLayerEnabled ? "default" : "outline"}
            onClick={() => setPortsLayerEnabled((enabled) => !enabled)}
            className={`h-8 gap-1.5 text-xs font-mono ${portsLayerEnabled ? "bg-cyan-700 text-white" : "border-slate-700 bg-slate-900 text-slate-300"}`}
            title="Discover mapped ports in the current view">
            <Anchor className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Ports</span>
            {portsLayerEnabled && mappedPorts.length > 0 ? <span>{mappedPorts.length}</span> : null}
          </Button>

          {/* Navigation Route Toggle Button */}
          <Button
            size="sm"
            variant={navOpen ? "default" : "outline"}
            onClick={() => setNavOpen(!navOpen)}
            className={`h-8 gap-1.5 text-xs font-mono ${
              navOpen ? "bg-sky-600 text-white" : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
            }`}
          >
            <Navigation className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Directions</span>
          </Button>

          {/* Field Boundary Drawing Toggle */}
          <Button
            size="sm"
            variant={drawing ? "destructive" : "outline"}
            onClick={() => {
              setDrawing(!drawing);
              setNavPickMode(null);
            }}
            className="h-8 gap-1 text-xs font-mono border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
          >
            <Ruler className="h-3.5 w-3.5 text-amber-400" />
            <span className="hidden sm:inline">{drawing ? "Stop" : "Draw field"}</span>
          </Button>

          {/* Alerts Bell */}
          <button
            type="button"
            onClick={() => setAlertsDrawerOpen(true)}
            className="relative rounded-md border border-slate-800 bg-slate-900/80 p-2 text-slate-300 hover:text-white hover:bg-slate-800"
            title="Satellite Alerts"
          >
            <Bell className="h-4 w-4" />
            {savedAlerts.length > 0 && (
              <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-rose-500 text-[9px] font-bold text-white">
                {savedAlerts.length}
              </span>
            )}
          </button>
        </div>
      </header>

      {/* ─────────────────────────────────────────────────────────────
          MAIN WORKSPACE GRID (Left Dossier, Center Map, Right HUD)
      ───────────────────────────────────────────────────────────── */}
      <div className="relative flex flex-1 overflow-hidden">
        {/* ── LEFT INTELLIGENCE DOSSIER DRAWER (Collapsible) ── */}
        <aside
          className={`z-20 flex h-full flex-col border-r border-slate-800/80 bg-[#080d1a]/95 backdrop-blur-md transition-all duration-300 ${
            sidebarOpen ? "w-80 lg:w-96" : "w-0 -translate-x-full border-r-0 overflow-hidden"
          }`}
        >
          {/* Top Board Title & Esc */}
          <div className="border-b border-slate-800/80 p-3.5">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                className="flex items-center gap-1.5 text-xs font-mono text-slate-400 hover:text-white"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>GLOBAL VIEW ESC</span>
              </button>
              {activeBoard.beta && (
                <Badge variant="outline" className="border-amber-500/50 bg-amber-500/10 text-[10px] text-amber-400 font-mono">
                  BETA
                </Badge>
              )}
            </div>

            <h1 className="mt-2 font-mono text-sm font-bold text-amber-400 leading-snug">
              {activeBoard.title}
            </h1>
            <p className="mt-1.5 text-xs text-slate-300 leading-relaxed font-sans line-clamp-3">
              {activeBoard.summary}
            </p>

            <div className="mt-3 rounded-md bg-slate-900/80 p-2.5 border border-slate-800 text-[11px] leading-relaxed">
              <div className="flex items-center justify-between text-slate-400 font-mono text-[10px] uppercase">
                <span>REGIONAL READ &mdash; DESCRIPTIVE, NOT A FORECAST</span>
                {activeBoard.staleDays && (
                  <span className="text-amber-500 font-bold">STALE {activeBoard.staleDays}d</span>
                )}
              </div>
              <p className="mt-1 text-slate-300">{activeBoard.regionalRead}</p>
            </div>

            <p className="mt-2 text-[10px] leading-relaxed text-amber-300/80">Strategic-board metrics are reference values, not verified live telemetry. Field observations display their own source and acquisition dates.</p>

            {/* Badges */}
            <div className="mt-3 flex flex-wrap gap-1.5">
              {activeBoard.statusBadges.map((badge, idx) => (
                <span
                  key={idx}
                  className="rounded border border-slate-700 bg-slate-800/60 px-2 py-0.5 font-mono text-[10px] text-slate-300"
                >
                  {badge}
                </span>
              ))}
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto">
          <div className="border-b border-slate-800/80 p-3">
            <div className="flex items-center gap-2 text-xs font-mono font-bold text-sky-300"><Sparkles className="h-4 w-4" /> DIPA SATELLITE INTELLIGENCE</div>
            <p className="mt-1 text-[10px] leading-relaxed text-slate-400">Ask about the selected location or field. Dipa receives available coordinates, imagery date and measured field indices, and must identify missing evidence.</p>
            <form onSubmit={(event) => void handleAskDipa(event)} className="mt-2 space-y-2">
              <Input value={dipaQuestion} onChange={(event) => setDipaQuestion(event.target.value)} placeholder="Ask Dipa about this location…" className="h-9 border-slate-700 bg-slate-900 text-xs text-slate-100 placeholder:text-slate-500" disabled={dipaLoading} />
              <Button type="submit" size="sm" disabled={!dipaQuestion.trim() || dipaLoading} className="w-full h-8 bg-sky-700 hover:bg-sky-600 text-xs">
                {dipaLoading ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-2 h-3.5 w-3.5" />}
                {dipaLoading ? "Analyzing…" : "Ask Dipa"}
              </Button>
            </form>
            {dipaAnswer && <div className="mt-2 rounded-md border border-sky-900/70 bg-sky-950/30 p-2.5 text-[11px] leading-relaxed text-slate-200 whitespace-pre-wrap">{dipaAnswer}</div>}
          </div>

          {geoFeaturePanelOpen && (
            <div className="border-b border-slate-800/80 p-3 space-y-2">
              <div className="flex items-center gap-2 text-xs font-mono font-bold text-emerald-300">
                <MapPin className="h-4 w-4" /> REGISTER A SHARED MAP RECORD
              </div>
              <p className="text-[10px] leading-relaxed text-slate-400">Pin an actual location, such as a warehouse, silo, cold store, buyer, supplier, port, pickup or delivery point. New records are private and marked unverified until evidence is attached.</p>
              <select value={geoFeatureType} onChange={(event) => setGeoFeatureType(event.target.value as GeoFeatureType)}
                className="h-9 w-full rounded-md border border-slate-700 bg-slate-900 px-2 text-xs text-slate-100">
                <option value="warehouse">Warehouse</option>
                <option value="silo">Silo</option>
                <option value="cold_store">Cold store</option>
                <option value="collection_centre">Collection centre</option>
                <option value="processing_facility">Processing facility</option>
                <option value="buyer">Buyer location</option>
                <option value="supplier">Supplier location</option>
                <option value="port">Port / harbour</option>
                <option value="pickup_point">Pickup point</option>
                <option value="delivery_point">Delivery point</option>
                <option value="water_source">Water source</option>
                <option value="road_hazard">Road hazard</option>
                <option value="drone_observation">Aerial observation point</option>
                <option value="other">Other</option>
              </select>
              <Input value={geoFeatureName} onChange={(event) => setGeoFeatureName(event.target.value)}
                placeholder="Record name" className="h-9 border-slate-700 bg-slate-900 text-xs text-slate-100" />
              <Input value={geoFeatureNotes} onChange={(event) => setGeoFeatureNotes(event.target.value)}
                placeholder="Description / reference (optional)" className="h-9 border-slate-700 bg-slate-900 text-xs text-slate-100" />
              <Button size="sm" variant={captureGeoFeaturePoint ? "destructive" : "outline"} className="w-full h-8 border-slate-700 bg-slate-900 text-xs"
                onClick={() => { setCaptureGeoFeaturePoint((value) => !value); setDrawing(false); setNavPickMode(null); }}>
                {captureGeoFeaturePoint ? "Cancel map selection" : geoFeaturePoint ? "Choose another map position" : "Pick exact position on map"}
              </Button>
              {geoFeaturePoint && (
                <div className="rounded border border-slate-700 bg-slate-900 p-2 text-[10px] text-slate-300">
                  Selected {geoFeaturePoint.lat.toFixed(6)}, {geoFeaturePoint.lon.toFixed(6)}
                </div>
              )}
              <Button size="sm" onClick={() => void handleSaveGeoFeature()} disabled={geoFeatureSaving || !geoFeatureName.trim() || !geoFeaturePoint} className="w-full h-8 bg-emerald-700 hover:bg-emerald-600 text-xs">
                {geoFeatureSaving ? "Saving private record…" : "Save to shared geospatial registry"}
              </Button>
            </div>
          )}

          <LandSuitabilityPanel
            point={suitabilityPoint}
            pointLabel={fieldPoints.length >= 3 ? "Drawn field centroid · climate point screen" : currentLocation.label}
            fieldGeometry={suitabilityGeometry}
            fieldAreaHa={fieldPoints.length >= 3 ? fieldArea : undefined}
          />

          <div className="border-b border-slate-800/80 p-3">
            <Button size="sm" variant="outline" className="w-full h-8 border-slate-700 bg-slate-900 text-xs"
              onClick={() => setMaritimePanelOpen((open) => !open)}>
              <Anchor className="mr-2 h-3.5 w-3.5" /> {maritimePanelOpen ? "Hide maritime safety" : "Open maritime safety & rescue"}
            </Button>
          </div>
          {maritimePanelOpen && (
            <div className="border-b border-slate-800/80 p-2">
              <MaritimeSafetyPanel onInspectLocation={handleInspectMapLocation} onMapDataChange={handleMaritimeMapData} />
            </div>
          )}

          {/* Monitored Corridors & Boards List */}
          <div className="p-2 space-y-1.5 scrollbar-thin scrollbar-thumb-slate-800">
            <div className="px-2 py-1 text-[10px] font-mono uppercase tracking-wider text-slate-400">
              Strategic Reference Boards ({filteredBoards.length})
            </div>
            {filteredBoards.map((board) => {
              const isSelected = board.id === selectedBoardId;
              return (
                <button
                  key={board.id}
                  type="button"
                  onClick={() => handleSelectBoard(board)}
                  className={`w-full rounded-lg border p-2.5 text-left transition ${
                    isSelected
                      ? "border-amber-500/80 bg-amber-500/10 shadow-sm"
                      : "border-slate-800/80 bg-slate-900/40 hover:bg-slate-800/50 hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-slate-200 line-clamp-1">
                      {board.title.split("—")[0]}
                    </span>
                    <span className="shrink-0 font-mono text-xs font-bold text-amber-400 tabular-nums">
                      {board.currentStatMetric} {board.currentStatValue.split(" ")[0]}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400 font-mono">
                    <span className="capitalize">{board.category}</span>
                    <span>{board.stations.length} stations</span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Bottom GPS Location Strip */}
          <div className="border-t border-slate-800/80 p-3 bg-slate-950/60 flex items-center justify-between text-xs font-mono">
            <div className="truncate text-slate-400">
              <span className="text-slate-500">Center:</span> {mapCenter[0].toFixed(3)}, {mapCenter[1].toFixed(3)}
            </div>
            <button
              onClick={locateMe}
              className="flex items-center gap-1 text-sky-400 hover:text-sky-300"
              title="My current location"
            >
              <LocateFixed className="h-3.5 w-3.5" />
              <span>GPS</span>
            </button>
          </div>
          </div>
        </aside>

        {/* ── CENTER MAP VIEWPORT (Satellite, Intel HUD, Google Earth Search & Navigation) ── */}
        <main className="relative flex-1 h-full w-full bg-[#050913]">
          {/* Map Container */}
          <MapContainer
            center={mapCenter}
            zoom={mapZoom}
            maxZoom={22}
            scrollWheelZoom
            preferCanvas
            zoomControl={false}
            className={`h-full w-full ${navPickMode ? "nav-point-picking" : ""}` }
          >
            {/* Basemap Tiles */}
            <TileLayer
              key={basemap}
              url={BASEMAP_TILES[basemap].url}
              attribution={BASEMAP_TILES[basemap].attribution}
              maxZoom={22}
              maxNativeZoom={BASEMAP_TILES[basemap].maxZoom}
              updateWhenIdle
              keepBuffer={3}
            />

            {/* Hybrid Labels/Roads Overlay if Hybrid selected */}
            {basemap === "hybrid" && (
              <TileLayer
                url="https://{s}.basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}{r}.png"
                attribution="&copy; OpenStreetMap &copy; CARTO"
                maxZoom={22}
                maxNativeZoom={19}
              />
            )}

            {/* NASA GIBS Context Layer if active */}
            {isNasa && (
              <TileLayer
                key={nasaUrl}
                url={nasaUrl}
                maxZoom={9}
                attribution='Imagery: &copy; <a href="https://earthdata.nasa.gov/">NASA GIBS / Earthdata</a>'
              />
            )}

            {/* Sentinel-2 TiTiler Real Tile Overlay */}
            {basemap === "sentinel" && tileTemplate && (
              <TileLayer
                key={tileTemplate}
                url={tileTemplate}
                maxZoom={18}
                attribution='Sentinel-2 data: AWS Open Data / TiTiler'
              />
            )}

            {/* Map Camera Controller */}
            <MapCameraController center={mapCenter} zoom={mapZoom} />

            {/* Zoom, north-up and scale controls */}
            <SatelliteMapControls />
            <SatelliteRiskLayer onEvidence={setWeatherEvidence} interactive={!navPickMode} />
            <ScaleControl position="bottomleft" imperial={false} />

            {/* Route Bounds Controller */}
            <RouteBoundsController route={routeData} />

            {/* Map Interaction Events */}
            <MapEventsHandler
              drawing={drawing}
              navPickMode={navPickMode}
              captureFeature={captureGeoFeaturePoint}
              onCaptureFeaturePoint={handleCaptureGeoFeaturePoint}
              onMapClick={(point) => {
                setFieldPoints((prev) => [...prev, point]);
                setFieldStats({});
              }}
              onSample={(point) => void inspectPoint(point)}
              onPickNavPoint={(point) => void handlePickNavPoint(point)}
            />

            <GeoFeaturesMapLayer onSelect={handleInspectMapLocation} interactive={!navPickMode} />
            <PortsMapLayer enabled={portsLayerEnabled} onResults={setMappedPorts} onSelect={handleSelectPort} interactive={!navPickMode} />
            {maritimeEvents.map((event) => (
              <CircleMarker key={`maritime-sos-${event.id}`} center={[event.lat, event.lon]} interactive={!navPickMode}
                radius={event.status === "BROADCAST" ? 10 : 8}
                pathOptions={{ color: event.status === "BROADCAST" ? "#fb7185" : "#f59e0b", weight: 2, fillColor: event.status === "BROADCAST" ? "#be123c" : "#b45309", fillOpacity: 0.85 }}>
                <Popup>
                  <strong>Maritime emergency · {event.status}</strong>
                  <div>{event.vessel_id}</div>
                  <div>{new Date(event.created_at).toLocaleString()}</div>
                  <div className="text-amber-700">Map marker only. Rescue response status is shown in the Maritime Safety panel.</div>
                </Popup>
              </CircleMarker>
            ))}
            {maritimePositions.map((position) => (
              <CircleMarker key={`vessel-location-${position.vesselId}`} center={[position.point.lat, position.point.lon]} radius={7} interactive={!navPickMode}
                pathOptions={{ color: "#38bdf8", weight: 2, fillColor: "#0369a1", fillOpacity: 0.9 }}>
                <Popup>
                  <strong>{position.vesselName}</strong>
                  <div>Recorded GPS position · {new Date(position.capturedAt).toLocaleString()}</div>
                </Popup>
              </CircleMarker>
            ))}

            {/* Strategic Corridor & Stations Overlay (Attached Image) */}
            <StrategicCorridorOverlay
              corridorLine={activeBoard.corridorLine}
              stations={activeBoard.stations}
              selectedStationId={selectedStationId}
              onSelectStation={handleSelectStation}
              interactive={!navPickMode}
            />

            {/* Real-time Navigation Route Overlay */}
            <NavigationRouteOverlay
              route={routeData}
              startPoint={navStartPoint ? [navStartPoint.lat, navStartPoint.lon] : null}
              endPoint={navEndPoint ? [navEndPoint.lat, navEndPoint.lon] : null}
              simulatedPosition={liveGpsPosition ? [liveGpsPosition.lat, liveGpsPosition.lon] : null}
              simulatedHeading={liveGpsHeading}
            />

            {/* Drawn Field Boundaries */}
            {fieldPoints.length > 0 && (
              <Polygon
                positions={fieldPoints.map((pt): [number, number] => [pt.lat, pt.lon])}
                pathOptions={{
                  color: "#f59e0b",
                  fillColor: "#f59e0b",
                  weight: 2,
                  fillOpacity: 0.2,
                  dashArray: "4 4",
                }}
              />
            )}
            {fieldPoints.map((pt, idx) => (
              <Marker
                key={`field-pt-${idx}`}
                position={[pt.lat, pt.lon]}
                icon={L.divIcon({
                  className: "field-corner-pin",
                  html: `<div style="width:10px;height:10px;border-radius:50%;background:#f59e0b;border:2px solid white;box-shadow:0 0 6px #f59e0b;"></div>`,
                  iconSize: [10, 10],
                  iconAnchor: [5, 5],
                })}
              />
            ))}

            {/* Monitored Saved Fields Boundaries from Database */}
            {savedFields
              .filter((f) => f.monitoring_enabled)
              .map((field) => (
                <GeoJSON
                  key={field.id}
                  data={field.field_geojson as unknown as GeoJSON.GeoJsonObject}
                  style={{ color: "#10b981", weight: 2, fillOpacity: 0.12, dashArray: "5 4" }}
                />
              ))}
          </MapContainer>

          {/* ── GOOGLE EARTH SEARCH BAR (Floating Top-Left) ── */}
          <div className="absolute left-4 top-4 z-[400] w-80 sm:w-96">
            <div className="relative flex items-center rounded-lg border border-slate-700/80 bg-[#0a1122]/95 shadow-2xl backdrop-blur-md">
              <Search className="absolute left-3 h-4 w-4 text-sky-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onFocus={() => searchResults.length > 0 && setShowSearchResults(true)}
                placeholder="Search globally: farm, port, city, facility or coordinates…"
                className="h-10 w-full rounded-lg bg-transparent pl-9 pr-16 text-xs text-slate-100 placeholder:text-slate-400 focus:outline-none font-mono"
              />
              <div className="absolute right-2 flex items-center gap-1">
                {searching && <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />}
                <button
                  type="button"
                  onClick={locateMe}
                  className="rounded p-1 text-slate-400 hover:text-white"
                  title="My GPS location"
                >
                  <Crosshair className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Autocomplete Dropdown */}
            {showSearchResults && searchResults.length > 0 && (
              <div className="mt-1 max-h-64 overflow-y-auto rounded-lg border border-slate-800 bg-[#0a1122]/98 p-1.5 shadow-2xl backdrop-blur-md">
                {searchResults.map((item) => (
                  <button
                    key={item.placeId}
                    type="button"
                    onClick={() => handleSelectSearchResult(item)}
                    className="flex w-full items-start gap-2 rounded-md p-2 text-left hover:bg-slate-800/80 transition"
                  >
                    <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-slate-200">{item.name}</p>
                      <p className="truncate text-[10px] text-slate-400 font-mono">{item.displayName}</p>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* ── REAL-TIME NAVIGATION / DIRECTIONS PANEL (Floating) ── */}
          {navOpen && (
            <div className="absolute left-4 top-16 z-[400] w-80 sm:w-96 rounded-xl border border-slate-700/80 bg-[#090f1f]/95 p-3.5 shadow-2xl backdrop-blur-md text-xs font-mono">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="flex items-center gap-1.5 font-bold text-sky-400">
                  <Navigation className="h-4 w-4" />
                  ROAD ROUTING & DIRECTIONS
                </span>
                <button
                  onClick={() => setNavOpen(false)}
                  className="rounded p-1 text-slate-400 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              {offlineRouteInfo && (
                <div className="mt-2 rounded border border-amber-700/40 bg-amber-950/20 p-2 text-[10px] leading-relaxed text-amber-100">
                  Cached road route · saved {routeCacheAgeMinutes(offlineRouteInfo)} minutes ago. This is not a live route, traffic update or confirmation that the road remains passable.
                </div>
              )}
              {routingError && <div className="mt-2 rounded border border-rose-800/50 bg-rose-950/30 p-2 text-[10px] text-rose-200">{routingError}</div>}

              {/* Mode Selector */}
              <div className="mt-2.5 grid grid-cols-4 gap-1 rounded-md bg-slate-900/90 p-1 border border-slate-800">
                {[
                  { id: "freight", label: "Freight", icon: Truck },
                  { id: "driving", label: "Auto", icon: Navigation },
                  { id: "tractor", label: "Tractor", icon: Sprout },
                  { id: "walking", label: "Walk", icon: Compass },
                ].map((m) => {
                  const Icon = m.icon;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => { setTravelMode(m.id as TravelMode); setRouteData(null); setOfflineRouteInfo(null); setIsNavigating(false); }}
                      className={`flex flex-col items-center gap-0.5 rounded py-1 text-[10px] transition ${
                        travelMode === m.id
                          ? "bg-sky-600 text-white font-bold"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{m.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Origin & Destination inputs */}
              <div className="mt-3 space-y-2">
                <div className="flex items-center gap-1.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-600 font-bold text-white text-[10px]">
                    A
                  </span>
                  <input
                    type="text"
                    value={navStartText}
                    onChange={(e) => { navPickRequestRef.current += 1; setNavStartText(e.target.value); setNavStartPoint(null); setRouteStartSuggestions([]); setRouteData(null); setOfflineRouteInfo(null); setIsNavigating(false); }}
                    placeholder="Origin, GPS or map point"
                    className="h-8 flex-1 rounded border border-slate-800 bg-slate-900/90 px-2 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none"
                  />
                  <button type="button" onClick={handleSetGpsOrigin} title="Use current device GPS as origin" className="rounded px-2 py-1 text-[10px] border border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200">GPS</button>
                  <button
                    type="button"
                    onClick={() => setNavPickMode(navPickMode === "start" ? null : "start")}
                    className={`rounded px-2 py-1 text-[10px] border ${
                      navPickMode === "start"
                        ? "border-amber-500 bg-amber-500/20 text-amber-300"
                        : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {navPickMode === "start" ? "Click map…" : "Pick on map"}
                  </button>
                </div>
                {routeStartSuggestions.length > 0 && (
                  <div className="ml-6 max-h-32 overflow-y-auto rounded border border-slate-700 bg-slate-950">
                    {routeStartSuggestions.map((result) => (
                      <button key={result.placeId} type="button" onClick={() => chooseRouteSuggestion(result, "start")} className="block w-full border-b border-slate-800 p-2 text-left hover:bg-slate-800">
                        <span className="block font-semibold text-slate-200">{result.name}</span>
                        <span className="block text-[10px] text-slate-400">{result.displayName}</span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-1.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-rose-600 font-bold text-white text-[10px]">
                    B
                  </span>
                  <input
                    type="text"
                    value={navEndText}
                    onChange={(e) => { navPickRequestRef.current += 1; setNavEndText(e.target.value); setNavEndPoint(null); setRouteEndSuggestions([]); setRouteData(null); setOfflineRouteInfo(null); setIsNavigating(false); }}
                    placeholder="Destination or click 'Pick on map'"
                    className="h-8 flex-1 rounded border border-slate-800 bg-slate-900/90 px-2 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setNavPickMode(navPickMode === "end" ? null : "end")}
                    className={`rounded px-2 py-1 text-[10px] border ${
                      navPickMode === "end"
                        ? "border-amber-500 bg-amber-500/20 text-amber-300"
                        : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {navPickMode === "end" ? "Click map…" : "Pick on map"}
                  </button>
                </div>
                {routeEndSuggestions.length > 0 && (
                  <div className="ml-6 max-h-32 overflow-y-auto rounded border border-slate-700 bg-slate-950">
                    {routeEndSuggestions.map((result) => (
                      <button key={result.placeId} type="button" onClick={() => chooseRouteSuggestion(result, "end")} className="block w-full border-b border-slate-800 p-2 text-left hover:bg-slate-800">
                        <span className="block font-semibold text-slate-200">{result.name}</span>
                        <span className="block text-[10px] text-slate-400">{result.displayName}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {navPickMode && (
                <div className="mt-2 rounded border border-amber-500/50 bg-amber-500/10 p-2 text-[10px] text-amber-100">
                  Tap an unobstructed point on the map to set the {navPickMode === "start" ? "origin (A)" : "destination (B)"}. Existing map markers are temporarily non-interactive so the map receives your click.
                  <button type="button" onClick={() => setNavPickMode(null)} className="ml-2 underline">Cancel</button>
                </div>
              )}
              {/* Action Buttons */}
              <div className="mt-3 flex gap-2">
                <Button size="sm" onClick={handleCalculateRoute} disabled={routingLoading || (!navStartPoint && !navStartText.trim()) || (!navEndPoint && !navEndText.trim())} className="flex-1 bg-sky-600 hover:bg-sky-500 text-white font-mono text-xs h-8 gap-1">
                  {routingLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Navigation className="h-3.5 w-3.5" />}
                  Calculate Road Route
                </Button>
                {routeData && (
                  <Button size="sm" variant="outline" onClick={isNavigating ? () => setIsNavigating(false) : handleStartGpsNavigation} disabled={routingLoading} className="border-slate-700 bg-slate-900 text-xs font-mono text-emerald-400 hover:bg-slate-800 h-8 gap-1">
                    {routingLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className={isNavigating ? "text-amber-400 animate-pulse" : ""} />}
                    <span>{isNavigating ? "Stop GPS" : "Start GPS Navigation"}</span>
                  </Button>
                )}
              </div>
              {routeData && (
                <div className="mt-3 rounded-lg border border-slate-800 bg-slate-950/70 p-2.5">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-1.5">
                    <div>
                      <span className="text-base font-bold text-emerald-400 tabular-nums">{routeData.distanceKm.toFixed(2)} km</span>
                      <span className="ml-2 text-slate-400">Routing estimate · {routeData.durationMinutes} min</span>
                    </div>
                    {isNavigating && liveGpsPosition && liveGpsSpeedKmh !== null && <Badge className="bg-emerald-500/20 text-emerald-400 border-emerald-500/40 text-[10px]">{liveGpsSpeedKmh.toFixed(0)} km/h GPS</Badge>}
                  </div>
                  <p className="mt-2 text-[10px] text-amber-200">Traffic is not included. Road conditions, closures and turn restrictions are not verified by this route service.</p>
                  {routeData.modeNote && <p className="mt-1 text-[10px] text-amber-200">{routeData.modeNote}</p>}
                  {isNavigating && (
                    <div className="mt-2 rounded border border-emerald-700/50 bg-emerald-950/30 p-2 text-[10px] text-emerald-100">
                      <div className="font-bold">LIVE DEVICE GPS</div>
                      {liveGpsAccuracy !== null ? <div>GPS accuracy ±{Math.round(liveGpsAccuracy)} m</div> : <div>Waiting for GPS accuracy…</div>}
                      {routeProgress && <div>{routeProgress.remainingDistanceKm.toFixed(2)} km remaining · {routeProgress.progressPercent.toFixed(0)}% along planned route</div>}
                      {gpsError && <div className="mt-1 text-amber-200">{gpsError}</div>}
                      {!gpsError && routeData.steps[activeRouteStepIndex] && <div className="mt-1"><strong>Next:</strong> {routeData.steps[activeRouteStepIndex].instruction}</div>}
                      {liveGpsPosition && routeProgress && routeProgress.distanceFromRouteMeters > 80 && <Button size="sm" variant="outline" className="mt-2 h-7 text-[10px]" onClick={handleStartGpsNavigation}>Recalculate from GPS</Button>}
                    </div>
                  )}
                  {!isNavigating && gpsError && <p className="mt-2 text-[10px] text-amber-200">{gpsError}</p>}
                  <p className="mt-2 text-[10px] text-slate-500">Routing source: {routeData.provider} · traffic-aware: no</p>
                  <div className="mt-2 max-h-36 overflow-y-auto space-y-1.5 pr-1 scrollbar-thin">
                    {routeData.steps.map((step, idx) => (
                      <div key={idx} className={`flex items-start justify-between text-[10px] p-1 rounded ${idx === activeRouteStepIndex ? "bg-slate-800 text-amber-300 font-bold" : "text-slate-400"}`}>
                        <span className="line-clamp-2">{idx + 1}. {step.instruction}</span>
                        <span className="shrink-0 tabular-nums text-slate-500 ml-2">{(step.distanceMeters / 1000).toFixed(2)} km</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ── DRAWING MODE HUD BANNER ── */}
          {drawing && (
            <div className="absolute left-1/2 top-4 -translate-x-1/2 z-[400] flex items-center gap-3 rounded-lg border border-amber-500/80 bg-[#0c1427]/95 px-4 py-2 font-mono text-xs shadow-2xl backdrop-blur-md">
              <span className="flex items-center gap-1.5 text-amber-400 font-bold">
                <Ruler className="h-4 w-4" />
                Click map to draw boundary ({fieldPoints.length} points &bull; {fieldArea.toFixed(2)} ha)
              </span>
              <Button
                size="sm"
                onClick={runFieldAnalysis}
                disabled={fieldPoints.length < 3 || analysisLoading}
                className="h-7 bg-amber-500 text-black hover:bg-amber-400 text-xs font-bold"
              >
                {analysisLoading ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
                Analyse Sentinel Indices
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={saveMonitoredField}
                disabled={fieldPoints.length < 3 || savingMonitoredField}
                className="h-7 text-xs"
              >
                {savingMonitoredField ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
                Save monitored field
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setFieldPoints([])}
                className="h-7 text-xs text-slate-400 hover:text-white"
              >
                Clear
              </Button>
            </div>
          )}

          {/* ── MAP ZOOM & COMPASS HUD CONTROLS (Floating Top Right) ── */}
          <div className="absolute right-4 top-4 z-[400] flex flex-col gap-1.5">
            <button
              onClick={() => setMapZoom((z) => Math.min(22, z + 1))}
              className="flex h-8 w-8 items-center justify-center rounded-md border border-slate-700 bg-slate-900/90 text-slate-200 hover:bg-slate-800 shadow"
              title="Zoom In"
            >
              <Plus className="h-4 w-4" />
            </button>
            <button
              onClick={() => setMapZoom((z) => Math.max(2, z - 1))}
              className="flex h-8 w-8 items-center justify-center rounded-md border border-slate-700 bg-slate-900/90 text-slate-200 hover:bg-slate-800 shadow"
              title="Zoom Out"
            >
              <Minus className="h-4 w-4" />
            </button>
            <button
              onClick={() => {
                setMapCenter(activeBoard.center);
                setMapZoom(activeBoard.zoom);
              }}
              className="flex h-8 w-8 items-center justify-center rounded-md border border-slate-700 bg-slate-900/90 text-sky-400 hover:bg-slate-800 shadow"
              title="Reset Corridor View"
            >
              <Compass className="h-4 w-4" />
            </button>
            <button
              onClick={() => setTelemetryOpen(!telemetryOpen)}
              className="flex h-8 w-8 items-center justify-center rounded-md border border-slate-700 bg-slate-900/90 text-amber-400 hover:bg-slate-800 shadow"
              title="Toggle Telemetry Cards"
            >
              <Sliders className="h-4 w-4" />
            </button>
          </div>

          {portsLayerEnabled && (
            <div className="absolute left-4 bottom-16 z-[400] rounded-md border border-cyan-800/60 bg-[#071827]/95 px-3 py-2 text-[10px] text-cyan-100 shadow-xl">
              {mappedPorts.length} mapped port feature(s) in view · OpenStreetMap · status and cargo capability unverified
            </div>
          )}

          {/* ── BOTTOM MAP LEGEND STRIP (Faithful to Screenshot) ── */}
          <div className="absolute bottom-3 left-4 z-[400] hidden sm:flex items-center gap-4 rounded-md border border-slate-800/80 bg-[#09101f]/90 px-3 py-1.5 font-mono text-[10px] text-slate-400 backdrop-blur-md">
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 border border-slate-400" />
              stock &mdash; level
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full border border-sky-400" />
              flow &mdash; rate
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-4 bg-sky-400" />
              corridor &mdash; charted lane
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-3 border-b border-dashed border-slate-400" />
              anchorage spur
            </span>
            <span className="flex items-center gap-1.5 text-amber-400">
              <span>&#9733;</span>
              selected
            </span>
          </div>

          {/* ── RIGHT TELEMETRY HUD & TIME-SERIES CARDS (Floating over Map) ── */}
          {telemetryOpen && (
            <aside className="absolute right-4 bottom-4 top-16 z-[400] flex w-80 sm:w-96 flex-col gap-2.5 pointer-events-none">
              {/* Primary Telemetry Card (Screenshot: Bab el-Mandeb gate) */}
              <div className="pointer-events-auto rounded-xl border border-slate-700/80 bg-[#090f1e]/96 p-4 shadow-2xl backdrop-blur-md font-mono">
                <div className="flex items-start justify-between">
                  <div>
                    <h2 className="text-sm font-bold text-slate-100">{selectedStation.name}</h2>
                    <p className="text-[10px] uppercase text-slate-400">{activeBoard.currentStatSub}</p>
                  </div>
                  <Badge
                    variant="outline"
                    className={`text-[10px] uppercase font-mono ${
                      selectedStation.deltaType === "up"
                        ? "border-emerald-500/40 text-emerald-400 bg-emerald-500/10"
                        : "border-rose-500/40 text-rose-400 bg-rose-500/10"
                    }`}
                  >
                    {selectedStation.status}
                  </Badge>
                </div>

                {/* Big Primary Metric */}
                <div className="mt-3 flex items-baseline gap-2">
                  <span className="text-3xl font-extrabold text-amber-400 tabular-nums">
                    {selectedStation.metricValue}
                  </span>
                  <span className="text-xs text-slate-400">{activeBoard.timeframeUnit}</span>
                  <span
                    className={`ml-auto text-xs font-bold ${
                      selectedStation.deltaType === "up" ? "text-emerald-400" : "text-rose-400"
                    }`}
                  >
                    {selectedStation.delta}
                  </span>
                </div>

                {/* Time-Series Trend Chart (Observed vs Rolling Average with Reference Band) */}
                <div className="mt-3 h-36 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartData} margin={{ top: 5, right: 0, left: -25, bottom: 0 }}>
                      <defs>
                        <linearGradient id="bandGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#38bdf8" stopOpacity={0.2} />
                          <stop offset="95%" stopColor="#38bdf8" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <XAxis
                        dataKey="date"
                        stroke="#475569"
                        fontSize={9}
                        tickLine={false}
                        interval="preserveStartEnd"
                      />
                      <YAxis stroke="#475569" fontSize={9} tickLine={false} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#070d1a",
                          borderColor: "#334155",
                          borderRadius: "6px",
                          fontSize: "11px",
                          fontFamily: "monospace",
                        }}
                      />
                      {/* Confidence spread band */}
                      <Area
                        type="monotone"
                        dataKey="upperBand"
                        stroke="none"
                        fill="url(#bandGrad)"
                      />
                      {/* Observed daily counts line */}
                      <Line
                        type="monotone"
                        dataKey="observed"
                        stroke="#f1f5f9"
                        strokeWidth={1.5}
                        dot={false}
                        activeDot={{ r: 4, fill: "#f59e0b" }}
                      />
                      {/* 7-day rolling average line */}
                      <Line
                        type="monotone"
                        dataKey="average7d"
                        stroke="#38bdf8"
                        strokeWidth={1.5}
                        strokeDasharray="3 3"
                        dot={false}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>

                {/* Time Range Selector & Legend */}
                <div className="mt-2 flex items-center justify-between border-t border-slate-800/80 pt-2 text-[10px] text-slate-400">
                  <div className="flex items-center gap-3">
                    <span className="flex items-center gap-1">
                      <span className="h-1.5 w-1.5 rounded-full bg-slate-100" /> observed
                    </span>
                    <span className="flex items-center gap-1 text-sky-400">
                      <span className="h-1.5 w-1.5 rounded-full bg-sky-400" /> average (7d)
                    </span>
                  </div>

                  <div className="flex items-center gap-1">
                    {(["30d", "90d", "1y"] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setChartRange(r)}
                        className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                          chartRange === r
                            ? "bg-amber-500 text-slate-950"
                            : "bg-slate-900 text-slate-400 hover:text-white"
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>

                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setFullBoardModal(true)}
                  className="mt-3 w-full border-slate-800 bg-slate-900/60 text-xs font-mono text-slate-300 hover:bg-slate-800"
                >
                  FULL BOARD VIEW
                </Button>
              </div>

              {/* Secondary Station Mini-Cards Grid (Screenshot Lower Right) */}
              <div className="pointer-events-auto grid grid-cols-2 sm:grid-cols-3 gap-2">
                {activeBoard.stations.slice(0, 3).map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => handleSelectStation(st)}
                    className={`rounded-lg border p-2 text-left font-mono transition backdrop-blur-md ${
                      st.id === selectedStationId
                        ? "border-amber-500 bg-[#0e172a]/95 text-white"
                        : "border-slate-800/90 bg-[#090f1d]/90 text-slate-300 hover:border-slate-700"
                    }`}
                  >
                    <p className="truncate text-[10px] font-bold text-slate-200">{st.name}</p>
                    <div className="mt-1 flex items-baseline justify-between text-[11px]">
                      <span className="font-bold text-amber-400">{st.metricValue}</span>
                      <span className={`text-[9px] ${st.deltaType === "up" ? "text-emerald-400" : "text-rose-400"}`}>
                        {st.delta}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[9px] text-slate-500">{st.sensor}</p>
                  </button>
                ))}
              </div>

              {/* Field Spectral Stats summary if analysis was run */}
              {fieldStats.ndvi && (
                <div className="pointer-events-auto rounded-xl border border-emerald-500/40 bg-[#09151e]/96 p-3 shadow-2xl backdrop-blur-md font-mono text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-emerald-400 flex items-center gap-1">
                      <Sprout className="h-3.5 w-3.5" />
                      FIELD SPECTRAL INDICES
                    </span>
                    <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-300">
                      {fieldArea.toFixed(2)} ha
                    </Badge>
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-1.5 text-center">
                    <div className="rounded bg-slate-900/60 p-1 border border-slate-800">
                      <div className="text-[10px] text-slate-400">NDVI</div>
                      <div className="text-sm font-bold text-emerald-400">{fieldStats.ndvi.mean?.toFixed(3) ?? "—"}</div>
                    </div>
                    <div className="rounded bg-slate-900/60 p-1 border border-slate-800">
                      <div className="text-[10px] text-slate-400">NDMI</div>
                      <div className="text-sm font-bold text-sky-400">{fieldStats.ndmi?.mean?.toFixed(3) ?? "—"}</div>
                    </div>
                    <div className="rounded bg-slate-900/60 p-1 border border-slate-800">
                      <div className="text-[10px] text-slate-400">NDWI</div>
                      <div className="text-sm font-bold text-cyan-400">{fieldStats.ndwi?.mean?.toFixed(3) ?? "—"}</div>
                    </div>
                  </div>
                </div>
              )}
              {sample && (
                <div className="pointer-events-auto rounded-xl border border-sky-500/40 bg-[#081421]/96 p-3 shadow-2xl backdrop-blur-md font-mono text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-sky-300 flex items-center gap-1"><MapPin className="h-3.5 w-3.5" /> SELECTED MAP POINT</span>
                    <button type="button" onClick={() => { setSample(null); setSampleError(""); }} className="text-slate-400 hover:text-white" aria-label="Clear selected point"><X className="h-3.5 w-3.5" /></button>
                  </div>
                  <p className="mt-1 text-slate-200">{currentLocation.label}</p>
                  <p className="text-[10px] text-slate-500">{sample.point.lat.toFixed(6)}, {sample.point.lon.toFixed(6)}</p>
                  {sampleLoading && <p className="mt-2 text-sky-200">Sampling Sentinel-2 pixels at this coordinate…</p>}
                  {sampleError && <p role="status" className="mt-2 text-rose-300">{sampleError}</p>}
                  {selectedScene && basemap === "sentinel" && !isNasa ? (
                    <div className="mt-2 grid grid-cols-3 gap-1.5 text-center">
                      {(["ndvi", "ndmi", "ndwi"] as const).map(index => (
                        <div key={index} className="rounded border border-slate-800 bg-slate-900/60 p-1">
                          <div className="text-[10px] uppercase text-slate-400">{index}</div>
                          <div className="font-bold text-slate-100">{sample.values[index] === undefined ? "—" : sample.values[index] === null ? "No valid pixel" : sample.values[index]!.toFixed(3)}</div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-2 text-slate-400">Point selected. To sample NDVI, NDMI and NDWI, switch to the Sentinel-2 layer and select a dated scene with valid coverage. Weather screening uses this selected point.</p>
                  )}
                  {selectedScene && <p className="mt-2 text-[10px] text-slate-500">Scene acquired {new Date(selectedScene.acquiredAt).toLocaleString()} · cloud cover {selectedScene.cloudCover === null ? "unknown" : selectedScene.cloudCover + "%"} · {selectedScene.platform}</p>}
                  <p className="mt-1 text-[10px] text-slate-500">Satellite pixel values are scene-date observations, not live crop readings.</p>
                </div>
              )}
            </aside>
          )}
        </main>
      </div>

      {/* ─────────────────────────────────────────────────────────────
          FULL BOARD VIEW MATRIX MODAL
      ───────────────────────────────────────────────────────────── */}
      {fullBoardModal && (
        <div className="fixed inset-0 z-[600] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="relative max-h-[85vh] w-full max-w-4xl overflow-hidden rounded-2xl border border-slate-700 bg-[#0a1122] shadow-2xl font-mono text-xs">
            <div className="flex items-center justify-between border-b border-slate-800 p-4">
              <div>
                <h3 className="text-base font-bold text-amber-400">{activeBoard.title}</h3>
                <p className="text-xs text-slate-400">Illustrative station registry and reference values</p>
              </div>
              <button
                onClick={() => setFullBoardModal(false)}
                className="rounded-lg border border-slate-800 p-1.5 text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[60vh] overflow-y-auto p-4 space-y-4">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400 text-[11px] uppercase">
                    <th className="py-2">Station / Node</th>
                    <th className="py-2">Measurement</th>
                    <th className="py-2">Delta</th>
                    <th className="py-2">Sensor</th>
                    <th className="py-2">Observed</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {activeBoard.stations.map((st) => (
                    <tr
                      key={st.id}
                      onClick={() => {
                        handleSelectStation(st);
                        setFullBoardModal(false);
                      }}
                      className="cursor-pointer hover:bg-slate-800/50 transition"
                    >
                      <td className="py-2.5 font-bold text-slate-200">
                        {st.name}
                        <div className="text-[10px] text-slate-500 font-normal">{st.subLabel}</div>
                      </td>
                      <td className="py-2.5 font-bold text-amber-400">{st.metricLabel}</td>
                      <td
                        className={`py-2.5 font-bold ${
                          st.deltaType === "up" ? "text-emerald-400" : "text-rose-400"
                        }`}
                      >
                        {st.delta}
                      </td>
                      <td className="py-2.5 text-sky-400">{st.sensor}</td>
                      <td className="py-2.5 text-slate-400">{st.sensorDate}</td>
                      <td className="py-2.5">
                        <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] uppercase text-slate-300">
                          {st.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between border-t border-slate-800 p-3 bg-slate-950/80 text-[11px] text-slate-400">
              <span>Feed timestamp: 2026-07-31 &bull; Settlement: daily confirmed passes</span>
              <Button size="sm" onClick={() => setFullBoardModal(false)} className="bg-amber-500 text-black">
                Close
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ─────────────────────────────────────────────────────────────
          SATELLITE ALERTS DRAWER
      ───────────────────────────────────────────────────────────── */}
      {alertsDrawerOpen && (
        <div className="fixed inset-0 z-[600] flex justify-end bg-black/70 backdrop-blur-sm">
          <div className="relative h-full w-full max-w-md border-l border-slate-800 bg-[#090f1e] p-4 font-mono shadow-2xl overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <span className="flex items-center gap-2 font-bold text-amber-400 text-sm">
                <Bell className="h-4 w-4" />
                SATELLITE FIELD ALERTS ({savedAlerts.length})
              </span>
              <button
                onClick={() => setAlertsDrawerOpen(false)}
                className="rounded p-1 text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-5">
              <section>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-200">MONITORED FIELDS ({savedFields.length})</span>
                </div>
                {savedFields.length === 0 ? (
                  <p className="text-xs text-slate-400">No saved field boundaries yet. Draw a field on the map and choose “Save monitored field”.</p>
                ) : (
                  <div className="space-y-2">
                    {savedFields.map((field) => (
                      <div key={field.id} className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-slate-200">{field.name}</span>
                          <Badge variant={field.monitoring_enabled ? "default" : "outline"}>
                            {field.monitoring_enabled ? "Monitoring on" : "Paused"}
                          </Badge>
                        </div>
                        <p className="mt-1 text-[10px] text-slate-400">
                          {field.crop_type || "Crop not specified"} · {Number(field.area_hectares).toFixed(2)} ha
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          <Button size="sm" variant="outline" onClick={() => void setFieldMonitoring(field, !field.monitoring_enabled)}>
                            {field.monitoring_enabled ? "Pause" : "Resume"}
                          </Button>
                          <Button size="sm" variant="destructive" onClick={() => void deleteMonitoredField(field)}>
                            Delete field
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
              <section>
                <span className="text-xs font-bold text-amber-400">FIELD ALERTS ({savedAlerts.length})</span>
              {savedAlerts.length === 0 ? (
                <p className="text-xs text-slate-400 py-6 text-center">
                  No automated crop alerts recorded yet. Monitor a field boundary to establish an NDVI historical baseline.
                </p>
              ) : (
                savedAlerts.map((alert) => (
                  <div key={alert.id} className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-200">{alert.title}</span>
                      <Badge
                        variant={alert.severity === "high" ? "destructive" : "secondary"}
                        className="text-[10px]"
                      >
                        {alert.severity}
                      </Badge>
                    </div>
                    <p className="mt-1 text-slate-300 text-[11px] leading-relaxed">{alert.message}</p>
                    <div className="mt-2 text-[10px] text-slate-500">
                      Date: {new Date(alert.captured_at).toLocaleDateString()} &bull; Status: {alert.status}
                    </div>
                    {alert.status !== "resolved" && (
                      <div className="mt-2 flex gap-2">
                        {alert.status === "open" && (
                          <Button size="sm" variant="outline" onClick={() => void updateSatelliteAlertStatus(alert, "acknowledged")}>Acknowledge</Button>
                        )}
                        <Button size="sm" variant="outline" onClick={() => void updateSatelliteAlertStatus(alert, "resolved")}>Resolve</Button>
                      </div>
                    )}
                  </div>
                ))
              )}
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
