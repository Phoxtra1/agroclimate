import { describe, expect, it } from "vitest";
import {
  buildLocationName,
  isAcceptableGpsAccuracy,
  isCoordinateInsideDistrictBoundary,
  resolveDistrictFromNominatim,
} from "@/lib/location";

describe("district-level location resolution", () => {
  it("uses the OSM Ghana admin_level=6 boundary name as the district", () => {
    expect(resolveDistrictFromNominatim({
      name: "Ablekuma North Municipal Assembly",
      extratags: { boundary: "administrative", admin_level: "6" },
      address: {
        suburb: "Kwashieman",
        city: "Accra",
        state: "Greater Accra",
      },
    })).toBe("Ablekuma North Municipal Assembly");
  });

  it("prefers an explicit district or county field over a city and suburb", () => {
    expect(resolveDistrictFromNominatim({
      address: {
        district: "Ablekuma North Municipal",
        county: "Accra Metropolitan Area",
        city: "Accra",
        suburb: "Kwashieman",
      },
    })).toBe("Ablekuma North Municipal");
  });

  it("does not mislabel a suburb, town or city as an administrative district", () => {
    expect(resolveDistrictFromNominatim({
      address: {
        suburb: "Kwashieman",
        neighbourhood: "Kwashieman Estate",
        city: "Accra",
        town: "Accra",
        state: "Greater Accra",
      },
    })).toBe("");
  });

  it("never substitutes a community or region when the district is missing", () => {
    expect(buildLocationName({
      district: "",
      region: "Greater Accra",
    })).toBe("District not confirmed");
  });

  it("displays the district first with the region only as additional context", () => {
    expect(buildLocationName({
      district: "Ablekuma North Municipal Assembly",
      region: "Greater Accra",
    })).toBe("Ablekuma North Municipal Assembly, Greater Accra");
  });
});

describe("GPS accuracy gate", () => {
  it("accepts a fresh fix with accuracy at or below 150 metres", () => {
    expect(isAcceptableGpsAccuracy(25)).toBe(true);
    expect(isAcceptableGpsAccuracy(150)).toBe(true);
  });

  it("rejects coarse, missing and invalid accuracy readings", () => {
    expect(isAcceptableGpsAccuracy(151)).toBe(false);
    expect(isAcceptableGpsAccuracy(2500)).toBe(false);
    expect(isAcceptableGpsAccuracy(0)).toBe(false);
    expect(isAcceptableGpsAccuracy(Number.NaN)).toBe(false);
    expect(isAcceptableGpsAccuracy(null)).toBe(false);
  });
});


describe("district boundary verification", () => {
  const districtPolygon = {
    geojson: {
      type: "Polygon",
      coordinates: [[
        [-0.5, 4.5],
        [0.5, 4.5],
        [0.5, 6.5],
        [-0.5, 6.5],
        [-0.5, 4.5],
      ]],
    },
  };

  it("accepts a GPS point when its accuracy radius fits inside the district polygon", () => {
    expect(isCoordinateInsideDistrictBoundary(districtPolygon, 5.6, -0.18, 150)).toBe(true);
  });

  it("rejects a point outside the returned district polygon", () => {
    expect(isCoordinateInsideDistrictBoundary(districtPolygon, 7, -0.18, 20)).toBe(false);
  });

  it("rejects a near-boundary point when the GPS accuracy radius could cross districts", () => {
    expect(isCoordinateInsideDistrictBoundary(districtPolygon, 4.501, 0, 150)).toBe(false);
  });

  it("rejects reverse-geocoder results that do not include an administrative polygon", () => {
    expect(isCoordinateInsideDistrictBoundary({ geojson: { type: "Point", coordinates: [-0.18, 5.6] } }, 5.6, -0.18, 10)).toBe(false);
  });
});
