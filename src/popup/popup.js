import { collectAndRankResults } from "../sheerid-parser.js";

const MODE_STORAGE_KEY = "sheerid_url_mode";

const state = {
  tabId: null,
  tabUrl: "",
  urlMode: loadUrlMode(),
  results: [],
  rawCandidates: [],
  scriptUrls: [],
  frameCount: 1,
  deepScanned: false,
  scanning: false,
  errorKind: null,
};

const els = {
  pageHost: document.getElementById("pageHost"),
  rescanBtn: document.getElementById("rescanBtn"),
  statusDot: document.getElementById("statusDot"),
  statusText: document.getElementById("statusText"),
  urlModeToggle: document.getElementById("urlModeToggle"),
  modeFullBtn: document.getElementById("modeFullBtn"),
  modeCleanBtn: document.getElementById("modeCleanBtn"),
  contentArea: document.getElementById("contentArea"),
  footerBar: document.getElementById("footerBar"),
  footerMeta: document.getElementById("footerMeta"),
  deepScanBtn: document.getElementById("deepScanBtn"),
  copyAllBtn: document.getElementById("copyAllBtn"),
};

function loadUrlMode() {
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY);
    return saved === "clean" ? "clean" : "full";
  } catch {
    return "full";
  }
}

function saveUrlMode(mode) {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
}

function createSvgIcon(paths, size = 14) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");

  for (const d of paths) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.9");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.appendChild(path);
  }
  return svg;
}

const ICONS = {
  copy: [
    "M9 9h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z",
    "M5 15H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1",
  ],
  check: ["M20 6 9 17l-5-5"],
  external: [
    "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
    "M15 3h6v6",
    "M10 14 21 3",
  ],
  searchEmpty: [
    "M10 5H6.5A2.5 2.5 0 0 0 4 7.5v9A2.5 2.5 0 0 0 6.5 19h9a2.5 2.5 0 0 0 2.5-2.5V13",
    "M14 4h6v6",
    "M13 11 20 4",
  ],
};

function isRestrictedUrl(url) {
  if (!url) return true;
  const lower = url.toLowerCase();
  if (
    lower.startsWith("chrome://") ||
    lower.startsWith("chrome-extension://") ||
    lower.startsWith("edge://") ||
    lower.startsWith("brave://") ||
    lower.startsWith("about:") ||
    lower.startsWith("view-source:") ||
    lower.startsWith("devtools://")
  ) {
    return true;
  }
  if (
    lower.startsWith("https://chromewebstore.google.com/") ||
    lower.startsWith("https://chrome.google.com/webstore")
  ) {
    return true;
  }
  return false;
}

function formatHost(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "file:") return "Local file";
    return parsed.hostname.replace(/^www\./i, "") || parsed.protocol.replace(":", "");
  } catch {
    return "Current tab";
  }
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    textarea.remove();
    return ok;
  }
}

/**
 * Executed inside the host page to inspect external script bundles for SheerID references.
 * Self-contained for chrome.scripting.executeScript serialization.
 */
async function deepScanScriptsInPage(scriptUrls) {
  const SNIPPET_RADIUS = 280;
  const MAX_BYTES = 3 * 1024 * 1024;
  const TIMEOUT_MS = 1800;
  const candidates = [];
  let scannedCount = 0;

  async function scanOne(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        cache: "force-cache",
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (!res.ok) return;
      const lenHeader = res.headers.get("content-length");
      if (lenHeader && Number(lenHeader) > MAX_BYTES) return;

      const text = await res.text();
      scannedCount += 1;
      if (!text || text.length > MAX_BYTES || !/sheerid/i.test(text)) return;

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
        if (ranges.length >= 25) break;
      }

      for (const [start, end] of ranges) {
        candidates.push({
          type: "text",
          value: text.slice(start, end),
          source: "Script Bundle",
        });
      }
    } catch {
      // Ignore CORS-blocked or timed-out third-party scripts
    } finally {
      clearTimeout(timer);
    }
  }

  // Process in small concurrent batches of 4
  for (let i = 0; i < scriptUrls.length; i += 4) {
    const batch = scriptUrls.slice(i, i + 4);
    await Promise.all(batch.map(scanOne));
  }

  return { candidates, scannedCount };
}

function getDisplayUrl(item) {
  if (state.urlMode === "clean" && item.cleanUrl) {
    return item.cleanUrl;
  }
  return item.url;
}

function setStatus(kind, text) {
  els.statusDot.className = "status-dot";
  if (kind === "found") els.statusDot.classList.add("is-found");
  else if (kind === "empty") els.statusDot.classList.add("is-empty");
  else if (kind === "warn") els.statusDot.classList.add("is-warn");
  els.statusText.textContent = text;
}

function updateToggleUI() {
  const hasVariants = state.results.some((item) => item.cleanUrl && item.cleanUrl !== item.url);
  els.urlModeToggle.hidden = !hasVariants;
  els.modeFullBtn.classList.toggle("is-active", state.urlMode === "full");
  els.modeCleanBtn.classList.toggle("is-active", state.urlMode === "clean");
}

function createBadge(text, variant = "") {
  const span = document.createElement("span");
  span.className = variant ? `badge ${variant}` : "badge";
  span.textContent = text;
  return span;
}

function createIdRow(label, value) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "id-row";
  btn.title = `Copy ${label}`;

  const labelEl = document.createElement("span");
  labelEl.className = "id-label";
  labelEl.textContent = label;

  const wrap = document.createElement("span");
  wrap.className = "id-value-wrap";

  const valueEl = document.createElement("span");
  valueEl.className = "id-value";
  valueEl.textContent = value;

  const hintEl = document.createElement("span");
  hintEl.className = "id-copy-hint";
  hintEl.hidden = true;
  hintEl.textContent = "Copied";

  wrap.append(valueEl, hintEl);
  btn.append(labelEl, wrap);

  let timer = null;
  btn.addEventListener("click", async () => {
    const ok = await copyToClipboard(value);
    if (!ok) return;
    hintEl.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => {
      hintEl.hidden = true;
    }, 1300);
  });

  return btn;
}

function renderResultCard(item, index) {
  const card = document.createElement("article");
  card.className = "card";

  // Meta row
  const meta = document.createElement("div");
  meta.className = "card-meta";

  const badges = document.createElement("div");
  badges.className = "badges";

  const primarySource = item.sources[0] || "Page";
  badges.appendChild(createBadge(primarySource, item.kind === "form" ? "is-sage" : ""));

  if (item.sources.length > 1) {
    badges.appendChild(createBadge(`+${item.sources.length - 1}`));
  }

  if (item.environment && item.environment !== "Production") {
    badges.appendChild(
      createBadge(item.environment, item.environment === "Sandbox" ? "is-amber" : "")
    );
  }

  if (item.synthesized) {
    const synthBadge = createBadge("Synthesized");
    synthBadge.title = "Constructed from a detected SheerID Program ID or API call";
    badges.appendChild(synthBadge);
  } else if (item.kind === "api") {
    badges.appendChild(createBadge("API Endpoint", "is-amber"));
  }

  meta.appendChild(badges);

  if (state.results.length > 1) {
    const idxEl = document.createElement("span");
    idxEl.className = "card-index";
    idxEl.textContent = `#${index + 1}`;
    meta.appendChild(idxEl);
  }

  card.appendChild(meta);

  // URL box
  const displayUrl = getDisplayUrl(item);
  const urlBox = document.createElement("div");
  urlBox.className = "url-box";
  urlBox.textContent = displayUrl;
  card.appendChild(urlBox);

  // Parsed IDs
  if (item.programId || item.verificationId) {
    const idList = document.createElement("div");
    idList.className = "id-list";
    if (item.programId) {
      idList.appendChild(createIdRow("Program ID", item.programId));
    }
    if (item.verificationId) {
      idList.appendChild(createIdRow("Verification ID", item.verificationId));
    }
    card.appendChild(idList);
  }

  // Action buttons
  const actions = document.createElement("div");
  actions.className = "card-actions";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "btn btn-primary";

  const setCopyDefault = () => {
    copyBtn.classList.remove("is-copied");
    copyBtn.replaceChildren(
      createSvgIcon(ICONS.copy),
      document.createTextNode("Copy URL")
    );
  };
  setCopyDefault();

  let copyTimer = null;
  copyBtn.addEventListener("click", async () => {
    const ok = await copyToClipboard(getDisplayUrl(item));
    if (!ok) return;
    copyBtn.classList.add("is-copied");
    copyBtn.replaceChildren(
      createSvgIcon(ICONS.check),
      document.createTextNode("Copied")
    );
    clearTimeout(copyTimer);
    copyTimer = setTimeout(setCopyDefault, 1600);
  });

  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "btn btn-secondary";
  openBtn.replaceChildren(
    createSvgIcon(ICONS.external),
    document.createTextNode("Open")
  );
  openBtn.addEventListener("click", () => {
    chrome.tabs.create({ url: getDisplayUrl(item) });
  });

  actions.append(copyBtn, openBtn);
  card.appendChild(actions);

  return card;
}

function renderMessageState({ title, description, showActions = false }) {
  const box = document.createElement("section");
  box.className = "empty-state";

  const iconWrap = document.createElement("div");
  iconWrap.className = "empty-icon";
  iconWrap.appendChild(createSvgIcon(ICONS.searchEmpty, 18));

  const h2 = document.createElement("h2");
  h2.className = "empty-title";
  h2.textContent = title;

  const p = document.createElement("p");
  p.className = "empty-desc";
  p.textContent = description;

  box.append(iconWrap, h2, p);

  if (showActions) {
    const actions = document.createElement("div");
    actions.className = "empty-actions";

    if (!state.deepScanned && state.scriptUrls.length > 0) {
      const deepBtn = document.createElement("button");
      deepBtn.type = "button";
      deepBtn.className = "btn btn-primary";
      deepBtn.textContent = "Deep scan scripts";
      deepBtn.addEventListener("click", () => runDeepScan());
      actions.appendChild(deepBtn);
    }

    const rescan = document.createElement("button");
    rescan.type = "button";
    rescan.className =
      !state.deepScanned && state.scriptUrls.length > 0
        ? "btn btn-secondary"
        : "btn btn-primary";
    rescan.textContent = "Rescan page";
    rescan.addEventListener("click", () => scanActiveTab());
    actions.appendChild(rescan);

    box.appendChild(actions);
  }

  els.contentArea.replaceChildren(box);
}

function render() {
  updateToggleUI();

  if (state.errorKind === "restricted") {
    setStatus("warn", "Restricted browser page");
    renderMessageState({
      title: "Cannot inspect this page",
      description:
        "Browser system pages and extension store pages cannot be scanned. Open a regular webpage and try again.",
    });
    els.footerBar.hidden = true;
    return;
  }

  if (state.errorKind === "file-blocked") {
    setStatus("warn", "File access disabled");
    renderMessageState({
      title: "Local file access needed",
      description:
        'Enable "Allow access to file URLs" for SheerID URL Extractor in chrome://extensions to scan local HTML files.',
    });
    els.footerBar.hidden = true;
    return;
  }

  if (state.results.length > 0) {
    const formCount = state.results.filter((r) => r.kind === "form").length;
    if (formCount > 0) {
      setStatus(
        "found",
        `${formCount} SheerID form URL${formCount === 1 ? "" : "s"} found`
      );
    } else {
      setStatus("warn", "Verification API endpoint detected");
    }

    const fragment = document.createDocumentFragment();
    state.results.forEach((item, index) => {
      fragment.appendChild(renderResultCard(item, index));
    });
    els.contentArea.replaceChildren(fragment);

    els.footerBar.hidden = false;
    els.footerMeta.textContent = `${state.frameCount} frame${state.frameCount === 1 ? "" : "s"} scanned`;
    els.deepScanBtn.hidden = state.deepScanned || state.scriptUrls.length === 0;
    els.copyAllBtn.hidden = state.results.length < 2;
    return;
  }

  // Empty state
  setStatus("empty", "No SheerID form found");
  const desc = state.deepScanned
    ? "Scanned the DOM, frames, network entries, and loaded scripts. If SheerID opens after clicking a button, trigger it on the page first and rescan."
    : "No embedded SheerID URL was found on this page yet. If the form opens in a modal, click verify on the page first and rescan.";
  renderMessageState({
    title: "No SheerID URL detected",
    description: desc,
    showActions: true,
  });
  els.footerBar.hidden = true;
}

async function runDeepScan() {
  if (state.scanning || !state.tabId || state.scriptUrls.length === 0) return;

  state.scanning = true;
  els.rescanBtn.disabled = true;
  els.rescanBtn.classList.add("is-spinning");
  setStatus("scanning", `Scanning ${state.scriptUrls.length} scripts…`);

  try {
    const execResults = await chrome.scripting.executeScript({
      target: { tabId: state.tabId, frameIds: [0] },
      func: deepScanScriptsInPage,
      args: [state.scriptUrls],
    });
    const payload = execResults?.[0]?.result;
    if (payload?.candidates?.length) {
      state.rawCandidates.push(...payload.candidates);
      state.results = collectAndRankResults(state.rawCandidates);
    }
    state.deepScanned = true;
  } catch {
    state.deepScanned = true;
  } finally {
    state.scanning = false;
    els.rescanBtn.disabled = false;
    els.rescanBtn.classList.remove("is-spinning");
    render();
  }
}

async function scanActiveTab() {
  if (state.scanning) return;
  state.scanning = true;
  state.errorKind = null;
  state.deepScanned = false;
  state.rawCandidates = [];
  state.scriptUrls = [];
  state.results = [];
  els.rescanBtn.disabled = true;
  els.rescanBtn.classList.add("is-spinning");
  setStatus("scanning", "Scanning page…");

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) {
      state.errorKind = "restricted";
      return;
    }

    state.tabId = tab.id;
    state.tabUrl = tab.url || "";
    els.pageHost.textContent = formatHost(state.tabUrl);

    if (isRestrictedUrl(state.tabUrl)) {
      state.errorKind = "restricted";
      return;
    }

    const rawCandidates = [];
    if (state.tabUrl) {
      rawCandidates.push({
        type: "url",
        value: state.tabUrl,
        source: "Active Tab",
      });
    }

    // 1. Collect all frame URLs (includes cross-origin SheerID iframes & nested frames)
    let frames = [];
    try {
      frames = (await chrome.webNavigation.getAllFrames({ tabId: tab.id })) || [];
    } catch {
      frames = [];
    }
    state.frameCount = Math.max(1, frames.length);

    for (const frame of frames) {
      if (frame?.url && !frame.url.startsWith("about:") && !frame.url.startsWith("javascript:")) {
        rawCandidates.push({
          type: "url",
          value: frame.url,
          source: frame.frameId === 0 ? "Active Tab" : "Iframe Frame",
        });
      }
    }

    // 2. Scan top frame DOM, Shadow DOM, inline scripts, and performance entries
    let topScanOk = false;
    try {
      const topRes = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [0] },
        files: ["src/content-collect.js"],
      });
      const payload = topRes?.[0]?.result;
      if (payload) {
        topScanOk = true;
        if (Array.isArray(payload.candidates)) {
          rawCandidates.push(...payload.candidates);
        }
        if (Array.isArray(payload.scriptUrls)) {
          state.scriptUrls = payload.scriptUrls;
        }
      }
    } catch {
      if (state.tabUrl.startsWith("file://")) {
        state.errorKind = "file-blocked";
        return;
      }
    }

    // 3. Try scanning same-origin subframes (silently skip cross-origin frames)
    if (topScanOk && frames.length > 1) {
      const subframes = frames.filter(
        (f) =>
          f.frameId !== 0 &&
          f.url &&
          (f.url.startsWith("http://") || f.url.startsWith("https://"))
      );
      await Promise.all(
        subframes.slice(0, 10).map(async (frame) => {
          try {
            const subRes = await chrome.scripting.executeScript({
              target: { tabId: tab.id, frameIds: [frame.frameId] },
              files: ["src/content-collect.js"],
            });
            const subPayload = subRes?.[0]?.result;
            if (subPayload?.candidates?.length) {
              rawCandidates.push(...subPayload.candidates);
            }
          } catch {
            // Cross-origin frame — expected when activeTab only covers top origin
          }
        })
      );
    }

    state.rawCandidates = rawCandidates;
    state.results = collectAndRankResults(rawCandidates);

    // 4. If no URLs found yet, automatically inspect same-origin cached script bundles
    const sameOriginScripts = state.scriptUrls.filter((u) => {
      try {
        return new URL(u).origin === new URL(state.tabUrl).origin;
      } catch {
        return false;
      }
    });

    if (state.results.length === 0 && sameOriginScripts.length > 0) {
      setStatus("scanning", "Checking loaded scripts…");
      try {
        const deepRes = await chrome.scripting.executeScript({
          target: { tabId: tab.id, frameIds: [0] },
          func: deepScanScriptsInPage,
          args: [sameOriginScripts.slice(0, 16)],
        });
        const deepPayload = deepRes?.[0]?.result;
        if (deepPayload?.candidates?.length) {
          state.rawCandidates.push(...deepPayload.candidates);
          state.results = collectAndRankResults(state.rawCandidates);
        }
        // Only mark fully deep-scanned if no scripts remain unscanned
        if (sameOriginScripts.length === state.scriptUrls.length && state.scriptUrls.length <= 16) {
          state.deepScanned = true;
        }
      } catch {
        // Ignore script fetch fallback errors
      }
    }
  } finally {
    state.scanning = false;
    els.rescanBtn.disabled = false;
    els.rescanBtn.classList.remove("is-spinning");
    render();
  }
}

// Event listeners
els.rescanBtn.addEventListener("click", () => scanActiveTab());

els.modeFullBtn.addEventListener("click", () => {
  if (state.urlMode === "full") return;
  state.urlMode = "full";
  saveUrlMode("full");
  render();
});

els.modeCleanBtn.addEventListener("click", () => {
  if (state.urlMode === "clean") return;
  state.urlMode = "clean";
  saveUrlMode("clean");
  render();
});

els.deepScanBtn.addEventListener("click", () => runDeepScan());

let copyAllTimer = null;
els.copyAllBtn.addEventListener("click", async () => {
  if (state.results.length === 0) return;
  const allUrls = state.results.map(getDisplayUrl).join("\n");
  const ok = await copyToClipboard(allUrls);
  if (!ok) return;
  els.copyAllBtn.textContent = "Copied all";
  clearTimeout(copyAllTimer);
  copyAllTimer = setTimeout(() => {
    els.copyAllBtn.textContent = "Copy all";
  }, 1500);
});

scanActiveTab();
