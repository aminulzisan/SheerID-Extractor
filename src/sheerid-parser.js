/**
 * Pure SheerID URL extraction, normalization, classification, and deduplication.
 * Safe to run in both browser extension contexts and Node.js unit tests.
 */

const SHEERID_URL_REGEX =
  /(?:https?:)?\/\/(?:[a-z0-9-]+\.)*sheerid\.com(?::\d+)?(?:\/[^\s"'<>`\\)}\]]*)?/gi;

const ENCODED_SHEERID_URL_REGEX =
  /https?%3A%2F%2F(?:[a-z0-9-]+\.)*sheerid\.com(?:%3A\d+)?(?:%2F[^\s"'<>`\\&]*)?/gi;

const SHEERID_REST_PROGRAM_REGEX =
  /\/rest\/v2\/verification\/program\/([A-Za-z0-9_-]{6,64})(?:\/|$)/i;

const SHEERID_REST_VERIFICATION_REGEX =
  /\/rest\/v2\/verification\/([A-Za-z0-9_-]{6,64})(?:\/|$)/i;

const SHEERID_VERIFY_PATH_REGEX =
  /^\/verify\/([A-Za-z0-9_-]{4,64})(?:\/(.*))?$/i;

const STATIC_ASSET_EXT_REGEX =
  /\.(?:js|mjs|cjs|css|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|json|xml|txt)$/i;

const PLACEHOLDER_ID_REGEX =
  /^(?:your[_-]?program[_-]?id|program[_-]?id|verification[_-]?id|example|placeholder|test[_-]?id|<[^>]+>|\{[^}]+\}|\$\{[^}]+\})$/i;

const NON_FORM_HOSTS = new Set([
  "sheerid.com",
  "www.sheerid.com",
  "developer.sheerid.com",
  "developers.sheerid.com",
  "help.sheerid.com",
  "support.sheerid.com",
  "status.sheerid.com",
  "blog.sheerid.com",
  "info.sheerid.com",
  "go.sheerid.com",
  "community.sheerid.com",
]);

const MY_SHEERID_NON_FORM_SEGMENTS = new Set([
  "login",
  "logout",
  "signup",
  "register",
  "dashboard",
  "programs",
  "settings",
  "billing",
  "users",
  "account",
  "assets",
  "static",
  "api",
  "rest",
  "docs",
  "help",
]);

const SOURCE_PRIORITY = {
  "Active Tab": 100,
  "Iframe Frame": 95,
  "Iframe Element": 90,
  "Link / Button": 80,
  "Form Action": 78,
  "Network Request": 72,
  "Page Metadata": 65,
  "Inline Script": 60,
  "JSON State": 58,
  "Script Bundle": 50,
  "Attribute Config": 45,
  "API Endpoint": 35,
};

/**
 * Unescape common JSON, JS, Unicode, and HTML entity encodings in a text snippet.
 * @param {string} input
 * @returns {string}
 */
export function unescapeCandidateText(input) {
  if (!input || typeof input !== "string") return "";

  let text = input
    .replace(/\\u002f/gi, "/")
    .replace(/\\u003a/gi, ":")
    .replace(/\\u003f/gi, "?")
    .replace(/\\u0026/gi, "&")
    .replace(/\\u003d/gi, "=")
    .replace(/\\x2f/gi, "/")
    .replace(/\\x3a/gi, ":")
    .replace(/\\x3f/gi, "?")
    .replace(/\\x26/gi, "&")
    .replace(/\\x3d/gi, "=")
    .replace(/\\\//g, "/")
    .replace(/&amp;/gi, "&")
    .replace(/&#x2f;/gi, "/")
    .replace(/&#47;/g, "/");

  // Decode percent-encoded SheerID URLs embedded in redirect/query parameters
  text = text.replace(ENCODED_SHEERID_URL_REGEX, (match) => {
    try {
      return ` ${decodeURIComponent(match)} `;
    } catch {
      return match;
    }
  });

  return text;
}

/**
 * Trim trailing punctuation or unmatched closing brackets from a regex-captured URL.
 * @param {string} raw
 * @returns {string}
 */
function sanitizeMatchedUrl(raw) {
  let url = raw.trim();
  if (url.startsWith("//")) {
    url = `https:${url}`;
  }
  // Strip trailing escaped sequences or sentence punctuation
  url = url.replace(/[.,;:!?'"`\\]+$/, "");

  // Balance trailing closing brackets/parens if unmatched
  const pairs = [
    ["(", ")"],
    ["[", "]"],
    ["{", "}"],
  ];
  for (const [open, close] of pairs) {
    while (url.endsWith(close)) {
      const opens = url.split(open).length - 1;
      const closes = url.split(close).length - 1;
      if (closes > opens) {
        url = url.slice(0, -1).replace(/[.,;:!?'"`\\]+$/, "");
      } else {
        break;
      }
    }
  }
  return url;
}

/**
 * Find a query parameter case-insensitively.
 * @param {URLSearchParams} searchParams
 * @param {string[]} names
 * @returns {string|null}
 */
function getParamCaseInsensitive(searchParams, names) {
  const lowerTargets = new Set(names.map((n) => n.toLowerCase()));
  for (const [key, value] of searchParams.entries()) {
    if (lowerTargets.has(key.toLowerCase()) && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

/**
 * Check whether an extracted identifier looks like a real ID rather than a template placeholder.
 * @param {string|null} id
 * @returns {boolean}
 */
function isValidId(id) {
  if (!id || typeof id !== "string") return false;
  const trimmed = id.trim();
  if (trimmed.length < 4 || trimmed.length > 80) return false;
  if (PLACEHOLDER_ID_REGEX.test(trimmed)) return false;
  if (/^0+$/.test(trimmed)) return false;
  return /^[A-Za-z0-9_-]+$/.test(trimmed);
}

/**
 * Determine SheerID environment label from hostname.
 * @param {string} hostname
 * @returns {"Production"|"Sandbox"|"Staging"|"Hosted"}
 */
function detectEnvironment(hostname) {
  const host = hostname.toLowerCase();
  if (host.includes("sandbox")) return "Sandbox";
  if (host.includes("staging") || host.includes("stage")) return "Staging";
  if (host.startsWith("services")) return "Production";
  return "Hosted";
}

/**
 * Classify and normalize a single candidate URL into a structured SheerID record,
 * or return null if it is a non-form asset / marketing page / invalid URL.
 *
 * @param {string} rawUrl
 * @param {string} [source]
 * @returns {object|null}
 */
export function parseSheerIdUrl(rawUrl, source = "Inline Script") {
  if (!rawUrl || typeof rawUrl !== "string") return null;

  const cleaned = sanitizeMatchedUrl(rawUrl);
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== "sheerid.com" && !host.endsWith(".sheerid.com")) {
    return null;
  }

  const pathname = parsed.pathname || "/";
  if (STATIC_ASSET_EXT_REGEX.test(pathname)) {
    return null;
  }

  // Filter marketing / docs sites unless they explicitly serve /verify/
  if (NON_FORM_HOSTS.has(host) && !/^\/verify\//i.test(pathname)) {
    return null;
  }

  const verificationId = getParamCaseInsensitive(parsed.searchParams, [
    "verificationId",
    "verification_id",
  ]);
  const queryProgramId = getParamCaseInsensitive(parsed.searchParams, [
    "programId",
    "program_id",
  ]);

  // 1. Standard SheerID verification form path: /verify/<programId>/...
  const verifyMatch = pathname.match(SHEERID_VERIFY_PATH_REGEX);
  if (verifyMatch) {
    const programId = verifyMatch[1];
    if (!isValidId(programId)) return null;

    // Ignore deep static sub-paths inside /verify/ if any
    const subPath = verifyMatch[2] || "";
    if (subPath && /\.(?:js|css|svg|png|json|woff2?)$/i.test(subPath)) {
      return null;
    }

    const baseUrl = `${parsed.origin}/verify/${programId}/`;
    // Normalize trailing slash on clean verify URLs without losing query params
    const normalizedPathname = subPath ? pathname : `/verify/${programId}/`;
    const normalizedFull = `${parsed.origin}${normalizedPathname}${parsed.search}`;

    return {
      kind: "form",
      url: normalizedFull,
      cleanUrl: baseUrl,
      hasQueryParams: parsed.search.length > 1,
      host,
      environment: detectEnvironment(host),
      programId,
      verificationId: isValidId(verificationId) ? verificationId : null,
      synthesized: false,
      sources: [source],
    };
  }

  // 2. Verify root with query parameters (/verify or /verify/?programId=... or ?verificationId=...)
  if (/^\/verify\/?$/i.test(pathname) && (isValidId(queryProgramId) || isValidId(verificationId))) {
    const cleanUrl = isValidId(queryProgramId)
      ? `${parsed.origin}/verify/${queryProgramId}/`
      : `${parsed.origin}/verify/`;
    return {
      kind: "form",
      url: `${parsed.origin}/verify/${parsed.search}`,
      cleanUrl,
      hasQueryParams: parsed.search.length > 1,
      host,
      environment: detectEnvironment(host),
      programId: isValidId(queryProgramId) ? queryProgramId : null,
      verificationId: isValidId(verificationId) ? verificationId : null,
      synthesized: false,
      sources: [source],
    };
  }

  // 3. Hosted offer subdomains (e.g., offers.sheerid.com/... or verify.sheerid.com/...)
  if (
    (host.startsWith("offers.") || host.startsWith("verify.")) &&
    pathname.length > 1
  ) {
    const segments = pathname.split("/").filter(Boolean);
    const maybeProgramId = segments.find((seg) => /^[a-f0-9]{24}$/i.test(seg)) || null;
    return {
      kind: "form",
      url: `${parsed.origin}${pathname}${parsed.search}`,
      cleanUrl: `${parsed.origin}${pathname}`,
      hasQueryParams: parsed.search.length > 1,
      host,
      environment: detectEnvironment(host),
      programId: maybeProgramId || (isValidId(queryProgramId) ? queryProgramId : null),
      verificationId: isValidId(verificationId) ? verificationId : null,
      synthesized: false,
      sources: [source],
    };
  }

  // 4. Hosted my.sheerid.com/<programId> style links (exclude portal/dashboard routes)
  if (host === "my.sheerid.com" && pathname.length > 1) {
    const segments = pathname.split("/").filter(Boolean);
    const first = segments[0]?.toLowerCase() || "";
    if (!MY_SHEERID_NON_FORM_SEGMENTS.has(first) && /^[a-f0-9]{24}$/i.test(segments[0])) {
      const programId = segments[0];
      return {
        kind: "form",
        url: `${parsed.origin}${pathname}${parsed.search}`,
        cleanUrl: `${parsed.origin}/${programId}/`,
        hasQueryParams: parsed.search.length > 1,
        host,
        environment: "Hosted",
        programId,
        verificationId: isValidId(verificationId) ? verificationId : null,
        synthesized: false,
        sources: [source],
      };
    }
  }

  // 5. REST API endpoint containing programId -> synthesize canonical /verify/<programId>/ form URL
  const restProgramMatch = pathname.match(SHEERID_REST_PROGRAM_REGEX);
  if (restProgramMatch && isValidId(restProgramMatch[1])) {
    const programId = restProgramMatch[1];
    const formUrl = `${parsed.origin}/verify/${programId}/`;
    return {
      kind: "form",
      url: formUrl,
      cleanUrl: formUrl,
      hasQueryParams: false,
      host,
      environment: detectEnvironment(host),
      programId,
      verificationId: isValidId(verificationId) ? verificationId : null,
      synthesized: true,
      sources: [source === "Network Request" ? "API Endpoint" : source],
    };
  }

  // 6. REST API endpoint containing only verificationId (fallback if no form URL exists)
  const restVerificationMatch = pathname.match(SHEERID_REST_VERIFICATION_REGEX);
  if (
    restVerificationMatch &&
    restVerificationMatch[1].toLowerCase() !== "program" &&
    isValidId(restVerificationMatch[1])
  ) {
    const vId = restVerificationMatch[1];
    return {
      kind: "api",
      url: `${parsed.origin}${pathname}${parsed.search}`,
      cleanUrl: `${parsed.origin}${pathname}`,
      hasQueryParams: parsed.search.length > 1,
      host,
      environment: detectEnvironment(host),
      programId: isValidId(queryProgramId) ? queryProgramId : null,
      verificationId: vId,
      synthesized: false,
      sources: ["API Endpoint"],
    };
  }

  return null;
}

/**
 * Extract all SheerID URLs (and optional sheerid programId configs) from an arbitrary text blob.
 * @param {string} text
 * @param {string} source
 * @returns {object[]}
 */
export function extractFromText(text, source = "Inline Script") {
  if (!text || typeof text !== "string") return [];
  if (!/sheerid/i.test(text)) return [];

  const normalized = unescapeCandidateText(text);
  const results = [];

  const matches = normalized.match(SHEERID_URL_REGEX) || [];
  for (const match of matches) {
    const parsed = parseSheerIdUrl(match, source);
    if (parsed) {
      results.push(parsed);
    }
  }

  // JS string concatenation pattern: "https://services.sheerid.com/verify/" + "66c7..."
  const concatRegex =
    /(https?:\/\/(?:[a-z0-9-]+\.)*sheerid\.com\/verify\/)["']\s*\+\s*["']([A-Za-z0-9_-]{6,64})["']/gi;
  let m;
  while ((m = concatRegex.exec(normalized)) !== null) {
    const combined = `${m[1]}${m[2]}/`;
    const parsed = parseSheerIdUrl(combined, source);
    if (parsed) {
      results.push(parsed);
    }
  }

  // Look for explicit SheerID programId configs in JSON/JS when full URL isn't literal
  // Example: "sheeridProgramId": "66c7a1f3b2e4d123456789ab" or sheerId + programId nearby
  const explicitProgramRegex =
    /["']?(?:sheerid[_-]?program[_-]?id|sheerIdProgramId)["']?\s*[:=]\s*["']([a-f0-9]{24})["']/gi;
  while ((m = explicitProgramRegex.exec(normalized)) !== null) {
    const programId = m[1];
    if (isValidId(programId)) {
      const synthesizedUrl = `https://services.sheerid.com/verify/${programId}/`;
      results.push({
        kind: "form",
        url: synthesizedUrl,
        cleanUrl: synthesizedUrl,
        hasQueryParams: false,
        host: "services.sheerid.com",
        environment: "Production",
        programId,
        verificationId: null,
        synthesized: true,
        sources: [source === "Attribute Config" ? "Attribute Config" : "Program ID"],
      });
    }
  }

  // Proximity fallback: `programId: "<24hex>"` within 220 chars of a `sheerid` keyword
  const genericProgramRegex = /["']?program[_-]?id["']?\s*[:=]\s*["']([a-f0-9]{24})["']/gi;
  while ((m = genericProgramRegex.exec(normalized)) !== null) {
    const start = Math.max(0, m.index - 220);
    const end = Math.min(normalized.length, m.index + m[0].length + 220);
    const windowSlice = normalized.slice(start, end);
    if (/sheerid/i.test(windowSlice)) {
      const programId = m[1];
      const isSandbox = /services-sandbox\.sheerid\.com|sandbox/i.test(windowSlice);
      const host = isSandbox ? "services-sandbox.sheerid.com" : "services.sheerid.com";
      const synthesizedUrl = `https://${host}/verify/${programId}/`;
      results.push({
        kind: "form",
        url: synthesizedUrl,
        cleanUrl: synthesizedUrl,
        hasQueryParams: false,
        host,
        environment: isSandbox ? "Sandbox" : "Production",
        programId,
        verificationId: null,
        synthesized: true,
        sources: ["Program ID"],
      });
    }
  }

  return results;
}

/**
 * Score a SheerID result for ranking (higher appears first).
 * @param {object} item
 * @returns {number}
 */
function scoreResult(item) {
  let score = item.kind === "form" ? 1000 : 100;
  if (!item.synthesized) score += 200;
  if (item.verificationId) score += 25;
  if (item.environment === "Production") score += 10;

  let bestSourceScore = 0;
  for (const src of item.sources) {
    bestSourceScore = Math.max(bestSourceScore, SOURCE_PRIORITY[src] || 20);
  }
  return score + bestSourceScore;
}

/**
 * Process a list of raw candidate records `{ type: 'url'|'text'|'programId', value, source, host? }`
 * into a sorted, deduplicated list of SheerID findings.
 *
 * If direct or synthesized form URLs exist, standalone API-only verification endpoints
 * are omitted to keep the result focused; API-only endpoints are returned only as a fallback
 * when no form URL was discovered.
 *
 * @param {Array<{type?: string, value: string, source: string, host?: string}>} candidates
 * @returns {object[]}
 */
export function collectAndRankResults(candidates) {
  const rawResults = [];

  for (const entry of candidates || []) {
    if (!entry || typeof entry.value !== "string" || !entry.value.trim()) continue;
    const source = entry.source || "Page";

    if (entry.type === "programId") {
      if (isValidId(entry.value)) {
        const host = entry.host || "services.sheerid.com";
        const synthesizedUrl = `https://${host}/verify/${entry.value.trim()}/`;
        rawResults.push({
          kind: "form",
          url: synthesizedUrl,
          cleanUrl: synthesizedUrl,
          hasQueryParams: false,
          host,
          environment: detectEnvironment(host),
          programId: entry.value.trim(),
          verificationId: null,
          synthesized: true,
          sources: [source],
        });
      }
      continue;
    }

    if (entry.type === "url") {
      const direct = parseSheerIdUrl(unescapeCandidateText(entry.value), source);
      if (direct) {
        rawResults.push(direct);
      } else {
        // Check if a SheerID URL was embedded inside a wrapper URL's query string
        rawResults.push(...extractFromText(entry.value, source));
      }
      continue;
    }

    rawResults.push(...extractFromText(entry.value, source));
  }

  // Deduplicate by exact normalized URL, merging sources
  const byUrl = new Map();
  for (const item of rawResults) {
    const key = item.url;
    const existing = byUrl.get(key);
    if (!existing) {
      byUrl.set(key, {
        ...item,
        sources: [...new Set(item.sources)],
      });
    } else {
      for (const src of item.sources) {
        if (!existing.sources.includes(src)) {
          existing.sources.push(src);
        }
      }
      // Prefer non-synthesized if both matched the same URL
      if (existing.synthesized && !item.synthesized) {
        existing.synthesized = false;
      }
      if (!existing.verificationId && item.verificationId) {
        existing.verificationId = item.verificationId;
      }
    }
  }

  let merged = Array.from(byUrl.values());

  // If we have a non-synthesized form URL for a programId, drop the synthesized duplicate
  // of the exact same cleanUrl unless it adds nothing new.
  const directCleanUrls = new Set(
    merged
      .filter((item) => item.kind === "form" && !item.synthesized)
      .map((item) => item.cleanUrl)
  );
  merged = merged.filter((item) => !(item.synthesized && directCleanUrls.has(item.cleanUrl)));

  // Keep form URLs primary; only fall back to API-only records if zero form URLs exist
  const formResults = merged.filter((item) => item.kind === "form");
  const finalItems = formResults.length > 0 ? formResults : merged;

  // Sort sources cleanly by priority inside each item, then sort items
  for (const item of finalItems) {
    item.sources.sort((a, b) => (SOURCE_PRIORITY[b] || 0) - (SOURCE_PRIORITY[a] || 0));
  }

  finalItems.sort((a, b) => scoreResult(b) - scoreResult(a));
  return finalItems;
}
