import { describe, expect, it } from "vitest";
import type { LabMarker } from "./types";
import { fromCanonical, toCanonical } from "./units";

const creatinine: LabMarker = {
  id: "creatinine",
  name: "Creatinine",
  loinc: ["2160-0"],
  reportNames: ["Creatinine"],
  canonicalUnit: "µmol/L",
  conversions: [{ unit: "mg/dL", factor: 88.4 }],
  defaultRanges: [{ sex: "m", range: [60, 110] }],
};

const ferritin: LabMarker = {
  id: "ferritin",
  name: "Ferritin",
  loinc: ["2276-4"],
  reportNames: ["Ferritin"],
  canonicalUnit: "μg/L", // Greek mu U+03BC
  conversions: [
    { unit: "ng/mL", factor: 1 },
    { unit: "pmol/L", factor: 0.445 },
  ],
  defaultRanges: [{ range: [30, 400] }],
};

describe("units", () => {
  it("treats the canonical unit as factor 1", () => {
    expect(toCanonical(creatinine, 95, "µmol/L")).toBe(95);
    expect(fromCanonical(creatinine, 95, "µmol/L")).toBe(95);
  });

  it("matches units case-insensitively and ignores surrounding whitespace", () => {
    expect(toCanonical(creatinine, 1.0, "  MG/DL ")).toBeCloseTo(88.4, 5);
    expect(fromCanonical(creatinine, 88.4, "mg/dl")).toBeCloseTo(1.0, 5);
  });

  it("treats ASCII u, micro sign µ (U+00B5), and Greek mu μ (U+03BC) as equivalent", () => {
    expect(toCanonical(creatinine, 100, "umol/L")).toBe(100);
    expect(toCanonical(creatinine, 100, "μmol/L")).toBe(100); // U+03BC
    expect(toCanonical(creatinine, 100, "µmol/L")).toBe(100); // U+00B5
    expect(toCanonical(ferritin, 50, "ug/L")).toBe(50);
    expect(toCanonical(ferritin, 50, "µg/L")).toBe(50);
    expect(fromCanonical(ferritin, 50, "ug/l")).toBe(50);
  });

  it("converts to and from canonical as inverses", () => {
    const canonical = toCanonical(creatinine, 1.25, "mg/dL");
    expect(canonical).toBeCloseTo(110.5, 5);
    expect(fromCanonical(creatinine, canonical!, "mg/dL")).toBeCloseTo(1.25, 5);

    const ferrCanon = toCanonical(ferritin, 200, "pmol/L");
    expect(ferrCanon).toBeCloseTo(89, 5);
    expect(fromCanonical(ferritin, ferrCanon!, "pmol/L")).toBeCloseTo(200, 5);
  });

  it("returns null for unknown units", () => {
    expect(toCanonical(creatinine, 10, "mmol/L")).toBeNull();
    expect(fromCanonical(creatinine, 10, "mmol/L")).toBeNull();
    expect(toCanonical(creatinine, 10, "")).toBeNull();
  });
});
