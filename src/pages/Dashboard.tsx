import { TodayWeather, ForecastRow } from "@/components/WeatherCard";
import { CropCalendarView } from "@/components/CropCalendarView";
import { AdvisoryCard } from "@/components/AdvisoryCard";
import { AgroClimateIntelligence, ForecastTimestamp } from "@/components/AgroClimateIntelligence";
import { cropCalendars } from "@/data/mock-data";
import { MapPin, ChevronRight, Wifi, WifiOff, Loader2, ShieldCheck, Package, ArrowRight, RefreshCw, Calendar, CloudSun } from "lucide-react";
import { Link } from "react-router-dom";
import { useWeather } from "@/hooks/useWeather";
import { useAuth } from "@/hooks/useAuth";
import { useGeolocation } from "@/hooks/useGeolocation";
import { useProfile } from "@/hooks/useProfile";
import { useUserAlerts } from "@/hooks/useUserAlerts";
import { Button } from "@/components/ui/button";
import { DashboardHeaderMenu } from "@/components/DashboardHeaderMenu";

export default function Dashboard() {
  const { position, loading: geoLoading, retry: retryLocation } = useGeolocation();
  const { forecast, usableForecast, loading: weatherLoading, isLive, lastUpdated, observedAt, source, refresh, error: weatherError } = useWeather(position.lat, position.lon);
  const { user } = useAuth();
  const { profile } = useProfile();
  const { unreadAlerts, alerts, markRead, dismiss, deleteAlert } = useUserAlerts(usableForecast, position.locationName);

  const displayName = profile?.display_name || user?.email?.split("@")[0] || "Farmer";

  const dynamicAdvisory = {
    crop: "Your crops",
    region: position.locationName || "Your area",
    action: getDynamicAction(forecast[0]),
    detail: getDynamicDetail(forecast[0], position.locationName),
    urgency: getDynamicUrgency(forecast[0]),
  };

  return (
    <div className="p-4 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header with menu */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">Akwaaba, {displayName} 👋</h1>
          <div className="flex items-center gap-2 text-sm text-muted-foreground mt-0.5">
            <MapPin className="h-3.5 w-3.5" />
            {geoLoading ? (
              <span className="flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" /> Detecting location…</span>
            ) : position.districtVerified ? (
              <span>{position.locationName}</span>
            ) : (
              <span className="text-warning">District not confirmed</span>
            )}
            {!position.districtVerified ? (
              <span className="flex items-center gap-1 text-warning text-xs"><WifiOff className="h-3 w-3" /> Location unverified</span>
            ) : isLive ? (
              <span className="flex items-center gap-1 text-success text-xs"><Wifi className="h-3 w-3" /> Live</span>
            ) : source === "cache" ? (
              <span className="flex items-center gap-1 text-warning text-xs"><WifiOff className="h-3 w-3" /> Cached data</span>
            ) : (
              <span className="flex items-center gap-1 text-warning text-xs"><WifiOff className="h-3 w-3" /> Weather unavailable</span>
            )}
          </div>
        </div>
        <DashboardHeaderMenu
          unreadCount={unreadAlerts.length}
          alerts={alerts}
          onMarkRead={markRead}
          onDelete={deleteAlert}
        />
      </div>

      {!geoLoading && !position.districtVerified && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning/40 bg-warning/5 p-3 text-sm">
          <span>{position.error || "AgroClimate needs a precise GPS fix and a confirmed administrative district before showing local weather."}</span>
          <Button size="sm" variant="outline" onClick={retryLocation}>Retry location</Button>
        </div>
      )}
      {weatherError && <p role="status" className="text-sm text-warning">{weatherError}</p>}
      {/* AgroClimate Intelligence Summary Banner */}
      <AgroClimateIntelligence
        forecast={usableForecast}
        location={position.locationName}
        isLive={isLive}
        loading={weatherLoading}
        observedAt={observedAt}
        lastUpdated={lastUpdated}
      />

      {/* Side-by-Side Grid: Today's Weather, 7-Day Forecast, and Crop Calendar */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* Block 1: Today's Weather */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-bold flex items-center gap-2 text-base">
              <CloudSun className="h-4 w-4 text-primary" />
              Today's Weather
            </h2>
          </div>
          {usableForecast[0] ? (
            <TodayWeather weather={usableForecast[0]} />
          ) : (
            <div className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">
              A verified current weather observation is unavailable. Cached or partial data is not being presented as current weather. Refresh when the provider connection is restored.
            </div>
          )}
          {usableForecast[0] && <AdvisoryCard {...dynamicAdvisory} />}
        </section>

        {/* Block 2: 7-Day Forecast */}
        <section className="bg-card rounded-xl border p-5 shadow-sm space-y-3">
          <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-3">
            <div>
              <h2 className="font-bold text-base">7-Day Forecast</h2>
              <p className="text-xs text-muted-foreground">
                {isLive ? "Live provider forecast" : source === "cache" ? "Cached forecast · not current" : "Waiting for live provider data"} · {lastUpdated ? lastUpdated.toLocaleString() : "no successful update"}
              </p>
            </div>
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="icon" onClick={refresh} disabled={weatherLoading} aria-label="Refresh weather">
                <RefreshCw className={`h-4 w-4 ${weatherLoading ? "animate-spin" : ""}`} />
              </Button>
              <Button asChild variant="ghost" size="sm">
                <Link to="/weather">Details <ChevronRight className="h-4 w-4" /></Link>
              </Button>
            </div>
          </div>
          <div className="max-h-[460px] overflow-y-auto pr-1 space-y-1">
            {forecast.length === 0 ? (
              <p className="py-6 text-sm text-muted-foreground">No current forecast is available.</p>
            ) : (
              forecast.slice(0, 7).map((day, index) => (
                <div key={`${day.isoDate ?? day.date}-${index}`} className="border-b border-border last:border-0 py-2">
                  <ForecastRow day={day} />
                  <div className="pt-1"><ForecastTimestamp day={day} /></div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Block 3: Crop Calendar */}
        <section className="bg-card rounded-xl border p-5 shadow-sm space-y-3">
          <div className="flex items-center justify-between border-b border-border/50 pb-3">
            <h2 className="font-bold text-base flex items-center gap-2">
              <Calendar className="h-4 w-4 text-primary" />
              Crop Calendar
            </h2>
          </div>
          <div className="pt-1">
            <CropCalendarView calendar={cropCalendars[0]} />
          </div>
        </section>
      </div>

      {/* Secondary Row: Dipa Advisory, Quick Hub Tools, and Alerts */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 items-start">
        {/* Produce & Safety & Agro Inventory */}
        <section className="space-y-4">
          <h2 className="font-bold text-base">⚡ Quick Hub Tools</h2>
          <div className="grid grid-cols-1 gap-4">
            {/* Produce & Safety */}
            <div className="bg-card rounded-xl p-4 shadow-sm border border-border/40">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-primary" />
                  <h3 className="font-bold text-sm">Produce & Safety</h3>
                </div>
                <Link to="/produce-safety" className="text-xs text-primary font-medium hover:underline">
                  Verify Batch
                </Link>
              </div>
              <p className="text-[11px] text-muted-foreground mb-3">
                Quality, residue & safety verification for produce batches.
              </p>
              <Link to="/produce-safety">
                <Button size="sm" variant="outline" className="w-full text-xs h-8 border-primary/20">
                  Open Safety Hub <ArrowRight className="h-3 w-3 ml-2" />
                </Button>
              </Link>
            </div>

            {/* Agro Inventory */}
            <div className="bg-card rounded-xl p-4 shadow-sm border border-border/40">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                  <Package className="h-4 w-4 text-primary" />
                  <h3 className="font-bold text-sm">Agro Inventory</h3>
                </div>
                <Link to="/inventory" className="text-xs text-primary font-medium hover:underline">
                  Manage
                </Link>
              </div>
              <p className="text-[11px] text-muted-foreground mb-3">
                Track seeds, fertilizers, and equipment stock levels.
              </p>
              <Link to="/inventory">
                <Button size="sm" variant="outline" className="w-full text-xs h-8 border-primary/20">
                  Open Inventory <ArrowRight className="h-3 w-3 ml-2" />
                </Button>
              </Link>
            </div>
          </div>
        </section>

        {/* Alerts & System Center */}
        <section className="space-y-4">
          <h2 className="font-bold text-base">🔔 Actions & Alerts</h2>
          <div className="bg-card rounded-xl p-5 border shadow-sm space-y-3">
            <p className="text-xs text-muted-foreground">
              Stay informed with real-time weather advisories, pest alerts, and harvest notifications.
            </p>
            <Button asChild variant="default" className="w-full">
              <Link to="/alerts">Open Alerts Centre <ChevronRight className="h-4 w-4 ml-1" /></Link>
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
}

// Helper functions (remain unchanged)
function getDynamicAction(weather: any): string {
  if (!weather) return "Check crops";
  if (typeof weather.rainProb === "number" && weather.rainProb > 60) return "Prepare drainage";
  return "Inspect fields";
}

function getDynamicDetail(weather: any, location: string): string {
  return `Conditions in ${location}: ${weather?.description || 'updated'}.`;
}

function getDynamicUrgency(weather: any): "high" | "medium" | "low" {
  return "low";
}
