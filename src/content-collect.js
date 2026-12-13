(() => {
  const MAX_SCRIPT_URLS = 24;
  const SNIPPET_RADIUS = 280;
  const MAX_INLINE_FULL_BYTES = 4096;

  const IGNORED_SCRIPT_HOSTS = [
    "googletagmanager.com",
    "google-analytics.com",
    "analytics.google.com",
    "doubleclick.net",
    "googlesyndication.com",
    "connect.facebook.net",
    "static.hotjar.com",
    "script.hotjar.com",
    "browser.sentry-cdn.com",
    "js.sentry-cdn.com",
    "cdn.segment.com",
    "widget.intercom.io",
    "js.intercomcdn.com",
    "static.ads-twitter.com",
    "snap.licdn.com",
    "bat.bing.com",
    "cdn.cookielaw.org",
    "consent.cookiebot.com",
    "challenges.cloudflare.com",
    "www.recaptcha.net",
    "www.gstatic.com",
    "cdn.jsdelivr.net",
    "unpkg.com",
  ];

  const candidates = [];
  const scriptUrlSet = new Set();
  const visitedRoots = new WeakSet();

  function addUrlCandidate(value, source) {
    if (value && typeof value === "string" && /sheerid/i.test(value)) {
      candidates.push({ type: "url", value, source });
    }
  }

  function addProgramIdCandidate(value, source, contextText = "") {
    if (value && typeof value === "string" && /^[A-Za-z0-9_-]{6,64}$/.test(value.trim())) {
      const host = /sandbox/i.test(contextText)
        ? "services-sandbox.sheerid.com"
        : "services.sheerid.com";
      candidates.push({ type: "programId", value: value.trim(), source, host });
    }
  }

  function collectTextSnippets(text, source) {
    if (!text || typeof text !== "string") return;
    if (!/sheerid/i.test(text)) return;

    if (text.length <= MAX_INLINE_FULL_BYTES) {
      candidates.push({ type: "text", value: text, source });
      return;
    }

    // Extract bounded context windows around every occurrence of "sheerid"
    const regex = /sheerid/gi;
    const ranges = [];
    let match;
    while ((match = regex.exec(text)) !== null) {
      const start = Math.max(0, match.index - SNIPPET_RADIUS);
      const end = Math.min(text.length, match.index + match[0].length + SNIPPET_RADIUS);
      if (ranges.length > 0 && start <= ranges[ranges.length - 1][1]) {
        ranges[ranges.length - 1][1] = Math.max(ranges[ranges.length - 1][1], end);
      } else {
        ranges.push([start, end]);
      }
      if (ranges.length >= 40) break;
    }

    for (const [start, end] of ranges) {
      candidates.push({
        type: "text",
        value: text.slice(start, end),
        source,
      });
    }
  }

  function isIgnoredScriptUrl(rawUrl) {
    try {
      const parsed = new URL(rawUrl, location.href);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return true;
      const host = parsed.hostname.toLowerCase();
      return IGNORED_SCRIPT_HOSTS.some(
        (ignored) => host === ignored || host.endsWith(`.${ignored}`)
      );
    } catch {
      return true;
    }
  }

  function inspectElementAttributes(el) {
    if (!el.attributes || el.attributes.length === 0) return;
    let elementLooksSheerId = false;
    let candidateProgramId = null;

    for (let i = 0; i < el.attributes.length; i++) {
      const attr = el.attributes[i];
      const name = attr.name.toLowerCase();
      const value = attr.value;
      if (!value) continue;

      if (/sheerid/i.test(name) || /sheerid/i.test(value)) {
        elementLooksSheerId = true;
        if (name === "data-sheerid-program-id" || name === "data-sheerid-id") {
          addProgramIdCandidate(value, "Attribute Config", el.outerHTML?.slice(0, 200) || "");
        } else {
          collectTextSnippets(value, "Attribute Config");
        }
      }

      if (name === "data-program-id" || name === "data-programid") {
        candidateProgramId = value;
      }
    }

    if (elementLooksSheerId && candidateProgramId) {
      addProgramIdCandidate(candidateProgramId, "Attribute Config");
    }
  }

  function walkRoot(root) {
    if (!root || visitedRoots.has(root)) return;
    visitedRoots.add(root);

    const elements = root.querySelectorAll ? root.querySelectorAll("*") : [];
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i];
      const tag = el.tagName ? el.tagName.toUpperCase() : "";

      if (tag === "IFRAME" || tag === "FRAME") {
        addUrlCandidate(el.getAttribute("src"), "Iframe Element");
        addUrlCandidate(el.src, "Iframe Element");
        addUrlCandidate(el.getAttribute("data-src"), "Iframe Element");
        addUrlCandidate(el.getAttribute("data-lazy-src"), "Iframe Element");
      } else if (tag === "A" || tag === "AREA") {
        addUrlCandidate(el.getAttribute("href"), "Link / Button");
        addUrlCandidate(el.href, "Link / Button");
        addUrlCandidate(el.getAttribute("data-href"), "Link / Button");
      } else if (tag === "FORM") {
        addUrlCandidate(el.getAttribute("action"), "Form Action");
      } else if (tag === "EMBED" || tag === "OBJECT") {
        addUrlCandidate(el.getAttribute("src") || el.getAttribute("data"), "Iframe Element");
      } else if (tag === "LINK") {
        addUrlCandidate(el.getAttribute("href"), "Page Metadata");
      } else if (tag === "META") {
        addUrlCandidate(el.getAttribute("content"), "Page Metadata");
      } else if (tag === "SCRIPT") {
        const src = el.getAttribute("src");
        if (src) {
          try {
            const abs = new URL(src, location.href).href;
            if (/sheerid/i.test(abs)) {
              addUrlCandidate(abs, "Page Metadata");
            }
            if (!isIgnoredScriptUrl(abs)) {
              scriptUrlSet.add(abs);
            }
          } catch {
            // ignore malformed src
          }
        } else if (el.textContent) {
          const type = (el.getAttribute("type") || "").toLowerCase();
          const isJson = type.includes("json") || el.id === "__NEXT_DATA__" || el.id === "__NUXT_DATA__";
          collectTextSnippets(el.textContent, isJson ? "JSON State" : "Inline Script");
        }
      }

      inspectElementAttributes(el);

      if (el.shadowRoot) {
        walkRoot(el.shadowRoot);
      }
      if (tag === "TEMPLATE" && el.content) {
        walkRoot(el.content);
      }
    }
  }

  // 1. Current document location & referrer
  addUrlCandidate(location.href, "Active Tab");
  addUrlCandidate(document.referrer, "Page Metadata");

  // 2. Full DOM + Shadow DOM + Template walk
  walkRoot(document);

  // 3. Performance resource entries (catches dynamic API / iframe / fetch calls)
  try {
    const resources = performance.getEntriesByType("resource");
    for (let i = 0; i < resources.length; i++) {
      const name = resources[i]?.name;
      if (name && /sheerid/i.test(name)) {
        addUrlCandidate(name, "Network Request");
      }
    }
  } catch {
    // Performance API unavailable in restricted contexts
  }

  // Prioritize same-origin scripts first for optional deep bundle scanning
  const sortedScripts = Array.from(scriptUrlSet).sort((a, b) => {
    const aSame = a.startsWith(location.origin) ? 0 : 1;
    const bSame = b.startsWith(location.origin) ? 0 : 1;
    return aSame - bSame;
  });

  return {
    pageUrl: location.href,
    pageTitle: document.title || location.hostname || "Current Tab",
    candidates,
    scriptUrls: sortedScripts.slice(0, MAX_SCRIPT_URLS),
  };
})();

