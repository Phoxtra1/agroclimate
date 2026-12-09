import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGeolocation } from "@/hooks/useGeolocation";

const { reverse } = vi.hoisted(() => ({ reverse: vi.fn() }));
vi.mock("@/lib/location", async (original) => ({
  ...await original<typeof import("@/lib/location")>(),
  reverseGeocodeLocation: reverse,
}));
let success: PositionCallback;
let fail: PositionErrorCallback;
let watch: ReturnType<typeof vi.fn>;
let clear: ReturnType<typeof vi.fn>;
const district = {
  community: "Kwashieman", district: "Ablekuma North Municipal Assembly",
  region: "Greater Accra", country: "Ghana",
  locationName: "Ablekuma North Municipal Assembly, Greater Accra",
};
function fix(latitude = 5.6, longitude = -0.18, accuracy = 25, timestamp = Date.now()): GeolocationPosition {
  const values = { latitude, longitude, accuracy, altitude: null, altitudeAccuracy: null, heading: null, speed: null };
  const coords = { ...values, toJSON: () => values };
  return { coords, timestamp, toJSON: () => ({ coords: values, timestamp }) };
}
function error(code: number): GeolocationPositionError {
  return { code, message: "device error", PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
}
beforeEach(() => {
  vi.useFakeTimers();
  reverse.mockReset().mockResolvedValue(district);
  clear = vi.fn();
  watch = vi.fn((onSuccess: PositionCallback, onError: PositionErrorCallback) => {
    success = onSuccess; fail = onError; return 7;
  });
  vi.stubGlobal("navigator", { geolocation: { watchPosition: watch, clearWatch: clear } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("GPS acquisition and continuous live updates", () => {
  it("recovers from transient timeout and accepts a later accurate district fix", async () => {
    const { result } = renderHook(() => useGeolocation());
    act(() => { vi.advanceTimersByTime(15_000); fail(error(3)); });
    expect(result.current.loading).toBe(true);
    expect(clear).not.toHaveBeenCalled();
    const timestamp = Date.now();
    await act(async () => { success(fix(5.6, -0.18, 25, timestamp)); });
    expect(result.current.position.district).toBe(district.district);
    expect(result.current.position.lat).toBe(5.6);
    expect(result.current.position.updatedAt).toBe(timestamp);
    expect(result.current.loading).toBe(false);
    // A successful first fix must NOT stop the live GPS watcher.
    expect(clear).not.toHaveBeenCalled();
  });
  it("waits for a precise fix instead of rejecting the first coarse fix", async () => {
    const { result } = renderHook(() => useGeolocation());
    await act(async () => { success(fix(5.6, -0.18, 2500)); });
    expect(reverse).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(true);
    await act(async () => { success(fix(5.6, -0.18, 150)); });
    expect(result.current.position.districtVerified).toBe(true);
  });
  it("continues publishing fresh coordinates after the initial district is verified", async () => {
    const { result } = renderHook(() => useGeolocation());
    await act(async () => { success(fix()); });
    expect(result.current.position.districtVerified).toBe(true);
    const nextTimestamp = Date.now() + 5_000;
    act(() => { success(fix(5.601, -0.18, 30, nextTimestamp)); });
    expect(result.current.position.lat).toBe(5.601);
    expect(result.current.position.updatedAt).toBe(nextTimestamp);
    expect(result.current.position.district).toBe(district.district);
    expect(clear).not.toHaveBeenCalled();
  });
  it("retries after permission denial and starts a fresh watcher", async () => {
    const { result } = renderHook(() => useGeolocation());
    act(() => fail(error(1)));
    expect(result.current.loading).toBe(false);
    expect(result.current.position.lat).toBeNaN();
    act(() => result.current.retry());
    expect(watch).toHaveBeenCalledTimes(2);
    await act(async () => { success(fix()); });
    expect(result.current.position.districtVerified).toBe(true);
  });
  it("ends initial acquisition after 60 seconds without substituting a default location", () => {
    const { result } = renderHook(() => useGeolocation());
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.loading).toBe(false);
    expect(result.current.position.lat).toBeNaN();
    expect(result.current.position.districtVerified).toBe(false);
    expect(clear).toHaveBeenCalledWith(7);
  });
  it("rejects stale fixes even when they report precise accuracy", async () => {
    const { result } = renderHook(() => useGeolocation());
    await act(async () => { success(fix(5.6, -0.18, 25, Date.now() - 61_000)); });
    expect(reverse).not.toHaveBeenCalled();
    expect(result.current.position.districtVerified).toBe(false);
  });
  it("keeps waiting after reverse-geocoding failure and recovers on the next fix", async () => {
    reverse.mockRejectedValueOnce(new Error("Temporary outage"));
    const { result } = renderHook(() => useGeolocation());
    await act(async () => { success(fix()); });
    expect(result.current.loading).toBe(true);
    await act(async () => { success(fix()); });
    expect(result.current.position.districtVerified).toBe(true);
  });
  it("cancels the GPS watcher on unmount", async () => {
    const { unmount } = renderHook(() => useGeolocation());
    await act(async () => { success(fix()); });
    unmount();
    expect(clear).toHaveBeenCalledWith(7);
  });
});
