export const KEY_REJECTED_MESSAGE = "The weather API key was rejected by Tomorrow.io. Please submit a valid weather API key again.";
export const KEY_MISSING_MESSAGE = "No weather API key is set. Please submit your Tomorrow.io weather API key.";
const FRESH_MS = 15 * 60 * 1000;
const STALE_MS = 6 * 60 * 60 * 1000;

interface ProviderFailure {
  status: number;
  code?: number | string;
  message?: string;
  correlationId?: string | null;
}

interface ProviderRequest {
  data: any | null;
  failure?: ProviderFailure;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
}

function parseRetryAfter(value: string | null, now: number): number {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

function describeFailure(failure: ProviderFailure, endpoint: string) {
  const providerCode = Number(failure.code);
  let code = "provider_request_failed";
  let message = "Tomorrow.io could not return " + endpoint + " weather data (HTTP " + failure.status + ").";

  if (failure.status === 401 || providerCode === 401001) {
    code = "key_invalid";
    message = KEY_REJECTED_MESSAGE;
  } else if (failure.status === 402 || providerCode === 402001) {
    code = "provider_quota_exhausted";
    message = "Tomorrow.io reports insufficient API tokens. Check the account's remaining usage or plan balance.";
  } else if (providerCode === 403002) {
    code = "provider_account_limit";
    message = "Tomorrow.io's account limit for this weather resource has been reached. Check the API plan and usage limits.";
  } else if (providerCode === 403003) {
    code = "provider_plan_restricted";
    message = "The current Tomorrow.io plan does not permit this weather request. Check endpoint and plan permissions.";
  } else if (failure.status === 403 || providerCode === 403001) {
    code = "provider_access_denied";
    message = "Tomorrow.io denied access to this weather resource. Check the API key's permissions and account access.";
  } else if (failure.status === 429) {
    code = "provider_rate_limited";
    message = "Tomorrow.io rate-limited weather requests. AgroClimate will retry after the provider's retry window.";
  } else if (failure.status >= 500) {
    code = "provider_temporarily_unavailable";
    message = "Tomorrow.io's weather service is temporarily unavailable (HTTP " + failure.status + ").";
  } else if (failure.status === 0) {
    code = "provider_unreachable";
    message = "AgroClimate could not reach Tomorrow.io for " + endpoint + " weather data.";
  }

  const detail = typeof failure.message === "string" ? failure.message.trim().slice(0, 240) : "";
  return {
    code,
    message: detail && code !== "key_invalid" ? message + " Provider detail: " + detail : message,
  };
}

function failurePriority(failure: ProviderFailure): number {
  const providerCode = Number(failure.code);
  if (failure.status === 401 || providerCode === 401001) return 1;
  if (failure.status === 402 || providerCode === 402001) return 2;
  if (failure.status === 403 || (providerCode >= 403001 && providerCode <= 403003)) return 3;
  if (failure.status === 429) return 4;
  if (failure.status >= 500 || failure.status === 0) return 5;
  return 6;
}

export function createWeatherProvider(fetcher: typeof fetch = fetch, now = Date.now) {
  const cache = new Map<string, { fetchedAt: string; realtime: unknown; forecast: unknown }>();
  const pending = new Map<string, Promise<unknown>>();
  let retryAt = 0;

  function fallback(key: string, reason: string, code: string) {
    const saved = cache.get(key);
    const usable = saved && now() - Date.parse(saved.fetchedAt) <= STALE_MS;
    return {
      provider: "Tomorrow.io",
      status: usable ? "cached" : "unavailable",
      ...(usable ? saved : { fetchedAt: null, realtime: null, forecast: null }),
      code,
      message: reason,
      retryAt: new Date(Math.max(now() + 60000, retryAt)).toISOString(),
    };
  }

  async function load(lat: number, lon: number, apiKey: string) {
    const key = lat.toFixed(3) + "," + lon.toFixed(3);
    const saved = cache.get(key);
    if (saved && now() - Date.parse(saved.fetchedAt) < FRESH_MS) {
      return { provider: "Tomorrow.io", status: "cached", ...saved };
    }
    if (retryAt > now()) {
      return fallback(key, "Tomorrow.io weather requests are in a provider cooldown window.", "provider_rate_limited");
    }

    const existing = pending.get(key);
    if (existing) return existing;

    const work = (async () => {
      async function request(path: "realtime" | "forecast"): Promise<ProviderRequest> {
        const url = new URL("https://api.tomorrow.io/v4/weather/" + path);
        url.searchParams.set("location", lat + "," + lon);
        url.searchParams.set("units", "metric");
        url.searchParams.set("apikey", apiKey);
        if (path === "forecast") url.searchParams.set("timesteps", "1d");

        try {
          const response = await fetcher(url, { signal: AbortSignal.timeout(15000) });
          if (!response.ok) {
            const body = asRecord(await response.json().catch(() => null));
            const nestedError = asRecord(body.error);
            const rawCode = body.code ?? nestedError.code;
            const rawMessage = body.message ?? nestedError.message ?? body.error_description;
            const failure: ProviderFailure = {
              status: response.status,
              ...(typeof rawCode === "string" || typeof rawCode === "number" ? { code: rawCode } : {}),
              ...(typeof rawMessage === "string" ? { message: rawMessage } : {}),
              correlationId: response.headers.get("X-Correlation-ID"),
            };

            if (response.status === 429 || response.status >= 500) {
              const delay = parseRetryAfter(response.headers.get("Retry-After"), now());
              retryAt = Math.max(retryAt, now() + Math.min(3600000, Math.max(60000, delay || 60000)));
            }
            return { data: null, failure };
          }
          return { data: await response.json() };
        } catch (error) {
          return {
            data: null,
            failure: {
              status: 0,
              message: error instanceof Error ? error.message : "Network request failed",
            },
          };
        }
      }

      const [realtimeResult, forecastResult] = await Promise.all([
        request("realtime"),
        request("forecast"),
      ]);
      const realtime = realtimeResult.data;
      const forecast = forecastResult.data;

      const validRealtime = typeof realtime?.data?.values?.temperature === "number" &&
        Number.isFinite(realtime.data.values.temperature) &&
        Number.isFinite(Date.parse(realtime?.data?.time));
      const validForecast = Array.isArray(forecast?.timelines?.daily) && forecast.timelines.daily.some(
        (day: { time?: string; values?: { temperatureMax?: number; temperatureMin?: number } }) =>
          Number.isFinite(Date.parse(day.time || "")) &&
          Number.isFinite(day.values?.temperatureMax) &&
          Number.isFinite(day.values?.temperatureMin),
      );

      const failures = [
        ...(!validRealtime && realtimeResult.failure ? [{ ...realtimeResult.failure, endpoint: "current conditions" }] : []),
        ...(!validForecast && forecastResult.failure ? [{ ...forecastResult.failure, endpoint: "daily forecast" }] : []),
      ];
      failures.sort((a, b) => failurePriority(a) - failurePriority(b));
      const primaryFailure = failures[0];

      if (!validRealtime && !validForecast) {
        const failure = primaryFailure || { status: 0, message: "The provider returned no usable weather data." };
        const description = describeFailure(failure, primaryFailure?.endpoint || "weather");
        return fallback(key, description.message, description.code);
      }

      const result = {
        fetchedAt: new Date(now()).toISOString(),
        realtime: validRealtime ? realtime : null,
        forecast: validForecast ? forecast : null,
      };
      if (cache.size >= 100 && !cache.has(key)) {
        cache.delete(cache.keys().next().value ?? "");
      }
      cache.set(key, result);

      const partialFailure = primaryFailure
        ? describeFailure(primaryFailure, primaryFailure.endpoint)
        : null;
      return {
        provider: "Tomorrow.io",
        status: validRealtime && validForecast ? "live" : "partial",
        ...result,
        ...(partialFailure ? {
          code: partialFailure.code,
          message: partialFailure.message,
          retryAt: new Date(Math.max(now() + 60000, retryAt)).toISOString(),
        } : {}),
      };
    })();

    pending.set(key, work);
    try {
      return await work;
    } finally {
      pending.delete(key);
    }
  }

  return { load };
}
