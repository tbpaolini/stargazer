#!/usr/bin/env node
/** @file Multi-target build pipeline for Kindroid (comment-trimmed), Web PWA, and single-file Offline HTML */
/**
 * Unified zero-dependency builder for Stargazer distribution targets:
 *   --target kindroid  -> dist/kindroid/  (clean Kindroid deployment package)
 *   --target web       -> dist/web/       (multi-file GH Pages PWA + local .tsv.gz packs)
 *   --target offline   -> dist/offline/   (single-file stargazer.html + README.md + LICENSE)
 *   --target all       -> builds all three
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PACK_CONFIG } from "../screen/pack_config.js";
import { bundleEsm, escapeScriptForHtml } from "./bundle_esm.mjs";
import { transformScreenModuleForStandalone } from "./standalone_transforms.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST_ROOT = path.join(ROOT, "dist");
const SCREEN_DIR = path.join(ROOT, "screen");
const STANDALONE_DIR = path.join(ROOT, "standalone");

const GH_PAGES_URL = "https://tbpaolini.github.io/stargazer/";
const GH_EVENTS_URL = "https://tbpaolini.github.io/stargazer/data/events.json";
const GH_PACKS_URL = "https://tbpaolini.github.io/stargazer/packs";
const GH_OFFLINE_VERSION_URL = "https://raw.githubusercontent.com/tbpaolini/stargazer/offline/version.json";
const GH_OFFLINE_DOWNLOAD_URL = "https://raw.githubusercontent.com/tbpaolini/stargazer/offline/stargazer.html";

/** Get Git Head Short Sha @returns {*} */
function getGitHeadShortSha() {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "local";
  } catch {
    return "local";
  }
}

const EXCLUDED_WEB_SCREEN_FILES = new Set([
  "index.html",
  "styles.css",
  "kin_bridge.js",
  "kin_companion.js",
  "kin_chat_store.js",
  "kin_reminders_ui.js",
  "ai_assistants.js",
  "debug_ui.js",
  "help_content.js"
]);

/** Parse Args @param {*} argv @returns {*} */
function parseArgs(argv) {
  const out = { target: "all", packsDir: null, events: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--target" && argv[i + 1]) out.target = argv[++i];
    else if (argv[i] === "--packs-dir" && argv[i + 1]) out.packsDir = path.resolve(argv[++i]);
    else if (argv[i] === "--events" && argv[i + 1]) out.events = path.resolve(argv[++i]);
  }
  return out;
}

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

/** Verify Gz Pack @param {*} gzBuf @param {*} spec @returns {*} */
function verifyGzPack(gzBuf, spec) {
  if (spec.gzBytes && gzBuf.byteLength !== spec.gzBytes) {
    throw new Error(`${spec.gzName}: gzBytes mismatch (${gzBuf.byteLength} !== ${spec.gzBytes})`);
  }
  const gzHash = sha256(gzBuf);
  if (spec.gzSha256 && gzHash !== String(spec.gzSha256).toLowerCase()) {
    throw new Error(`${spec.gzName}: gzSha256 mismatch`);
  }
  const rawBuf = zlib.gunzipSync(gzBuf, { maxOutputLength: (spec.rawBytes || 16 * 1024 * 1024) + 1 });
  if (spec.rawBytes && rawBuf.byteLength !== spec.rawBytes) {
    throw new Error(`${spec.name}: rawBytes mismatch (${rawBuf.byteLength} !== ${spec.rawBytes})`);
  }
  const rawHash = sha256(rawBuf);
  if (spec.rawSha256 && rawHash !== String(spec.rawSha256).toLowerCase()) {
    throw new Error(`${spec.name}: rawSha256 mismatch`);
  }
  return gzBuf;
}

/** Fetch a pack URL with exponential backoff on transient HTTP 429/5xx or network errors. */
async function fetchPackWithRetry(url, maxAttempts = 4) {
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let retryable = true;
    try {
      const res = await fetch(url, { headers: { "User-Agent": "Stargazer-Builder/1.0" } });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      lastErr = new Error(`HTTP ${res.status} fetching ${url}`);
      retryable = res.status === 429 || res.status >= 500;
    } catch (err) {
      lastErr = err;
    }
    if (!retryable || attempt === maxAttempts) throw lastErr;
    const delayMs = 1000 * (2 ** (attempt - 1));
    console.warn(`[build] Transient error fetching ${url} (attempt ${attempt}/${maxAttempts}): ${lastErr.message}; retrying in ${delayMs}ms`);
    await new Promise(r => setTimeout(r, delayMs));
  }
  throw lastErr;
}

/** Resolve Packs @param {*} explicitDir @returns {Promise<*>} */
async function resolvePacks(explicitDir) {
  const candidates = [
    explicitDir,
    path.join(ROOT, "dist_pack"),
    path.resolve(ROOT, "..", "stargazer_dist_pack"),
    path.join(ROOT, "tmp", "packs_cache")
  ].filter(Boolean);
  const cacheDir = path.join(ROOT, "tmp", "packs_cache");
  const packs = {};
  for (const [key, spec] of Object.entries(PACK_CONFIG.files)) {
    let foundBuf = null;
    for (const dir of candidates) {
      const fp = path.join(dir, spec.gzName);
      if (fs.existsSync(fp)) {
        foundBuf = verifyGzPack(fs.readFileSync(fp), spec);
        break;
      }
    }
    if (!foundBuf) {
      const url = `${PACK_CONFIG.baseUrl.replace(/\/+$/, "")}/${spec.gzName}`;
      console.log(`[build] Downloading ${url}`);
      foundBuf = verifyGzPack(await fetchPackWithRetry(url), spec);
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(path.join(cacheDir, spec.gzName), foundBuf);
    }
    packs[key] = foundBuf;
  }
  for (const [code, spec] of Object.entries(PACK_CONFIG.languages || {})) {
    let foundBuf = null;
    for (const dir of candidates) {
      const fp = path.join(dir, spec.gzName);
      if (fs.existsSync(fp)) {
        foundBuf = verifyGzPack(fs.readFileSync(fp), spec);
        break;
      }
    }
    if (!foundBuf) {
      const url = `${PACK_CONFIG.baseUrl.replace(/\/+$/, "")}/${spec.gzName}`;
      console.log(`[build] Downloading ${url}`);
      foundBuf = verifyGzPack(await fetchPackWithRetry(url), spec);
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(path.join(cacheDir, spec.gzName), foundBuf);
    }
    packs[`lang_${code}`] = foundBuf;
  }
  return packs;
}

/** Resolve Events @param {*} explicitPath @returns {*} */
function resolveEvents(explicitPath) {
  const candidates = [
    explicitPath,
    path.join(ROOT, "tmp", "events_latest.json"),
    path.join(ROOT, "sample", "cache", "events.json")
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return fs.readFileSync(p, "utf8");
  }
  return JSON.stringify({ version: 2, updatedAtMs: Date.now(), updatedAtIso: new Date().toISOString(), eclipses: [], seasons: [], moonPhases: [], comets: [], sources: [] });
}

/* Pure Node PNG generator (CRC32 + deflateSync) for PWA icons */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

/** Crc32 @param {*} buf @returns {*} */
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Png Chunk @param {*} type @param {*} data @returns {*} */
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crcBuf]);
}

/** Generate Icon Png @param {*} size */
function generateIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = size / 2, cy = size / 2;
  const starY = size * 0.435;
  const ringR = size * 0.365;
  const stars = [
    [0.29, 0.29, 0.018, [241, 245, 249]],
    [0.73, 0.27, 0.014, [186, 230, 253]],
    [0.75, 0.49, 0.012, [226, 232, 240]],
    [0.25, 0.48, 0.010, [226, 232, 240]],
    [0.38, 0.70, 0.010, [148, 163, 184]],
    [0.65, 0.71, 0.012, [148, 163, 184]]
  ];
  for (let y = 0; y < size; y++) {
    const rowOff = y * (size * 4 + 1);
    raw[rowOff] = 0;
    for (let x = 0; x < size; x++) {
      const nx = x - cx, ny = y - cy;
      const dist = Math.hypot(nx, ny) / (size * 0.55);
      // Dark sky radial gradient
      let r = Math.round(4 + Math.max(0, 1 - dist) * 19);
      let g = Math.round(8 + Math.max(0, 1 - dist) * 34);
      let b = Math.round(20 + Math.max(0, 1 - dist) * 62);
      // Outer subtle sky dome ring
      const rd = Math.abs(Math.hypot(nx, ny) - ringR);
      if (rd < size * 0.008) {
        const a = 0.38 * (1 - rd / (size * 0.008));
        r = Math.round(r * (1 - a) + 56 * a);
        g = Math.round(g * (1 - a) + 189 * a);
        b = Math.round(b * (1 - a) + 248 * a);
      }
      // Horizon arc ellipse
      const ey = (y - size * 0.62) / (size * 0.085);
      const ex = (x - cx) / (size * 0.32);
      const ed = Math.abs(Math.hypot(ex, ey) - 1);
      if (ed < 0.09) {
        const a = 0.45 * (1 - ed / 0.09);
        r = Math.round(r * (1 - a) + 56 * a);
        g = Math.round(g * (1 - a) + 189 * a);
        b = Math.round(b * (1 - a) + 248 * a);
      }
      // Small background stars
      for (const [sx, sy, sr, col] of stars) {
        const sd = Math.hypot(x - sx * size, y - sy * size);
        if (sd < sr * size) {
          const a = 1 - sd / (sr * size);
          r = Math.round(r * (1 - a) + col[0] * a);
          g = Math.round(g * (1 - a) + col[1] * a);
          b = Math.round(b * (1 - a) + col[2] * a);
        }
      }
      // Central 4-point golden star
      const dx = Math.abs(x - cx) / (size * 0.19);
      const dy = Math.abs(y - starY) / (size * 0.19);
      const sd4 = Math.pow(dx, 0.52) + Math.pow(dy, 0.52);
      const coreD = Math.hypot(x - cx, y - starY) / (size * 0.055);
      if (sd4 < 1.0 || coreD < 1.0) {
        const glow = Math.max(coreD < 1 ? 1 - coreD * 0.3 : 0, sd4 < 1 ? 1 - sd4 * 0.2 : 0);
        const col = coreD < 0.65 ? [254, 240, 138] : [250, 204, 21];
        r = Math.round(r * (1 - glow) + col[0] * glow);
        g = Math.round(g * (1 - glow) + col[1] * glow);
        b = Math.round(b * (1 - glow) + col[2] * glow);
      }
      const p = rowOff + 1 + x * 4;
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b; raw[p + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

/** Transform Html For Standalone @param {*} html @param {object} opts2 */
function transformHtmlForStandalone(html, { mode, extraHead = "", extraBodyEnd = "", inlineCss = null }) {
  let out = html;
  // Title
  out = out.replace(/<title>[^<]*<\/title>/, "<title>Stargazer — 3D Star Map &amp; Planetarium</title>");
  // Remove Kin highlight banner
  out = out.replace(/<div id="kin-highlight-bar"[\s\S]*?<\/div><\/div>/, "");
  // Remove Ask Kin button
  out = out.replace(/<button id="btn-info-ask-kin"[\s\S]*?<\/button>/, "");
  // Remove Kin Companion card in Settings
  out = out.replace(/<section id="cfg-kin-card"[\s\S]*?<\/section>/, "");
  // Strip Kindroid-only Kins & Remind buttons while keeping Planner and Find Windows intact
  out = out.replace(/<button id="btn-kin-companion"[^>]*>[\s\S]*?<\/button>/, "");
  out = out.replace(/<button id="btn-info-remind-kin"[^>]*>[\s\S]*?<\/button>/, "");
  // Update Dynamic Events card to include auto-refresh toggle
  out = out.replace(
    /(<h3>Dynamic Celestial Events<\/h3>[\s\S]*?<button id="btn-refresh-events"[^>]*>Update Events Now<\/button><\/div>)(<\/section>)/,
    `$1<label class="toggle"><input id="tog-events-auto-refresh" type="checkbox" checked /> <span data-i18n="cfg.events_auto_refresh">Auto-refresh events when online</span></label>$2`
  );
  // Strip Kindroid-only backup category toggles (shared Settings/Log/Watchlists card stays native in screen/index.html)
  out = out.replace(/<div id="backup-kin-opts"[^>]*>[\s\S]*?<\/div>/, "");
  // Replace Offline Data Packs card with read-only Included Astronomy Catalogs
  out = out.replace(
    /<section class="card"><h3[^>]*>Offline Data Packs \(Sky &amp; Cities\)<\/h3>[\s\S]*?<\/section>/,
    `<section class="card"><h3 data-i18n="cfg.card_catalogs">Included Astronomy Catalogs</h3><div id="pack-status-text" class="muted-small mb-8" data-i18n="status.loading_catalogs">Loading full offline catalogs...</div><div class="catalog-summary-grid"><div class="catalog-stat"><span id="cat-sum-stars" class="catalog-stat-val">—</span><span class="catalog-stat-lbl" data-i18n="cfg.catalog_stars">Stars (HYG v4.1)</span></div><div class="catalog-stat"><span id="cat-sum-dsos" class="catalog-stat-val">—</span><span class="catalog-stat-lbl" data-i18n="cfg.catalog_dsos">Deep-Sky Objects</span></div><div class="catalog-stat"><span id="cat-sum-cities" class="catalog-stat-val">—</span><span class="catalog-stat-lbl" data-i18n="cfg.catalog_cities">Global Cities</span></div><div class="catalog-stat"><span id="cat-sum-trivia" class="catalog-stat-val">—</span><span class="catalog-stat-lbl" data-i18n="cfg.catalog_trivia">Trivia Notes</span></div></div></section>`
  );
  if (inlineCss !== null) {
    out = out.replace(/<link rel="stylesheet" href="\.\/styles\.css" \/>/, `<style>${inlineCss}</style>`);
  } else {
    out = out.replace(/<link rel="stylesheet" href="\.\/styles\.css" \/>/, `<link rel="stylesheet" href="./styles.css" /><link rel="stylesheet" href="./standalone.css" />`);
  }
  if (extraHead) out = out.replace("</head>", `${extraHead}</head>`);
  if (mode === "offline") {
    const updateCardHtml = `<section id="cfg-update-card" class="card"><h3 data-i18n="cfg.card_updates">Offline Edition Updates</h3><div id="update-current-info" class="muted-small mb-8"></div><div id="update-status-text" class="muted-small mb-8"></div><div class="toggle-grid mb-8"><label class="toggle"><input id="tog-update-auto" type="checkbox" checked /> <span data-i18n="cfg.update_auto">Automatically check for updates</span></label><label class="toggle"><input id="tog-update-show-modal" type="checkbox" checked /> <span data-i18n="cfg.update_show_modal">Show popup when an update is available</span></label></div><div class="coord-row mb-8"><label for="update-interval-input" class="muted-small" style="align-self:center;" data-i18n="cfg.update_interval">Check every (days):</label><input id="update-interval-input" type="number" min="1" max="90" value="7" class="input-dark" style="max-width:80px;" /><button id="btn-check-update" type="button" class="mini-btn accent" data-i18n="cfg.update_check_now">Check Now</button></div><div id="update-download-row" class="btn-row hidden"><button id="btn-download-update" type="button" class="mini-btn accent" data-i18n="cfg.update_download">Download Update</button><a id="btn-download-update-raw" class="mini-btn" href="${GH_OFFLINE_DOWNLOAD_URL}" target="_blank" rel="noopener noreferrer" data-i18n="cfg.update_download_raw">Open Raw Link ↗</a></div></section>`;
    const updateModalHtml = `<div id="app-update-modal" class="app-modal hidden" role="dialog" aria-modal="true" aria-labelledby="update-modal-title"><div class="app-modal-card"><div class="drawer-header" style="padding:0 0 8px 0;border:none;"><h3 id="update-modal-title" style="margin:0;" data-i18n="cfg.update_modal_title">Update Available</h3><button id="btn-modal-update-close" type="button" class="icon-btn" title="Close" aria-label="Close" data-i18n-title="hud.close" data-i18n-aria="hud.close">✕</button></div><p id="update-modal-body" class="muted-small mb-8" style="line-height:1.45;"></p><label class="toggle mb-8"><input id="tog-modal-dont-show" type="checkbox" /> <span data-i18n="cfg.update_dont_show">Don't show this popup again</span></label><div class="btn-row"><button id="btn-modal-download-update" type="button" class="mini-btn accent" data-i18n="cfg.update_download">Download Update</button><a id="btn-modal-download-raw" class="mini-btn" href="${GH_OFFLINE_DOWNLOAD_URL}" target="_blank" rel="noopener noreferrer" data-i18n="cfg.update_download_raw">Open Raw Link ↗</a><button id="btn-modal-update-later" type="button" class="mini-btn" data-i18n="cfg.update_later">Later</button></div></div></div>`;
    out = out.replace(`<section id="cfg-support-card"`, `${updateCardHtml}<section id="cfg-support-card"`);
    out = out.replace(/<script type="module" src="\.\/app\.js"><\/script>/, `${updateModalHtml}
${extraBodyEnd}`);
  } else if (extraBodyEnd) {
    out = out.replace("</body>", `${extraBodyEnd}</body>`);
  }
  return out;
}

/** Copy Dir Clean @param {*} src @param {*} dst @returns {*} */
function copyDirClean(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const sp = path.join(src, ent.name);
    const dp = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDirClean(sp, dp);
    else fs.copyFileSync(sp, dp);
  }
}

/** Dir Text Char Count @param {*} dir @returns {*} */
function dirTextCharCount(dir) {
  let total = 0;
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (!/\.(jpg|jpeg|png|gif|webp|woff2?|gz)$/i.test(ent.name)) {
        total += fs.readFileSync(p, "utf8").length;
      }
    }
  };
  walk(dir);
  return total;
}

const REPO_DOC_URL = "https://github.com/tbpaolini/stargazer";
const KINDROID_JS_HEADER = `// Full documented source code: ${REPO_DOC_URL}\n`;
const KINDROID_HTML_HEADER = `<!-- Full documented source code: ${REPO_DOC_URL} -->\n`;
const KINDROID_ENTRYPOINTS = new Set(["backend/main.js", "screen/app.js", "screen/index.html"]);
const REGEX_PREV_KEYWORDS = new Set([
  "return", "case", "throw", "in", "of", "typeof", "void", "delete", "new", "else", "do", "yield", "await"
]);
const REGEX_PREV_PUNCT = new Set([
  "(", "[", "{", ",", ";", ":", "=", "!", "?", "&", "|", "^", "~", "+", "-", "*", "%", "<", ">", "\n"
]);

/**
 * Strip JS comments (line, block, JSDoc) and trim leading indentation & blank lines
 * without obfuscation, preserving strings, regex literals, and multi-line template literals.
 * @param {string} code Source JavaScript text
 * @returns {string} Trimmed JavaScript text
 */
function trimKindroidJs(code) {
  let shebang = "";
  let src = code;
  if (src.startsWith("#!")) {
    const nl = src.indexOf("\n");
    if (nl >= 0) {
      shebang = src.slice(0, nl + 1);
      src = src.slice(nl + 1);
    }
  }
  const out = [];
  const n = src.length;
  let i = 0;
  let state = "code"; // "code" | "sq" | "dq" | "tpl" | "regex" | "line_c" | "block_c"
  let inRegexClass = false;
  let atLineStart = true;
  let lastSigChar = "\n";
  let lastIdent = "";
  const tplDepths = [];

  const isIdentStart = (c) => /[A-Za-z_$]/.test(c);
  const isIdentPart = (c) => /[A-Za-z0-9_$]/.test(c);

  const pushCodeChar = (ch) => {
    if (ch === "\r") return;
    if (ch === "\n") {
      while (out.length > 0 && (out[out.length - 1] === " " || out[out.length - 1] === "\t")) out.pop();
      if (!atLineStart) {
        out.push("\n");
        atLineStart = true;
      }
      return;
    }
    if (atLineStart && (ch === " " || ch === "\t")) return;
    out.push(ch);
    atLineStart = false;
  };

  while (i < n) {
    const ch = src[i];
    const nxt = i + 1 < n ? src[i + 1] : "";

    if (state === "code") {
      if (ch === "/" && nxt === "/") {
        state = "line_c";
        i += 2;
        continue;
      }
      if (ch === "/" && nxt === "*") {
        state = "block_c";
        i += 2;
        continue;
      }
      if (ch === "/" && (REGEX_PREV_PUNCT.has(lastSigChar) || REGEX_PREV_KEYWORDS.has(lastIdent))) {
        state = "regex";
        inRegexClass = false;
        pushCodeChar(ch);
        lastSigChar = "/";
        lastIdent = "";
        i++;
        continue;
      }
      if (ch === "'") {
        state = "sq";
        pushCodeChar(ch);
        lastSigChar = "'";
        lastIdent = "";
        i++;
        continue;
      }
      if (ch === '"') {
        state = "dq";
        pushCodeChar(ch);
        lastSigChar = '"';
        lastIdent = "";
        i++;
        continue;
      }
      if (ch === "`") {
        state = "tpl";
        pushCodeChar(ch);
        lastSigChar = "`";
        lastIdent = "";
        i++;
        continue;
      }
      if (tplDepths.length > 0) {
        if (ch === "{") tplDepths[tplDepths.length - 1]++;
        else if (ch === "}") {
          if (tplDepths[tplDepths.length - 1] === 0) {
            tplDepths.pop();
            pushCodeChar(ch);
            state = "tpl";
            i++;
            continue;
          }
          tplDepths[tplDepths.length - 1]--;
        }
      }
      if (isIdentStart(ch)) {
        let j = i + 1;
        while (j < n && isIdentPart(src[j])) j++;
        const word = src.slice(i, j);
        for (let k = 0; k < word.length; k++) pushCodeChar(word[k]);
        lastIdent = word;
        lastSigChar = word[word.length - 1];
        i = j;
        continue;
      }
      pushCodeChar(ch);
      if (ch !== " " && ch !== "\t" && ch !== "\r" && ch !== "\n") {
        lastSigChar = ch;
        lastIdent = "";
      }
      i++;
      continue;
    }

    if (state === "line_c") {
      if (ch === "\n") {
        state = "code";
        pushCodeChar("\n");
      }
      i++;
      continue;
    }

    if (state === "block_c") {
      if (ch === "*" && nxt === "/") {
        state = "code";
        const prevOut = out.length > 0 ? out[out.length - 1] : "";
        const afterCh = i + 2 < n ? src[i + 2] : "";
        if (prevOut && afterCh && isIdentPart(prevOut) && isIdentPart(afterCh)) pushCodeChar(" ");
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    if (state === "sq" || state === "dq") {
      const quote = state === "sq" ? "'" : '"';
      out.push(ch);
      atLineStart = false;
      if (ch === "\\" && i + 1 < n) {
        out.push(nxt);
        i += 2;
        continue;
      }
      if (ch === quote) {
        state = "code";
        lastSigChar = quote;
        lastIdent = "";
      }
      i++;
      continue;
    }

    if (state === "regex") {
      out.push(ch);
      atLineStart = false;
      if (ch === "\\" && i + 1 < n) {
        out.push(nxt);
        i += 2;
        continue;
      }
      if (ch === "[") inRegexClass = true;
      else if (ch === "]") inRegexClass = false;
      else if (ch === "/" && !inRegexClass) {
        state = "code";
        lastSigChar = "/";
        lastIdent = "";
      }
      i++;
      continue;
    }

    if (state === "tpl") {
      if (ch === "\\" && i + 1 < n) {
        out.push(ch, nxt);
        atLineStart = false;
        i += 2;
        continue;
      }
      if (ch === "$" && nxt === "{") {
        out.push("$", "{");
        atLineStart = false;
        tplDepths.push(0);
        state = "code";
        lastSigChar = "{";
        lastIdent = "";
        i += 2;
        continue;
      }
      out.push(ch);
      atLineStart = false;
      if (ch === "`") {
        state = "code";
        lastSigChar = "`";
        lastIdent = "";
      }
      i++;
      continue;
    }
  }

  return shebang + out.join("").trimEnd() + "\n";
}

/** Trim Kindroid Css @param {*} css @returns {*} */
function trimKindroidCss(css) {
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return noComments.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join("\n") + "\n";
}

/** Trim Kindroid Html @param {*} html @returns {*} */
function trimKindroidHtml(html) {
  return html.replace(/<!--[\s\S]*?-->/g, "").trim() + "\n";
}

/** Trim Kindroid Dir @param {*} outDir */
function trimKindroidDir(outDir) {
  const jsFiles = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const fp = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(fp); continue; }
      const rel = path.relative(outDir, fp).replace(/\\/g, "/");
      if (ent.name.endsWith(".js") || ent.name.endsWith(".mjs")) {
        const raw = fs.readFileSync(fp, "utf8");
        let trimmed = trimKindroidJs(raw);
        if (KINDROID_ENTRYPOINTS.has(rel)) {
          if (trimmed.startsWith("#!")) {
            const nl = trimmed.indexOf("\n");
            trimmed = trimmed.slice(0, nl + 1) + KINDROID_JS_HEADER + trimmed.slice(nl + 1);
          } else {
            trimmed = KINDROID_JS_HEADER + trimmed;
          }
        }
        fs.writeFileSync(fp, trimmed);
        jsFiles.push(fp);
      } else if (ent.name.endsWith(".css")) {
        fs.writeFileSync(fp, trimKindroidCss(fs.readFileSync(fp, "utf8")));
      } else if (ent.name.endsWith(".html")) {
        let trimmed = trimKindroidHtml(fs.readFileSync(fp, "utf8"));
        if (KINDROID_ENTRYPOINTS.has(rel)) trimmed = trimmed.replace(/^<!doctype html>/i, (m) => `${m}\n${KINDROID_HTML_HEADER.trim()}`);
        fs.writeFileSync(fp, trimmed);
      } else if (ent.name.endsWith(".json")) {
        try {
          const obj = JSON.parse(fs.readFileSync(fp, "utf8"));
          fs.writeFileSync(fp, JSON.stringify(obj) + "\n");
        } catch {}
      }
    }
  };
  walk(outDir);
  for (const fp of jsFiles) {
    execFileSync(process.execPath, ["--check", fp], { stdio: "pipe" });
  }
}

/** Build Kindroid */
function buildKindroid() {
  const outDir = path.join(DIST_ROOT, "kindroid");
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  for (const item of [".gitattributes", ".gitignore", "kin.json", "package.json", "debug_config.json", "backend", "screen", "sample"]) {
    const sp = path.join(ROOT, item);
    if (!fs.existsSync(sp)) continue;
    const dp = path.join(outDir, item);
    if (fs.statSync(sp).isDirectory()) copyDirClean(sp, dp);
    else fs.copyFileSync(sp, dp);
  }
  const rawChars = dirTextCharCount(outDir);
  trimKindroidDir(outDir);
  const chars = dirTextCharCount(outDir);
  console.log(`[build:kindroid] ${outDir} (${chars.toLocaleString()} chars, trimmed -${(rawChars - chars).toLocaleString()} from ${rawChars.toLocaleString()})`);
  if (chars > 1450000) throw new Error(`Kindroid build exceeds soft budget (1,450,000): ${chars}`);
}

const OG_LOCALE_MAP = {
  "pt-BR": "pt_BR",
  es: "es_ES",
  fr: "fr_FR",
  de: "de_DE",
  it: "it_IT",
  ru: "ru_RU",
  "zh-Hans": "zh_CN",
  ja: "ja_JP",
  ko: "ko_KR",
  id: "id_ID",
  hi: "hi_IN",
  ar: "ar_AR"
};

/**
 * Resolve a Stargazer language code to an Open Graph `ll_CC` locale tag.
 * Automatically derives and registers missing codes with a warning so future language packs do not silently drop metadata.
 * @param {string} code Language pack code from `PACK_CONFIG.languages`
 * @returns {string} Open Graph locale code
 */
function resolveOgLocale(code) {
  if (OG_LOCALE_MAP[code]) return OG_LOCALE_MAP[code];
  let derived;
  if (/^[a-z]{2}-[a-z]{2}$/i.test(code)) {
    const [lang, region] = code.split("-");
    derived = `${lang.toLowerCase()}_${region.toUpperCase()}`;
  } else if (/^[a-z]{2}$/i.test(code)) {
    derived = `${code.toLowerCase()}_${code.toUpperCase()}`;
  } else {
    derived = String(code).replace(/-/g, "_");
  }
  OG_LOCALE_MAP[code] = derived;
  console.warn(`[build:web] Added unmapped language "${code}" to OG_LOCALE_MAP as "${derived}". Please add an explicit mapping in scripts/build_targets.mjs.`);
  return derived;
}

/**
 * Build Open Graph, Twitter/X Card, core SEO/transparency tags, and Schema.org JSON-LD for the web (`gh-pages`) build only.
 * @returns {string} HTML tags to prepend in `<head>`
 */
function buildWebSeoHead() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const langCodes = Object.keys(PACK_CONFIG.languages || {});
  const ogImgWide = `${GH_PAGES_URL}og-preview.jpg`;
  const ogImgSquare = `${GH_PAGES_URL}og-preview-square.jpg`;
  const ogAltWide = "Stargazer 3D WebGL planetarium showing Orion, Betelgeuse, Rigel, Sirius, and the Milky Way over La Palma, with the Betelgeuse info panel and sky controls.";
  const ogAltSquare = "Stargazer 3D WebGL planetarium showing Orion, Betelgeuse, Rigel, Sirius, and the Milky Way over La Palma with Stargazer's sky controls.";
  const altLocaleTags = langCodes
    .map((code) => `<meta property="og:locale:alternate" content="${resolveOgLocale(code)}" />`)
    .join("");
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: "Stargazer",
    alternateName: "Stargazer — 3D Star Map & Planetarium",
    url: GH_PAGES_URL,
    description: "Free, open-source, offline-first 3D WebGL star map, astronomy guide, and Visibility Planner with 119,000+ stars, 4,000+ deep-sky objects, planets, eclipses, comets, light-pollution and weather simulation, and Night Vision Red Mode.",
    applicationCategory: "EducationalApplication",
    operatingSystem: "Any",
    browserRequirements: "Requires WebGL and JavaScript",
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    author: { "@type": "Person", name: "Tiago Becerra Paolini", url: "https://github.com/tbpaolini" },
    license: "https://opensource.org/licenses/MIT",
    codeRepository: "https://github.com/tbpaolini/stargazer",
    softwareVersion: String(pkg.version || "1.0.0"),
    inLanguage: ["en", ...langCodes],
    image: [ogImgWide, ogImgSquare],
    screenshot: ogImgWide,
    featureList: [
      "119,000+ HYG v4.1 stars and procedural Milky Way",
      "4,000+ OpenNGC deep-sky objects (Messier, NGC, IC)",
      "Real-time Sun, Moon, planets, solar & lunar eclipses, meteor showers, and comets",
      "Bortle 1–9 light pollution, twilight, lunar glare, and Open-Meteo cloud cover filters",
      "Night Vision Red Mode for dark-adapted stargazing",
      "Time Machine playback and 12,496+ global cities with IANA timezones",
      "Visibility Planner with watchlists and RFC 5545 .ics calendar export",
      "Offline-first installable PWA available in 13 languages with no trackers or accounts"
    ]
  };
  const safeJsonLd = JSON.stringify(jsonLd).replace(/<\/script/gi, "<\\/script");
  return [
    `<meta name="description" content="Free, open-source offline-first 3D WebGL planetarium with 119,000+ stars, Milky Way, planets, eclipses, weather filters, and a Visibility Planner." />`,
    `<link rel="canonical" href="${GH_PAGES_URL}" />`,
    `<meta name="application-name" content="Stargazer" />`,
    `<meta name="robots" content="index, follow" />`,
    `<link rel="author" href="https://github.com/tbpaolini" />`,
    `<link rel="license" href="https://github.com/tbpaolini/stargazer/blob/dev/LICENSE" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Stargazer" />`,
    `<meta property="og:url" content="${GH_PAGES_URL}" />`,
    `<meta property="og:title" content="Stargazer — 3D Star Map &amp; Planetarium" />`,
    `<meta property="og:description" content="Offline-first 3D WebGL star map &amp; planetarium: 119,000+ stars, planets, eclipses, light-pollution &amp; weather filters, and a Visibility Planner." />`,
    `<meta property="og:locale" content="en_US" />`,
    altLocaleTags,
    `<meta property="og:image" content="${ogImgWide}" />`,
    `<meta property="og:image:type" content="image/jpeg" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${ogAltWide}" />`,
    `<meta property="og:image" content="${ogImgSquare}" />`,
    `<meta property="og:image:type" content="image/jpeg" />`,
    `<meta property="og:image:width" content="600" />`,
    `<meta property="og:image:height" content="600" />`,
    `<meta property="og:image:alt" content="${ogAltSquare}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="Stargazer — 3D Star Map &amp; Planetarium" />`,
    `<meta name="twitter:description" content="Offline-first 3D WebGL star map &amp; planetarium: 119,000+ stars, planets, eclipses, light-pollution &amp; weather filters, and a Visibility Planner." />`,
    `<meta name="twitter:image" content="${ogImgWide}" />`,
    `<meta name="twitter:image:alt" content="${ogAltWide}" />`,
    `<script type="application/ld+json">${safeJsonLd}</script>`
  ].join("");
}

/**
 * Build a self-contained dark-themed `<noscript>` fallback overlay for the web (`gh-pages`) build.
 * Renders cleanly over the `overflow: clip` viewport when JavaScript is disabled and incurs zero UI impact when JS is enabled.
 * @returns {string} HTML `<noscript>` block
 */
function buildWebNoscriptHtml() {
  return `<noscript><div style="position:fixed;inset:0;z-index:9999;overflow:auto;background:#040814;color:#f1f5f9;font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:32px 20px;line-height:1.6;"><main style="max-width:640px;margin:0 auto;background:#0b1224;border:1px solid rgba(148,163,184,.22);border-radius:16px;padding:24px 28px;"><h1 style="margin:0 0 12px;font-size:24px;line-height:1.25;color:#f1f5f9;">Stargazer — 3D Star Map &amp; Planetarium</h1><p style="margin:0 0 12px;color:#cbd5e1;">Stargazer is a free, MIT open-source, offline-first 3D WebGL planetarium featuring 119,000+ stars, 4,000+ deep-sky objects, planets, eclipses, light-pollution and weather simulation, Night Vision Red Mode, a Visibility Planner, and 13 languages — with no trackers, analytics, or accounts.</p><p style="margin:0 0 16px;color:#94a3b8;">JavaScript and WebGL are required to run the interactive 3D sky map.</p><ul style="margin:0;padding-left:20px;color:#cbd5e1;"><li>Source code &amp; documentation: <a href="https://github.com/tbpaolini/stargazer" style="color:#38bdf8;">https://github.com/tbpaolini/stargazer</a></li><li>Single-file offline HTML edition: <a href="https://github.com/tbpaolini/stargazer/blob/offline/stargazer.html" style="color:#38bdf8;">https://github.com/tbpaolini/stargazer/blob/offline/stargazer.html</a></li></ul></main></div></noscript>`;
}

/** Build Web @param {*} packs @param {*} eventsText */
function buildWeb(packs, eventsText) {
  const outDir = path.join(DIST_ROOT, "web");
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, "packs"), { recursive: true });
  fs.mkdirSync(path.join(outDir, "data"), { recursive: true });
  fs.mkdirSync(path.join(outDir, "icons"), { recursive: true });

  fs.writeFileSync(path.join(outDir, ".nojekyll"), "");

  // Copy pure screen JS modules with build-time standalone transforms (zero kin_* filenames)
  for (const f of fs.readdirSync(SCREEN_DIR)) {
    if (EXCLUDED_WEB_SCREEN_FILES.has(f)) continue;
    if (!f.endsWith(".js")) continue;
    const rawSrc = fs.readFileSync(path.join(SCREEN_DIR, f), "utf8");
    const src = transformScreenModuleForStandalone(f, rawSrc, { mode: "web" });
    fs.writeFileSync(path.join(outDir, f), src);
  }

  // Copy base help_content.js as help_base.js so standalone help_content.js can import it
  fs.copyFileSync(path.join(SCREEN_DIR, "help_content.js"), path.join(outDir, "help_base.js"));

  // Copy standalone runtime modules (rewriting ../screen/ -> ./)
  const bridgeSrc = fs.readFileSync(path.join(STANDALONE_DIR, "platform_bridge.js"), "utf8").replace(/\.\.\/screen\//g, "./");
  fs.writeFileSync(path.join(outDir, "platform_bridge.js"), bridgeSrc);

  fs.copyFileSync(path.join(STANDALONE_DIR, "companion_stub.js"), path.join(outDir, "companion_stub.js"));

  const helpSrc = fs.readFileSync(path.join(STANDALONE_DIR, "help_standalone.js"), "utf8").replace(/\.\.\/screen\/help_content\.js/g, "./help_base.js");
  fs.writeFileSync(path.join(outDir, "help_content.js"), helpSrc);

  fs.copyFileSync(path.join(STANDALONE_DIR, "debug_stub.js"), path.join(outDir, "debug_stub.js"));

  // Styles
  fs.copyFileSync(path.join(SCREEN_DIR, "styles.css"), path.join(outDir, "styles.css"));
  fs.copyFileSync(path.join(STANDALONE_DIR, "standalone.css"), path.join(outDir, "standalone.css"));

  // Packs + language packs + manifest
  const manifestObj = { version: PACK_CONFIG.version, files: PACK_CONFIG.files, languages: PACK_CONFIG.languages || {} };
  for (const [key, spec] of Object.entries(PACK_CONFIG.files)) {
    fs.writeFileSync(path.join(outDir, "packs", spec.gzName), packs[key]);
  }
  for (const [code, spec] of Object.entries(PACK_CONFIG.languages || {})) {
    if (packs[`lang_${code}`]) {
      fs.writeFileSync(path.join(outDir, "packs", spec.gzName), packs[`lang_${code}`]);
    }
  }
  fs.writeFileSync(path.join(outDir, "packs", "pack_manifest.json"), JSON.stringify(manifestObj, null, 2));

  // Events JSON
  fs.writeFileSync(path.join(outDir, "data", "events.json"), eventsText);

  // PWA assets & web-only social preview images (excluded from SW APP_SHELL)
  fs.copyFileSync(path.join(STANDALONE_DIR, "pwa", "manifest.webmanifest"), path.join(outDir, "manifest.webmanifest"));
  fs.copyFileSync(path.join(STANDALONE_DIR, "pwa", "icon.svg"), path.join(outDir, "icons", "icon.svg"));
  fs.writeFileSync(path.join(outDir, "icons", "icon-192.png"), generateIconPng(192));
  fs.writeFileSync(path.join(outDir, "icons", "icon-512.png"), generateIconPng(512));
  fs.copyFileSync(path.join(STANDALONE_DIR, "pwa", "og-preview.jpg"), path.join(outDir, "og-preview.jpg"));
  fs.copyFileSync(path.join(STANDALONE_DIR, "pwa", "og-preview-square.jpg"), path.join(outDir, "og-preview-square.jpg"));

  // Crawlability files (web-only, excluded from SW APP_SHELL)
  const buildDate = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(path.join(outDir, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${GH_PAGES_URL}sitemap.xml\n`);
  fs.writeFileSync(
    path.join(outDir, "sitemap.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>${GH_PAGES_URL}</loc>\n    <lastmod>${buildDate}</lastmod>\n  </url>\n</urlset>\n`
  );

  // Index HTML (prepend SEO/OG/Twitter/JSON-LD ahead of config script for crawler head limits)
  const baseHtml = fs.readFileSync(path.join(SCREEN_DIR, "index.html"), "utf8");
  const webCfg = `<script>window.__SG_CONFIG__=${JSON.stringify({ mode: "web", eventsUrl: "./data/events.json", packsBaseUrl: "./packs" })};</script>`;
  const extraHead = `${buildWebSeoHead()}<meta name="theme-color" content="#040814" /><link rel="manifest" href="./manifest.webmanifest" /><link rel="icon" type="image/svg+xml" href="./icons/icon.svg" /><link rel="apple-touch-icon" href="./icons/icon-192.png" />${webCfg}`;
  const swReg = `<script>if("serviceWorker"in navigator&&location.protocol==="https:"){window.addEventListener("load",()=>navigator.serviceWorker.register("./sw.js").catch(()=>{}));}</script>`;
  fs.writeFileSync(path.join(outDir, "index.html"), transformHtmlForStandalone(baseHtml, { mode: "web", extraHead, extraBodyEnd: `${buildWebNoscriptHtml()}${swReg}` }));

  // Service worker with build-hash cache stamp & complete app shell list
  const jsFiles = fs.readdirSync(outDir).filter((f) => f.endsWith(".js")).sort();
  const shellList = ["./", "./index.html", "./styles.css", "./standalone.css", "./manifest.webmanifest", "./icons/icon.svg", "./icons/icon-192.png", "./icons/icon-512.png", ...jsFiles.map((f) => `./${f}`)];
  const hash = sha256(Buffer.from(shellList.map((p) => {
    const fp = path.join(outDir, p === "./" ? "index.html" : p.slice(2));
    return fs.existsSync(fp) ? sha256(fs.readFileSync(fp)) : p;
  }).join("|"))).slice(0, 12);
  const swTpl = fs.readFileSync(path.join(STANDALONE_DIR, "pwa", "sw.js"), "utf8");
  const swOut = swTpl.replace("__SG_CACHE_VERSION__", `stargazer-web-${hash}`).replace("__SG_APP_SHELL__", JSON.stringify(shellList));
  fs.writeFileSync(path.join(outDir, "sw.js"), swOut);

  console.log(`[build:web] ${outDir} (${jsFiles.length} JS modules, cache ${hash})`);
}

/** Build Offline @param {*} packs @param {*} eventsText */
function buildOffline(packs, eventsText) {
  const outDir = path.join(DIST_ROOT, "offline");
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const { code: bundledJs, modules } = bundleEsm({
    entryPath: path.join(SCREEN_DIR, "app.js"),
    rootDir: ROOT,
    transformSource: (absFile, src) => (
      absFile.startsWith(SCREEN_DIR + path.sep)
        ? transformScreenModuleForStandalone(absFile, src, { mode: "offline" })
        : src
    ),
    aliases: {
      [path.join(SCREEN_DIR, "kin_bridge.js")]: path.join(STANDALONE_DIR, "platform_bridge.js"),
      [path.join(SCREEN_DIR, "kin_companion.js")]: path.join(STANDALONE_DIR, "companion_stub.js"),
      [path.join(SCREEN_DIR, "help_content.js")]: path.join(STANDALONE_DIR, "help_standalone.js"),
      [path.join(SCREEN_DIR, "debug_ui.js")]: path.join(STANDALONE_DIR, "debug_stub.js")
    }
  });

  const combinedCss = fs.readFileSync(path.join(SCREEN_DIR, "styles.css"), "utf8") + "\n" + fs.readFileSync(path.join(STANDALONE_DIR, "standalone.css"), "utf8");
  const embeddedPacks = {};
  for (const key of Object.keys(PACK_CONFIG.files)) {
    if (packs[key]) embeddedPacks[key] = packs[key].toString("base64");
  }

  const safeEventsJson = eventsText.replace(/<\/script/gi, "<\\/script").trim();
  const baseHtml = fs.readFileSync(path.join(SCREEN_DIR, "index.html"), "utf8");
  const buildTime = new Date().toISOString();
  const commit = getGitHeadShortSha();
  const offlineCfg = {
    mode: "offline",
    eventsUrl: GH_EVENTS_URL,
    packsBaseUrl: GH_PACKS_URL,
    buildTime,
    commit,
    versionUrl: GH_OFFLINE_VERSION_URL,
    downloadUrl: GH_OFFLINE_DOWNLOAD_URL
  };
  const inlineBoot = [
    `<script>window.__SG_CONFIG__=${JSON.stringify(offlineCfg)};`,
    `window.__SG_EMBEDDED_EVENTS__=${safeEventsJson};`,
    `window.__SG_EMBEDDED_PACKS__=${JSON.stringify(embeddedPacks)};</script>`,
    `<script>${escapeScriptForHtml(bundledJs)}</script>`
  ].join("\n");

  const iconSvg = fs.readFileSync(path.join(STANDALONE_DIR, "pwa", "icon.svg"), "utf8");
  const extraHead = `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(iconSvg)}" />`;
  const html = transformHtmlForStandalone(baseHtml, {
    mode: "offline",
    extraHead,
    inlineCss: combinedCss,
    extraBodyEnd: inlineBoot
  });
  const htmlPath = path.join(outDir, "stargazer.html");
  fs.writeFileSync(htmlPath, html);
  const versionMeta = {
    buildTime,
    commit,
    packVersion: PACK_CONFIG.version,
    downloadUrl: GH_OFFLINE_DOWNLOAD_URL
  };
  fs.writeFileSync(path.join(outDir, "version.json"), JSON.stringify(versionMeta, null, 2) + "\n");

  fs.writeFileSync(path.join(outDir, "README.md"), `# Stargazer — Single-File Offline Edition\n\nDownload \`stargazer.html\` and open it directly in any modern browser (Chrome, Edge, Firefox, Safari) — no server, build step, or internet connection required.\n\n## What's Included\n- Full 3D WebGL sky dome with Night Vision Red Mode\n- All extended catalogs baked in (119,000+ HYG v4.1 stars, 4,000+ OpenNGC DSOs, 12,496+ GeoNames cities, astronomical trivia)\n- Built-in celestial events snapshot (plus optional online refresh from [GitHub Pages](${GH_PAGES_URL}) when connected)\n- Visibility Planner with feasibility checks, \`.ics\` calendar export, and saved Watchlists\n- Backup & Restore JSON in Settings\n\n## Web Version\nOnline installable PWA: ${GH_PAGES_URL}\n\n## License & Data Attribution\nSource code is licensed under MIT (see \`LICENSE\`). Bundled astronomical and geographic datasets retain their respective licenses (CC-BY-SA-4.0 / CC-BY-4.0 / BSD-3-Clause / Public Domain).\n`);

  const rootLicense = path.join(ROOT, "LICENSE");
  if (fs.existsSync(rootLicense)) fs.copyFileSync(rootLicense, path.join(outDir, "LICENSE"));

  console.log(`[build:offline] ${htmlPath} (${(Buffer.byteLength(html) / 1024 / 1024).toFixed(2)} MB, ${modules.length} bundled modules)`);
}

const args = parseArgs(process.argv.slice(2));
const doAll = args.target === "all";
if (doAll || args.target === "kindroid") buildKindroid();
if (doAll || args.target === "web" || args.target === "offline") {
  const packs = await resolvePacks(args.packsDir);
  const eventsText = resolveEvents(args.events);
  if (doAll || args.target === "web") buildWeb(packs, eventsText);
  if (doAll || args.target === "offline") buildOffline(packs, eventsText);
}
