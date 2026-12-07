import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createGunzip, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { RangefinderData } from "../data/validate.ts";
import type { Effect, LabMarker } from "../engine/types.ts";
import {
  collectNeededNbkIds,
  extractBookPartId,
  extractLivertoxChaptersFromStream,
  extractNbkId,
  LIVERTOX_CACHE_TTL_MS,
  parseBookshelfChapterPartId,
  parseLitarchFileList,
  shouldRefreshLivertox,
  streamTarEntries,
  type LivertoxIndex,
} from "./livertox.ts";
import {
  checkClaim,
  checkPmcLicense,
  hashNormalized,
  hashSourceText,
  isBotChallenge,
  loincMatchesMarker,
  normalizeText,
  officialRoute,
  renderMarkdownReport,
  verifyCi,
  verifyEffects,
  withAutoVerified,
  type BlindOpinion,
  type Fetcher,
  type FetchResult,
  type LivertoxLoader,
} from "./verify.ts";

function ok(body: string, contentType = "text/html"): FetchResult {
  return { status: 200, body, contentType };
}

function makeStubFetcher(routes: Record<string, FetchResult>): Fetcher {
  return async (url: string) =>
    routes[url] ?? { status: 404, body: "Not found", contentType: "text/plain" };
}

const ALT_MARKER: LabMarker = {
  id: "alt",
  name: "ALT",
  loinc: ["1742-6"],
  reportNames: ["ALT", "SGPT", "Alanine aminotransferase"],
  canonicalUnit: "U/L",
  conversions: [],
  defaultRanges: [{ range: [10, 50] }],
};

const TSH_MARKER: LabMarker = {
  id: "tsh",
  name: "TSH",
  loinc: ["3016-3"],
  reportNames: ["TSH", "Thyroid-stimulating hormone", "Thyrotropin"],
  canonicalUnit: "mIU/L",
  conversions: [],
  defaultRanges: [{ range: [0.4, 4.0] }],
};

const TG_MARKER: LabMarker = {
  id: "tg",
  name: "Triglycerides",
  loinc: ["2571-8"],
  reportNames: ["Triglycerides", "TG"],
  canonicalUnit: "mmol/L",
  conversions: [],
  defaultRanges: [{ range: [0.4, 1.7] }],
};

function makeFixtureData(effects: Effect[], markers: LabMarker[] = [ALT_MARKER, TSH_MARKER]): RangefinderData {
  return {
    substances: [
      { id: "atorvastatin", name: "Atorvastatin", class: "rx" },
      { id: "biotin", name: "Biotin", class: "supplement" },
      { id: "creatine", name: "Creatine", class: "supplement" },
    ],
    aliases: [],
    markers,
    citations: [],
    effects,
  };
}

function makeEffect(overrides: Partial<Effect> = {}): Effect {
  return {
    id: "atorvastatin:alt",
    substanceId: "atorvastatin",
    markerId: "alt",
    direction: "up",
    magnitude: "small",
    typicalRangeText: "Mild transaminase rises can occur.",
    mechanism: "physiological",
    mechanismText: "Hepatic enzyme induction.",
    onset: { minDays: 14, maxDays: 84 },
    offset: { minDays: 14, maxDays: 60 },
    evidence: "A",
    citationIds: ["dm-atorva"],
    sourceUrl: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=abc-123",
    evidenceQuote: "Serum ALT levels may increase during therapy.",
    reviewed: false,
    ...overrides,
  };
}

describe("normalizeText and hashing", () => {
  it("strips XML/HTML tags, preserves inline flow, decodes entities, applies NFKC, and collapses whitespace", () => {
    const raw = `
      <?xml version="1.0"?>
      <!-- comment -->
      <section>
        <p>Serum <b>ALT</b> levels&nbsp;&lt;5&times; ULN&#x2013;may&nbsp;increase.</p>
        <script>const secret = "ignored";</script>
        <p>Dose (<linkHtml href="#s1">1.1</linkHtml>) &amp; CO<sub>2</sub> fi\uFB01.</p>
      </section>
    `;
    expect(normalizeText(raw)).toBe(
      "Serum ALT levels <5× ULN–may increase. Dose (1.1) & CO2 fifi.",
    );
  });

  it("keeps numeric comparisons like <5 untouched and preserves case", () => {
    expect(normalizeText("ALT <5 U/L vs alt >10 U/L")).toBe("ALT <5 U/L vs alt >10 U/L");
  });

  it("produces consistent sha256 hashes for raw vs normalized text", () => {
    const raw = "<p>Serum  ALT   increased.</p>";
    const norm = normalizeText(raw);
    expect(norm).toBe("Serum ALT increased.");
    expect(hashSourceText(raw)).toBe(hashNormalized(norm));
    expect(hashNormalized(norm)).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("officialRoute", () => {
  it("maps DailyMed drugInfo URLs to SPL XML API", () => {
    expect(
      officialRoute("https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=0fed2822-3a03-4b64"),
    ).toBe("https://dailymed.nlm.nih.gov/dailymed/services/v2/spls/0fed2822-3a03-4b64.xml");
  });

  it("maps NIH ODS HealthProfessional fact sheets to ODS XML API", () => {
    expect(officialRoute("https://ods.od.nih.gov/factsheets/Biotin-HealthProfessional/")).toBe(
      "https://ods.od.nih.gov/api/index.aspx?resourcename=Biotin&readinglevel=Health%20Professional&outputformat=XML",
    );
  });

  it("maps PMC articles to NCBI E-utilities JATS XML", () => {
    expect(officialRoute("https://pmc.ncbi.nlm.nih.gov/articles/PMC10204391/")).toBe(
      "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=10204391",
    );
  });

  it("passes www.fda.gov URLs through directly", () => {
    const fda =
      "https://www.fda.gov/medical-devices/in-vitro-diagnostics/biotin-interference-troponin-lab-tests-assays-subject-biotin-interference";
    expect(officialRoute(fda)).toBe(fda);
  });

  it("maps NCBI Bookshelf / LiverTox URLs to local livertox:// routes", () => {
    expect(officialRoute("https://www.ncbi.nlm.nih.gov/books/NBK547925/")).toBe(
      "livertox://NBK547925",
    );
    expect(officialRoute("https://www.ncbi.nlm.nih.gov/books/nbk548536")).toBe(
      "livertox://NBK548536",
    );
  });

  it("returns null for PubMed, DOI, PDF, and unknown hosts", () => {
    expect(officialRoute("https://pubmed.ncbi.nlm.nih.gov/22459616/")).toBeNull();
    expect(officialRoute("https://doi.org/10.14218/JCTH.2022.00207")).toBeNull();
    expect(officialRoute("https://pdf.hres.ca/dpd_pm/00020979.PDF")).toBeNull();
    expect(officialRoute("not-a-url")).toBeNull();
  });
});

describe("checkPmcLicense and isBotChallenge", () => {
  it("accepts CC BY and CC0 licenses and rejects NC/ND/SA or missing licenses", () => {
    expect(
      checkPmcLicense(
        `<article><license><ali:license_ref>https://creativecommons.org/licenses/by/4.0/</ali:license_ref></license></article>`,
      ).quotable,
    ).toBe(true);
    expect(
      checkPmcLicense(
        `<article><license>https://creativecommons.org/publicdomain/zero/1.0/</license></article>`,
      ).quotable,
    ).toBe(true);
    expect(
      checkPmcLicense(
        `<article><license>https://creativecommons.org/licenses/by-nc/4.0/</license></article>`,
      ).quotable,
    ).toBe(false);
    expect(
      checkPmcLicense(
        `<article><license>https://creativecommons.org/licenses/by-nc-nd/4.0/</license></article>`,
      ).quotable,
    ).toBe(false);
    expect(checkPmcLicense(`<article><article-meta></article-meta></article>`).quotable).toBe(false);
  });

  it("detects Cloudflare, reCAPTCHA, and PubMed PoW challenges", () => {
    expect(isBotChallenge(403, "<html><head><title>Just a moment...</title></head></html>")).toBe(
      true,
    );
    expect(
      isBotChallenge(
        200,
        '<!doctype html><head><base href="https://www.google.com/recaptcha/challengepage/"></head>',
      ),
    ).toBe(true);
    expect(
      isBotChallenge(203, "<script>const x = '__identity_pow_cookie_check_';</script>"),
    ).toBe(true);
    expect(isBotChallenge(200, "<html><body>Normal FDA page</body></html>")).toBe(false);
  });
});

describe("checkClaim and loincMatchesMarker", () => {
  it("matches marker via name, reportNames, or LOINC long common name and enforces word boundaries", () => {
    expect(
      checkClaim("Alanine aminotransferase was elevated in patients.", ALT_MARKER, "up", "physiological").ok,
    ).toBe(true);
    expect(
      checkClaim(
        "Elevated serum transaminase levels occurred.",
        ALT_MARKER,
        "up",
        "physiological",
        ["Alanine aminotransferase [Enzymatic activity/volume] in Serum or Plasma"],
      ).ok,
    ).toBe(true); // "transaminases" = ALT + AST
    // "alter" must not match "ALT"
    expect(
      checkClaim("May alter liver enzymes and increase risk.", ALT_MARKER, "up", "physiological").ok,
    ).toBe(false);
  });

  it("checks direction words for up, down, variable, and analytical interference", () => {
    expect(checkClaim("TSH decreased significantly.", TSH_MARKER, "down", "physiological").ok).toBe(
      true,
    );
    expect(checkClaim("TSH increased significantly.", TSH_MARKER, "down", "physiological").ok).toBe(
      false,
    );
    expect(checkClaim("TSH values varied across cohorts.", TSH_MARKER, "variable", "physiological").ok).toBe(
      true,
    );
    expect(
      checkClaim(
        "Biotin can cause falsely low TSH results in assays.",
        TSH_MARKER,
        "down",
        "analytical",
      ).ok,
    ).toBe(true);
    expect(
      checkClaim("Biotin may interfere with TSH immunoassays.", TSH_MARKER, "down", "analytical").ok,
    ).toBe(true);
    expect(
      checkClaim("Biotin may interfere with TSH immunoassays.", TSH_MARKER, "down", "physiological").ok,
    ).toBe(false);
  });

  it("matches LOINC long common names plausibly and rejects stopword-only overlaps", () => {
    expect(
      loincMatchesMarker(
        "Triglyceride [Moles/volume] in Serum or Plasma",
        TG_MARKER,
      ),
    ).toBe(true);
    expect(
      loincMatchesMarker("Thyrotropin [Units/volume] in Serum or Plasma", TSH_MARKER),
    ).toBe(true);
    expect(
      loincMatchesMarker("Glucose [Mass/volume] in Serum or Plasma", ALT_MARKER),
    ).toBe(false);
  });
});

describe("verifyEffects grouping, blind opinions, LOINC, and key-order preservation", () => {
  const dmHtml = "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=abc-123";
  const dmXml = "https://dailymed.nlm.nih.gov/dailymed/services/v2/spls/abc-123.xml";
  const pmcUrl = "https://pmc.ncbi.nlm.nih.gov/articles/PMC10204391/";
  const pmcApi = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=10204391";
  const loincAlt =
    "https://clinicaltables.nlm.nih.gov/api/loinc_items/v3/search?terms=1742-6&df=LOINC_NUM,LONG_COMMON_NAME";
  const loincTsh =
    "https://clinicaltables.nlm.nih.gov/api/loinc_items/v3/search?terms=3016-3&df=LOINC_NUM,LONG_COMMON_NAME";

  const dmBody = `<document><section><p>Serum ALT levels may increase during therapy.</p></section></document>`;
  const pmcBody = `<article><permissions><license>https://creativecommons.org/licenses/by/4.0/</license></permissions><body><p>Serum ALT levels were elevated in cases.</p></body></article>`;

  const baseStubs: Record<string, FetchResult> = {
    [dmHtml]: ok("<html><body>DailyMed page</body></html>"),
    [dmXml]: ok(dmBody, "application/xml"),
    [pmcUrl]: ok('<!doctype html><head><base href="https://www.google.com/recaptcha/challengepage/"></head>'),
    [pmcApi]: ok(pmcBody, "application/xml"),
    [loincAlt]: ok(
      JSON.stringify([
        1,
        ["1742-6"],
        null,
        [["1742-6", "Alanine aminotransferase [Enzymatic activity/volume] in Serum or Plasma"]],
      ]),
      "application/json",
    ),
    [loincTsh]: ok(
      JSON.stringify([
        1,
        ["3016-3"],
        null,
        [["3016-3", "Thyrotropin [Units/volume] in Serum or Plasma"]],
      ]),
      "application/json",
    ),
  };

  it("marks an effect ✅ when link, verbatim quote, claim, LOINC, and blind opinion all pass", async () => {
    const effect = makeEffect();
    const blindOpinions: BlindOpinion[] = [
      {
        substanceId: "atorvastatin",
        sourceUrl: dmHtml,
        sourceHash: hashSourceText(dmBody),
        markers: [{ markerId: "alt", direction: "up" }],
      },
    ];

    const report = await verifyEffects(makeFixtureData([effect]), {
      fetcher: makeStubFetcher(baseStubs),
      blindOpinions,
      today: "2026-12-06",
    });

    expect(report.counts).toEqual({ pass: 1, warn: 0, fail: 0, markersWithLoincIssues: 0 });
    expect(report.results[0].group).toBe("pass");

    const md = renderMarkdownReport(report);
    expect(md).toContain("## ✅ All checks passed");
    expect(md).toContain("Atorvastatin");
    expect(md).toContain("Serum ALT levels may increase during therapy.");
  });

  it("passes challenged PMC links via official API with exact note", async () => {
    const effect = makeEffect({
      sourceUrl: pmcUrl,
      evidenceQuote: "Serum ALT levels were elevated in cases.",
    });
    const blindOpinions: BlindOpinion[] = [
      {
        substanceId: "atorvastatin",
        sourceUrl: pmcUrl,
        sourceHash: hashSourceText(pmcBody),
        markers: [{ markerId: "alt", direction: "up" }],
      },
    ];

    const report = await verifyEffects(makeFixtureData([effect]), {
      fetcher: makeStubFetcher(baseStubs),
      blindOpinions,
      today: "2026-12-06",
    });

    expect(report.results[0].group).toBe("pass");
    expect(report.results[0].link.note).toBe("checked via official API (site challenges scripts)");
  });

  it("marks broken link and verbatim quote mismatch as ❌ failed", async () => {
    const broken = makeEffect({
      id: "atorvastatin:tsh",
      markerId: "tsh",
      sourceUrl: "https://www.fda.gov/does-not-exist",
      evidenceQuote: "TSH increased.",
    });
    const badQuote = makeEffect({
      id: "atorvastatin:alt",
      evidenceQuote: "Serum ALT levels quadruple every Tuesday.",
    });

    const report = await verifyEffects(makeFixtureData([broken, badQuote]), {
      fetcher: makeStubFetcher(baseStubs),
      blindOpinions: [],
      today: "2026-12-06",
    });

    expect(report.counts.fail).toBe(2);
    const byId = new Map(report.results.map((r) => [r.effect.id, r]));
    expect(byId.get("atorvastatin:tsh")?.failReasons[0]).toContain("HTTP 404");
    expect(byId.get("atorvastatin:alt")?.failReasons).toContain(
      "evidenceQuote not found verbatim in source",
    );
  });

  it("collects ALL ⚠️ warnings (missing quote, stale/disagreeing blind opinion, LOINC issue, non-quotable source)", async () => {
    const pubmedUrl = "https://pubmed.ncbi.nlm.nih.gov/22459616/";
    const pubmedApi =
      "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=22459616&retmode=json";

    const effect = makeEffect({
      id: "creatine:alt",
      substanceId: "creatine",
      markerId: "alt",
      sourceUrl: pubmedUrl,
      evidenceQuote: undefined,
    });

    const staleDisagree = makeEffect({
      id: "atorvastatin:alt",
      sourceUrl: dmHtml,
      evidenceQuote: "Serum ALT levels may increase during therapy.",
    });

    const fetcher = makeStubFetcher({
      ...baseStubs,
      [pubmedUrl]: {
        status: 203,
        body: "<script>__identity_pow_cookie_check_</script>",
        contentType: "text/html",
      },
      [pubmedApi]: ok(
        JSON.stringify({ result: { uids: ["22459616"], "22459616": { uid: "22459616" } } }),
        "application/json",
      ),
      // Make ALT LOINC lookup return a non-matching LOINC name
      [loincAlt]: ok(
        JSON.stringify([
          1,
          ["1742-6"],
          null,
          [["1742-6", "Unrelated Glucose [Mass/volume] in Serum"]],
        ]),
        "application/json",
      ),
    });

    const blindOpinions: BlindOpinion[] = [
      {
        substanceId: "atorvastatin",
        sourceUrl: dmHtml,
        sourceHash: "0000000000000000000000000000000000000000000000000000000000000000",
        markers: [{ markerId: "alt", direction: "down" }],
      },
    ];

    const report = await verifyEffects(makeFixtureData([effect, staleDisagree]), {
      fetcher,
      blindOpinions,
      today: "2026-12-06",
    });

    expect(report.counts.fail).toBe(0);
    expect(report.counts.warn).toBe(2);
    expect(report.counts.markersWithLoincIssues).toBe(1);

    const byId = new Map(report.results.map((r) => [r.effect.id, r]));
    expect(byId.get("creatine:alt")?.warnReasons).toEqual(
      expect.arrayContaining([
        "not a quotable FDA/NIH/CC BY source",
        "no evidenceQuote",
        "no blind opinion",
        expect.stringContaining("LOINC 1742-6"),
      ]),
    );
    expect(byId.get("atorvastatin:alt")?.warnReasons).toEqual(
      expect.arrayContaining([
        "blind opinion stale (source changed)",
        "blind reader disagrees: expected up, got down",
        expect.stringContaining("LOINC 1742-6"),
      ]),
    );
  });

  it("withAutoVerified preserves key order and never modifies reviewed fields", () => {
    const original = makeEffect({
      reviewed: false,
    });
    const updated = withAutoVerified(original, true, "2026-12-06");
    expect(updated.autoVerified).toBe(true);
    expect(updated.autoVerifiedAt).toBe("2026-12-06");
    expect(updated.reviewed).toBe(false);
    expect(updated.reviewedBy).toBeUndefined();
    expect(updated.lastReviewed).toBeUndefined();

    const keys = Object.keys(updated);
    expect(keys.indexOf("autoVerified")).toBeLessThan(keys.indexOf("reviewed"));
    expect(keys.indexOf("autoVerifiedAt")).toBe(keys.indexOf("autoVerified") + 1);

    // Re-updating preserves existing key order verbatim
    const updatedAgain = withAutoVerified(updated, false, "2026-12-07");
    expect(Object.keys(updatedAgain)).toEqual(keys);
    expect(updatedAgain.autoVerified).toBe(false);
    expect(updatedAgain.autoVerifiedAt).toBe("2026-12-07");
  });
});

describe("verifyCi", () => {
  const fdaUrl = "https://www.fda.gov/biotin-page";
  const fdaHtml = "<html><body><p>Biotin can cause falsely low TSH results.</p></body></html>";

  it("passes with 0 reviewed effects even when unreviewed effects have broken links", async () => {
    const unreviewedBroken = makeEffect({
      reviewed: false,
      sourceUrl: "https://www.fda.gov/broken",
    });
    const res = await verifyCi(makeFixtureData([unreviewedBroken]), makeStubFetcher({}));
    expect(res).toEqual({ checkedCount: 0, failures: [] });
  });

  it("passes when reviewed effects have working links and matching verbatim quotes", async () => {
    const reviewedOk = makeEffect({
      id: "biotin:tsh",
      substanceId: "biotin",
      markerId: "tsh",
      direction: "down",
      mechanism: "analytical",
      assayTypes: ["streptavidin-biotin immunoassay"],
      sourceUrl: fdaUrl,
      evidenceQuote: "Biotin can cause falsely low TSH results.",
      reviewed: true,
      reviewedBy: "md",
      lastReviewed: "2026-12-01",
    });

    const res = await verifyCi(
      makeFixtureData([reviewedOk]),
      makeStubFetcher({ [fdaUrl]: ok(fdaHtml) }),
    );
    expect(res).toEqual({ checkedCount: 1, failures: [] });
  });

  it("fails when a reviewed effect has a broken link or stale quote", async () => {
    const reviewedBroken = makeEffect({
      id: "atorvastatin:alt",
      sourceUrl: "https://www.fda.gov/404",
      evidenceQuote: "ALT rises.",
      reviewed: true,
      reviewedBy: "md",
      lastReviewed: "2026-12-01",
    });
    const reviewedDrifted = makeEffect({
      id: "biotin:tsh",
      substanceId: "biotin",
      markerId: "tsh",
      sourceUrl: fdaUrl,
      evidenceQuote: "Quote no longer present on page.",
      reviewed: true,
      reviewedBy: "md",
      lastReviewed: "2026-12-01",
    });

    const res = await verifyCi(
      makeFixtureData([reviewedBroken, reviewedDrifted]),
      makeStubFetcher({ [fdaUrl]: ok(fdaHtml) }),
    );
    expect(res.checkedCount).toBe(2);
    expect(res.failures).toHaveLength(2);
    expect(res.failures[0].effectId).toBe("atorvastatin:alt");
    expect(res.failures[1].effectId).toBe("biotin:tsh");
    expect(res.failures[1].reasons).toContain("evidenceQuote no longer matches source");
  });

  it("loads LiverTox lazily in CI: skips bulk loader when no reviewed LiverTox effect has a quote", async () => {
    const nbkUrl = "https://www.ncbi.nlm.nih.gov/books/NBK548536/";
    const nbkSearch =
      "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=books&term=NBK548536&retmode=json";
    let loaderCalls = 0;
    const stubLoader: LivertoxLoader = {
      async getChapter() {
        loaderCalls++;
        return { ok: true, xml: "<book-part><p>ALT elevated.</p></book-part>" };
      },
    };

    const reviewedNoQuote = makeEffect({
      id: "atorvastatin:alt",
      sourceUrl: nbkUrl,
      evidenceQuote: undefined,
      reviewed: true,
      reviewedBy: "md",
      lastReviewed: "2026-12-01",
    });

    const fetcher = makeStubFetcher({
      [nbkUrl]: ok('<!doctype html><head><base href="https://www.google.com/recaptcha/challengepage/"></head>'),
      [nbkSearch]: ok(JSON.stringify({ esearchresult: { count: "6", idlist: ["5709654"] } }), "application/json"),
    });

    const res = await verifyCi(makeFixtureData([reviewedNoQuote]), fetcher, stubLoader);
    expect(res).toEqual({ checkedCount: 1, failures: [] });
    expect(loaderCalls).toBe(0);
  });

  it("verifies reviewed LiverTox quote via local loader and link via esearch fallback", async () => {
    const nbkUrl = "https://www.ncbi.nlm.nih.gov/books/NBK548536/";
    const nbkSearch =
      "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=books&term=NBK548536&retmode=json";
    let loaderCalls = 0;
    const stubLoader: LivertoxLoader = {
      async getChapter(nbk) {
        loaderCalls++;
        expect(nbk).toBe("NBK548536");
        return {
          ok: true,
          xml: `<book-part-wrapper id="Ashwagandha"><body><p>Ashwagandha has been linked to rare instances of liver injury with elevated serum ALT levels.</p></body></book-part-wrapper>`,
        };
      },
    };

    const reviewedLivertox = makeEffect({
      id: "atorvastatin:alt",
      sourceUrl: nbkUrl,
      evidenceQuote: "Ashwagandha has been linked to rare instances of liver injury with elevated serum ALT levels.",
      reviewed: true,
      reviewedBy: "md",
      lastReviewed: "2026-12-01",
    });

    const fetcher = makeStubFetcher({
      [nbkUrl]: ok('<!doctype html><head><base href="https://www.google.com/recaptcha/challengepage/"></head>'),
      [nbkSearch]: ok(JSON.stringify({ esearchresult: { count: "6", idlist: ["5709654"] } }), "application/json"),
    });

    const res = await verifyCi(makeFixtureData([reviewedLivertox]), fetcher, stubLoader);
    expect(res).toEqual({ checkedCount: 1, failures: [] });
    expect(loaderCalls).toBe(1);
  });
});

function buildTarHeader(options: {
  name: string;
  size: number;
  type?: string;
  prefix?: string;
}): Buffer {
  const hdr = Buffer.alloc(512, 0);
  Buffer.from(options.name, "utf8").copy(hdr, 0, 0, Math.min(100, Buffer.byteLength(options.name)));
  Buffer.from("0000644\0", "ascii").copy(hdr, 100);
  Buffer.from("0000000\0", "ascii").copy(hdr, 108);
  Buffer.from("0000000\0", "ascii").copy(hdr, 116);
  Buffer.from(`${options.size.toString(8).padStart(11, "0")}\0`, "ascii").copy(hdr, 124);
  Buffer.from("00000000000\0", "ascii").copy(hdr, 136);
  // Checksum field filled with spaces during computation.
  hdr.fill(0x20, 148, 156);
  hdr[156] = (options.type ?? "0").charCodeAt(0);
  Buffer.from("ustar\0", "ascii").copy(hdr, 257);
  Buffer.from("00", "ascii").copy(hdr, 263);
  if (options.prefix) {
    Buffer.from(options.prefix, "utf8").copy(
      hdr,
      345,
      0,
      Math.min(155, Buffer.byteLength(options.prefix)),
    );
  }
  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += hdr[i];
  Buffer.from(`${checksum.toString(8).padStart(6, "0")}\0 `, "ascii").copy(hdr, 148);
  return hdr;
}

function buildTarEntry(options: {
  name: string;
  content: Buffer | string;
  type?: string;
  prefix?: string;
  gnuLongName?: string;
}): Buffer {
  const parts: Buffer[] = [];
  if (options.gnuLongName) {
    const longBuf = Buffer.from(`${options.gnuLongName}\0`, "utf8");
    parts.push(buildTarHeader({ name: "././@LongLink", size: longBuf.length, type: "L" }));
    parts.push(longBuf);
    const longPad = (512 - (longBuf.length % 512)) % 512;
    if (longPad > 0) parts.push(Buffer.alloc(longPad, 0));
  }
  const body = typeof options.content === "string" ? Buffer.from(options.content, "utf8") : options.content;
  parts.push(
    buildTarHeader({
      name: options.name,
      size: body.length,
      type: options.type,
      prefix: options.prefix,
    }),
  );
  parts.push(body);
  const pad = (512 - (body.length % 512)) % 512;
  if (pad > 0) parts.push(Buffer.alloc(pad, 0));
  return Buffer.concat(parts);
}

async function* chunkBuffer(buf: Buffer, chunkSize: number): AsyncGenerator<Buffer> {
  for (let offset = 0; offset < buf.length; offset += chunkSize) {
    yield buf.subarray(offset, Math.min(buf.length, offset + chunkSize));
  }
}

describe("LiverTox tar streaming, NBK extraction, and refresh policy", () => {
  it("streams tar entries across arbitrary chunk boundaries, handling ustar prefix and GNU long names ('L')", async () => {
    const longPath =
      "livertox_NBK547852/very_long_directory_name_exceeding_one_hundred_characters_for_gnu_longlink_testing/TurmericChapter.nxml";
    const tar = Buffer.concat([
      buildTarEntry({ name: "livertox_NBK547852/", content: "", type: "5" }),
      buildTarEntry({ name: "livertox_NBK547852/Ashwagandha.nxml", content: "<book-part id=\"NBK548536\"><p>Ashwa</p></book-part>" }),
      buildTarEntry({
        prefix: "livertox_NBK547852/nested",
        name: "GreenTea.nxml",
        content: "<book-part><book-part-meta><book-part-id>NBK547925</book-part-id></book-part-meta></book-part>",
      }),
      buildTarEntry({
        name: "truncated.nxml",
        gnuLongName: longPath,
        content: "<book-part-wrapper id=\"Turmeric\"><p>Curcumin</p></book-part-wrapper>",
      }),
      buildTarEntry({ name: "livertox_NBK547852/Ignored.pdf", content: "PDF-BINARY-DATA" }),
      Buffer.alloc(1024, 0),
    ]);

    const entries: { name: string; text: string }[] = [];
    await streamTarEntries(
      chunkBuffer(tar, 137),
      (entry) => {
        entries.push({ name: entry.name, text: entry.content.toString("utf8") });
      },
      (name) => name.endsWith(".nxml"),
    );

    expect(entries).toEqual([
      {
        name: "livertox_NBK547852/Ashwagandha.nxml",
        text: '<book-part id="NBK548536"><p>Ashwa</p></book-part>',
      },
      {
        name: "livertox_NBK547852/nested/GreenTea.nxml",
        text: "<book-part><book-part-meta><book-part-id>NBK547925</book-part-id></book-part-meta></book-part>",
      },
      {
        name: longPath,
        text: '<book-part-wrapper id="Turmeric"><p>Curcumin</p></book-part-wrapper>',
      },
      {
        name: "livertox_NBK547852/Ignored.pdf",
        text: "",
      },
    ]);
  });

  it("extracts only needed .nxml chapters from a gzipped tar stream and writes index.json", async () => {
    const tar = Buffer.concat([
      buildTarEntry({
        name: "livertox_NBK547852/Ashwagandha.nxml",
        content: `<book-part-wrapper id="Ashwagandha"><book-part-meta><book-part-id book-part-id-type="pmcid">Ashwagandha</book-part-id></book-part-meta><body><p>Ashwagandha chapter text.</p></body></book-part-wrapper>`,
      }),
      buildTarEntry({
        name: "livertox_NBK547852/Direct.nxml",
        content: `<book-part id="NBK547925"><body><p>Green Tea chapter text.</p></body></book-part>`,
      }),
      buildTarEntry({
        name: "livertox_NBK547852/Unneeded.nxml",
        content: `<book-part-wrapper id="Acetaminophen"><book-part-meta><book-part-id>Acetaminophen</book-part-id></book-part-meta><body><p>Not needed.</p></body></book-part-wrapper>`,
      }),
      Buffer.alloc(1024, 0),
    ]);
    const gz = gzipSync(tar);
    const tmpDir = mkdtempSync(join(tmpdir(), "rf-livertox-test-"));

    try {
      const gunzip = createGunzip();
      const stream = Readable.from([gz]).pipe(gunzip);
      const index = await extractLivertoxChaptersFromStream(stream, {
        neededNbks: ["NBK548536", "NBK547925"],
        partIdToNbk: new Map([["ashwagandha", "NBK548536"]]),
        cacheDir: tmpDir,
        sourceUrl: "https://ftp.ncbi.nlm.nih.gov/pub/litarch/29/31/livertox_NBK547852.tar.gz",
        now: Date.parse("2026-12-06T12:00:00.000Z"),
      });

      expect(index).toEqual({
        fetchedAt: "2026-12-06T12:00:00.000Z",
        sourceUrl: "https://ftp.ncbi.nlm.nih.gov/pub/litarch/29/31/livertox_NBK547852.tar.gz",
        chapters: {
          NBK548536: "NBK548536.nxml",
          NBK547925: "NBK547925.nxml",
        },
      });
      expect(readFileSync(join(tmpDir, "NBK548536.nxml"), "utf8")).toContain("Ashwagandha chapter text.");
      expect(readFileSync(join(tmpDir, "NBK547925.nxml"), "utf8")).toContain("Green Tea chapter text.");
      expect(existsSync(join(tmpDir, "Acetaminophen.nxml"))).toBe(false);
      expect(JSON.parse(readFileSync(join(tmpDir, "index.json"), "utf8"))).toEqual(index);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("extracts NBK IDs and BITS book-part IDs accurately without prose false positives", () => {
    expect(
      extractNbkId(`<book-part><book-part-meta><book-part-id>NBK548536</book-part-id></book-part-meta></book-part>`),
    ).toBe("NBK548536");
    expect(extractNbkId(`<book-part-wrapper id="nbk547925"><body></body></book-part-wrapper>`)).toBe(
      "NBK547925",
    );
    expect(extractNbkId(`<book-part><p>Accession NBK548561</p></book-part>`)).toBe("NBK548561");
    // Real LiverTox XML with pmcid book-part-id and incidental NBK reference in prose -> null
    expect(
      extractNbkId(
        `<book-part-wrapper id="Venlafaxine"><book-part-meta><book-part-id book-part-id-type="pmcid">Venlafaxine</book-part-id></book-part-meta><body><p>See NBK548536 for comparison.</p></body></book-part-wrapper>`,
      ),
    ).toBeNull();
    expect(extractNbkId(`<book-part><p>No accession here</p></book-part>`)).toBeNull();

    expect(
      extractBookPartId(
        `<book-part-wrapper id="GreenTea"><book-part-meta><book-part-id book-part-id-type="pmcid">GreenTea</book-part-id></book-part-meta></book-part-wrapper>`,
      ),
    ).toBe("GreenTea");
    expect(extractBookPartId(`<book-part><p>Body</p></book-part>`, "livertox_NBK547852/Turmeric.nxml")).toBe(
      "Turmeric",
    );
  });

  it("parses litarch file_list.txt, Bookshelf esummary records, and citation NBK URLs", () => {
    const fileList = [
      "2026-12-01 02:43:18",
      "03/56/styleguide_NBK988.tar.gz\tThe NCBI Style Guide\tNCBI\t2004\tNBK988\t2026-11-08 03:53:45",
      "29/31/livertox_NBK547852.tar.gz\tLiverTox\tNIDDK\t2012\tNBK547852\t2026-12-01 02:41:02",
    ].join("\n");
    expect(parseLitarchFileList(fileList)).toBe(
      "https://ftp.ncbi.nlm.nih.gov/pub/litarch/29/31/livertox_NBK547852.tar.gz",
    );
    expect(parseLitarchFileList("03/56/styleguide_NBK988.tar.gz\tStyle\tNCBI\t2004\tNBK988\t2026-11-08")).toBeNull();

    expect(
      parseBookshelfChapterPartId({
        book: "livertox",
        bookaccessionid: "NBK547852",
        id: "livertox/Ashwagandha/table/Ashwagandha.Tc/PMC",
        bookinfo: `<Info><Path><Parent id="Ashwagandha" role="document" type="chapter" uid="4855778"><Title>Ashwagandha</Title></Parent></Path></Info>`,
      }),
    ).toEqual({ isLivertox: true, partId: "Ashwagandha" });
    expect(
      parseBookshelfChapterPartId({
        book: "styleguide",
        bookaccessionid: "NBK988",
        id: "styleguide/PMC",
      }),
    ).toEqual({ isLivertox: false, partId: null });

    expect(
      collectNeededNbkIds([
        "https://www.ncbi.nlm.nih.gov/books/NBK548561/",
        "https://www.ncbi.nlm.nih.gov/books/nbk547925/",
        "https://www.ncbi.nlm.nih.gov/books/NBK548536/",
        "https://www.ncbi.nlm.nih.gov/books/NBK548536/",
        "https://pubmed.ncbi.nlm.nih.gov/22459616/",
      ]),
    ).toEqual(["NBK547925", "NBK548536", "NBK548561"]);
  });

  it("enforces the 30-day + completeness + forceRefresh LiverTox cache policy", () => {
    const now = Date.parse("2026-12-06T00:00:00.000Z");
    const freshIndex: LivertoxIndex = {
      fetchedAt: new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString(),
      sourceUrl: "https://ftp.ncbi.nlm.nih.gov/pub/litarch/29/31/livertox_NBK547852.tar.gz",
      chapters: {
        NBK548536: "NBK548536.nxml",
        NBK547925: "NBK547925.nxml",
      },
    };
    const needed = ["NBK548536", "NBK547925"];

    // Fresh + all needed chapters present -> reuse
    expect(
      shouldRefreshLivertox(freshIndex, needed, { now, chapterExists: () => true }),
    ).toBe(false);

    // Missing index -> refresh
    expect(shouldRefreshLivertox(null, needed, { now })).toBe(true);

    // >= 30 days old -> refresh
    const staleIndex: LivertoxIndex = {
      ...freshIndex,
      fetchedAt: new Date(now - LIVERTOX_CACHE_TTL_MS).toISOString(),
    };
    expect(
      shouldRefreshLivertox(staleIndex, needed, { now, chapterExists: () => true }),
    ).toBe(true);

    // Missing a needed NBK in index -> refresh
    expect(
      shouldRefreshLivertox(freshIndex, [...needed, "NBK548561"], {
        now,
        chapterExists: () => true,
      }),
    ).toBe(true);

    // Chapter listed in index but file missing on disk -> refresh
    expect(
      shouldRefreshLivertox(freshIndex, needed, {
        now,
        chapterExists: (nbk) => nbk !== "NBK547925",
      }),
    ).toBe(true);

    // --refresh-livertox forces refresh even when fresh and complete
    expect(
      shouldRefreshLivertox(freshIndex, needed, {
        now,
        forceRefresh: true,
        chapterExists: () => true,
      }),
    ).toBe(true);

    // Nothing needed -> no refresh
    expect(shouldRefreshLivertox(null, [], { now })).toBe(false);
  });
});

describe("checkClaim clinical terms", () => {
  it("accepts hypokalemia as a potassium-down claim", async () => {
    const { checkClaim } = await import("./text.ts");
    const k = { id: "potassium", name: "Potassium", loinc: ["2823-3"], reportNames: ["K"], canonicalUnit: "mmol/L", conversions: [], defaultRanges: [{ range: [3.5, 5] as [number, number] }] };
    expect(checkClaim("may cause hypokalemia in some patients", k, "down", "physiological").ok).toBe(true);
  });
});
