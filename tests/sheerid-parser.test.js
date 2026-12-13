import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  collectAndRankResults,
  extractFromText,
  parseSheerIdUrl,
  unescapeCandidateText,
} from "../src/sheerid-parser.js";

const SAMPLE_PROG = "66c7a1f3b2e4d123456789ab";
const SAMPLE_VERIF = "675a99f3b2e4d12345670011";

describe("parseSheerIdUrl", () => {
  it("parses standard services.sheerid.com/verify URL and normalizes trailing slash", () => {
    const res = parseSheerIdUrl(
      `https://services.sheerid.com/verify/${SAMPLE_PROG}`,
      "Iframe Element"
    );
    assert.ok(res);
    assert.equal(res.kind, "form");
    assert.equal(res.url, `https://services.sheerid.com/verify/${SAMPLE_PROG}/`);
    assert.equal(res.cleanUrl, `https://services.sheerid.com/verify/${SAMPLE_PROG}/`);
    assert.equal(res.programId, SAMPLE_PROG);
    assert.equal(res.verificationId, null);
    assert.equal(res.environment, "Production");
    assert.equal(res.hasQueryParams, false);
  });

  it("extracts verificationId case-insensitively and separates cleanUrl vs full url", () => {
    const res = parseSheerIdUrl(
      `https://services.sheerid.com/verify/${SAMPLE_PROG}/?verificationID=${SAMPLE_VERIF}&email=a%40b.edu`,
      "Iframe Frame"
    );
    assert.ok(res);
    assert.equal(res.programId, SAMPLE_PROG);
    assert.equal(res.verificationId, SAMPLE_VERIF);
    assert.equal(res.hasQueryParams, true);
    assert.equal(res.cleanUrl, `https://services.sheerid.com/verify/${SAMPLE_PROG}/`);
    assert.ok(res.url.includes(`verificationID=${SAMPLE_VERIF}`));
  });

  it("detects sandbox environment", () => {
    const res = parseSheerIdUrl(
      `https://services-sandbox.sheerid.com/verify/${SAMPLE_PROG}/`,
      "Link / Button"
    );
    assert.ok(res);
    assert.equal(res.environment, "Sandbox");
  });

  it("synthesizes form URL from REST v2 program endpoint", () => {
    const res = parseSheerIdUrl(
      `https://services.sheerid.com/rest/v2/verification/program/${SAMPLE_PROG}/theme`,
      "Network Request"
    );
    assert.ok(res);
    assert.equal(res.kind, "form");
    assert.equal(res.synthesized, true);
    assert.equal(res.programId, SAMPLE_PROG);
    assert.equal(res.url, `https://services.sheerid.com/verify/${SAMPLE_PROG}/`);
  });

  it("filters out marketing pages, CDN jslib scripts, and template placeholders", () => {
    assert.equal(parseSheerIdUrl("https://www.sheerid.com/privacy-policy/"), null);
    assert.equal(parseSheerIdUrl("https://developer.sheerid.com/docs/jslib"), null);
    assert.equal(
      parseSheerIdUrl("https://cdn.jsdelivr.net/npm/@sheerid/jslib@2/sheerid-install.js"),
      null
    );
    assert.equal(
      parseSheerIdUrl("https://services.sheerid.com/verify/YOUR_PROGRAM_ID/"),
      null
    );
    assert.equal(parseSheerIdUrl("https://my.sheerid.com/login"), null);
  });

  it("allows hosted my.sheerid.com/<24hex> and offers.sheerid.com URLs", () => {
    const myRes = parseSheerIdUrl(`https://my.sheerid.com/${SAMPLE_PROG}/`, "Link / Button");
    assert.ok(myRes);
    assert.equal(myRes.kind, "form");
    assert.equal(myRes.programId, SAMPLE_PROG);

    const offerRes = parseSheerIdUrl(
      `https://offers.sheerid.com/partner/${SAMPLE_PROG}`,
      "Link / Button"
    );
    assert.ok(offerRes);
    assert.equal(offerRes.kind, "form");
    assert.equal(offerRes.programId, SAMPLE_PROG);
  });
});

describe("extractFromText & unescapeCandidateText", () => {
  it("extracts URLs from JSON-escaped and Unicode-escaped strings", () => {
    const snippet = `{"verificationUrl":"https:\\/\\/services.sheerid.com\\/verify\\/${SAMPLE_PROG}\\/?verificationId=${SAMPLE_VERIF}\\u0026locale=en-US"}`;
    const hits = extractFromText(snippet, "JSON State");
    assert.equal(hits.length, 1);
    assert.equal(
      hits[0].url,
      `https://services.sheerid.com/verify/${SAMPLE_PROG}/?verificationId=${SAMPLE_VERIF}&locale=en-US`
    );
    assert.equal(hits[0].verificationId, SAMPLE_VERIF);
  });

  it("decodes percent-encoded SheerID URLs inside redirect wrappers", () => {
    const wrapper = `https://example.com/out?next=https%3A%2F%2Fservices.sheerid.com%2Fverify%2F${SAMPLE_PROG}%2F&utm_source=site`;
    const text = unescapeCandidateText(wrapper);
    assert.ok(text.includes(`https://services.sheerid.com/verify/${SAMPLE_PROG}/`));

    const results = collectAndRankResults([
      { type: "url", value: wrapper, source: "Link / Button" },
    ]);
    assert.equal(results.length, 1);
    assert.equal(results[0].url, `https://services.sheerid.com/verify/${SAMPLE_PROG}/`);
  });

  it("extracts from JS loadInlineIframe / loadInModal and string concatenation", () => {
    const js = `
      sheerId.loadInModal("https://services.sheerid.com/verify/${SAMPLE_PROG}/", { mobileRedirect: true });
      const second = "https://services-sandbox.sheerid.com/verify/" + "66c7a1f3b2e4d123456789ff";
    `;
    const hits = extractFromText(js, "Inline Script");
    assert.equal(hits.length, 2);
    assert.equal(hits[0].programId, SAMPLE_PROG);
    assert.equal(hits[1].programId, "66c7a1f3b2e4d123456789ff");
    assert.equal(hits[1].environment, "Sandbox");
  });

  it("synthesizes from sheerid programId config in proximity", () => {
    const js = `window.__CONFIG__ = { provider: "sheerid", programId: "${SAMPLE_PROG}" };`;
    const hits = extractFromText(js, "Inline Script");
    assert.equal(hits.length, 1);
    assert.equal(hits[0].synthesized, true);
    assert.equal(hits[0].url, `https://services.sheerid.com/verify/${SAMPLE_PROG}/`);
  });
});

describe("collectAndRankResults", () => {
  it("deduplicates identical URLs across frames/DOM/scripts and merges sources", () => {
    const url = `https://services.sheerid.com/verify/${SAMPLE_PROG}/`;
    const results = collectAndRankResults([
      { type: "text", value: `const u = "${url}";`, source: "Inline Script" },
      { type: "url", value: url, source: "Iframe Element" },
      { type: "url", value: url, source: "Iframe Frame" },
      {
        type: "url",
        value: `https://services.sheerid.com/rest/v2/verification/program/${SAMPLE_PROG}/theme`,
        source: "Network Request",
      },
    ]);

    assert.equal(results.length, 1);
    assert.equal(results[0].url, url);
    assert.equal(results[0].synthesized, false);
    assert.deepEqual(results[0].sources, [
      "Iframe Frame",
      "Iframe Element",
      "Inline Script",
      "API Endpoint",
    ]);
  });

  it("drops synthesized form URL when a direct form URL with query params already covers that program", () => {
    const directWithSession = `https://services.sheerid.com/verify/${SAMPLE_PROG}/?verificationId=${SAMPLE_VERIF}`;
    const results = collectAndRankResults([
      {
        type: "url",
        value: directWithSession,
        source: "Iframe Frame",
      },
      {
        type: "url",
        value: `https://services.sheerid.com/rest/v2/verification/program/${SAMPLE_PROG}/theme`,
        source: "Network Request",
      },
    ]);

    assert.equal(results.length, 1);
    assert.equal(results[0].url, directWithSession);
    assert.equal(results[0].synthesized, false);
  });

  it("hides standalone API endpoint when a real form URL exists, but keeps as fallback otherwise", () => {
    const apiOnly = collectAndRankResults([
      {
        type: "url",
        value: `https://services.sheerid.com/rest/v2/verification/${SAMPLE_VERIF}`,
        source: "Network Request",
      },
    ]);
    assert.equal(apiOnly.length, 1);
    assert.equal(apiOnly[0].kind, "api");
    assert.equal(apiOnly[0].verificationId, SAMPLE_VERIF);

    const withForm = collectAndRankResults([
      {
        type: "url",
        value: `https://services.sheerid.com/rest/v2/verification/${SAMPLE_VERIF}`,
        source: "Network Request",
      },
      {
        type: "url",
        value: `https://services.sheerid.com/verify/${SAMPLE_PROG}/`,
        source: "Iframe Element",
      },
    ]);
    assert.equal(withForm.length, 1);
    assert.equal(withForm[0].kind, "form");
  });
});
