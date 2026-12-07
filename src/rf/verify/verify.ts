import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadData, type RangefinderData } from "../data/validate.ts";
import type { Direction, Effect, LabMarker } from "../engine/types.ts";
import { createCachedFetcher, type Fetcher, type FetchResult } from "./fetch.ts";
import {
  collectNeededNbkIds,
  createLivertoxLoader,
  type LivertoxLoader,
} from "./livertox.ts";
import {
  checkPmcLicense,
  isBotChallenge,
  isPmcUrl,
  isValidOfficialDocument,
  officialLinkFallback,
  officialRoute,
  parseLivertoxRoute,
} from "./routes.ts";
import {
  checkClaim,
  DIRECTION_PATTERNS,
  hashNormalized,
  hashSourceText,
  loincMatchesMarker,
  normalizeText,
} from "./text.ts";

export {
  checkClaim,
  checkPmcLicense,
  createCachedFetcher,
  DIRECTION_PATTERNS,
  hashNormalized,
  hashSourceText,
  isBotChallenge,
  isPmcUrl,
  loincMatchesMarker,
  normalizeText,
  officialRoute,
};
export type { Fetcher, FetchResult, LivertoxLoader };

export interface BlindOpinionMarker {
  markerId: string;
  direction: Direction;
}

export interface BlindOpinion {
  substanceId: string;
  sourceUrl: string;
  sourceHash: string;
  markers: BlindOpinionMarker[];
}

export interface LinkCheckResult {
  ok: boolean;
  status: number;
  note?: string;
  reason?: string;
}

export interface OfficialSourceResult {
  route: string | null;
  quotable: boolean;
  nonQuotableReason: string | null;
  normalizedText: string | null;
  sourceHash: string | null;
  fetchError: string | null;
}

export interface LoincMarkerResult {
  markerId: string;
  markerName: string;
  longCommonNames: string[];
  issues: { code: string; issue: string }[];
}

export type EffectGroup = "pass" | "warn" | "fail";

export interface EffectVerification {
  effect: Effect;
  substanceName: string;
  markerName: string;
  group: EffectGroup;
  link: LinkCheckResult;
  failReasons: string[];
  warnReasons: string[];
}

export interface VerifyReport {
  date: string;
  totalEffects: number;
  reviewedSkipped: number;
  results: EffectVerification[];
  markerLoinc: LoincMarkerResult[];
  counts: {
    pass: number;
    warn: number;
    fail: number;
    markersWithLoincIssues: number;
  };
}

export interface CiFailure {
  effectId: string;
  sourceUrl: string;
  reasons: string[];
}

export interface CiResult {
  checkedCount: number;
  failures: CiFailure[];
}

export async function checkLink(sourceUrl: string, fetcher: Fetcher): Promise<LinkCheckResult> {
  const res = await fetcher(sourceUrl);

  if (res.status === 200 && !isBotChallenge(res.status, res.body)) {
    return { ok: true, status: 200 };
  }

  const challenged = isBotChallenge(res.status, res.body) || res.status === 403 || res.status === 203;
  if (challenged) {
    const apiRoute = officialRoute(sourceUrl);
    if (apiRoute && apiRoute !== sourceUrl && parseLivertoxRoute(apiRoute) === null) {
      const apiRes = await fetcher(apiRoute);
      if (isValidOfficialDocument(sourceUrl, apiRes.status, apiRes.body)) {
        return {
          ok: true,
          status: res.status,
          note: "checked via official API (site challenges scripts)",
        };
      }
      const apiDetail = apiRes.error
        ? apiRes.error
        : isBotChallenge(apiRes.status, apiRes.body)
          ? `HTTP ${apiRes.status} challenge`
          : `HTTP ${apiRes.status}`;
      return {
        ok: false,
        status: res.status,
        reason: `link blocked by bot challenge (HTTP ${res.status}); official API failed (${apiDetail})`,
      };
    }

    const fallback = officialLinkFallback(sourceUrl);
    if (fallback) {
      const apiRes = await fetcher(fallback.apiUrl);
      if (fallback.validate(apiRes.status, apiRes.body)) {
        return {
          ok: true,
          status: res.status,
          note: "checked via official API (site challenges scripts)",
        };
      }
      return {
        ok: false,
        status: res.status,
        reason: `link blocked by bot challenge (HTTP ${res.status}); official API did not confirm document (HTTP ${apiRes.status})`,
      };
    }

    return {
      ok: false,
      status: res.status,
      reason: `link blocked by bot challenge (HTTP ${res.status}) and no official route succeeded`,
    };
  }

  return {
    ok: false,
    status: res.status,
    reason: res.error ? `link error (${res.error})` : `link broken (HTTP ${res.status})`,
  };
}

export async function fetchOfficialSource(
  sourceUrl: string,
  fetcher: Fetcher,
  livertox?: LivertoxLoader,
): Promise<OfficialSourceResult> {
  const route = officialRoute(sourceUrl);
  if (route === null) {
    return {
      route: null,
      quotable: false,
      nonQuotableReason: "not a quotable FDA/NIH/CC BY source",
      normalizedText: null,
      sourceHash: null,
      fetchError: null,
    };
  }

  const livertoxNbk = parseLivertoxRoute(route);
  if (livertoxNbk !== null) {
    const loader =
      livertox ??
      createLivertoxLoader({
        neededNbks: [livertoxNbk],
        fetcher,
      });
    const chapter = await loader.getChapter(livertoxNbk);
    if (chapter.notLivertox) {
      return {
        route: null,
        quotable: false,
        nonQuotableReason: "not a quotable FDA/NIH/CC BY source",
        normalizedText: null,
        sourceHash: null,
        fetchError: null,
      };
    }
    if (!chapter.ok || !chapter.xml || chapter.xml.trim().length === 0) {
      return {
        route,
        quotable: false,
        nonQuotableReason: null,
        normalizedText: null,
        sourceHash: null,
        fetchError: chapter.error ?? `official LiverTox route failed (${livertoxNbk})`,
      };
    }
    const normalizedText = normalizeText(chapter.xml);
    const sourceHash = hashNormalized(normalizedText);
    return {
      route,
      quotable: true,
      nonQuotableReason: null,
      normalizedText,
      sourceHash,
      fetchError: null,
    };
  }

  const res = await fetcher(route);
  if (!isValidOfficialDocument(sourceUrl, res.status, res.body)) {
    const fetchError = res.error
      ? `official route error (${res.error})`
      : isBotChallenge(res.status, res.body)
        ? `official route blocked by bot challenge (HTTP ${res.status})`
        : `official route failed (HTTP ${res.status})`;
    return {
      route,
      quotable: false,
      nonQuotableReason: null,
      normalizedText: null,
      sourceHash: null,
      fetchError,
    };
  }

  const normalizedText = normalizeText(res.body);
  const sourceHash = hashNormalized(normalizedText);

  if (isPmcUrl(sourceUrl)) {
    const lic = checkPmcLicense(res.body);
    if (!lic.quotable) {
      return {
        route,
        quotable: false,
        nonQuotableReason: lic.reason ?? "PMC license is not CC BY or CC0 (not quotable)",
        normalizedText,
        sourceHash,
        fetchError: null,
      };
    }
  }

  return {
    route,
    quotable: true,
    nonQuotableReason: null,
    normalizedText,
    sourceHash,
    fetchError: null,
  };
}

export async function checkMarkersLoinc(
  markers: LabMarker[],
  fetcher: Fetcher,
): Promise<Map<string, LoincMarkerResult>> {
  const results = new Map<string, LoincMarkerResult>();

  for (const marker of markers) {
    const longCommonNames: string[] = [];
    const issues: { code: string; issue: string }[] = [];

    for (const code of marker.loinc) {
      const url = `https://clinicaltables.nlm.nih.gov/api/loinc_items/v3/search?terms=${encodeURIComponent(code)}&df=LOINC_NUM,LONG_COMMON_NAME`;
      const res = await fetcher(url);
      if (res.status !== 200) {
        issues.push({
          code,
          issue: res.error
            ? `LOINC lookup error (${res.error})`
            : `LOINC lookup failed (HTTP ${res.status})`,
        });
        continue;
      }

      let rows: [string, string][] = [];
      try {
        const parsed = JSON.parse(res.body) as [number, string[], unknown, [string, string][]];
        rows = Array.isArray(parsed[3]) ? parsed[3] : [];
      } catch {
        issues.push({ code, issue: "LOINC lookup returned invalid JSON" });
        continue;
      }

      const exact = rows.find((row) => Array.isArray(row) && row[0] === code);
      if (!exact) {
        issues.push({ code, issue: "code not found in NLM Clinical Tables" });
        continue;
      }

      const longCommonName = String(exact[1] ?? "");
      longCommonNames.push(longCommonName);

      if (!loincMatchesMarker(longCommonName, marker)) {
        issues.push({
          code,
          issue: `LOINC name "${longCommonName}" does not plausibly match "${marker.name}"`,
        });
      }
    }

    results.set(marker.id, {
      markerId: marker.id,
      markerName: marker.name,
      longCommonNames,
      issues,
    });
  }

  return results;
}

/**
 * Return a copy of `effect` with autoVerified and autoVerifiedAt updated,
 * preserving key order and leaving every other field (including reviewed/reviewedBy/lastReviewed) untouched.
 */
export function withAutoVerified(
  effect: Effect,
  autoVerified: boolean,
  autoVerifiedAt: string,
): Effect {
  const entries = Object.entries(effect) as [string, unknown][];
  const hasAutoVerified = Object.prototype.hasOwnProperty.call(effect, "autoVerified");
  const hasAutoVerifiedAt = Object.prototype.hasOwnProperty.call(effect, "autoVerifiedAt");

  if (hasAutoVerified && hasAutoVerifiedAt) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      if (k === "autoVerified") out[k] = autoVerified;
      else if (k === "autoVerifiedAt") out[k] = autoVerifiedAt;
      else out[k] = v;
    }
    return out as unknown as Effect;
  }

  const out: Record<string, unknown> = {};
  let inserted = false;
  for (const [k, v] of entries) {
    if (k === "autoVerified" || k === "autoVerifiedAt") continue;
    if (k === "reviewed" && !inserted) {
      out.autoVerified = autoVerified;
      out.autoVerifiedAt = autoVerifiedAt;
      inserted = true;
    }
    out[k] = v;
  }
  if (!inserted) {
    out.autoVerified = autoVerified;
    out.autoVerifiedAt = autoVerifiedAt;
  }
  return out as unknown as Effect;
}

export interface VerifyOptions {
  fetcher: Fetcher;
  blindOpinions?: BlindOpinion[];
  today?: string;
  livertox?: LivertoxLoader;
}

export async function verifyEffects(
  data: RangefinderData,
  options: VerifyOptions,
): Promise<VerifyReport> {
  const { fetcher, blindOpinions = [] } = options;
  const date = options.today ?? new Date().toISOString().slice(0, 10);
  const livertox =
    options.livertox ??
    createLivertoxLoader({
      neededNbks: collectNeededNbkIds(data.citations.map((c) => c.url)),
      fetcher,
    });

  const substancesById = new Map(data.substances.map((s) => [s.id, s]));
  const markersById = new Map(data.markers.map((m) => [m.id, m]));
  const opinionByKey = new Map(
    blindOpinions.map((o) => [`${o.substanceId}\0${o.sourceUrl}`, o]),
  );

  // Check 4: LOINC per marker
  const loincMap = await checkMarkersLoinc(data.markers, fetcher);

  // Memoize per-URL link & official source checks across effects sharing a sourceUrl.
  const linkCache = new Map<string, LinkCheckResult>();
  const sourceCache = new Map<string, OfficialSourceResult>();

  async function getLink(url: string): Promise<LinkCheckResult> {
    const existing = linkCache.get(url);
    if (existing) return existing;
    const res = await checkLink(url, fetcher);
    linkCache.set(url, res);
    return res;
  }

  async function getSource(url: string): Promise<OfficialSourceResult> {
    const existing = sourceCache.get(url);
    if (existing) return existing;
    const res = await fetchOfficialSource(url, fetcher, livertox);
    sourceCache.set(url, res);
    return res;
  }

  const unreviewed = data.effects.filter((e) => !e.reviewed);
  const reviewedSkipped = data.effects.length - unreviewed.length;

  const results: EffectVerification[] = [];

  for (const effect of unreviewed) {
    const substance = substancesById.get(effect.substanceId);
    const marker = markersById.get(effect.markerId);
    const markerLoinc = loincMap.get(effect.markerId);

    const failReasons: string[] = [];
    const warnReasons: string[] = [];

    // 1. Link check
    const link = await getLink(effect.sourceUrl);
    if (!link.ok) {
      failReasons.push(link.reason ?? "link broken");
    }

    // 2. Quote check + 3. Claim check
    const source = await getSource(effect.sourceUrl);
    const hasQuote = typeof effect.evidenceQuote === "string" && effect.evidenceQuote.trim().length > 0;

    if (source.route === null) {
      warnReasons.push("not a quotable FDA/NIH/CC BY source");
      if (!hasQuote) {
        warnReasons.push("no evidenceQuote");
      } else if (marker) {
        const claim = checkClaim(
          effect.evidenceQuote!,
          marker,
          effect.direction,
          effect.mechanism,
          markerLoinc?.longCommonNames ?? [],
        );
        if (!claim.ok) warnReasons.push(...claim.reasons);
      }
    } else if (source.fetchError !== null) {
      if (link.ok) {
        warnReasons.push(source.fetchError);
      }
      if (!hasQuote) {
        warnReasons.push("no evidenceQuote");
      } else if (marker) {
        const claim = checkClaim(
          effect.evidenceQuote!,
          marker,
          effect.direction,
          effect.mechanism,
          markerLoinc?.longCommonNames ?? [],
        );
        if (!claim.ok) warnReasons.push(...claim.reasons);
      }
    } else if (!source.quotable) {
      warnReasons.push(source.nonQuotableReason ?? "source not quotable");
      if (!hasQuote) {
        warnReasons.push("no evidenceQuote");
      } else if (marker) {
        const claim = checkClaim(
          effect.evidenceQuote!,
          marker,
          effect.direction,
          effect.mechanism,
          markerLoinc?.longCommonNames ?? [],
        );
        if (!claim.ok) warnReasons.push(...claim.reasons);
      }
    } else if (!hasQuote) {
      warnReasons.push("no evidenceQuote");
    } else {
      const normalizedQuote = normalizeText(effect.evidenceQuote!);
      if (!source.normalizedText!.includes(normalizedQuote)) {
        failReasons.push("evidenceQuote not found verbatim in source");
      }
      if (marker) {
        const claim = checkClaim(
          effect.evidenceQuote!,
          marker,
          effect.direction,
          effect.mechanism,
          markerLoinc?.longCommonNames ?? [],
        );
        if (!claim.ok) {
          warnReasons.push(...claim.reasons);
        }
      }
    }

    // 4. LOINC check on marker
    if (markerLoinc && markerLoinc.issues.length > 0) {
      for (const issue of markerLoinc.issues) {
        warnReasons.push(`LOINC ${issue.code}: ${issue.issue}`);
      }
    }

    // 5. Blind second opinion
    const opinion = opinionByKey.get(`${effect.substanceId}\0${effect.sourceUrl}`);
    if (!opinion) {
      warnReasons.push("no blind opinion");
    } else {
      if (source.sourceHash !== null && opinion.sourceHash !== source.sourceHash) {
        warnReasons.push("blind opinion stale (source changed)");
      }
      const opinionMarker = opinion.markers.find((m) => m.markerId === effect.markerId);
      if (!opinionMarker) {
        warnReasons.push(`blind reader disagrees: marker "${effect.markerId}" not reported`);
      } else if (opinionMarker.direction !== effect.direction) {
        warnReasons.push(
          `blind reader disagrees: expected ${effect.direction}, got ${opinionMarker.direction}`,
        );
      }
    }

    const group: EffectGroup =
      failReasons.length > 0 ? "fail" : warnReasons.length > 0 ? "warn" : "pass";

    results.push({
      effect,
      substanceName: substance?.name ?? effect.substanceId,
      markerName: marker?.name ?? effect.markerId,
      group,
      link,
      failReasons,
      warnReasons,
    });
  }

  results.sort(
    (a, b) =>
      a.effect.substanceId.localeCompare(b.effect.substanceId) ||
      a.effect.markerId.localeCompare(b.effect.markerId),
  );

  const markerLoinc = [...loincMap.values()].sort((a, b) => a.markerId.localeCompare(b.markerId));

  const counts = {
    pass: results.filter((r) => r.group === "pass").length,
    warn: results.filter((r) => r.group === "warn").length,
    fail: results.filter((r) => r.group === "fail").length,
    markersWithLoincIssues: markerLoinc.filter((m) => m.issues.length > 0).length,
  };

  return {
    date,
    totalEffects: data.effects.length,
    reviewedSkipped,
    results,
    markerLoinc,
    counts,
  };
}

export async function verifyCi(
  data: RangefinderData,
  fetcher: Fetcher,
  livertox?: LivertoxLoader,
): Promise<CiResult> {
  const reviewed = data.effects.filter((e) => e.reviewed);
  const livertoxLoader =
    livertox ??
    createLivertoxLoader({
      neededNbks: collectNeededNbkIds(data.citations.map((c) => c.url)),
      fetcher,
    });
  const linkCache = new Map<string, LinkCheckResult>();
  const sourceCache = new Map<string, OfficialSourceResult>();
  const failures: CiFailure[] = [];

  for (const effect of reviewed) {
    const reasons: string[] = [];

    let link = linkCache.get(effect.sourceUrl);
    if (!link) {
      link = await checkLink(effect.sourceUrl, fetcher);
      linkCache.set(effect.sourceUrl, link);
    }
    if (!link.ok) {
      reasons.push(link.reason ?? "link broken");
    }

    const hasQuote = typeof effect.evidenceQuote === "string" && effect.evidenceQuote.trim().length > 0;
    if (hasQuote) {
      let source = sourceCache.get(effect.sourceUrl);
      if (!source) {
        source = await fetchOfficialSource(effect.sourceUrl, fetcher, livertoxLoader);
        sourceCache.set(effect.sourceUrl, source);
      }
      if (source.route !== null) {
        if (source.fetchError !== null) {
          if (link.ok) reasons.push(source.fetchError);
        } else if (source.normalizedText !== null) {
          const normalizedQuote = normalizeText(effect.evidenceQuote!);
          if (!source.normalizedText.includes(normalizedQuote)) {
            reasons.push("evidenceQuote no longer matches source");
          }
        }
      }
    }

    if (reasons.length > 0) {
      failures.push({ effectId: effect.id, sourceUrl: effect.sourceUrl, reasons });
    }
  }

  return { checkedCount: reviewed.length, failures };
}

function mdCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function formatLinkCell(url: string, link: LinkCheckResult): string {
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return "source";
    }
  })();
  const note = link.note ? ` (${link.note})` : "";
  return `[${mdCell(host)}](${url})${note}`;
}

export function renderMarkdownReport(report: VerifyReport): string {
  const lines: string[] = [];
  const passed = report.results.filter((r) => r.group === "pass");
  const warned = report.results.filter((r) => r.group === "warn");
  const failed = report.results.filter((r) => r.group === "fail");
  const loincProblems = report.markerLoinc.filter((m) => m.issues.length > 0);

  lines.push("# Rangefinder Verification Report");
  lines.push("");
  lines.push(`- **Date:** ${report.date}`);
  lines.push(
    `- **Effects checked:** ${report.results.length} unreviewed (${report.reviewedSkipped} reviewed skipped, ${report.totalEffects} total)`,
  );
  lines.push(`- **✅ All checks passed:** ${report.counts.pass}`);
  lines.push(`- **⚠️ Needs human look:** ${report.counts.warn}`);
  lines.push(`- **❌ Failed:** ${report.counts.fail}`);
  lines.push(
    `- **Markers with LOINC issues:** ${report.counts.markersWithLoincIssues} / ${report.markerLoinc.length}`,
  );
  lines.push("");

  lines.push("## ✅ All checks passed");
  lines.push("");
  if (passed.length === 0) {
    lines.push("_None._");
  } else {
    lines.push("| Substance | Marker | Direction | Quote | Link |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const r of passed) {
      const quote = r.effect.evidenceQuote ? `"${mdCell(r.effect.evidenceQuote)}"` : "";
      lines.push(
        `| ${mdCell(r.substanceName)} | ${mdCell(r.markerName)} | ${r.effect.direction} | ${quote} | ${formatLinkCell(r.effect.sourceUrl, r.link)} |`,
      );
    }
  }
  lines.push("");

  lines.push("## ⚠️ Needs human look");
  lines.push("");
  if (warned.length === 0) {
    lines.push("_None._");
  } else {
    lines.push("| Substance | Marker | Direction | Link | Reasons |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const r of warned) {
      lines.push(
        `| ${mdCell(r.substanceName)} | ${mdCell(r.markerName)} | ${r.effect.direction} | ${formatLinkCell(r.effect.sourceUrl, r.link)} | ${mdCell(r.warnReasons.join("; "))} |`,
      );
    }
  }
  lines.push("");

  lines.push("## ❌ Failed");
  lines.push("");
  if (failed.length === 0) {
    lines.push("_None._");
  } else {
    lines.push("| Substance | Marker | Direction | Link | Reasons |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const r of failed) {
      const allReasons = [...r.failReasons, ...r.warnReasons];
      lines.push(
        `| ${mdCell(r.substanceName)} | ${mdCell(r.markerName)} | ${r.effect.direction} | ${formatLinkCell(r.effect.sourceUrl, r.link)} | ${mdCell(allReasons.join("; "))} |`,
      );
    }
  }
  lines.push("");

  lines.push("## Markers: LOINC check");
  lines.push("");
  if (loincProblems.length === 0) {
    lines.push(`All ${report.markerLoinc.length} markers passed NLM Clinical Tables LOINC checks.`);
  } else {
    lines.push("| Marker | LOINC | Issue |");
    lines.push("| --- | --- | --- |");
    for (const m of loincProblems) {
      for (const issue of m.issues) {
        lines.push(`| ${mdCell(m.markerName)} (\`${m.markerId}\`) | \`${issue.code}\` | ${mdCell(issue.issue)} |`);
      }
    }
  }
  lines.push("");

  return lines.join("\n");
}

function loadBlindOpinions(): BlindOpinion[] {
  const path = fileURLToPath(new URL("../data/blind-opinions.json", import.meta.url));
  if (!existsSync(path)) return [];
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  return Array.isArray(parsed) ? (parsed as BlindOpinion[]) : [];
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
  const ciMode = process.argv.includes("--ci");
  const refreshLivertox = process.argv.includes("--refresh-livertox");
  let data: RangefinderData;
  try {
    data = loadData();
  } catch (err) {
    console.error(
      `Failed to load Rangefinder data: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }

  const fetcher = createCachedFetcher();
  const livertox = createLivertoxLoader({
    neededNbks: collectNeededNbkIds(data.citations.map((c) => c.url)),
    fetcher,
    forceRefresh: refreshLivertox,
  });

  if (ciMode) {
    const result = await verifyCi(data, fetcher, livertox);
    if (result.failures.length > 0) {
      const detail = result.failures
        .map((f) => `${f.effectId} (${f.reasons.join("; ")})`)
        .join(" | ");
      console.error(
        `CI verify FAILED: ${result.failures.length}/${result.checkedCount} reviewed effects failed — ${detail}`,
      );
      process.exit(1);
    }
    console.log(`CI verify OK: ${result.checkedCount} reviewed effects checked, 0 failed`);
  } else {
    const blindOpinions = loadBlindOpinions();
    const report = await verifyEffects(data, { fetcher, blindOpinions, livertox });

    // Update autoVerified / autoVerifiedAt on checked (reviewed:false) effects only.
    const verifiedById = new Map(report.results.map((r) => [r.effect.id, r.group === "pass"]));
    const updatedEffects = data.effects.map((effect) => {
      if (effect.reviewed) return effect;
      const passed = verifiedById.get(effect.id) ?? false;
      return withAutoVerified(effect, passed, report.date);
    });

    const effectsPath = fileURLToPath(new URL("../data/effects.json", import.meta.url));
    writeFileSync(effectsPath, `${JSON.stringify(updatedEffects, null, 2)}\n`, "utf8");

    const reportPath = resolve(fileURLToPath(new URL("../../../verification-report.md", import.meta.url)));
    writeFileSync(reportPath, renderMarkdownReport(report), "utf8");

    console.log(
      `Verify complete (${report.date}): ${report.counts.pass} passed, ${report.counts.warn} needs human look, ${report.counts.fail} failed, ${report.counts.markersWithLoincIssues} marker LOINC issues. Report: verification-report.md`,
    );
  }
}
