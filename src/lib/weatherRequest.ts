import { supabase } from "@/integrations/supabase/client";

type WeatherResult = {
  data: any | null;
  error: { message?: string } | null;
};

type WeatherFailure = {
  code: string;
  message: string;
  retryAt: number;
};

const pending = new Map<string, Promise<WeatherResult>>();
const activeRetries = new Map<string, WeatherFailure>();
const DEFAULT_COOLDOWN_MS = 60_000;

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
}

function unavailable(failure: WeatherFailure): WeatherResult {
  return {
    data: {
      status: "unavailable",
      code: failure.code,
      message: failure.message,
      retryAt: new Date(failure.retryAt).toISOString(),
    },
    error: null,
  };
}

function rememberFailure(key: string, code: string, message: string, requestedRetryAt?: unknown): WeatherResult {
  const parsedRetryAt = typeof requestedRetryAt === "string" ? Date.parse(requestedRetryAt) : NaN;
  const retryAt = Number.isFinite(parsedRetryAt) && parsedRetryAt > Date.now()
    ? parsedRetryAt
    : Date.now() + DEFAULT_COOLDOWN_MS;
  const failure = { code, message, retryAt };
  activeRetries.set(key, failure);
  return unavailable(failure);
}

async function describeInvocationFailure(error: unknown): Promise<{ code: string; message: string }> {
  const details = asRecord(error);
  const context = asRecord(details.context);
  const status = typeof context.status === "number"
    ? context.status
    : typeof details.status === "number" ? details.status : 0;

  let body: Record<string, unknown> = {};
  const response = details.context as { clone?: () => Response } | undefined;
  if (response && typeof response.clone === "function") {
    try {
      body = asRecord(await response.clone().json());
    } catch {
      body = {};
    }
  }

  const serverMessage = typeof body.message === "string"
    ? body.message
    : typeof body.error === "string" ? body.error : "";
  const originalMessage = typeof details.message === "string" ? details.message : "Unknown function invocation error";
  const detail = serverMessage || originalMessage;

  if (status === 401) {
    return {
      code: "weather_function_unauthorized",
      message: "Supabase rejected the session for AgroClimate's weather function (HTTP 401). Sign in again and check that the weather function's JWT verification matches the app's authenticated request.",
    };
  }
  if (status === 404) {
    return {
      code: "weather_function_not_found",
      message: "The AgroClimate weather Edge Function was not found in the configured Supabase project (HTTP 404). Confirm that the weather function is deployed to the project configured by VITE_SUPABASE_URL.",
    };
  }
  if (status === 429) {
    return {
      code: "weather_function_rate_limited",
      message: "The Supabase weather function is rate-limiting requests (HTTP 429). Retry after the function's cooldown.",
    };
  }
  if (status >= 500) {
    return {
      code: "weather_function_server_error",
      message: "The Supabase weather function failed (HTTP " + status + "). Check its Edge Function runtime logs. Detail: " + detail,
    };
  }
  if (status > 0) {
    return {
      code: "weather_function_http_error",
      message: "The Supabase weather function returned HTTP " + status + ". Detail: " + detail,
    };
  }
  return {
    code: "weather_function_unreachable",
    message: "AgroClimate could not contact the Supabase weather function. Detail: " + detail,
  };
}

/** All screens share the same in-flight request and retain the real failure during cooldown. */
export function requestWeather(lat: number, lon: number): Promise<WeatherResult> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return Promise.resolve(unavailable({
      code: "invalid_weather_coordinates",
      message: "Valid GPS coordinates are required before weather can be requested.",
      retryAt: Date.now() + DEFAULT_COOLDOWN_MS,
    }));
  }

  const key = lat.toFixed(3) + "," + lon.toFixed(3);
  const activeRetry = activeRetries.get(key);
  if (activeRetry && Date.now() < activeRetry.retryAt) {
    return Promise.resolve(unavailable(activeRetry));
  }
  if (activeRetry && Date.now() >= activeRetry.retryAt) activeRetries.delete(key);
  const existing = pending.get(key);
  if (existing) return existing;

  const work = (async (): Promise<WeatherResult> => {
    try {
      const result = await supabase.functions.invoke("weather", { body: { lat, lon } });
      if (result.error) {
        const failure = await describeInvocationFailure(result.error);
        return rememberFailure(key, failure.code, failure.message);
      }

      const data = asRecord(result.data);
      const status = typeof data.status === "string" ? data.status : "";
      const message = typeof data.message === "string" ? data.message : "";
      const code = typeof data.code === "string" ? data.code : "weather_provider_unavailable";

      if (status === "unavailable") {
        return rememberFailure(key, code, message || "Weather data is temporarily unavailable.", data.retryAt);
      }

      const providerRetryAt = typeof data.retryAt === "string" ? Date.parse(data.retryAt) : NaN;
      if (Number.isFinite(providerRetryAt) && providerRetryAt > Date.now()) {
        activeRetries.set(key, {
          code,
          message: message || "The weather provider has temporarily limited requests.",
          retryAt: providerRetryAt,
        });
      } else {
        activeRetries.delete(key);
      }

      return { data, error: null };
    } catch (error) {
      const failure = await describeInvocationFailure(error);
      return rememberFailure(key, failure.code, failure.message);
    }
  })().finally(() => {
    pending.delete(key);
  });

  pending.set(key, work);
  return work;
}
