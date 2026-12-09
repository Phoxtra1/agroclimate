import { describe, expect, it } from "vitest";
import { aquacultureOxygenRisk, calculateAgroRiskLocal, droughtRisk, floodRisk, inventorySpoilageRisk } from "@/lib/riskEngine";

describe("AgroRisk evidence requirements", () => {
  it("does not create an AgroRisk score from empty weather or field data", () => {
    const result = calculateAgroRiskLocal(5.6, -0.2, undefined, []);
    expect(result.dataStatus).toBe("insufficient");
    expect(result.floodScore).toBeNull();
    expect(result.waterloggingScore).toBeNull();
    expect(result.erosionScore).toBeNull();
    expect(result.landslideScore).toBeNull();
    expect(result.vulnerabilityScore).toBeNull();
    expect(result.suitability).toEqual([]);
    expect(result.missingEvidence).toContain("Measured terrain slope/elevation");
  });

  it("does not infer terrain from Ghana coordinates or a boundary polygon", () => {
    const result = calculateAgroRiskLocal(6.7, -1.6, [[6.7, -1.6], [6.71, -1.6], [6.71, -1.61]], []);
    expect(result.terrainAnalysis).toContain("have not been measured");
    expect(result.landslideScore).toBeNull();
  });

  it("refuses domain risk scores when minimum evidence is missing", () => {
    expect(() => floodRisk({})).toThrow(/requires provider rainfall probability or a measured river level/);
    expect(() => droughtRisk({})).toThrow(/requires.*weekly rainfall/);
    expect(() => aquacultureOxygenRisk({ tempC: 34 })).toThrow(/measured dissolved-oxygen/);
    expect(() => inventorySpoilageRisk({})).toThrow(/valid recorded storage duration/);
  });

  it("calculates a partial heat screen only from a supplied temperature and withholds the composite score", () => {
    const result = calculateAgroRiskLocal(5.6, -0.2, undefined, [{
      isoDate: "2026-12-09T00:00:00Z",
      tempHigh: 38,
      rainProb: 55,
      humidity: 70,
      wind: 12,
      rainMm: 25,
      rainSource: "provider",
    }]);
    expect(result.climateScore).toBe(40);
    expect(result.vulnerabilityScore).toBeNull();
    expect(result.dataStatus).toBe("insufficient");
  });
});
