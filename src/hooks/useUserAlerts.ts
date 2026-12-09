import { useState, useEffect, useCallback, useMemo } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Alert } from "@/data/mock-data";
import { WeatherDay } from "@/data/mock-data";
import { getActiveProvider } from "@/lib/aiProviders/registry";
import { AIAlertAdvisory } from "@/lib/aiProviders/index";
import { weatherIsCurrent } from "@/lib/weatherAvailability";

interface UserAlertState {
  alert_id: string;
  is_read: boolean;
  is_dismissed: boolean;
}

export type AlertLifecycleState = "active" | "acknowledged" | "in_mitigation" | "resolved" | "dismissed";

export interface AlertMitigationPlan {
  action: string;
  assignee?: string;
  notes?: string;
  startedAt?: string;
  resolvedAt?: string;
}

export interface AlertAuditEntry {
  timestamp: string;
  event: string;
  actor: string;
}

export interface EnrichedAlert extends Alert {
  isRead: boolean;
  isDismissed: boolean;
  isAiBacked?: boolean;
  lifecycleState: AlertLifecycleState;
  mitigationPlan?: AlertMitigationPlan;
  auditLog: AlertAuditEntry[];
  lineage: {
    source: string;
    confidence: number | null;
    method: string;
  };
}

function dateKey() {
  return new Date().toISOString().slice(0, 10);
}

function createAlertId(prefix: string, location: string, date: string) {
  const loc = location.replace(/[^a-zA-Z]/g, "").slice(0, 12).toLowerCase();
  return `${prefix}-${loc}-${date}`;
}

function weatherEvidenceFingerprint(forecast: WeatherDay[]): string {
  const evidence = forecast.slice(0, 3).map((day) => [
    day.tempHigh, day.tempLow, day.rainProb, day.rainMm,
    day.humidity, day.wind, day.weatherCode,
  ].join(":")).join("|");
  let hash = 2166136261;
  for (let i = 0; i < evidence.length; i++) {
    hash ^= evidence.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

// Generate multi-domain alerts from real weather data
function generateWeatherAlerts(forecast: WeatherDay[], location: string): Alert[] {
  const alerts: Alert[] = [];
  if (!forecast.length) return alerts;
  const today = forecast[0];
  const rain = typeof today.rainProb === "number" ? today.rainProb : null;
  const humidity = typeof today.humidity === "number" ? today.humidity : null;
  const wind = typeof today.wind === "number" ? today.wind : null;
  const temp = typeof today.tempHigh === "number" ? today.tempHigh : null;
  const dk = dateKey() + "-" + weatherEvidenceFingerprint(forecast);
  const timeStr = "Based on latest provider weather feed";

  if (rain !== null && rain > 60) alerts.push({
    id: createAlertId("weather-rain", location, dk), type: "warning", title: "Heavy Rain Alert",
    message: `${rain}% rain probability in ${location}. Prepare drainage and protect stored harvest.`,
    time: timeStr, read: false,
  });
  if (temp !== null && temp > 36) alerts.push({
    id: createAlertId("weather-heat", location, dk), type: "danger", title: "Extreme Heat Warning",
    message: `Forecast temperatures reaching ${temp}°C in ${location}. Irrigate early morning or late evening.`,
    time: timeStr, read: false,
  });
  if (wind !== null && wind > 30) alerts.push({
    id: createAlertId("weather-wind", location, dk), type: "danger", title: "High Wind Warning",
    message: `Forecast wind speeds of ${wind} km/h in ${location}. Secure structures and avoid aerial spraying.`,
    time: timeStr, read: false,
  });
  if (humidity !== null && humidity > 80 && ((rain !== null && rain > 30) || (temp !== null && temp > 25))) alerts.push({
    id: createAlertId("crop-fungal", location, dk), type: "warning", title: "Crop Fungal Disease Conditions",
    message: `Provider humidity reading of ${humidity}% with warm or wet forecast conditions in ${location} may favour fungal disease. This is a risk signal, not a diagnosis.`,
    time: timeStr, read: false,
  });
  if (temp !== null && temp > 34 && rain !== null && rain < 20) alerts.push({
    id: createAlertId("crop-wilt", location, dk), type: "warning", title: "Crop Heat and Dry-Weather Stress",
    message: `Forecast heat of ${temp}°C with ${rain}% rain probability in ${location}. Check field soil moisture before deciding on irrigation.`,
    time: timeStr, read: false,
  });
  if (temp !== null && temp > 35) alerts.push({
    id: createAlertId("livestock-heat", location, dk), type: "danger", title: "Livestock Heat Stress Conditions",
    message: `${temp}°C forecast high in ${location}. Provide shade and reliable drinking water; monitor animals for heat stress.`,
    time: timeStr, read: false,
  });
  if (wind !== null && wind > 25 && rain !== null && rain > 40) alerts.push({
    id: createAlertId("livestock-shelter", location, dk), type: "warning", title: "Livestock Shelter Advisory",
    message: `Forecast wind (${wind} km/h) and rain probability (${rain}%) indicate potentially unsettled weather in ${location}. Check shelter and secure enclosures.`,
    time: timeStr, read: false,
  });
  if (humidity !== null && humidity < 30 && temp !== null && temp > 32) alerts.push({
    id: createAlertId("env-fire", location, dk), type: "danger", title: "Dry and Hot Weather Conditions",
    message: `Provider humidity reading of ${humidity}% and forecast heat of ${temp}°C in ${location}. Avoid open burning and monitor official fire warnings.`,
    time: timeStr, read: false,
  });
  const rainValues = forecast.slice(0, 5).map(day => day.rainProb).filter((value): value is number => typeof value === "number");
  if (rainValues.length >= 3) {
    const avgRain = rainValues.reduce((sum, value) => sum + value, 0) / rainValues.length;
    if (avgRain < 15) alerts.push({
      id: createAlertId("env-drought", location, dk), type: "info", title: "Low Rain Probability Outlook",
      message: `The available ${rainValues.length}-day forecast averages ${Math.round(avgRain)}% daily rain probability in ${location}. Check soil moisture and local water availability before irrigation planning.`,
      time: timeStr, read: false,
    });
  }
  if ((wind !== null && wind > 25) || (rain !== null && rain > 50)) alerts.push({
    id: createAlertId("flight-nofly", location, dk), type: "warning", title: "Weather Caution for Aerial Operations",
    message: `Forecast wind/rain conditions in ${location} may affect drone operations. Check the aircraft limits and current aviation weather before flight.`,
    time: timeStr, read: false,
  });
  if (rain !== null && rain > 25 && rain < 60 && temp !== null && temp < 35 && temp > 20) alerts.push({
    id: createAlertId("crop-planting", location, dk), type: "info", title: "Moderate Rain Probability Outlook",
    message: `The forecast shows ${rain}% rain probability and ${temp}°C maximum temperature in ${location}. Check field soil moisture, crop and planting guidance before planting.`,
    time: timeStr, read: false,
  });
  return alerts;
}

export function useUserAlerts(forecast?: WeatherDay[], location?: string) {
  const { user } = useAuth();
  const [alertStates, setAlertStates] = useState<UserAlertState[]>([]);
  const [loading, setLoading] = useState(true);

  const [aiAdvisory, setAiAdvisory] = useState<AIAlertAdvisory[] | null>(null);
  const [isAiLoading, setIsAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const fetchAiAdvisory = useCallback(async () => {
    // Never generate or display an advisory from cached, stale, sample, or undated weather.
    if (!forecast?.length || !location || !weatherIsCurrent(forecast)) {
      setAiAdvisory(null);
      setAiError(null);
      setIsAiLoading(false);
      return;
    }

    setIsAiLoading(true);
    setAiError(null);
    setAiAdvisory(null);
    try {
      const provider = getActiveProvider();
      const data = await provider.generateAlertsAdvisory(location, forecast);
      if (!Array.isArray(data) || data.length === 0) {
        throw new Error("Dipa returned no evidence-based advisory for the current weather observation.");
      }
      setAiAdvisory(data);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Dipa weather analysis is unavailable.";
      console.warn("Dipa weather advisory unavailable; no synthetic advisory will be substituted:", err);
      setAiAdvisory(null);
      setAiError(message);
    } finally {
      setIsAiLoading(false);
    }
  }, [forecast, location]);

  useEffect(() => {
    fetchAiAdvisory();
  }, [fetchAiAdvisory]);

  // Fetch user's alert states from DB
  useEffect(() => {
    if (!user) { setLoading(false); return; }
    const fetchStates = async () => {
      const { data } = await supabase
        .from("user_alerts")
        .select("alert_id, is_read, is_dismissed")
        .eq("user_id", user.id);
      if (data) setAlertStates(data);
      setLoading(false);
    };
    fetchStates();
  }, [user]);

  // Request browser notification permission
  useEffect(() => {
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      Notification.requestPermission();
    }
  }, []);

  // Send browser notifications for critical unread alerts
  useEffect(() => {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    if (!forecast || !location) return;

    if (!weatherIsCurrent(forecast)) return;
    const dynamicAlerts = generateWeatherAlerts(forecast, location);
    const critical = dynamicAlerts.filter(a => a.type === "danger");
    const notifiedKey = "agroclimate_weather_notifications";
    let notified: string[] = [];
    try { notified = JSON.parse(localStorage.getItem(notifiedKey) || "[]"); } catch { notified = []; }
    const newlyNotified: string[] = [];
    critical.forEach(a => {
      const state = alertStates.find(s => s.alert_id === a.id);
      if (!state?.is_read && !state?.is_dismissed && !notified.includes(a.id)) {
        try {
          new Notification(a.title, { body: a.message, icon: "/placeholder.svg" });
          newlyNotified.push(a.id);
        } catch {}
      }
    });
    if (newlyNotified.length) {
      try { localStorage.setItem(notifiedKey, JSON.stringify([...notified, ...newlyNotified].slice(-200))); } catch {}
    }
  }, [forecast, location, alertStates]);

  // SMS broadcasts remain disabled. Loading alerts must never initiate a broadcast;
  // recipient consent, regional targeting and delivery controls belong server-side.

  const getState = (alertId: string) =>
    alertStates.find((s) => s.alert_id === alertId);

  const dynamicAlerts = forecast && weatherIsCurrent(forecast)
    ? generateWeatherAlerts(forecast, location || "Your area")
    : [];

  // Fetch disaster_alerts from DB
  const [dbAlerts, setDbAlerts] = useState<Alert[]>([]);
  useEffect(() => {
    if (!user) {
      setDbAlerts([]);
      return;
    }

    let mounted = true;

    const fetchDisasterAlerts = async () => {
      const { data } = await supabase
        .from("disaster_alerts")
        .select("*")
        .eq("active", true)
        .order("created_at", { ascending: false })
        .limit(10);

      if (!mounted || !data) return;

      setDbAlerts(
        data.map((a) => ({
          id: a.id,
          type: a.severity === "critical" ? "danger" as const : "warning" as const,
          title: a.title,
          message: a.description || "",
          time: new Date(a.created_at).toLocaleString(),
          read: false,
        }))
      );
    };

    fetchDisasterAlerts();

    const channel = supabase
      .channel("user-alerts-disaster-stream")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "disaster_alerts" },
        () => {
          fetchDisasterAlerts();
        }
      )
      .subscribe();

    return () => {
      mounted = false;
      supabase.removeChannel(channel);
    };
  }, [user]);

  const aiAlerts = useMemo(() => {
    if (!aiAdvisory || !forecast?.length || !weatherIsCurrent(forecast)) return [];
    const list: Alert[] = [];
    aiAdvisory.forEach((adv) => {
      adv.proactiveAlerts.forEach((pa, idx) => {
        list.push({
          id: `ai-alert-${adv.category}-${idx}-${dateKey()}-${weatherEvidenceFingerprint(forecast || [])}`,
          type: pa.type,
          title: pa.title,
          message: pa.message,
          time: "Real-time Advisory",
          read: false,
          isAiBacked: true,
        } as any);
      });
    });
    return list;
  }, [aiAdvisory, forecast]);

  const allAlerts = [...aiAlerts, ...dynamicAlerts, ...dbAlerts];

  const enrichedAlerts: EnrichedAlert[] = allAlerts.map((a) => {
    const state = getState(a.id);
    const isDismissed = state?.is_dismissed ?? false;
    const isRead = state?.is_read ?? a.read;

    let lifecycleState: AlertLifecycleState = "active";
    if (isDismissed) lifecycleState = "dismissed";
    else if (isRead) lifecycleState = "acknowledged";

    const isAi = (a as any).isAiBacked;
    const isWeatherDerived = /^(weather|crop|livestock|env|flight)-/.test(a.id);
    const lineage = {
      source: isAi
        ? "Dipa AI analysis using Tomorrow.io weather data"
        : isWeatherDerived
          ? "Tomorrow.io weather API + AgroClimate rules"
          : "AgroClimate disaster alert record",
      confidence: null,
      method: isAi
        ? "AI interpretation of supplied weather evidence; not independently calibrated"
        : isWeatherDerived
          ? "Explicit thresholds applied to dated provider values"
          : "External or administrator-issued alert record",
    };

    const auditLog: AlertAuditEntry[] = [
      { timestamp: a.time || "Just now", event: "Alert Generated & Delivered", actor: "System" },
    ];
    if (isRead) {
      auditLog.push({ timestamp: "Recently", event: "Alert Acknowledged / Read", actor: "User" });
    }

    return {
      ...a,
      isRead,
      isDismissed,
      isAiBacked: isAi,
      lifecycleState,
      auditLog,
      lineage,
    };
  });

  const visibleAlerts = enrichedAlerts.filter((a) => !a.isDismissed);
  const unreadAlerts = visibleAlerts.filter((a) => !a.isRead);

  // Record real-time per-user delivered events (one row per alert per day)
  useEffect(() => {
    if (!user || visibleAlerts.length === 0) return;
    const dk = dateKey();
    const seenKey = `agy_alert_delivered_${user.id}_${dk}`;
    const seen: string[] = JSON.parse(localStorage.getItem(seenKey) || "[]");
    const newOnes = visibleAlerts.filter(a => !seen.includes(a.id));
    if (newOnes.length === 0) return;
    const rows = newOnes.map(a => ({
      user_id: user.id,
      alert_id: a.id,
      alert_type: a.type,
      severity: a.type === "danger" ? "critical" : a.type === "warning" ? "warning" : "info",
      event: "delivered",
    }));
    supabase.from("user_alert_events").insert(rows).then(() => {
      localStorage.setItem(seenKey, JSON.stringify([...seen, ...newOnes.map(a => a.id)]));
    });
  }, [user, visibleAlerts.map(a => a.id).join(",")]);


  const upsertState = useCallback(async (alertId: string, updates: Partial<UserAlertState>) => {
    if (!user) return;
    const existing = alertStates.find(s => s.alert_id === alertId);
    if (existing) {
      await supabase
        .from("user_alerts")
        .update(updates)
        .eq("user_id", user.id)
        .eq("alert_id", alertId);
    } else {
      await supabase
        .from("user_alerts")
        .insert({ user_id: user.id, alert_id: alertId, is_read: false, is_dismissed: false, ...updates });
    }
    setAlertStates((prev) => {
      const idx = prev.findIndex((s) => s.alert_id === alertId);
      const base = idx >= 0 ? prev[idx] : { alert_id: alertId, is_read: false, is_dismissed: false };
      const updated = { ...base, ...updates };
      return idx >= 0 ? prev.map((s, i) => (i === idx ? updated : s)) : [...prev, updated];
    });
  }, [user, alertStates]);

  const markRead = useCallback(async (alertId: string) => {
    await upsertState(alertId, { is_read: true });
    if (user) {
      const a = visibleAlerts.find(x => x.id === alertId);
      await supabase.from("user_alert_events").insert({
        user_id: user.id, alert_id: alertId, alert_type: a?.type,
        severity: a?.type === "danger" ? "critical" : a?.type === "warning" ? "warning" : "info",
        event: "opened",
      });
    }
  }, [upsertState, user, visibleAlerts]);
  const dismiss = useCallback((alertId: string) => upsertState(alertId, { is_dismissed: true }), [upsertState]);
  const markUnread = useCallback((alertId: string) => upsertState(alertId, { is_read: false }), [upsertState]);

  // Delete: remove from DB entirely
  const deleteAlert = useCallback(async (alertId: string) => {
    if (!user) return;
    await supabase.from("user_alerts").delete().eq("user_id", user.id).eq("alert_id", alertId);
    // Also dismiss locally so it vanishes immediately
    setAlertStates(prev => {
      const idx = prev.findIndex(s => s.alert_id === alertId);
      if (idx >= 0) {
        return prev.map((s, i) => i === idx ? { ...s, is_dismissed: true } : s);
      }
      return [...prev, { alert_id: alertId, is_read: true, is_dismissed: true }];
    });
  }, [user]);

  return {
    alerts: visibleAlerts,
    unreadAlerts,
    loading: loading || isAiLoading,
    isAiLoading,
    aiAdvisory,
    aiError,
    refreshAiAdvisory: () => fetchAiAdvisory(),
    markRead,
    dismiss,
    markUnread,
    deleteAlert
  };
}
