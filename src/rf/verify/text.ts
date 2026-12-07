import { createHash } from "node:crypto";
import type { Direction, LabMarker, Mechanism } from "../engine/types.ts";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  thinsp: " ",
  ensp: " ",
  emsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
  minus: "\u2212",
  times: "\u00D7",
  plusmn: "\u00B1",
  ge: "\u2265",
  le: "\u2264",
  micro: "\u00B5",
  mu: "\u03BC",
  alpha: "\u03B1",
  beta: "\u03B2",
  gamma: "\u03B3",
  deg: "\u00B0",
  reg: "\u00AE",
  copy: "\u00A9",
  trade: "\u2122",
  hellip: "\u2026",
};

const BLOCK_TAG_RE =
  /<\/?(?:p|div|br|hr|li|ul|ol|dl|dt|dd|tr|td|th|table|thead|tbody|tfoot|caption|h[1-6]|section|sec|article|header|footer|nav|aside|main|blockquote|pre|figure|figcaption|title|paragraph|item|list|text|component|entry|row|cell|col|note|footnote|label|subject|abstract|body|back|front|ref|mixed-citation|element-citation)\b[^>]*\/?>/gi;

const ANY_TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9:._-]*(?:\s[^<>]*)?\/?>/g;

function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, code: string) => {
    if (code.startsWith("#x") || code.startsWith("#X")) {
      const cp = Number.parseInt(code.slice(2), 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    if (code.startsWith("#")) {
      const cp = Number.parseInt(code.slice(1), 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? match;
  });
}

/**
 * Normalize XML/HTML or plain quote text identically:
 * strip XML/HTML tags, decode entities, Unicode NFKC, collapse whitespace, trim.
 * Preserves case for case-sensitive verbatim quote matching.
 */
export function normalizeText(raw: string): string {
  const withoutMarkup = raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\?[\s\S]*?\?>/g, " ")
    .replace(/<!DOCTYPE[^>]*>/gi, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(BLOCK_TAG_RE, " ")
    .replace(ANY_TAG_RE, "");

  return decodeEntities(withoutMarkup)
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();
}

export function hashNormalized(normalized: string): string {
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

export function hashSourceText(raw: string): string {
  return hashNormalized(normalizeText(raw));
}

/** Small, centralized direction word patterns for claim checking. */
export const DIRECTION_PATTERNS = {
  up: [
    /\bincreas\w*/i,
    /\belevat\w*/i,
    /\bris(?:e|es|en|ing)\b/i,
    /\brais(?:e|es|ed|ing)\b/i,
    /\bhigh(?:er|est)?\b/i,
    /\bhyper[a-z]+\b/i,
    /\babove\b/i,
    /\bexcess\w*/i,
    /\boverestimat\w*/i,
    /\bupward\w*/i,
    /\bprolong\w*/i,
  ],
  down: [
    /\bdecreas\w*/i,
    /\blower\w*/i,
    /\breduc\w*/i,
    /\bfall(?:s|en|ing)?\b/i,
    /\bfell\b/i,
    /\blow(?:er|est)?\b/i,
    /\bbelow\b/i,
    /\bdeficien\w*/i,
    /\bhypo[a-z]+\b/i,
    /\bsuppress\w*/i,
    /\bdeplet\w*/i,
    /\bdeclin\w*/i,
    /\bdrop(?:s|ped|ping)?\b/i,
    /\bunderestimat\w*/i,
    /\bdiminish\w*/i,
    /\binhibit\w*/i,
  ],
  analyticalUp: [/\bfalsely\s+(?:high|elevated|increased)\b/i, /\binterfer\w*/i],
  analyticalDown: [/\bfalsely\s+(?:low|decreased|depressed|reduced)\b/i, /\binterfer\w*/i],
} as const;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function termToRegex(term: string): RegExp | null {
  const cleaned = term.normalize("NFKC").trim();
  if (cleaned.length < 2) return null;
  const parts = cleaned.split(/[\s-]+/).filter(Boolean);
  if (parts.length === 0) return null;
  const body = parts
    .map((p, idx) => {
      const escaped = escapeRegex(p);
      // Allow singular/plural match on trailing longer word (e.g. triglyceride/triglycerides).
      if (idx === parts.length - 1 && p.length >= 5 && /^[a-z]+$/i.test(p)) {
        const stem = p.endsWith("s") ? escapeRegex(p.slice(0, -1)) : escaped;
        return `${stem}s?`;
      }
      return escaped;
    })
    .join("[\\s-]+");
  return new RegExp(`(?<![a-z0-9])${body}(?![a-z0-9])`, "i");
}

function collectMarkerTerms(marker: LabMarker, loincLongNames: string[]): string[] {
  const terms = new Set<string>();
  const add = (value: string) => {
    const trimmed = value.trim();
    if (trimmed.length >= 2) terms.add(trimmed);
  };

  add(marker.name);
  // Also include parenthetical parts, e.g. "Parathyroid hormone (PTH)" -> "Parathyroid hormone", "PTH".
  const parenMatch = marker.name.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
  if (parenMatch) {
    add(parenMatch[1]);
    for (const part of parenMatch[2].split(/[;,]/)) {
      add(part);
    }
  }

  for (const rn of marker.reportNames) {
    add(rn);
  }

  for (const lcn of loincLongNames) {
    add(lcn);
    // Extract analyte prefix before "[...]" or " in " for practical matching in prose.
    const prefix = lcn.split(/\s*\[|\s+in\s+/i)[0]?.trim();
    if (prefix) {
      add(prefix);
      const beforeDot = prefix.split(".")[0]?.trim();
      if (beforeDot && beforeDot.length >= 3) add(beforeDot);
      const lcnParen = prefix.match(/^(.+?)\s*\(([^)]+)\)/);
      if (lcnParen) {
        add(lcnParen[1]);
        add(lcnParen[2]);
      }
    }
  }

  return [...terms];
}

/** Clinical words that name a marker without using its lab name (hypokalemia → potassium). */
const CLINICAL_TERMS: Record<string, RegExp> = {
  potassium: /kala?emi/i,
  sodium: /natra?emi/i,
  calcium: /calca?emi/i,
  magnesium: /magnesa?emi/i,
  "uric-acid": /urica?emi|\burate\b/i,
  glucose: /glyca?emi|blood sugar/i,
  alt: /transaminase|aminotransferase/i,
  ast: /transaminase|aminotransferase/i,
  bili: /bilirubin|jaundice/i,
  lh: /gonadotropin/i,
  testo: /testosterone/i,
  "total-t4": /thyroxine|\bT4\b/,
};

export interface ClaimCheckResult {
  ok: boolean;
  reasons: string[];
}

export function checkClaim(
  quote: string,
  marker: LabMarker,
  direction: Direction,
  mechanism: Mechanism,
  loincLongNames: string[] = [],
): ClaimCheckResult {
  const normalizedQuote = normalizeText(quote);
  const reasons: string[] = [];

  const terms = collectMarkerTerms(marker, loincLongNames);
  const mentionsMarker =
    CLINICAL_TERMS[marker.id]?.test(normalizedQuote) ||
    terms.some((term) => {
      const re = termToRegex(term);
      return re !== null && re.test(normalizedQuote);
    });
  if (!mentionsMarker) {
    reasons.push(`claim check: quote does not mention marker "${marker.name}"`);
  }

  if (direction !== "variable") {
    const patterns: readonly RegExp[] =
      direction === "up"
        ? mechanism === "analytical"
          ? [...DIRECTION_PATTERNS.up, ...DIRECTION_PATTERNS.analyticalUp]
          : DIRECTION_PATTERNS.up
        : mechanism === "analytical"
          ? [...DIRECTION_PATTERNS.down, ...DIRECTION_PATTERNS.analyticalDown]
          : DIRECTION_PATTERNS.down;

    const hasDirection = patterns.some((re) => re.test(normalizedQuote));
    if (!hasDirection) {
      reasons.push(`claim check: quote lacks direction word consistent with "${direction}"`);
    }
  }

  return { ok: reasons.length === 0, reasons };
}

const LOINC_STOPWORDS = new Set([
  "in",
  "of",
  "by",
  "or",
  "and",
  "the",
  "for",
  "with",
  "no",
  "on",
  "to",
  "as",
  "at",
  "serum",
  "plasma",
  "blood",
  "urine",
  "mass",
  "volume",
  "moles",
  "units",
  "ratio",
  "rate",
  "area",
  "fraction",
  "activity",
  "enzymatic",
  "presence",
  "method",
  "count",
  "automated",
  "calculation",
  "formula",
  "total",
  "free",
  "high",
  "low",
  "test",
  "strip",
  "level",
  "sensitivity",
  "addition",
  "based",
  "panel",
  "immunoassay",
  "fasting",
  "intact",
  "specific",
  "general",
  "type",
  "acid",
  "substance",
  "concentration",
  "non",
  "per",
  "hplc",
]);

function significantWords(text: string): Set<string> {
  const words = text
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !LOINC_STOPWORDS.has(w))
    .map((w) => (w.length >= 5 && w.endsWith("s") ? w.slice(0, -1) : w));
  return new Set(words);
}

/**
 * Confirm a LOINC LONG_COMMON_NAME plausibly matches a marker by sharing
 * at least one significant word with marker.name or any marker.reportNames.
 */
export function loincMatchesMarker(longCommonName: string, marker: LabMarker): boolean {
  const loincWords = significantWords(longCommonName);
  if (loincWords.size === 0) return false;

  const markerWords = new Set<string>();
  for (const label of [marker.name, ...marker.reportNames]) {
    for (const w of significantWords(label)) {
      markerWords.add(w);
    }
  }

  for (const w of loincWords) {
    if (markerWords.has(w)) return true;
  }
  return false;
}
