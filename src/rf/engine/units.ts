import type { LabMarker } from "./types";

function normalizeUnit(unit: string): string {
  return unit.trim().toLowerCase().replace(/[µμ]/g, "u");
}

function getFactor(marker: LabMarker, unit: string): number | null {
  const target = normalizeUnit(unit);
  if (target === normalizeUnit(marker.canonicalUnit)) {
    return 1;
  }
  const match = marker.conversions.find((c) => normalizeUnit(c.unit) === target);
  if (!match || !Number.isFinite(match.factor) || match.factor <= 0) {
    return null;
  }
  return match.factor;
}

export function toCanonical(marker: LabMarker, value: number, unit: string): number | null {
  const factor = getFactor(marker, unit);
  if (factor === null) return null;
  return value * factor;
}

export function fromCanonical(marker: LabMarker, value: number, unit: string): number | null {
  const factor = getFactor(marker, unit);
  if (factor === null) return null;
  return value / factor;
}
