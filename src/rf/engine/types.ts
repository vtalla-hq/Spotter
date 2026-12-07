// Rangefinder data model. Pure types, shared by the engine, the skins, the data
// validator and the eval. The JSON in /data must match these shapes.

export type SubstanceClass = "rx" | "otc" | "supplement" | "peptide" | "steroid" | "context";

export interface Substance {
  /** slug, e.g. "semaglutide", "hard-training-48h" */
  id: string;
  name: string;
  class: SubstanceClass;
  rxcui?: string;
  halfLifeNote?: string;
}

export type AliasType = "brand" | "generic" | "slang" | "misspelling";
export type Region = "CA" | "US" | "any";

export interface Alias {
  text: string;
  substanceId: string;
  type: AliasType;
  region: Region;
}

export type Sex = "m" | "f";
/** inclusive, years; e.g. [18, 39] */
export type AgeBand = [number, number];
export type Range = [number, number];

export interface DefaultRange {
  /** omitted = applies to both sexes */
  sex?: Sex;
  /** omitted = all adults */
  age?: AgeBand;
  range: Range;
}

export interface LabMarker {
  /** slug; reuses Spotter's marker ids where they overlap (hematocrit, testo, bili, ...) */
  id: string;
  name: string;
  loinc: string[];
  /** names as printed on lab reports: "ALT", "SGPT", "alanine aminotransferase" */
  reportNames: string[];
  /** SI unit; every value is stored in this unit */
  canonicalUnit: string;
  /** other units this marker is reported in. value_in_canonical = value_in_unit * factor */
  conversions: { unit: string; factor: number }[];
  /** fallback only; the printed range on the user's report always wins */
  defaultRanges: DefaultRange[];
  /** in canonical units; either side may be omitted */
  critical?: { low?: number; high?: number };
}

export type Direction = "up" | "down" | "variable";
export type Magnitude = "small" | "moderate" | "large";
export type Mechanism = "physiological" | "analytical";
/** A label/guideline/meta-analysis, B RCT/cohort, C case reports/mechanistic, D expert/community */
export type Evidence = "A" | "B" | "C" | "D";

/** Days relative to start (onset) or stop (offset) of the substance. */
export interface Window {
  /** effect not expected before this many days */
  minDays: number;
  /** effect usually present by / gone by this many days */
  maxDays: number;
}

/** One substance × one marker. All strings here are user-facing. */
export interface Effect {
  /** `${substanceId}:${markerId}` */
  id: string;
  substanceId: string;
  markerId: string;
  direction: Direction;
  magnitude: Magnitude;
  typicalRangeText: string;
  mechanism: Mechanism;
  mechanismText: string;
  /** analytical only, e.g. ["streptavidin-biotin immunoassay"] */
  assayTypes?: string[];
  onset: Window;
  offset: Window;
  evidence: Evidence;
  /** ≥1, each must exist in citations.json */
  citationIds: string[];
  askDoctorIf?: string;
  caveats?: string;
  /** url of one of citationIds; the page evidenceQuote comes from */
  sourceUrl: string;
  /** exact excerpt from sourceUrl, < 25 words; FDA/NIH text or CC BY papers only. Omitted = no quotable source. */
  evidenceQuote?: string;
  /** set by `npm run verify`, never by hand */
  autoVerified?: boolean;
  /** YYYY-MM-DD */
  autoVerifiedAt?: string;
  reviewed: boolean;
  reviewedBy?: string;
  /** YYYY-MM-DD */
  lastReviewed?: string;
}

export type SourceType = "label" | "guideline" | "review" | "meta-analysis" | "rct" | "cohort" | "case-report" | "government" | "other";

export interface Citation {
  id: string;
  url: string;
  title: string;
  sourceType: SourceType;
  /** YYYY-MM-DD */
  accessed: string;
}

// ---- user data (lives in the browser) ----

export interface DateRange {
  /** YYYY-MM-DD */
  start: string;
  /** YYYY-MM-DD; omitted = still taking */
  stop?: string;
}

export interface UserMed {
  substanceId: string;
  /** several ranges = on/off cycles */
  periods: DateRange[];
  dose?: string;
  /** ISO datetime of the last dose before the draw (biotin, TRT) */
  lastDoseBeforeDraw?: string;
}

export interface LabResult {
  markerId: string;
  value: number;
  /** unit as reported */
  unit: string;
  /** in the marker's canonical unit */
  normalizedValue: number;
  /** printed on the report, in canonical units; overrides defaults */
  printedRange?: Range;
  source: "manual" | "upload";
}

export interface LabDraw {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  fasting: boolean;
  /** context substance ids that applied at the draw, e.g. "hard-training-48h" */
  contextFlags: string[];
  results: LabResult[];
}

export interface Profile {
  sex: Sex;
  age: number;
}

// ---- computed, never stored ----

export type Verdict = "explains" | "contradicts" | "larger-than-expected" | "unexplained";
