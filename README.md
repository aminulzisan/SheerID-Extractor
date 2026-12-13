# SheerID URL Extractor

A lightweight **Chrome Extension (Manifest V3)** that detects and extracts **SheerID verification form URLs**, **Program IDs**, and **Verification IDs** from any webpage.

Designed with a calm, minimal, editorial interface — neutral warm-slate surfaces, bundled variable typography (`Inter` and `JetBrains Mono`), adaptive light/dark theme support, and zero intrusive host permissions.

---

## Key Features

- **Multi-Layer Page Inspection**
  - **Active Frames (`webNavigation.getAllFrames`)**: Captures cross-origin and nested SheerID `<iframe>` URLs (including dynamically injected or redirected frames).
  - **DOM & Shadow DOM Walker**: Inspects `<iframe>`, `<frame>`, `<embed>`, `<object>`, `<a>`, `<form>`, `<link>`, `<meta>`, `<template>` contents, and `data-sheerid-*` / `data-program-id` attributes across open Shadow DOM trees.
  - **Inline Scripts & Hydration JSON**: Extracts URLs from inline `<script>` tags, `__NEXT_DATA__`, `__NUXT_DATA__`, and JSON payloads.
  - **Network Timing Entries**: Checks `performance.getEntriesByType("resource")` for SheerID verification or REST API calls triggered dynamically.
  - **Script Bundle Deep Scan**: Automatically checks cached same-origin JS bundles when no DOM/frame match is found, with an on-demand **Deep scan scripts** trigger for remaining external script bundles.
- **Smart Parsing, Unescaping & Filtering**
  - Decodes JSON-escaped slashes (`\/`), Unicode/hex escapes (`\u002f`, `\x2f`, `\u0026`), HTML entities (`&amp;`), and percent-encoded redirect wrappers (`https%3A%2F%2F...`).
  - Reconstructs canonical `https://services.sheerid.com/verify/<programId>/` form URLs when only a REST v2 program endpoint or `sheeridProgramId` config is exposed (tagged clearly as `Synthesized`).
  - Filters out false positives such as corporate/documentation pages (`www.sheerid.com`, `developer.sheerid.com`), static CDN libraries (`@sheerid/jslib`), and documentation placeholders (`YOUR_PROGRAM_ID`).
- **Practical Copy & Format Controls**
  - **Full vs. Clean Toggle**: Switch between the exact discovered URL (preserving `?verificationId=...` and prefill parameters) and the normalized base form URL (`https://services.sheerid.com/verify/<programId>/`).
  - **One-Click ID Copying**: Click any parsed `Program ID` or `Verification ID` row to copy it individually.
  - **Batch Copy & Quick Open**: Open any extracted form URL in a new tab or copy all extracted URLs at once.

---

## Supported URL & Embed Patterns

| Pattern / Source | Example | Handling |
| --- | --- | --- |
| Standard Verification Form | `https://services.sheerid.com/verify/<programId>/` | Extracted directly (`Production`) |
| Session / Prefilled Form | `https://services.sheerid.com/verify/<programId>/?verificationId=<id>&...` | Extracted with parsed `Verification ID` + `Clean` toggle |
| Sandbox / Staging Forms | `https://services-sandbox.sheerid.com/verify/<programId>/` | Extracted and tagged (`Sandbox` / `Staging`) |
| Hosted SheerID Offers | `https://offers.sheerid.com/...`, `https://verify.sheerid.com/...`, `https://my.sheerid.com/<24-hex>` | Extracted directly (`Hosted`) |
| SheerID JS SDK Calls | `sheerId.loadInlineIframe(...)`, `sheerId.loadInModal(...)`, string concatenation | Extracted from inline/bundled scripts |
| REST v2 Program Endpoint | `https://services.sheerid.com/rest/v2/verification/program/<programId>/theme` | Synthesizes canonical `/verify/<programId>/` URL |
| REST v2 Verification Fallback | `https://services.sheerid.com/rest/v2/verification/<verificationId>` | Shown only when no form URL is present |

---

## Installation

### Option 1: Install from GitHub Release (Recommended)

1. Download the latest `sheerid-url-extractor-v1.0.0.zip` from the [**Releases**](https://github.com/aminulzisan/SheerID-Extractor/releases) page.
2. Extract the ZIP archive into a permanent folder on your computer.
3. Open `chrome://extensions` in Chrome (or Chromium-based browsers such as Edge / Brave).
4. Enable **Developer mode** in the top-right corner.
5. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
6. Pin **SheerID URL Extractor** to your browser toolbar.

### Option 2: Load Directly from Source

```bash
git clone https://github.com/aminulzisan/SheerID-Extractor.git
```

Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the cloned `SheerID-Extractor` directory.

---

## Usage

1. Navigate to any webpage containing a SheerID student, teacher, military, or partner verification offer.
2. Click the **SheerID URL Extractor** icon in the Chrome toolbar.
3. Review the detected URL(s), source tags (e.g., `Iframe Frame`, `Iframe Element`, `Inline Script`), and extracted IDs:
   - Use **Full / Clean** (shown when query parameters exist) to toggle between the full session URL and the clean program form URL.
   - Click **Copy URL** or **Open**, or click directly on **Program ID** / **Verification ID** to copy individual identifiers.
4. **Modal-triggered forms**: If a site only loads SheerID after you click a *"Verify Eligibility"* button, click that button on the page first and then click **Rescan** (or **Deep scan scripts**).

---

## Permissions & Privacy

The extension uses minimal Manifest V3 permissions and runs **100% locally** with zero telemetry, analytics, or external network requests:

| Permission | Why It Is Needed |
| --- | --- |
| `activeTab` | Grants temporary read-only script access to the active tab only when you click the extension icon. |
| `scripting` | Injects the read-only DOM/script collector into the active page on demand. |
| `webNavigation` | Reads frame URLs in the active tab (`getAllFrames`) so cross-origin SheerID iframes are detected reliably without requesting `<all_urls>`. |

---

## Project Structure

```text
SheerID-Extractor/
├── manifest.json                 # Chrome Extension Manifest V3 configuration
├── package.json                  # Node test runner configuration
├── LICENSE                       # MIT License
├── README.md                     # Documentation
├── assets/
│   ├── fonts/
│   │   ├── inter-latin.woff2            # Bundled Inter variable font (OFL-1.1)
│   │   └── jetbrains-mono-latin.woff2   # Bundled JetBrains Mono variable font (OFL-1.1)
│   └── icons/
│       ├── icon-16.png
│       ├── icon-32.png
│       ├── icon-48.png
│       └── icon-128.png
├── src/
│   ├── content-collect.js        # In-page read-only DOM, Shadow DOM, script & performance collector
│   ├── sheerid-parser.js         # Pure URL parser, unescaper, classifier, ranker & deduplicator
│   └── popup/
│       ├── popup.html            # Extension popup markup
│       ├── popup.css             # Minimal neutral UI styles (light & dark mode)
│       └── popup.js              # Popup controller & Chrome MV3 API orchestration
└── tests/
    └── sheerid-parser.test.js    # Unit tests (Node built-in test runner)
```

---

## Development & Testing

Requires **Node.js 20+** (built-in `node:test` runner, zero external npm dependencies):

```bash
npm test
```

Syntax check all source files:

```bash
node --check src/content-collect.js
node --check src/sheerid-parser.js
node --check src/popup/popup.js
```

---

## License

- Extension source code: [MIT License](LICENSE)
- Bundled fonts (`Inter`, `JetBrains Mono`): SIL Open Font License 1.1
