/**
 * Official machine-readable routes for quotable FDA / NIH / CC BY sources,
 * plus bot-challenge detection and PMC license validation.
 */

export const LIVERTOX_ROUTE_PREFIX = "livertox://";

export function parseLivertoxRoute(route: string): string | null {
  if (!route.startsWith(LIVERTOX_ROUTE_PREFIX)) return null;
  const nbk = route.slice(LIVERTOX_ROUTE_PREFIX.length);
  return /^NBK\d+$/i.test(nbk) ? nbk.toUpperCase() : null;
}

export function officialRoute(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;

  // DailyMed SPL label XML
  if (host === "dailymed.nlm.nih.gov" && path.toLowerCase() === "/dailymed/druginfo.cfm") {
    const setid = parsed.searchParams.get("setid")?.trim();
    if (setid) {
      return `https://dailymed.nlm.nih.gov/dailymed/services/v2/spls/${encodeURIComponent(setid)}.xml`;
    }
    return null;
  }

  // NIH Office of Dietary Supplements (ODS) Health Professional fact sheets
  if (host === "ods.od.nih.gov") {
    const match = path.match(/^\/factsheets\/([^/]+)-HealthProfessional\/?$/i);
    if (match) {
      return `https://ods.od.nih.gov/api/index.aspx?resourcename=${encodeURIComponent(match[1])}&readinglevel=Health%20Professional&outputformat=XML`;
    }
    return null;
  }

  // PubMed Central (JATS XML via NCBI E-utilities)
  if (host === "pmc.ncbi.nlm.nih.gov") {
    const match = path.match(/^\/articles\/PMC(\d+)\/?$/i);
    if (match) {
      return `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=${match[1]}`;
    }
    return null;
  }
  if (host === "www.ncbi.nlm.nih.gov") {
    const pmcMatch = path.match(/^\/pmc\/articles\/PMC(\d+)\/?$/i);
    if (pmcMatch) {
      return `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=${pmcMatch[1]}`;
    }
    // NCBI Bookshelf / LiverTox (/books/NBK<n>/):
    // Resolved locally from NCBI's official litarch bulk archive (livertox_NBK547852.tar.gz).
    const booksMatch = path.match(/^\/books\/(NBK\d+)\/?$/i);
    if (booksMatch) {
      return `${LIVERTOX_ROUTE_PREFIX}${booksMatch[1].toUpperCase()}`;
    }
    return null;
  }

  // FDA pages serve plain HTML directly.
  if (host === "www.fda.gov") {
    return url;
  }

  // Anything else (pubmed.ncbi.nlm.nih.gov, doi.org, pdf.hres.ca, etc.) is not a quotable source.
  return null;
}

export function isPmcUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return (
      (host === "pmc.ncbi.nlm.nih.gov" && /^\/articles\/PMC\d+\/?$/i.test(parsed.pathname)) ||
      (host === "www.ncbi.nlm.nih.gov" && /^\/pmc\/articles\/PMC\d+\/?$/i.test(parsed.pathname))
    );
  } catch {
    return false;
  }
}

export interface LicenseCheckResult {
  quotable: boolean;
  reason?: string;
}

/**
 * Only CC BY or CC0 PMC articles are quotable.
 * Reads <license> elements from JATS XML; any NC/ND/SA restriction or missing license is rejected.
 */
export function checkPmcLicense(jatsXml: string): LicenseCheckResult {
  const licenses = jatsXml.match(/<license\b[^>]*>[\s\S]*?<\/license>/gi);
  if (!licenses || licenses.length === 0) {
    return { quotable: false, reason: "PMC source missing <license> element (not quotable)" };
  }

  const combined = licenses.join(" ");

  const hasRestriction =
    /creativecommons\.org\/licenses\/by-(?:nc|nd|sa)/i.test(combined) ||
    /\bcc[\s-]*by[\s-]*(?:nc|nd|sa)\b/i.test(combined) ||
    /\bnon[-\s]?commercial\b/i.test(combined) ||
    /\bno[-\s]?derivatives\b/i.test(combined) ||
    /\bshare[-\s]?alike\b/i.test(combined);

  if (hasRestriction) {
    return { quotable: false, reason: "PMC license has NC/ND/SA restriction (not quotable)" };
  }

  const isCcByOrCc0 =
    /creativecommons\.org\/licenses\/by(?:\/|$|[^a-z-])/i.test(combined) ||
    /creativecommons\.org\/publicdomain\/zero\b/i.test(combined) ||
    /\bcc[\s-]*by(?:\s*\d+(?:\.\d+)?)?\b/i.test(combined) ||
    /\bcc0\b/i.test(combined) ||
    /creative\s+commons\s+attribution\s+(?:\d+(?:\.\d+)?|license|international)/i.test(combined) ||
    /creative\s+commons\s+(?:cc0|zero|public\s+domain)/i.test(combined);

  if (!isCcByOrCc0) {
    return { quotable: false, reason: "PMC license is not CC BY or CC0 (not quotable)" };
  }

  return { quotable: true };
}

/**
 * Detect bot/WAF/CAPTCHA/PoW challenge pages without ever trying to bypass them.
 */
export function isBotChallenge(status: number, body: string): boolean {
  const head = body.slice(0, 8192);

  // Google reCAPTCHA interstitial (used by PMC and NCBI Bookshelf, often with HTTP 200)
  if (
    /recaptcha\/challengepage/i.test(head) ||
    /RecaptchaChallengePageUi/i.test(head) ||
    /<title[^>]*>\s*Checking your browser\s*-\s*reCAPTCHA\s*<\/title>/i.test(head)
  ) {
    return true;
  }

  // Cloudflare interstitial (used by ODS and some journal publishers, usually HTTP 403/503)
  if (
    /<title[^>]*>\s*Just a moment\.\.\.\s*<\/title>/i.test(head) ||
    /_cf_chl_/i.test(head) ||
    /challenges\.cloudflare\.com/i.test(head) ||
    /cf-browser-verification/i.test(head) ||
    /Attention Required!\s*\|\s*Cloudflare/i.test(head)
  ) {
    return true;
  }

  // NCBI proof-of-work / cookie gate (used by PubMed, HTTP 203)
  if (
    /__identity_pow_cookie_check_/i.test(head) ||
    (status === 203 && /Cookies must be enabled/i.test(head))
  ) {
    return true;
  }

  // Generic bot-gate text on 403/429/503
  if (
    (status === 403 || status === 429 || status === 503) &&
    (/Enable JavaScript and cookies to continue/i.test(head) || /Verify you are human/i.test(head))
  ) {
    return true;
  }

  return false;
}

/**
 * Verify that an officialRoute response actually contains a valid document (not an error payload).
 */
export function isValidOfficialDocument(sourceUrl: string, status: number, body: string): boolean {
  if (status !== 200 || isBotChallenge(status, body) || body.trim().length === 0) {
    return false;
  }
  if (isPmcUrl(sourceUrl)) {
    return /<article\b/i.test(body) && !/<ERROR>/i.test(body);
  }
  try {
    const host = new URL(sourceUrl).hostname.toLowerCase();
    if (host === "dailymed.nlm.nih.gov") {
      return /<document\b/i.test(body);
    }
    if (host === "ods.od.nih.gov") {
      return /<Factsheet\b/i.test(body) || (body.trimStart().startsWith("<?xml") && !/<html\b/i.test(body));
    }
  } catch {
    return false;
  }
  return true;
}

export interface OfficialLinkFallback {
  apiUrl: string;
  validate: (status: number, body: string) => boolean;
}

/**
 * Official machine-readable metadata APIs used ONLY to verify link existence
 * when a non-quotable host serves a bot challenge to scripts.
 */
export function officialLinkFallback(url: string): OfficialLinkFallback | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;

  // PubMed -> NCBI E-utilities esummary
  if (host === "pubmed.ncbi.nlm.nih.gov") {
    const match = path.match(/^\/(\d+)\/?$/);
    if (!match) return null;
    const pmid = match[1];
    return {
      apiUrl: `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=${pmid}&retmode=json`,
      validate: (status, body) => {
        if (status !== 200) return false;
        try {
          const json = JSON.parse(body) as {
            result?: Record<string, { uid?: string; error?: string }>;
          };
          const rec = json.result?.[pmid];
          return Boolean(rec && rec.uid === pmid && !rec.error);
        } catch {
          return false;
        }
      },
    };
  }

  // NCBI Bookshelf / LiverTox -> NCBI E-utilities esearch (confirms NBK accession exists)
  if (host === "www.ncbi.nlm.nih.gov") {
    const match = path.match(/^\/books\/(NBK\d+)\/?$/i);
    if (!match) return null;
    const nbk = match[1].toUpperCase();
    return {
      apiUrl: `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=books&term=${encodeURIComponent(nbk)}&retmode=json`,
      validate: (status, body) => {
        if (status !== 200) return false;
        try {
          const json = JSON.parse(body) as { esearchresult?: { count?: string } };
          return Number(json.esearchresult?.count ?? 0) > 0;
        } catch {
          return false;
        }
      },
    };
  }

  // DOI -> official DOI Foundation Handle API
  if (host === "doi.org") {
    const doi = path.replace(/^\/+/, "");
    if (!doi) return null;
    return {
      apiUrl: `https://doi.org/api/handles/${doi}`,
      validate: (status, body) => {
        if (status !== 200) return false;
        try {
          const json = JSON.parse(body) as { responseCode?: number };
          return json.responseCode === 1;
        } catch {
          return false;
        }
      },
    };
  }

  return null;
}
