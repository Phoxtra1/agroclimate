// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createWeatherProvider } from "../../supabase/functions/_shared/weather-provider";

const forecast = { timelines: { daily: [{ time: "2026-11-22T00:00:00Z", values: { temperatureMax: 30, temperatureMin: 22 } }] } };
const realtime = { data: { time: "2026-11-22T02:00:00Z", values: { temperature: 26 } } };

describe("weather provider resilience", () => {
  it("returns unavailable rather than a 502 or invented data on rate limits and respects Retry-After", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 429, headers: { "Retry-After": "120" } }));
    const provider = createWeatherProvider(fetcher, () => Date.parse("2026-11-22T02:00:00Z"));
    expect(await provider.load(5, -1, "test")).toMatchObject({ status: "unavailable", code: "provider_rate_limited", forecast: null, realtime: null, retryAt: "2026-11-22T02:02:00.000Z" });
    await provider.load(6, -1, "test");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("explains insufficient Tomorrow.io tokens instead of treating quota exhaustion as a bad key", async () => {
    const fetcher = vi.fn(async () => Response.json(
      { code: 402001, type: "Payment Required", message: "Insufficient tokens" },
      { status: 402 },
    ));
    const provider = createWeatherProvider(fetcher, () => Date.parse("2026-11-22T02:00:00Z"));
    expect(await provider.load(5, -1, "test")).toMatchObject({
      status: "unavailable",
      code: "provider_quota_exhausted",
      message: expect.stringContaining("insufficient API tokens"),
      forecast: null,
      realtime: null,
    });
  });

  it("distinguishes account limits and restricted plan features from invalid credentials", async () => {
    const fetcher = vi.fn(async () => Response.json(
      { code: 403002, type: "Account Limit", message: "Plan limit reached" },
      { status: 403 },
    ));
    const provider = createWeatherProvider(fetcher, () => Date.parse("2026-11-22T02:00:00Z"));
    expect(await provider.load(5, -1, "test")).toMatchObject({
      status: "unavailable",
      code: "provider_account_limit",
      message: expect.stringContaining("account limit"),
    });
  });

  it("does not let a successful parallel endpoint hide the other endpoint's authentication failure", async () => {
    const fetcher = vi.fn(async url => String(url).includes("/realtime")
      ? Response.json(realtime)
      : Response.json({ code: 401001, message: "Invalid key" }, { status: 401 }));
    const provider = createWeatherProvider(fetcher);
    expect(await provider.load(5, -1, "test")).toMatchObject({
      status: "partial",
      code: "key_invalid",
      message: expect.stringContaining("weather API key was rejected"),
      forecast: null,
      realtime,
    });
  });

  it("retains genuine cached readings and their original timestamp when refresh fails", async () => {
    let time = Date.parse("2026-11-22T02:00:00Z");
    let limited = false;
    const provider = createWeatherProvider(async (url) => limited ? new Response(null, { status: 429 }) : Response.json(String(url).includes("realtime") ? realtime : forecast), () => time);
    await provider.load(5, -1, "test");
    time += 16 * 60 * 1000;
    limited = true;
    expect(await provider.load(5, -1, "test")).toMatchObject({ status: "cached", fetchedAt: "2026-11-22T02:00:00.000Z", forecast });
    time += 7 * 60 * 60 * 1000;
    expect(await provider.load(5, -1, "test")).toMatchObject({ status: "unavailable", forecast: null });
  });

  it("keeps current conditions when only the daily forecast fails", async () => {
    const provider = createWeatherProvider(async url => String(url).includes("realtime") ? Response.json(realtime) : new Response(null, { status: 429 }));
    expect(await provider.load(5, -1, "test")).toMatchObject({ status: "partial", realtime, forecast: null });
  });

  it("shares concurrent requests and reuses fresh cached data", async () => {
    const fetcher = vi.fn(async url => Response.json(String(url).includes("realtime") ? realtime : forecast));
    const provider = createWeatherProvider(fetcher);
    await Promise.all([provider.load(5, -1, "test"), provider.load(5, -1, "test")]);
    await provider.load(5, -1, "test");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
