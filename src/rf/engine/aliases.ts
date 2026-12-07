import type { Alias, Substance } from "./types";

export interface AliasSearchResult {
  substance: Substance;
  alias: Alias;
  score: number;
}

export interface AliasSearchOptions {
  region?: "CA" | "US";
  limit?: number;
}

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** True Damerau-Levenshtein distance (adjacent transpositions cost 1). */
function damerauLevenshtein(a: string, b: string): number {
  const lenA = a.length;
  const lenB = b.length;
  if (lenA === 0) return lenB;
  if (lenB === 0) return lenA;

  const maxDist = lenA + lenB;
  const d: number[][] = Array.from({ length: lenA + 2 }, () => new Array<number>(lenB + 2).fill(0));
  d[0][0] = maxDist;

  for (let i = 0; i <= lenA; i++) {
    d[i + 1][0] = maxDist;
    d[i + 1][1] = i;
  }
  for (let j = 0; j <= lenB; j++) {
    d[0][j + 1] = maxDist;
    d[1][j + 1] = j;
  }

  const lastRow = new Map<string, number>();

  for (let i = 1; i <= lenA; i++) {
    let lastMatchCol = 0;
    const chA = a[i - 1];
    for (let j = 1; j <= lenB; j++) {
      const chB = b[j - 1];
      const i1 = lastRow.get(chB) ?? 0;
      const j1 = lastMatchCol;
      let cost = 1;
      if (chA === chB) {
        cost = 0;
        lastMatchCol = j;
      }

      d[i + 1][j + 1] = Math.min(
        d[i][j] + cost, // substitution / match
        d[i + 1][j] + 1, // insertion
        d[i][j + 1] + 1, // deletion
        d[i1][j1] + (i - i1 - 1) + 1 + (j - j1 - 1), // transposition
      );
    }
    lastRow.set(chA, i);
  }

  return d[lenA + 1][lenB + 1];
}

function scoreMatch(normQuery: string, normTarget: string): number {
  if (!normTarget) return 0;
  if (normTarget === normQuery) return 100;
  if (normTarget.startsWith(normQuery)) return 80;
  if (normTarget.includes(normQuery)) return 60;

  if (normQuery.length < 2) return 0;
  const maxDist = normQuery.length <= 5 ? 1 : 2;
  if (Math.abs(normQuery.length - normTarget.length) > maxDist) return 0;

  const dist = damerauLevenshtein(normQuery, normTarget);
  if (dist <= maxDist) {
    return dist === 1 ? 40 : 20;
  }
  return 0;
}

function regionPriority(alias: Alias, region?: "CA" | "US"): number {
  if (!region) return 0;
  return alias.region === "any" || alias.region === region ? 1 : 0;
}

interface Candidate {
  substance: Substance;
  alias: Alias;
  score: number;
  normText: string;
  explicit: boolean;
}

function isBetterCandidate(a: Candidate, b: Candidate, region?: "CA" | "US"): boolean {
  if (a.score !== b.score) return a.score > b.score;
  const regA = regionPriority(a.alias, region);
  const regB = regionPriority(b.alias, region);
  if (regA !== regB) return regA > regB;
  if (a.explicit !== b.explicit) return a.explicit;
  if (a.normText.length !== b.normText.length) return a.normText.length < b.normText.length;
  return a.alias.text.localeCompare(b.alias.text) < 0;
}

export function searchAliases(
  query: string,
  aliases: Alias[],
  substances: Substance[],
  opts?: AliasSearchOptions,
): AliasSearchResult[] {
  const normQuery = normalize(query);
  if (!normQuery) return [];

  const limit = opts?.limit ?? 10;
  if (limit <= 0) return [];
  const region = opts?.region;

  const substanceById = new Map<string, Substance>();
  for (const s of substances) {
    substanceById.set(s.id, s);
  }

  const bestBySubstance = new Map<string, Candidate>();

  const consider = (substance: Substance, alias: Alias, explicit: boolean) => {
    const normText = normalize(alias.text);
    const score = scoreMatch(normQuery, normText);
    if (score === 0) return;

    const candidate: Candidate = { substance, alias, score, normText, explicit };
    const prev = bestBySubstance.get(substance.id);
    if (!prev || isBetterCandidate(candidate, prev, region)) {
      bestBySubstance.set(substance.id, candidate);
    }
  };

  for (const alias of aliases) {
    const substance = substanceById.get(alias.substanceId);
    if (!substance) continue;
    consider(substance, alias, true);
  }

  for (const substance of substances) {
    consider(
      substance,
      { text: substance.name, substanceId: substance.id, type: "generic", region: "any" },
      false,
    );
    if (substance.id !== substance.name) {
      consider(
        substance,
        { text: substance.id, substanceId: substance.id, type: "generic", region: "any" },
        false,
      );
    }
  }

  return Array.from(bestBySubstance.values())
    .sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score;
      const regA = regionPriority(a.alias, region);
      const regB = regionPriority(b.alias, region);
      if (regA !== regB) return regB - regA;
      if (a.normText.length !== b.normText.length) return a.normText.length - b.normText.length;
      return a.substance.name.localeCompare(b.substance.name);
    })
    .slice(0, limit)
    .map(({ substance, alias, score }) => ({ substance, alias, score }));
}
