import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadData, validateData, type RangefinderData } from "./validate";

function makeValidData(): RangefinderData {
  return {
    substances: [
      {
        id: "biotin",
        name: "Biotin",
        class: "supplement",
        halfLifeNote: "Cleared within 24–72 hours after high-dose intake.",
      },
      {
        id: "creatine",
        name: "Creatine monohydrate",
        class: "supplement",
      },
    ],
    aliases: [
      { text: "Vitamin B7", substanceId: "biotin", type: "generic", region: "any" },
      { text: "Creatine", substanceId: "creatine", type: "generic", region: "any" },
    ],
    markers: [
      {
        id: "tsh",
        name: "TSH",
        loinc: ["3016-3"],
        reportNames: ["TSH", "Thyroid Stimulating Hormone"],
        canonicalUnit: "mIU/L",
        conversions: [{ unit: "uIU/mL", factor: 1 }],
        defaultRanges: [{ range: [0.4, 4.0] }],
      },
      {
        id: "creatinine",
        name: "Creatinine",
        loinc: ["2160-0"],
        reportNames: ["Creatinine"],
        canonicalUnit: "µmol/L",
        conversions: [{ unit: "mg/dL", factor: 88.4 }],
        defaultRanges: [{ sex: "m", range: [60, 110] }],
      },
    ],
    citations: [
      {
        id: "fda-biotin-2019",
        url: "https://www.fda.gov/medical-devices/safety-communications/update-fda-warns-biotin-may-interfere-lab-tests-fda-safety-communication",
        title: "FDA Safety Communication on Biotin Interference",
        sourceType: "government",
        accessed: "2026-04-01",
      },
      {
        id: "pmid-creatine",
        url: "https://pubmed.ncbi.nlm.nih.gov/10999421/",
        title: "Creatine supplementation and serum creatinine",
        sourceType: "review",
        accessed: "2026-04-01",
      },
    ],
    effects: [
      {
        id: "biotin:tsh",
        substanceId: "biotin",
        markerId: "tsh",
        direction: "down",
        magnitude: "large",
        typicalRangeText: "Can read artificially low or undetectable on affected assays.",
        mechanism: "analytical",
        mechanismText: "Excess serum biotin competes with biotinylated antibodies in the assay.",
        assayTypes: ["streptavidin-biotin immunoassay"],
        onset: { minDays: 0, maxDays: 1 },
        offset: { minDays: 1, maxDays: 3 },
        evidence: "A",
        citationIds: ["fda-biotin-2019"],
        sourceUrl: "https://www.fda.gov/medical-devices/safety-communications/update-fda-warns-biotin-may-interfere-lab-tests-fda-safety-communication",
        caveats:
          "Some labs suggest a 48–72h pause in high-dose biotin; confirm with your lab or clinician.",
        reviewed: true,
        reviewedBy: "editor",
        lastReviewed: "2026-04-01",
      },
      {
        id: "creatine:creatinine",
        substanceId: "creatine",
        markerId: "creatinine",
        direction: "up",
        magnitude: "small",
        typicalRangeText: "Typically an increase of 10–20% above baseline.",
        mechanism: "physiological",
        mechanismText: "Creatine converts non-enzymatically to creatinine.",
        onset: { minDays: 3, maxDays: 14 },
        offset: { minDays: 7, maxDays: 14 },
        evidence: "B",
        citationIds: ["pmid-creatine"],
        sourceUrl: "https://pubmed.ncbi.nlm.nih.gov/10999421/",
        reviewed: false,
      },
    ],
  };
}

describe("validateData", () => {
  it("accepts a valid dataset", () => {
    expect(validateData(makeValidData())).toEqual([]);
  });

  it("catches duplicate ids per collection", () => {
    const d = makeValidData();
    d.substances.push({ ...d.substances[0] });
    d.markers.push({ ...d.markers[0] });
    d.citations.push({ ...d.citations[0] });
    d.effects.push({ ...d.effects[0] });
    const errs = validateData(d);
    expect(errs.some((e) => e.includes("duplicate substance id"))).toBe(true);
    expect(errs.some((e) => e.includes("duplicate marker id"))).toBe(true);
    expect(errs.some((e) => e.includes("duplicate citation id"))).toBe(true);
    expect(errs.some((e) => e.includes("duplicate effect id"))).toBe(true);
  });

  it("catches invalid enums", () => {
    const d = makeValidData();
    (d.substances[0] as { class: string }).class = "magic";
    (d.aliases[0] as { type: string }).type = "nickname";
    (d.aliases[0] as { region: string }).region = "UK";
    (d.effects[0] as { direction: string }).direction = "sideways";
    (d.effects[0] as { magnitude: string }).magnitude = "huge";
    (d.effects[0] as { mechanism: string }).mechanism = "other";
    (d.effects[0] as { evidence: string }).evidence = "Z";
    (d.citations[0] as { sourceType: string }).sourceType = "blog";
    const errs = validateData(d);
    expect(errs.length).toBeGreaterThanOrEqual(8);
  });

  it("validates effect references, id format, assayTypes, windows, and review metadata", () => {
    const d = makeValidData();
    d.effects[0].id = "wrong-id";
    d.effects[0].citationIds = ["missing-cit"];
    d.effects[0].assayTypes = [];
    d.effects[0].onset = { minDays: 5, maxDays: 2 };
    d.effects[0].reviewedBy = "";
    d.effects[0].lastReviewed = "2026-13-99";
    d.effects[1].assayTypes = ["should-not-be-here"];
    d.effects[1].offset = { minDays: -1, maxDays: 5 };
    const errs = validateData(d);
    expect(errs.some((e) => e.includes('id must equal "biotin:tsh"'))).toBe(true);
    expect(errs.some((e) => e.includes("unknown citationId"))).toBe(true);
    expect(errs.some((e) => e.includes("analytical effects must have non-empty assayTypes"))).toBe(
      true,
    );
    expect(errs.some((e) => e.includes("non-analytical effects must not specify assayTypes"))).toBe(
      true,
    );
    expect(errs.some((e) => e.includes('"onset" window'))).toBe(true);
    expect(errs.some((e) => e.includes('"offset" window'))).toBe(true);
    expect(errs.some((e) => e.includes("reviewedBy"))).toBe(true);
    expect(errs.some((e) => e.includes("lastReviewed"))).toBe(true);
  });

  it("validates aliases and markers", () => {
    const d = makeValidData();
    d.aliases.push({ text: "Orphan", substanceId: "nonexistent", type: "brand", region: "US" });
    d.markers[0].loinc = ["bad-loinc"];
    d.markers[0].reportNames = [];
    d.markers[0].conversions = [{ unit: "x", factor: 0 }];
    d.markers[0].defaultRanges = [{ range: [5, 5] }];
    const errs = validateData(d);
    expect(errs.some((e) => e.includes('unknown substanceId "nonexistent"'))).toBe(true);
    expect(errs.some((e) => e.includes("invalid LOINC"))).toBe(true);
    expect(errs.some((e) => e.includes("at least 1 reportName"))).toBe(true);
    expect(errs.some((e) => e.includes("factor must be > 0"))).toBe(true);
    expect(errs.some((e) => e.includes("low < high"))).toBe(true);
  });

  it("validates citation URLs, dates, and banned source hosts", () => {
    const d = makeValidData();
    d.citations[0].url = "http://www.fda.gov/test";
    d.citations[0].accessed = "04/01/2026";
    d.citations[1].url = "https://www.drugs.com/monograph/creatine.html";
    d.citations.push(
      {
        id: "c-lexi",
        url: "https://online.lexicomp.com/lco/action/home",
        title: "Lexicomp entry",
        sourceType: "other",
        accessed: "2026-04-01",
      },
      {
        id: "c-natmed",
        url: "https://naturalmedicines.therapeuticresearch.com/databases",
        title: "Natural Medicines",
        sourceType: "other",
        accessed: "2026-04-01",
      },
      {
        id: "c-lto",
        url: "https://www.labtestsonline.org/tests/tsh",
        title: "Lab Tests Online",
        sourceType: "other",
        accessed: "2026-04-01",
      },
    );
    const errs = validateData(d);
    expect(errs.some((e) => e.includes('must start with "https://"'))).toBe(true);
    expect(errs.some((e) => e.includes("accessed must be YYYY-MM-DD"))).toBe(true);
    expect(errs.filter((e) => e.includes("banned-source list"))).toHaveLength(4);
  });

  it("flags banned wording in user-facing strings", () => {
    const d = makeValidData();
    d.effects[0].caveats = "Pause biotin for 48 hours.";
    d.effects[1].askDoctorIf = "Nothing to worry about unless you have symptoms.";
    d.substances[0].halfLifeNote = "Safe to take daily.";
    const errs = validateData(d);
    expect(errs.some((e) => e.includes("caveats") && e.includes("pause"))).toBe(true);
    expect(errs.some((e) => e.includes("askDoctorIf") && e.includes("nothing to worry about"))).toBe(
      true,
    );
    expect(errs.some((e) => e.includes("halfLifeNote") && e.includes("safe"))).toBe(true);
  });

  const dataFiles = [
    "substances.json",
    "aliases.json",
    "markers.json",
    "effects.json",
    "citations.json",
  ];
  const hasRealData = dataFiles.every((f) => existsSync(new URL(`./${f}`, import.meta.url)));

  it.skipIf(!hasRealData)("real data files in src/rf/data pass validateData(loadData())", () => {
    expect(validateData(loadData())).toEqual([]);
  });
});

describe("validateData evidence fields", () => {
  it("rejects a sourceUrl that is not one of the effect's citations", () => {
    const d = makeValidData();
    d.effects[1].sourceUrl = "https://example.org/other";
    expect(validateData(d).some((e) => e.includes("sourceUrl"))).toBe(true);
  });

  it("rejects an evidenceQuote of 25 or more words", () => {
    const d = makeValidData();
    d.effects[1].evidenceQuote = Array(25).fill("word").join(" ");
    expect(validateData(d).some((e) => e.includes("evidenceQuote"))).toBe(true);
  });
});
