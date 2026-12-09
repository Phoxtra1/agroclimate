import { describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));

describe("shared weather requests", () => {
  it("shares concurrent dashboard and Satellite calls for the same coordinates", async () => {
    vi.resetModules(); invoke.mockReset();
    invoke.mockResolvedValue({ data: { status: "live" }, error: null });
    const { requestWeather } = await import("@/lib/weatherRequest");
    await Promise.all([requestWeather(5.6037, -0.187), requestWeather(5.6037, -0.187)]);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("shares Retry-After across screens for the same location only", async () => {
    vi.resetModules(); invoke.mockReset();
    invoke.mockResolvedValue({ data: { status: "unavailable", code: "provider_rate_limited", message: "Tomorrow.io rate limit reached", retryAt: new Date(Date.now() + 120000).toISOString() }, error: null });
    const { requestWeather } = await import("@/lib/weatherRequest");
    await requestWeather(5, -1);
    const second = await requestWeather(5, -1);
    expect(second.data).toMatchObject({ status: "unavailable", code: "provider_rate_limited", message: "Tomorrow.io rate limit reached" });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("preserves Supabase 404 deployment failures through the same-location cooldown", async () => {
    vi.resetModules(); invoke.mockReset();
    const context = new Response(JSON.stringify({ message: "Function not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
    invoke.mockResolvedValue({
      data: null,
      error: { message: "Edge Function returned a non-2xx status code", context },
    });
    const { requestWeather } = await import("@/lib/weatherRequest");
    const first = await requestWeather(5, -1);
    const second = await requestWeather(5, -1);
    expect(first.data).toMatchObject({ status: "unavailable", code: "weather_function_not_found" });
    expect(second.data).toMatchObject({
      status: "unavailable",
      code: "weather_function_not_found",
      message: expect.stringContaining("was not found"),
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  });


  it("does not let one location's provider cooldown block another GPS location", async () => {
    vi.resetModules(); invoke.mockReset();
    invoke.mockResolvedValueOnce({ data: { status: "unavailable", code: "provider_rate_limited", message: "Rate limited", retryAt: new Date(Date.now() + 120000).toISOString() }, error: null });
    invoke.mockResolvedValueOnce({ data: { status: "live" }, error: null });
    const { requestWeather } = await import("@/lib/weatherRequest");
    await requestWeather(5, -1);
    const otherLocation = await requestWeather(6, -1);
    expect(otherLocation.data).toMatchObject({ status: "live" });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("does not send malformed coordinates to the backend", async () => {
    vi.resetModules(); invoke.mockReset();
    const { requestWeather } = await import("@/lib/weatherRequest");
    const result = await requestWeather(Number.NaN, -1);
    expect(result.data).toMatchObject({ status: "unavailable", code: "invalid_weather_coordinates" });
    expect(invoke).not.toHaveBeenCalled();
  });
});
