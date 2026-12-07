import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  Alias,
  AliasType,
  Citation,
  Direction,
  Effect,
  Evidence,
  LabMarker,
  Magnitude,
  Mechanism,
  Region,
  Sex,
  SourceType,
  Substance,
  SubstanceClass,
  Window,
} from "../engine/types.ts";
import { findBannedWording } from "../engine/wording.ts";

export interface RangefinderData {
  substances: Substance[];
  aliases: Alias[];
  markers: LabMarker[];
  effects: Effect[];
  citations: Citation[];
}

const SUBSTANCE_CLASSES = new Set<SubstanceClass>([
  "rx",
  "otc",
  "supplement",
  "peptide",
  "steroid",
  "context",
]);
const ALIAS_TYPES = new Set<AliasType>(["brand", "generic", "slang", "misspelling"]);
const REGIONS = new Set<Region>(["CA", "US", "any"]);
const SEXES = new Set<Sex>(["m", "f"]);
const DIRECTIONS = new Set<Direction>(["up", "down", "variable"]);
const MAGNITUDES = new Set<Magnitude>(["small", "moderate", "large"]);
const MECHANISMS = new Set<Mechanism>(["physiological", "analytical"]);
const EVIDENCES = new Set<Evidence>(["A", "B", "C", "D"]);
const SOURCE_TYPES = new Set<SourceType>([
  "label",
  "guideline",
  "review",
  "meta-analysis",
  "rct",
  "cohort",
  "case-report",
  "government",
  "other",
]);

export const BANNED_SOURCE_HOSTS = [
  "drugs.com",
  "uptodate.com",
  "lexicomp",
  "medscape.com",
  "naturalmedicines",
  "labtestsonline",
  "adam.com",
  "ashp.org",
] as const;

const LOINC_RE = /^\d{1,7}-\d$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isBannedSourceHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  for (const banned of BANNED_SOURCE_HOSTS) {
    if (banned.includes(".")) {
      if (host === banned || host.endsWith(`.${banned}`)) return true;
    } else {
      if (host.includes(banned)) return true;
    }
  }
  return false;
}

function checkWording(errors: string[], label: string, field: string, text: string | undefined) {
  if (text === undefined) return;
  if (typeof text !== "string") {
    errors.push(`${label}: field "${field}" must be a string`);
    return;
  }
  const hits = findBannedWording(text);
  if (hits.length > 0) {
    errors.push(`${label}: field "${field}" contains banned wording (${hits.join(", ")})`);
  }
}

function checkWindow(errors: string[], label: string, field: string, win: Window | undefined) {
  if (!win || typeof win !== "object") {
    errors.push(`${label}: missing "${field}" window`);
    return;
  }
  const { minDays, maxDays } = win;
  if (
    typeof minDays !== "number" ||
    typeof maxDays !== "number" ||
    !Number.isFinite(minDays) ||
    !Number.isFinite(maxDays) ||
    minDays < 0 ||
    minDays > maxDays
  ) {
    errors.push(
      `${label}: "${field}" window must satisfy 0 <= minDays <= maxDays (got ${String(minDays)}..${String(maxDays)})`,
    );
  }
}

export function validateData(d: RangefinderData): string[] {
  const errors: string[] = [];

  // 1. Substances
  const substanceIds = new Set<string>();
  for (let i = 0; i < d.substances.length; i++) {
    const s = d.substances[i];
    const label = `substance[${i}] (${s?.id ?? "missing-id"})`;
    if (typeof s.id !== "string" || s.id.trim() === "") {
      errors.push(`${label}: id must be a non-empty string`);
    } else if (substanceIds.has(s.id)) {
      errors.push(`${label}: duplicate substance id "${s.id}"`);
    } else {
      substanceIds.add(s.id);
    }

    if (!SUBSTANCE_CLASSES.has(s.class)) {
      errors.push(`${label}: invalid class "${String(s.class)}"`);
    }
    checkWording(errors, label, "name", s.name);
    checkWording(errors, label, "halfLifeNote", s.halfLifeNote);
  }

  // 2. Aliases
  for (let i = 0; i < d.aliases.length; i++) {
    const a = d.aliases[i];
    const label = `alias[${i}] ("${a?.text ?? ""}")`;
    if (typeof a.text !== "string" || a.text.trim() === "") {
      errors.push(`${label}: text must be a non-empty string`);
    }
    if (!substanceIds.has(a.substanceId)) {
      errors.push(`${label}: unknown substanceId "${String(a.substanceId)}"`);
    }
    if (!ALIAS_TYPES.has(a.type)) {
      errors.push(`${label}: invalid type "${String(a.type)}"`);
    }
    if (!REGIONS.has(a.region)) {
      errors.push(`${label}: invalid region "${String(a.region)}"`);
    }
  }

  // 3. Markers
  const markerIds = new Set<string>();
  for (let i = 0; i < d.markers.length; i++) {
    const m = d.markers[i];
    const label = `marker[${i}] (${m?.id ?? "missing-id"})`;
    if (typeof m.id !== "string" || m.id.trim() === "") {
      errors.push(`${label}: id must be a non-empty string`);
    } else if (markerIds.has(m.id)) {
      errors.push(`${label}: duplicate marker id "${m.id}"`);
    } else {
      markerIds.add(m.id);
    }

    if (!Array.isArray(m.loinc) || m.loinc.length < 1) {
      errors.push(`${label}: must have at least 1 LOINC code`);
    } else {
      for (const code of m.loinc) {
        if (typeof code !== "string" || !LOINC_RE.test(code)) {
          errors.push(`${label}: invalid LOINC code "${String(code)}"`);
        }
      }
    }

    if (!Array.isArray(m.reportNames) || m.reportNames.length < 1) {
      errors.push(`${label}: must have at least 1 reportName`);
    } else {
      for (const rn of m.reportNames) {
        if (typeof rn !== "string" || rn.trim() === "") {
          errors.push(`${label}: reportNames entries must be non-empty strings`);
        }
      }
    }

    if (!Array.isArray(m.conversions)) {
      errors.push(`${label}: conversions must be an array`);
    } else {
      for (const c of m.conversions) {
        if (typeof c.factor !== "number" || !Number.isFinite(c.factor) || c.factor <= 0) {
          errors.push(
            `${label}: conversion "${String(c.unit)}" factor must be > 0 (got ${String(c.factor)})`,
          );
        }
      }
    }

    if (!Array.isArray(m.defaultRanges) || m.defaultRanges.length < 1) {
      errors.push(`${label}: must have at least 1 defaultRange`);
    } else {
      for (let rIdx = 0; rIdx < m.defaultRanges.length; rIdx++) {
        const dr = m.defaultRanges[rIdx];
        if (dr.sex !== undefined && !SEXES.has(dr.sex)) {
          errors.push(`${label}: defaultRanges[${rIdx}] invalid sex "${String(dr.sex)}"`);
        }
        if (
          !Array.isArray(dr.range) ||
          dr.range.length !== 2 ||
          typeof dr.range[0] !== "number" ||
          typeof dr.range[1] !== "number" ||
          !Number.isFinite(dr.range[0]) ||
          !Number.isFinite(dr.range[1]) ||
          !(dr.range[0] < dr.range[1])
        ) {
          errors.push(
            `${label}: defaultRanges[${rIdx}] must have low < high (got ${JSON.stringify(dr.range)})`,
          );
        }
      }
    }

    checkWording(errors, label, "name", m.name);
  }

  // 4. Citations
  const citationIds = new Set<string>();
  for (let i = 0; i < d.citations.length; i++) {
    const c = d.citations[i];
    const label = `citation[${i}] (${c?.id ?? "missing-id"})`;
    if (typeof c.id !== "string" || c.id.trim() === "") {
      errors.push(`${label}: id must be a non-empty string`);
    } else if (citationIds.has(c.id)) {
      errors.push(`${label}: duplicate citation id "${c.id}"`);
    } else {
      citationIds.add(c.id);
    }

    if (!SOURCE_TYPES.has(c.sourceType)) {
      errors.push(`${label}: invalid sourceType "${String(c.sourceType)}"`);
    }

    if (typeof c.url !== "string" || !c.url.startsWith("https://")) {
      errors.push(`${label}: url must start with "https://" (got "${String(c.url)}")`);
    } else {
      try {
        const parsed = new URL(c.url);
        if (isBannedSourceHost(parsed.hostname)) {
          errors.push(`${label}: url host "${parsed.hostname}" is on the banned-source list`);
        }
      } catch {
        errors.push(`${label}: invalid url "${c.url}"`);
      }
    }

    if (!isValidIsoDate(c.accessed)) {
      errors.push(`${label}: accessed must be YYYY-MM-DD (got "${String(c.accessed)}")`);
    }

    checkWording(errors, label, "title", c.title);
  }

  // 5. Effects
  const effectIds = new Set<string>();
  for (let i = 0; i < d.effects.length; i++) {
    const e = d.effects[i];
    const label = `effect[${i}] (${e?.id ?? "missing-id"})`;
    if (typeof e.id !== "string" || e.id.trim() === "") {
      errors.push(`${label}: id must be a non-empty string`);
    } else if (effectIds.has(e.id)) {
      errors.push(`${label}: duplicate effect id "${e.id}"`);
    } else {
      effectIds.add(e.id);
    }

    const expectedId = `${e.substanceId}:${e.markerId}`;
    if (e.id !== expectedId) {
      errors.push(`${label}: id must equal "${expectedId}"`);
    }

    if (!substanceIds.has(e.substanceId)) {
      errors.push(`${label}: unknown substanceId "${String(e.substanceId)}"`);
    }
    if (!markerIds.has(e.markerId)) {
      errors.push(`${label}: unknown markerId "${String(e.markerId)}"`);
    }

    if (!DIRECTIONS.has(e.direction)) {
      errors.push(`${label}: invalid direction "${String(e.direction)}"`);
    }
    if (!MAGNITUDES.has(e.magnitude)) {
      errors.push(`${label}: invalid magnitude "${String(e.magnitude)}"`);
    }
    if (!MECHANISMS.has(e.mechanism)) {
      errors.push(`${label}: invalid mechanism "${String(e.mechanism)}"`);
    }
    if (!EVIDENCES.has(e.evidence)) {
      errors.push(`${label}: invalid evidence "${String(e.evidence)}"`);
    }

    if (!Array.isArray(e.citationIds) || e.citationIds.length < 1) {
      errors.push(`${label}: must have at least 1 citationId`);
    } else {
      for (const cid of e.citationIds) {
        if (!citationIds.has(cid)) {
          errors.push(`${label}: unknown citationId "${String(cid)}"`);
        }
      }
    }

    const hasNonEmptyAssays =
      Array.isArray(e.assayTypes) &&
      e.assayTypes.length > 0 &&
      e.assayTypes.every((a) => typeof a === "string" && a.trim() !== "");
    if (e.mechanism === "analytical") {
      if (!hasNonEmptyAssays) {
        errors.push(`${label}: analytical effects must have non-empty assayTypes`);
      }
    } else if (e.assayTypes !== undefined) {
      errors.push(`${label}: non-analytical effects must not specify assayTypes`);
    }

    const citedUrls = (e.citationIds ?? []).map((cid) => d.citations.find((c) => c.id === cid)?.url);
    if (typeof e.sourceUrl !== "string" || !citedUrls.includes(e.sourceUrl)) {
      errors.push(`${label}: sourceUrl must be the url of one of its citations`);
    }
    if (e.evidenceQuote !== undefined) {
      const words = typeof e.evidenceQuote === "string" ? e.evidenceQuote.trim().split(/\s+/).filter(Boolean).length : 0;
      if (words === 0 || words >= 25) {
        errors.push(`${label}: evidenceQuote must be 1–24 words (got ${words})`);
      }
    }
    if (e.autoVerified !== undefined && typeof e.autoVerified !== "boolean") {
      errors.push(`${label}: autoVerified must be a boolean`);
    }
    if (e.autoVerifiedAt !== undefined && !isValidIsoDate(e.autoVerifiedAt)) {
      errors.push(`${label}: autoVerifiedAt must be YYYY-MM-DD`);
    }

    checkWindow(errors, label, "onset", e.onset);
    checkWindow(errors, label, "offset", e.offset);

    if (typeof e.reviewed !== "boolean") {
      errors.push(`${label}: reviewed must be a boolean`);
    } else if (e.reviewed) {
      if (typeof e.reviewedBy !== "string" || e.reviewedBy.trim() === "") {
        errors.push(`${label}: reviewed effect must have reviewedBy`);
      }
      if (!isValidIsoDate(e.lastReviewed)) {
        errors.push(
          `${label}: reviewed effect must have lastReviewed in YYYY-MM-DD (got "${String(e.lastReviewed)}")`,
        );
      }
    }

    checkWording(errors, label, "typicalRangeText", e.typicalRangeText);
    checkWording(errors, label, "mechanismText", e.mechanismText);
    checkWording(errors, label, "askDoctorIf", e.askDoctorIf);
    checkWording(errors, label, "caveats", e.caveats);
  }

  return errors;
}

function readJson<T>(filename: string): T {
  const url = new URL(`./${filename}`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as T;
}

export function loadData(): RangefinderData {
  return {
    substances: readJson<Substance[]>("substances.json"),
    aliases: readJson<Alias[]>("aliases.json"),
    markers: readJson<LabMarker[]>("markers.json"),
    effects: readJson<Effect[]>("effects.json"),
    citations: readJson<Citation[]>("citations.json"),
  };
}

function isDirectRun(): boolean {
  if (typeof process === "undefined" || typeof process.argv[1] !== "string") return false;
  const entry = resolve(process.argv[1]);
  const self = resolve(fileURLToPath(import.meta.url));
  return process.platform === "win32"
    ? entry.toLowerCase() === self.toLowerCase()
    : entry === self;
}

if (isDirectRun()) {
  let data: RangefinderData;
  try {
    data = loadData();
  } catch (err) {
    console.error(`Failed to load Rangefinder data: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  const errors = validateData(data);
  if (errors.length > 0) {
    for (const err of errors) {
      console.error(err);
    }
    process.exit(1);
  }
  const unreviewed = data.effects.filter((e) => !e.reviewed).length;
  console.log(
    `OK: ${data.substances.length} substances, ${data.aliases.length} aliases, ${data.markers.length} markers, ${data.effects.length} effects (${unreviewed} unreviewed), ${data.citations.length} citations`,
  );
}
