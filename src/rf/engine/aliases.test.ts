import { describe, expect, it } from "vitest";
import { searchAliases } from "./aliases";
import type { Alias, Substance } from "./types";

const substances: Substance[] = [
  { id: "semaglutide", name: "Semaglutide", class: "rx" },
  { id: "testosterone", name: "Testosterone", class: "steroid" },
  { id: "atorvastatin", name: "Atorvastatin", class: "rx" },
  { id: "acetaminophen", name: "Acetaminophen", class: "otc" },
  { id: "biotin", name: "Biotin", class: "supplement" },
  { id: "hard-training-48h", name: "Hard training (last 48h)", class: "context" },
  { id: "metformin", name: "Metformin", class: "rx" },
];

const aliases: Alias[] = [
  { text: "Ozempic", substanceId: "semaglutide", type: "brand", region: "any" },
  { text: "Wegovy", substanceId: "semaglutide", type: "brand", region: "any" },
  { text: "Test-Cyp", substanceId: "testosterone", type: "slang", region: "any" },
  { text: "Testosterone Cypionate", substanceId: "testosterone", type: "generic", region: "any" },
  { text: "Lipitor", substanceId: "atorvastatin", type: "brand", region: "any" },
  { text: "Apo-Atorvastatin", substanceId: "atorvastatin", type: "brand", region: "CA" },
  { text: "Tylenol", substanceId: "acetaminophen", type: "brand", region: "any" },
  { text: "Atasol", substanceId: "acetaminophen", type: "brand", region: "CA" },
  { text: "Glucophage", substanceId: "metformin", type: "brand", region: "US" },
  { text: "Glucophage", substanceId: "atorvastatin", type: "brand", region: "CA" }, // fixture for region tie-break
  { text: "Vitamin B7", substanceId: "biotin", type: "generic", region: "any" },
  { text: "Caféine", substanceId: "biotin", type: "slang", region: "any" }, // fixture for accent stripping
];

describe("searchAliases", () => {
  it("returns empty array for empty or punctuation-only queries", () => {
    expect(searchAliases("", aliases, substances)).toEqual([]);
    expect(searchAliases("   ---  ", aliases, substances)).toEqual([]);
  });

  it("matches brand aliases like Ozempic -> semaglutide", () => {
    const res = searchAliases("Ozempic", aliases, substances);
    expect(res.length).toBeGreaterThan(0);
    expect(res[0].substance.id).toBe("semaglutide");
    expect(res[0].alias.text).toBe("Ozempic");
  });

  it("normalizes punctuation, hyphens, case, and accents (test cyp == Test-Cyp)", () => {
    const res = searchAliases("test cyp", aliases, substances);
    expect(res[0].substance.id).toBe("testosterone");
    expect(res[0].alias.text).toBe("Test-Cyp");

    const accented = searchAliases("cafeine", aliases, substances);
    expect(accented[0].substance.id).toBe("biotin");
  });

  it("matches misspellings via Damerau-Levenshtein (atorvastain -> atorvastatin)", () => {
    const res = searchAliases("atorvastain", aliases, substances);
    expect(res[0].substance.id).toBe("atorvastatin");

    // Transposition (distance 1 for short query <= 5 chars)
    const shortFuzzy = searchAliases("boitin", aliases, substances);
    expect(shortFuzzy[0].substance.id).toBe("biotin");

    // Distance 2 for query <= 5 chars should NOT fuzzy match
    expect(searchAliases("bxxxx", aliases, substances)).toEqual([]);
  });

  it("matches substance.name and substance.id directly", () => {
    const byId = searchAliases("hard-training-48h", aliases, substances);
    expect(byId[0].substance.id).toBe("hard-training-48h");

    const byName = searchAliases("Metformin", aliases, substances);
    expect(byName[0].substance.id).toBe("metformin");
  });

  it("ranks exact > prefix > substring > fuzzy and returns one entry per substance", () => {
    const s: Substance[] = [
      { id: "exact", name: "Test", class: "rx" },
      { id: "prefix", name: "Testosterone", class: "steroid" },
      { id: "substr", name: "Pretest", class: "rx" },
      { id: "fuzzy", name: "Tets", class: "rx" },
    ];
    const a: Alias[] = [
      { text: "Testosterone Cypionate", substanceId: "prefix", type: "generic", region: "any" },
      { text: "Testosterone Enanthate", substanceId: "prefix", type: "generic", region: "any" },
    ];
    const res = searchAliases("test", a, s);
    expect(res.map((r) => r.substance.id)).toEqual(["exact", "prefix", "substr", "fuzzy"]);
    expect(res[0].score).toBeGreaterThan(res[1].score);
    expect(res[1].score).toBeGreaterThan(res[2].score);
    expect(res[2].score).toBeGreaterThan(res[3].score);
  });

  it("ranks matching-region and 'any' aliases above other-region aliases at equal score while keeping both", () => {
    const caRes = searchAliases("Glucophage", aliases, substances, { region: "CA" });
    expect(caRes.map((r) => r.substance.id)).toEqual(["atorvastatin", "metformin"]);

    const usRes = searchAliases("Glucophage", aliases, substances, { region: "US" });
    expect(usRes.map((r) => r.substance.id)).toEqual(["metformin", "atorvastatin"]);

    // CA-only brand still returned when region is US
    const caOnly = searchAliases("Atasol", aliases, substances, { region: "US" });
    expect(caOnly.length).toBe(1);
    expect(caOnly[0].substance.id).toBe("acetaminophen");
    expect(caOnly[0].alias.region).toBe("CA");
  });

  it("respects default limit of 10 and custom limit", () => {
    const manySubstances: Substance[] = Array.from({ length: 15 }, (_, i) => ({
      id: `sub-${i}`,
      name: `Alpha ${i}`,
      class: "rx",
    }));
    expect(searchAliases("alpha", [], manySubstances)).toHaveLength(10);
    expect(searchAliases("alpha", [], manySubstances, { limit: 3 })).toHaveLength(3);
  });
});
