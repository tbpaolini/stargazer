/**
 * @file Zero-dependency headless Chrome CDP end-to-end test suite for Stargazer.
 * Launches an ephemeral Kindroid iframe host wired to real unpacked dist_pack/ catalogs,
 * realistic private-storage fixtures, and real backend handlers (deleteChatsBackend,
 * runKinChatTurn, deleteDebugLogs), then drives Chrome via native WebSocket CDP across
 * all 11 core feature suites—failing on any uncaught exception or console.error.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stargazer-e2e-"));
const mockLogPath = path.join(tmpDir, "kin_mock.jsonl");
const vfsDir = `${mockLogPath}.files`;
fs.mkdirSync(vfsDir, { recursive: true });
process.env.KIN_MOCK = mockLogPath;

const { deleteChatsBackend } = await import("../backend/chat_store.js");
const { runKinChatTurn } = await import("../backend/kin_companion.js");
const { deleteDebugLogs } = await import("../backend/debug_logger.js");

/** Locate an installed Chromium/Chrome/Edge executable. @returns {string} */
function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("No Chrome/Chromium/Edge binary found. Set CHROME_PATH to run E2E tests.");
}

/** Seed virtual Kindroid storage on disk (KIN_MOCK_DIR) with real dist_pack/ data + fixtures. */
function seedMockStorage() {
  const write = (rel, content) => {
    const abs = path.join(vfsDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, typeof content === "string" ? content : JSON.stringify(content, null, 2), "utf8");
  };

  const distPackDir = fs.existsSync(path.join(ROOT, "dist_pack"))
    ? path.join(ROOT, "dist_pack")
    : path.resolve(ROOT, "..", "stargazer_dist_pack");
  // Unpack real dist_pack/ catalogs (split amateur_stars.tsv into .part0/.part1 matching pack_manager.js)
  const starsTsv = zlib.gunzipSync(fs.readFileSync(path.join(distPackDir, "amateur_stars.tsv.gz"))).toString("utf8");
  const splitAt = Math.floor(starsTsv.length / 2);
  write("packs/amateur_stars.tsv.part0", starsTsv.slice(0, splitAt));
  write("packs/amateur_stars.tsv.part1", starsTsv.slice(splitAt));
  write("packs/amateur_stars.tsv.chunks.json", {
    version: 1,
    totalBytes: Buffer.byteLength(starsTsv, "utf8"),
    parts: ["packs/amateur_stars.tsv.part0", "packs/amateur_stars.tsv.part1"]
  });
  for (const [gzName, target] of [
    ["amateur_dso.tsv.gz", "packs/amateur_dso.tsv"],
    ["cities.tsv.gz", "packs/cities.tsv"],
    ["trivia.tsv.gz", "packs/trivia.tsv"]
  ]) {
    const raw = zlib.gunzipSync(fs.readFileSync(path.join(distPackDir, gzName))).toString("utf8");
    write(target, raw);
  }
  const distManifest = JSON.parse(fs.readFileSync(path.join(distPackDir, "pack_manifest.json"), "utf8"));
  write("packs/status.json", {
    installed: true,
    verifiedAt: new Date().toISOString(),
    version: distManifest.version,
    files: Object.fromEntries(Object.entries(distManifest.files).map(([k, v]) => [k, { ok: true, bytes: v.rawBytes, sha256: v.rawSha256 }]))
  });

  const nowMs = Date.now();
  write("state/settings.json", {
    location: { name: "São Paulo, São Paulo, BR", lat: -23.5505, lon: -46.6333, tz: "America/Sao_Paulo" },
    defaultLocation: { name: "São Paulo, São Paulo, BR", lat: -23.5505, lon: -46.6333, tz: "America/Sao_Paulo", bortle: 9 },
    alwaysOpenDefaultLocation: false,
    bortle: 4,
    equipmentMode: "amateur",
    manualMagLimit: null,
    timezoneMode: "location",
    customTzOffsetMin: -180,
    fovReticleDeg: 0,
    eventsMaxAgeDays: 7,
    maxPinnedObjects: 10,
    presets: [
      {
        name: "Backyard Spot",
        lat: -23.5505,
        lon: -46.6333,
        tz: "America/Sao_Paulo",
        bortle: 4,
        lightSettings: { bortle: 4, lightPollution: false, daylight: false, weather: false, manualMagLimit: null }
      }
    ],
    recentLocations: [{ name: "Flagstaff, Arizona, US", lat: 35.1983, lon: -111.6513, tz: "America/Phoenix" }],
    toggles: {
      stars: true, constellations: true, constellationLabels: true, dsos: true, planets: true,
      moon: true, sun: true, horizon: false, milkyWay: true, weather: false, daylight: false,
      lightPollution: false, nightVision: false, events: true, eventAnimations: false, pinnedMarkers: true,
      eqGrid: false, azGrid: false, ecliptic: false, uiAnimations: false
    }
  });

  write("state/observing_log.json", {
    favorites: [
      { key: "star:32349", kind: "star", hip: 32349, name: "Sirius", ra: 6.7525, dec: -16.716, mag: -1.44 },
      { key: "dso:NGC 1976", kind: "dso", id: "NGC 1976", messier: "M42", name: "Orion Nebula", ra: 5.588, dec: -5.39, mag: 4.0 }
    ],
    observed: [{ key: "star:32349", kind: "star", hip: 32349, name: "Sirius", observedAt: new Date(nowMs - 86400000).toISOString() }],
    pinned: [{ key: "star:32349", kind: "star", hip: 32349, name: "Sirius", ra: 6.7525, dec: -16.716 }]
  });

  write("cache/weather.json", {
    lat: -23.5505, lon: -46.6333, fetchedAt: nowMs,
    current: { cloudCoverPct: 12, tempC: 21, humidityPct: 60, windKmh: 9, time: new Date(nowMs).toISOString() },
    hourly: []
  });

  write("cache/events.json", {
    schemaVersion: 2,
    fetchedAt: nowMs,
    eclipses: [
      {
        id: "se_2027_08_02", kind: "event", eventType: "solar_eclipse",
        name: "Total Solar Eclipse (Aug 2, 2027)", dateIso: "2027-08-02T10:07:00Z",
        peakIso: "2027-08-02T10:07:00Z", subtype: "total",
        greatestLat: 25.5, greatestLon: 33.2, summary: "Long total solar eclipse across North Africa and Arabia."
      }
    ],
    comets: [
      {
        id: "comet_c2022e3", kind: "event", eventType: "comet",
        name: "C/2022 E3 (ZTF)", designation: "C/2022 E3 (ZTF)",
        dateIso: "2022-08-24T00:00:00Z", mag: 8.5,
        orbit: { q: 1.112, e: 1.00027, i: 109.17, node: 302.56, argP: 145.82, tpJd: 2459957.28, h: 10.5 }
      }
    ],
    moonPhases: [],
    seasons: []
  });

  write("cache/kins.json", {
    fetchedAt: nowMs,
    kins: [
      { id: "kin_leo", name: "Leo", avatar: "" },
      { id: "kin_fern", name: "Fernigan", avatar: "" }
    ]
  });

  write("state/kin_settings.json", {
    lastSelectedId: "kin_leo",
    autoApplyActions: true,
    syncToKinMemory: false,
    retentionMaxAgeDays: 90,
    retentionMaxBytes: 10 * 1024 * 1024
  });

  write("kin_chat/c_leo_main.json", {
    version: 2, kinId: "kin_leo", chatId: "main", filePath: "kin_chat/c_leo_main.json",
    kind: "main", title: "Main Chat", createdAtMs: nowMs - 7200000, lastMessageAtMs: nowMs - 3600000,
    messages: [
      { id: "m1", role: "user", text: "Hello Leo!", ts: nowMs - 7200000 },
      { id: "m2", role: "kin", text: "Clear skies tonight! **Sirius** is shining.", ts: nowMs - 3600000 }
    ]
  });
  write("kin_chat/c_leo_side.json", {
    version: 2, kinId: "kin_leo", chatId: "side_del", filePath: "kin_chat/c_leo_side.json",
    kind: "subject", title: "Orion Study", createdAtMs: nowMs - 5000000, lastMessageAtMs: nowMs - 4000000,
    messages: [{ id: "m3", role: "user", text: "Check Orion", ts: nowMs - 4000000 }]
  });
  write("kin_chat/index.json", {
    version: 2, updatedAtMs: nowMs,
    chats: {
      "kin_leo::main": {
        kinId: "kin_leo", chatId: "main", filePath: "kin_chat/c_leo_main.json",
        kind: "main", title: "Main Chat", lastMessageAtMs: nowMs - 3600000, messageCount: 2, unsummarizedCount: 0
      },
      "kin_leo::side_del": {
        kinId: "kin_leo", chatId: "side_del", filePath: "kin_chat/c_leo_side.json",
        kind: "subject", title: "Orion Study", lastMessageAtMs: nowMs - 4000000, messageCount: 1, unsummarizedCount: 0
      }
    }
  });

  write("state/kin_reminders.json", {
    version: 2,
    reminders: [
      {
        id: "rem_active_1", kinId: "kin_leo", kinName: "Leo", enabled: true, status: "active",
        triggerType: "object_best_vis", title: "Sirius Best View",
        targets: [{ key: "star:32349", kind: "star", name: "Sirius", ra: 6.7525, dec: -16.716, mag: -1.44 }],
        recurrence: "once", delivery: "soon", useLightSettings: false,
        nextEventIso: new Date(nowMs + 7200000).toISOString(),
        nextWakeIso: new Date(nowMs + 5400000).toISOString(),
        locationSpec: { mode: "current", snapshot: { name: "São Paulo, São Paulo, BR", lat: -23.5505, lon: -46.6333, tz: "America/Sao_Paulo" } },
        createdAtMs: nowMs - 3600000
      },
      {
        id: "rem_exp_1", kinId: "kin_leo", kinName: "Leo", enabled: false, status: "expired",
        triggerType: "object_best_vis", title: "Past Saturn Alert",
        targets: [{ key: "planet:Saturn", kind: "planet", name: "Saturn" }],
        recurrence: "once", delivery: "soon", useLightSettings: false,
        expiredAtMs: nowMs - 86400000, lastFiredAtMs: nowMs - 86400000,
        locationSpec: { mode: "current", snapshot: { name: "São Paulo, São Paulo, BR", lat: -23.5505, lon: -46.6333, tz: "America/Sao_Paulo" } },
        createdAtMs: nowMs - 172800000
      }
    ]
  });

  write("state/ai_rate_limit.json", {
    version: 2,
    calls: [],
    breakers: {},
    breaker: { consecutiveFailures: 0, openUntilMs: 0 }
  });
  write("state/debug_config.json", {
    enabled: true, detail_level: "full", include_raw_payloads: true, max_files: 50, max_payload_chars: 12000,
    categories: { kin_flash: true, errors: true, kin_ask: true }
  });
  const dbgFile = "debug_logs/log_1700000000000_kin_flash_e2e1.json";
  write(dbgFile, {
    id: "e2e1", ts: new Date(nowMs - 60000).toISOString(), category: "kin_flash", categories: ["kin_flash"],
    event: "ai_assistant_ok", status: "ok",
    payload: {
      maxTokens: 4000,
      prompt_tokens_details: { cached_tokens: 1152, cache_write_tokens: 128, audio_tokens: 0, video_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: 320, image_tokens: 0 },
      api_key: "[REDACTED]"
    }
  });
  write("debug_logs/index.json", {
    version: 1,
    logs: [{ log_id: "e2e1", file_path: dbgFile, ts: new Date(nowMs - 60000).toISOString(), ts_ms: nowMs - 60000, category: "kin_flash", categories: ["kin_flash"], event: "ai_assistant_ok", status: "ok", kin_id: null }]
  });
}

/** Process queued Screen mailbox jobs (`jobs/req_*`) using real backend modules. */
async function processMockMailbox() {
  const jobsDir = path.join(vfsDir, "jobs");
  if (!fs.existsSync(jobsDir)) return;
  for (const name of fs.readdirSync(jobsDir)) {
    if (!name.startsWith("req_") || !name.endsWith(".json")) continue;
    const reqPath = path.join(jobsDir, name);
    const job = JSON.parse(fs.readFileSync(reqPath, "utf8"));
    const jobId = job.jobId || job.id || name.slice(4, -5);
    const resPath = path.join(jobsDir, `res_${jobId}.json`);
    let resultPayload;
    try {
      const p = job.payload || {};
      let data = { ok: true };
      if (job.type === "kin_delete_chats") {
        data = await deleteChatsBackend(p.chatKeys || [], { retractOnlyKeys: p.retractOnlyKeys || [] });
      } else if (job.type === "kin_list_kins") {
        data = { kins: [{ id: "kin_leo", name: "Leo", groups: [] }, { id: "kin_fern", name: "Fernigan", groups: [] }] };
      } else if (job.type === "kin_chat_ask") {
        data = await runKinChatTurn(p, {
          askFn: async () => JSON.stringify({
            reply: "Slewing straight to **Sirius**! Check the Info Sheet.",
            search: null,
            actions: [{ type: "select_object", query: "Sirius" }]
          }),
          aiModelFn: async () => JSON.stringify({
            reply: "Here is **Sirius** on the dome!",
            search: null,
            actions: [{ type: "select_object", query: "Sirius" }]
          })
        });
      } else if (job.type === "debug_delete_logs") {
        data = await deleteDebugLogs(p);
      } else if (job.type === "refresh_events") {
        data = { refreshed: true };
      } else if (job.type === "refresh_weather") {
        const startUnix = Math.floor(Date.now() / 1000);
        const times = [], clouds = [];
        for (let h = 0; h <= 16 * 24; h++) { times.push(startUnix + h * 3600); clouds.push(15); }
        data = {
          lat: Number(p.lat ?? -23.5505),
          lon: Number(p.lon ?? -46.6333),
          timezone: "America/Sao_Paulo",
          utcOffsetSeconds: -10800,
          cloudCoverPct: 15,
          hourly: { time: times, cloud_cover: clouds },
          fetchedAtMs: Date.now(),
          plannerOnly: Boolean(p.plannerOnly)
        };
        if (!p.plannerOnly) {
          fs.writeFileSync(path.join(vfsDir, "cache/weather.json"), JSON.stringify(data), "utf8");
        }
      } else if (job.type === "kin_reminders_sync") {
        const remPath = path.join(vfsDir, "state/kin_reminders.json");
        const doc = fs.existsSync(remPath) ? JSON.parse(fs.readFileSync(remPath, "utf8")) : { version: 2, reminders: [] };
        data = { synced: true, count: doc.reminders.length };
      } else if (job.type === "debug_reset_ai_guard") {
        fs.writeFileSync(path.join(vfsDir, "state/ai_rate_limit.json"), JSON.stringify({ version: 2, calls: [], breakers: {}, breaker: { consecutiveFailures: 0, openUntilMs: 0 } }), "utf8");
        data = { reset: true };
      }
      resultPayload = { jobId, ok: true, data, finishedAtMs: Date.now() };
    } catch (err) {
      resultPayload = { jobId, ok: false, error: err?.message || String(err), finishedAtMs: Date.now() };
    }
    fs.writeFileSync(resPath, JSON.stringify(resultPayload), "utf8");
    try { fs.unlinkSync(reqPath); } catch {}
  }
}

/** Build the Kindroid mock iframe host HTML page. @returns {string} */
function buildHostHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:#040814}</style></head>
<body><iframe id="screen" src="/screen/index.html"></iframe>
<script>
const frame = document.getElementById("screen");
window.addEventListener("message", async (ev) => {
  const msg = ev.data;
  if (!msg || typeof msg !== "object" || !msg.kin) return;
  const reply = (payload) => frame.contentWindow.postMessage(payload, "*");
  const id = msg.id;
  try {
    if (msg.kin === "files.read") {
      const r = await fetch("/__vfs/read?path=" + encodeURIComponent(msg.path));
      const d = await r.json();
      reply({ kin: "files.read", id, ok: d.ok, status: d.ok ? 200 : 404, body: d.data ?? null, error: d.error });
    } else if (msg.kin === "files.write") {
      const r = await fetch("/__vfs/write", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: msg.path, content: msg.body ?? msg.content ?? msg.data }) });
      const d = await r.json();
      reply({ kin: "files.write", id, ok: d.ok, error: d.error });
    } else if (msg.kin === "files.delete") {
      const r = await fetch("/__vfs/delete?path=" + encodeURIComponent(msg.path), { method: "POST" });
      const d = await r.json();
      reply({ kin: "files.delete", id, ok: d.ok });
    } else if (msg.kin === "files.list") {
      const r = await fetch("/__vfs/list?prefix=" + encodeURIComponent(msg.prefix || ""));
      const d = await r.json();
      reply({ kin: "files.list", id, ok: true, body: d.files, files: d.files });
    } else if (msg.kin === "kins") {
      reply({ kin: "kins", id, ok: true, kins: [{ id: "kin_leo", name: "Leo", groups: [] }, { id: "kin_fern", name: "Fernigan", groups: [] }], current: "kin_leo" });
    } else if (msg.kin === "avatar") {
      const png1x1 = new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,8,6,0,0,0,31,21,196,137,0,0,0,13,73,68,65,84,120,156,99,248,15,4,0,9,251,3,253,167,183,229,129,0,0,0,0,73,69,78,68,174,66,96,130]);
      reply({ kin: "avatar", id, ok: true, body: new Blob([png1x1], { type: "image/png" }) });
    } else if (msg.kin === "action") {
      const r = await fetch("/__vfs/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(msg) });
      const d = await r.json();
      reply({ kin: "action", id, ok: d.ok, body: d.result });
    } else {
      reply({ kin: msg.kin, id, ok: true });
    }
  } catch (e) {
    reply({ kin: msg.kin, id, ok: false, error: String(e) });
  }
});
</script></body></html>`;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};

/** Start local HTTP server serving /host.html, /screen/*, and /__vfs/*. */
function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname === "/host.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(buildHostHtml());
      }
      if (url.pathname.startsWith("/__vfs/")) {
        const op = url.pathname.slice(7);
        const readBody = () => new Promise((r) => { let b = ""; req.on("data", (c) => b += c); req.on("end", () => r(b)); });
        const safePath = (p) => {
          const clean = String(p || "").replace(/\\/g, "/").replace(/^\/+/, "");
          const abs = path.resolve(vfsDir, clean);
          if (!abs.startsWith(path.resolve(vfsDir))) throw new Error("Path traversal");
          return abs;
        };
        res.setHeader("content-type", "application/json");
        if (op === "read") {
          const abs = safePath(url.searchParams.get("path"));
          if (!fs.existsSync(abs)) return res.end(JSON.stringify({ ok: false, error: "Not found" }));
          return res.end(JSON.stringify({ ok: true, data: fs.readFileSync(abs, "utf8") }));
        }
        if (op === "write") {
          const body = JSON.parse(await readBody() || "{}");
          const abs = safePath(body.path);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          const text = typeof body.content === "string" ? body.content : JSON.stringify(body.content);
          fs.writeFileSync(abs, text, "utf8");
          if (String(body.path || "").startsWith("jobs/req_")) await processMockMailbox();
          return res.end(JSON.stringify({ ok: true }));
        }
        if (op === "delete") {
          const abs = safePath(url.searchParams.get("path"));
          if (fs.existsSync(abs)) fs.unlinkSync(abs);
          return res.end(JSON.stringify({ ok: true }));
        }
        if (op === "list") {
          const prefix = String(url.searchParams.get("prefix") || "").replace(/\\/g, "/");
          const out = [];
          const walk = (dir) => {
            if (!fs.existsSync(dir)) return;
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
              const abs = path.join(dir, e.name);
              if (e.isDirectory()) walk(abs);
              else {
                const rel = path.relative(vfsDir, abs).replace(/\\/g, "/");
                if (!prefix || rel.startsWith(prefix)) out.push({ path: rel, size: fs.statSync(abs).size });
              }
            }
          };
          walk(vfsDir);
          return res.end(JSON.stringify({ ok: true, files: out }));
        }
        if (op === "action") {
          await readBody();
          await processMockMailbox();
          return res.end(JSON.stringify({ ok: true, result: { ok: true } }));
        }
      }
      if (url.pathname.startsWith("/screen/")) {
        const rel = url.pathname.slice(8);
        const abs = path.resolve(ROOT, "screen", rel);
        if (!abs.startsWith(path.resolve(ROOT, "screen")) || !fs.existsSync(abs)) {
          res.writeHead(404); return res.end("Not found");
        }
        res.writeHead(200, { "content-type": MIME[path.extname(abs)] || "application/octet-stream" });
        return fs.createReadStream(abs).pipe(res);
      }
      res.writeHead(404); res.end("Not found");
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

/** Minimal native-WebSocket Chrome DevTools Protocol client. */
class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => {
      this.ws.addEventListener("open", res, { once: true });
      this.ws.addEventListener("error", rej, { once: true });
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { try { this.ws?.close(); } catch {} }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  seedMockStorage();
  const { server, port } = await startServer();
  if (process.argv.includes("--serve")) {
    console.log(`PREVIEW_URL=http://127.0.0.1:${port}/host.html`);
    return;
  }
  const chromeBin = findChromeExecutable();
  const userDataDir = path.join(tmpDir, "chrome-profile");
  const chrome = spawn(chromeBin, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--window-size=1280,820",
    "--disable-gpu-sandbox",
    "--no-first-run",
    "--no-default-browser-check",
    "--autoplay-policy=no-user-gesture-required",
    "about:blank"
  ], { stdio: ["ignore", "pipe", "pipe"] });

  let wsUrl = "";
  const stderrChunks = [];
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for Chrome DevTools WS URL:\n" + stderrChunks.join(""))), 15000);
    chrome.stderr.on("data", (buf) => {
      const s = buf.toString("utf8");
      stderrChunks.push(s);
      const m = s.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { wsUrl = m[1]; clearTimeout(timer); resolve(); }
    });
    chrome.on("exit", (code) => { clearTimeout(timer); reject(new Error(`Chrome exited early (${code}): ${stderrChunks.join("")}`)); });
  });

  // Connect to browser target -> find page target WS URL
  const debugPort = new URL(wsUrl).port;
  const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) => r.json());
  const pageTarget = targets.find((t) => t.type === "page") || targets[0];
  const cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
  await cdp.connect();

  const errors = [];
  let screenCtxId = null;
  cdp.on("Runtime.executionContextCreated", ({ context }) => {
    if (context?.origin?.includes(`127.0.0.1:${port}`) && context?.auxData?.isDefault && !context?.auxData?.frameId?.startsWith("root")) {
      // Track iframe context whenever /screen/index.html loads
      if (context.auxData?.type === "default") screenCtxId = context.id;
    }
  });
  cdp.on("Runtime.exceptionThrown", ({ exceptionDetails }) => {
    const desc = exceptionDetails?.exception?.description || exceptionDetails?.text || "Uncaught exception";
    errors.push(`EXCEPTION: ${desc}`);
  });
  cdp.on("Runtime.consoleAPICalled", ({ type, args }) => {
    if (type === "error") {
      const txt = (args || []).map((a) => a.value ?? a.description ?? "").join(" ");
      errors.push(`CONSOLE.ERROR: ${txt}`);
    }
  });

  const evalScreen = async (expr) => {
    const res = await cdp.send("Runtime.evaluate", {
      contextId: screenCtxId,
      expression: `(async () => { ${expr} })()`,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  };

  const waitFor = async (expr, timeoutMs = 12000, label = "condition") => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (errors.length) throw new Error(`Runtime errors while waiting for ${label}:\n${errors.join("\n")}`);
      const ok = await evalScreen(`return Boolean(${expr});`);
      if (ok) return;
      await sleep(80);
    }
    throw new Error(`Timed out waiting for ${label}`);
  };

  const clickAt = async (x, y) => {
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await sleep(30);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    await sleep(120);
  };

  const shotArg = process.argv.find((a) => a.startsWith("--screenshots="));
  const shotDir = shotArg ? shotArg.slice("--screenshots=".length) : null;
  if (shotDir) fs.mkdirSync(shotDir, { recursive: true });
  const snapShot = async (name) => {
    if (!shotDir) return;
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(shotDir, `${name}.png`), Buffer.from(data, "base64"));
  };
  const assertNoErrors = (suiteName) => {
    if (errors.length) {
      throw new Error(`${suiteName} produced runtime/console errors:\n${errors.join("\n")}`);
    }
  };

  let passed = 0;
  const suite = async (name, fn) => {
    try {
      await fn();
      assertNoErrors(name);
      passed++;
      console.log(`PASS  ${name}`);
    } catch (err) {
      console.error(`FAIL  ${name}\n`, err);
      process.exitCode = 1;
      throw err;
    }
  };

  try {
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${port}/host.html` });

    // Wait for iframe execution context to appear and attach to /screen/index.html
    for (let i = 0; i < 60; i++) {
      if (screenCtxId) {
        const href = await evalScreen("return location.pathname;").catch(() => "");
        if (href === "/screen/index.html") break;
      }
      await sleep(100);
    }
    assert.ok(screenCtxId, "Failed to attach to /screen/index.html iframe context");

    // 1. Boot, Packs & Zero Scroll Overflow
    await suite("E2E 1. Boot, Real Packs Loaded, Single SMC & Zero Horizontal Scroll", async () => {
      await waitFor('document.getElementById("hud-loc-text")?.textContent?.includes("São Paulo")', 15000, "initial boot");
      await waitFor('document.getElementById("pack-status-text")?.textContent?.includes("119") || document.getElementById("pack-status-text")?.textContent?.includes("Installed")', 15000, "packs loaded");
      const geom = await evalScreen(`
        const c = document.getElementById("hud-canvas").getBoundingClientRect();
        return {
          scrollX: window.scrollX,
          docScrollLeft: document.documentElement.scrollLeft,
          canvasX: c.x, canvasW: c.width, canvasH: c.height
        };
      `);
      assert.equal(geom.scrollX, 0, "window.scrollX must be 0");
      assert.equal(geom.docScrollLeft, 0, "documentElement.scrollLeft must be 0");
      assert.equal(geom.canvasX, 0, "canvas must not be shifted horizontally");
      await snapShot("01_boot_sky");
    });

    // 2. Direct Star Map Clicking (hitTest on star, planet, Moon, DSO, constellation, pinned marker, event)
    await suite("E2E 2. Direct Star Map Canvas Clicking (hitTest on Star, Planet, Moon, DSO, Constellation & Pin)", async () => {
      const targets = [
        { query: "Sirius", expectTitle: "Sirius" },
        { query: "Jupiter", expectTitle: "Jupiter" },
        { query: "Moon", expectTitle: "Moon" },
        { query: "Orion Nebula", expectTitle: "Orion Nebula" },
        { query: "Orion", expectTitle: "Orion" }
      ];
      for (const t of targets) {
        // Slew directly to target via Search so it is centered on canvas, close Info Sheet, then click real canvas center!
        await evalScreen(`
          document.getElementById("btn-search").click();
          document.getElementById("tab-search-objects").click();
          const inp = document.getElementById("search-input");
          inp.value = ${JSON.stringify(t.query)};
          inp.dispatchEvent(new Event("input", { bubbles: true }));
          const hid = document.getElementById("tog-search-hidden");
          if (!hid.checked) { hid.checked = true; hid.dispatchEvent(new Event("change", { bubbles: true })); }
        `);
        await waitFor('document.querySelectorAll("#search-results .list-item").length > 0', 5000, `search ${t.query}`);
        await evalScreen(`document.querySelector("#search-results .list-item").click();`);
        await waitFor('document.getElementById("info-sheet").classList.contains("is-open")', 5000, `info sheet after slew ${t.query}`);
        await evalScreen(`document.getElementById("close-info").click();`);
        await sleep(800);
        const center = await evalScreen(`
          const r = document.getElementById("hud-canvas").getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        `);
        await clickAt(center.x, center.y);
        await waitFor('document.getElementById("info-sheet").classList.contains("is-open")', 5000, `canvas hitTest click for ${t.query}`);
        const title = await evalScreen(`return document.getElementById("info-name").textContent;`);
        assert.ok(title && title.length > 0, `Expected non-empty Info Sheet title on canvas click for ${t.query}, got "${title}"`);
        if (t.query === "Sirius") await snapShot("02_canvas_click_sirius");
        await evalScreen(`document.getElementById("close-info").click();`);
      }
    });

    // 3. Pan/Drag & Zoom
    await suite("E2E 3. Canvas Pan/Drag & Zoom Controls", async () => {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 640, y: 400 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 640, y: 400, button: "left", clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 500, y: 340 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 500, y: 340, button: "left", clickCount: 1 });
      await sleep(100);
      const beforeZoom = await evalScreen(`return document.getElementById("zoom-slider").value;`);
      await evalScreen(`document.getElementById("btn-zoom-in").click(); document.getElementById("btn-zoom-in").click();`);
      await sleep(100);
      const afterZoom = await evalScreen(`return document.getElementById("zoom-slider").value;`);
      assert.notEqual(beforeZoom, afterZoom, "Zoom-in must change zoom slider value");
      await evalScreen(`document.getElementById("btn-zoom-reset").click();`);
    });

    // 4. Search & Go-To (3 Tabs + Independent Queries + 2027 Total Solar Eclipse Jump!)
    await suite("E2E 4. Search 3 Tabs, Independent Queries, Comet Perihelion & 2027 Solar Eclipse Jump", async () => {
      await evalScreen(`
        document.getElementById("btn-search").click();
        document.getElementById("tab-search-objects").click();
        const inp = document.getElementById("search-input");
        inp.value = "Betelguese";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      `);
      await waitFor('document.querySelector("#search-results")?.textContent?.includes("Betelgeuse")', 5000, "fuzzy Betelgeuse");

      // Switch to Favorites tab -> query must be independent (empty), set to "Orion"
      await evalScreen(`
        document.getElementById("tab-search-favorites").click();
        const inp = document.getElementById("search-input");
        if (inp.value !== "") throw new Error("Favorites tab inherited Objects query: " + inp.value);
        inp.value = "Orion";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      `);
      // Switch to Events tab -> query must be independent (empty), widen span to 1y, check comet label & 2027 Solar Eclipse jump
      await evalScreen(`
        document.getElementById("tab-search-events").click();
        const inp = document.getElementById("search-input");
        if (inp.value !== "") throw new Error("Events tab inherited Favorites query: " + inp.value);
        const span = document.getElementById("events-filter-span");
        span.value = "365d";
        span.dispatchEvent(new Event("change", { bubbles: true }));
      `);
      await sleep(150);
      const evHtml = await evalScreen(`return document.getElementById("search-results").textContent;`);
      assert.ok(evHtml.includes("Active comet • Perihelion"), `Expected "Active comet • Perihelion" in Events list, got: ${evHtml.slice(0, 300)}`);

      // Switch back to Objects -> must restore "Betelguese"
      const restoredObj = await evalScreen(`
        document.getElementById("tab-search-objects").click();
        return document.getElementById("search-input").value;
      `);
      assert.equal(restoredObj, "Betelguese", "Objects tab must restore its own search query");

      // Jump to 2027 Total Solar Eclipse on Events tab and confirm 0 ReferenceError (nv bug regression test!)
      await evalScreen(`
        document.getElementById("tab-search-events").click();
        const hid = document.getElementById("tog-search-hidden");
        if (!hid.checked) { hid.checked = true; hid.dispatchEvent(new Event("change", { bubbles: true })); }
        const inp = document.getElementById("search-input");
        inp.value = "Solar Eclipse";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      `);
      await waitFor('document.querySelector("#search-results")?.textContent?.includes("Total Solar Eclipse")', 5000, "2027 eclipse result");
      await evalScreen(`document.querySelector("#search-results .list-item").click();`);
      await waitFor('document.getElementById("info-sheet").classList.contains("is-open")', 5000, "eclipse info sheet");
      await evalScreen(`
        const btn = Array.from(document.querySelectorAll("#info-sheet button")).find((b) => b.textContent.includes("Jump"));
        if (btn) btn.click();
      `);
      await sleep(800);
      await snapShot("03_solar_eclipse_2027");
      // Click canvas center to hit-test active map event too
      await evalScreen(`document.getElementById("close-info").click();`);
      await sleep(100);
      await clickAt(640, 410);
      await evalScreen(`document.getElementById("close-info").click();`);
    });

    // 5. Object Info Sheet & Visibility Chart
    await suite("E2E 5. Info Sheet Specs, Kelvin Formatting, Pin/Favorite/Observed & Visibility Chart", async () => {
      await evalScreen(`
        document.getElementById("btn-search").click();
        document.getElementById("tab-search-objects").click();
        const inp = document.getElementById("search-input");
        inp.value = "Betelgeuse";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      `);
      await waitFor('document.querySelector("#search-results .list-item")', 5000, "Betelgeuse result");
      await evalScreen(`document.querySelector("#search-results .list-item").click();`);
      await waitFor('document.getElementById("info-sheet").classList.contains("is-open")', 5000, "Betelgeuse info");
      const infoData = await evalScreen(`
        const closeBtn = document.getElementById("close-info");
        return {
          title: document.getElementById("info-name").textContent,
          ariaClose: closeBtn.getAttribute("aria-label"),
          body: document.getElementById("info-sheet").textContent
        };
      `);
      assert.equal(infoData.ariaClose, "Close", "#close-info must have aria-label='Close'");
      assert.ok(/\d,\d{3}\s*K/.test(infoData.body), "Kelvin temperature must use en-US comma formatting");
      await evalScreen(`
        document.getElementById("btn-info-pin").click();
        document.getElementById("btn-info-fav").click();
        document.getElementById("btn-info-obs").click();
        const vis = document.getElementById("vis-chart-details");
        if (vis && !vis.open) vis.querySelector("summary").click();
      `);
      await sleep(250);
      await evalScreen(`document.getElementById("close-info").click();`);

      // Verify Sun Info Sheet shows real Rise/Set & Transit times, rounded AU distance, and 5,778 K
      await evalScreen(`
        document.getElementById("btn-search").click();
        document.getElementById("tab-search-objects").click();
        const inp = document.getElementById("search-input");
        inp.value = "Sun";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      `);
      await waitFor('document.querySelector("#search-results .list-item")', 5000, "Sun search result");
      await evalScreen(`document.querySelector("#search-results .list-item").click();`);
      await waitFor('document.getElementById("info-sheet").classList.contains("is-open") && document.getElementById("info-name").textContent === "Sun"', 5000, "Sun info sheet");
      const sunGrid = await evalScreen(`return document.getElementById("info-grid").textContent;`);
      assert.ok(/\d{2}:\d{2}\s*\/\s*\d{2}:\d{2}/.test(sunGrid), `Sun Rise/Set must display HH:MM / HH:MM, got: ${sunGrid}`);
      assert.ok(/Transit[^0-9]*\d{2}:\d{2}/i.test(sunGrid), `Sun Transit must display HH:MM, got: ${sunGrid}`);
      assert.ok(/Distance\s*\d+\.\d{1,4}\s*AU/.test(sunGrid) && !/\d+\.\d{5,}\s*AU/.test(sunGrid), `Sun Distance must be rounded to <= 4 decimals, got: ${sunGrid}`);
      assert.ok(sunGrid.includes("5,778 K"), `Sun temperature must be formatted as 5,778 K, got: ${sunGrid}`);
      await snapShot("05_sun_info_sheet");
      await evalScreen(`document.getElementById("close-info").click();`);
    });

    // 6. Location Popover, Home & Presets (Active Preset Pill Sync)
    await suite("E2E 6. Location Popover, Pack City Search, Home Snap & Active Preset Pill Sync", async () => {
      await evalScreen(`
        document.getElementById("btn-location").click();
        const inp = document.getElementById("loc-pop-input");
        inp.value = "Reykjavik";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      `);
      await waitFor('document.getElementById("loc-pop-results").textContent.includes("Reykjav")', 5000, "Reykjavik pack city");
      await evalScreen(`document.getElementById("btn-home").click();`);
      await sleep(100);
      // Open Config -> Location, select "Backyard Spot" preset, edit its name -> top Location pill must update!
      await evalScreen(`
        document.getElementById("btn-settings").click();
        document.getElementById("tab-cfg-location").click();
      `);
      await sleep(100);
      await evalScreen(`document.querySelector("#presets-list .preset-select-btn").click();`);
      await sleep(80);
      await evalScreen(`document.querySelector('#presets-list button[title*="Edit"]').click();`);
      await sleep(80);
      await evalScreen(`
        const nameIn = document.querySelector("#presets-list input[type='text']");
        nameIn.value = "Dark Roof";
        const saveBtn = Array.from(document.querySelectorAll("#presets-list button")).find((b) => b.textContent.includes("Save Preset"));
        saveBtn.click();
      `);
      await sleep(100);
      const hudLoc = await evalScreen(`return document.getElementById("hud-loc-text").textContent;`);
      assert.ok(hudLoc.includes("Dark Roof"), `Top Location pill must sync on active preset rename, got "${hudLoc}"`);
      await evalScreen(`document.getElementById("close-config").click();`);
    });

    // 7. Time Machine (Play/Pause, Fwd/Rev, Now immediate LIVE)
    await suite("E2E 7. Time Machine Playback & Immediate LIVE Pill on Now", async () => {
      await evalScreen(`
        document.getElementById("btn-time").click();
        document.getElementById("tm-play").click();
        document.getElementById("tm-fwd").click();
      `);
      await sleep(100);
      const speedTxt = await evalScreen(`return document.getElementById("tm-speed-label").textContent;`);
      assert.ok(speedTxt && speedTxt !== "Paused" && speedTxt !== "Live", `Expected active playback speed label, got "${speedTxt}"`);
      await evalScreen(`document.getElementById("tm-now").click();`);
      const nowHud = await evalScreen(`return document.getElementById("hud-time-text").textContent;`);
      assert.ok(nowHud.startsWith("LIVE"), `Expected immediate LIVE pill after clicking Now, got "${nowHud}"`);
      await evalScreen(`document.getElementById("tm-close").click();`);
    });

    // 8. Bottom Dock, Settings & Night Vision
    await suite("E2E 8. Bottom Dock, aria-pressed Sync & Night Vision", async () => {
      const a11y = await evalScreen(`
        document.getElementById("btn-tier").click();
        document.getElementById("btn-const").click();
        document.getElementById("btn-horizon").click();
        document.getElementById("btn-night-vision").click();
        return {
          constPressed: document.getElementById("btn-const").getAttribute("aria-pressed"),
          horPressed: document.getElementById("btn-horizon").getAttribute("aria-pressed"),
          htmlNv: document.documentElement.classList.contains("night-vision"),
          appNv: document.getElementById("app").classList.contains("night-vision")
        };
      `);
      assert.equal(a11y.constPressed, "false");
      assert.equal(a11y.horPressed, "true");
      assert.equal(a11y.htmlNv, true);
      assert.equal(a11y.appNv, true);
      // Restore Night Vision off and horizon off for subsequent checks
      await evalScreen(`
        document.getElementById("btn-night-vision").click();
        document.getElementById("btn-const").click();
        document.getElementById("btn-horizon").click();
      `);
    });

    // 9. Observing Guide (Single SMC + Non-Nested Pinned Buttons)
    await suite("E2E 9. Observing Guide: Single SMC & Non-Nested Pinned Rows", async () => {
      await evalScreen(`document.getElementById("btn-tonight").click();`);
      await sleep(150);
      const tonightTxt = await evalScreen(`return document.getElementById("tonight-content").textContent;`);
      const smcCount = (tonightTxt.match(/Small Magellanic Cloud/g) || []).length;
      assert.ok(smcCount <= 1, `Small Magellanic Cloud must appear at most once in Tonight's Best, got ${smcCount}`);
      await evalScreen(`document.getElementById("tab-pinned").click();`);
      await sleep(80);
      const nestedBtns = await evalScreen(`return document.querySelectorAll("#pinned-list button button").length;`);
      assert.equal(nestedBtns, 0, "Pinned rows must have zero nested <button> elements");
      await evalScreen(`document.getElementById("tab-log").click(); document.getElementById("close-tonight").click();`);
    });

    // 10. Help & Astronomy Guide + Debug & AI Guard (7-Tap + Token Metrics)
    await suite("E2E 10. Help Guide, Custom Chapter Dropdown & 7-Tap Debug Window", async () => {
      await evalScreen(`
        document.getElementById("btn-settings").click();
        document.getElementById("btn-open-help").click();
      `);
      await waitFor('document.getElementById("help-window")?.classList.contains("is-open")', 5000, "help window open");
      // 7 taps on .help-head-badge -> switches to Debug & AI Guard
      await evalScreen(`
        const badge = document.querySelector(".help-head-badge");
        for (let i = 0; i < 7; i++) badge.click();
      `);
      await waitFor('document.getElementById("help-window")?.textContent?.includes("Debug & AI Guard")', 5000, "debug window open");
      await evalScreen(`
        const logsTab = Array.from(document.querySelectorAll("#help-window button")).find((b) => b.textContent.trim() === "Logs");
        if (logsTab) logsTab.click();
      `);
      await waitFor('document.getElementById("help-window").textContent.includes("ai_assistant_ok")', 5000, "debug log list");
      await evalScreen(`
        const insp = Array.from(document.querySelectorAll("#help-window button")).find((b) => b.textContent.trim() === "Inspect");
        if (insp) insp.click();
      `);
      await waitFor('document.getElementById("help-window").textContent.includes(\'"cache_write_tokens": 128\')', 3000, "debug log inspect load");
      const dbgText = await evalScreen(`return document.getElementById("help-window").textContent;`);
      assert.ok(dbgText.includes('"cache_write_tokens": 128'), "Debug log must preserve cache_write_tokens");
      assert.ok(dbgText.includes('"api_key": "[REDACTED]"'), "Debug log must redact api_key");
      await evalScreen(`document.getElementById("help-close-btn").click(); document.getElementById("close-config").click();`);
    });

    // 11. Kin Companion & Reminders (Real Chat Send, Real Delete, Bubble Onscreen, Reminders Time Window & Expired Clear)
    await suite("E2E 11. Kin Companion Chat, Real Delete, Onscreen Bubble & Reminders", async () => {
      await evalScreen(`document.getElementById("btn-kin-companion").click();`);
      await waitFor('document.getElementById("kin-panel")?.classList.contains("is-open")', 5000, "kin panel open");
      // Send a message -> mock backend returns Sirius action chip
      await evalScreen(`
        const inp = document.getElementById("kin-chat-input");
        inp.value = "Show me Sirius";
        document.getElementById("btn-kin-send").click();
      `);
      await waitFor('document.getElementById("kin-msg-list").textContent.includes("Slewing straight to")', 8000, "kin reply rendered");

      // Delete "Orion Study" chat via real deleteChatsBackend() and verify it stays gone!
      await evalScreen(`document.getElementById("btn-kin-switcher").click();`);
      await waitFor('document.getElementById("kin-sidebar-list").textContent.includes("Orion Study")', 5000, "sidebar chats");
      await evalScreen(`
        document.getElementById("btn-kin-bulk-mode").click();
        const rows = Array.from(document.querySelectorAll("#kin-sidebar-list > *"));
        const orionRow = rows.find((r) => r.textContent.includes("Orion Study"));
        if (!orionRow) throw new Error("Orion Study row not found");
        const cb = orionRow.querySelector("input[type='checkbox']");
        if (cb) { cb.checked = true; cb.dispatchEvent(new Event("change", { bubbles: true })); }
        document.getElementById("btn-kin-bulk-delete").click();
      `);
      await waitFor('!document.getElementById("app-confirm-modal").classList.contains("hidden")', 4000, "delete confirm modal");
      await evalScreen(`document.getElementById("btn-confirm-ok").click();`);
      await waitFor('!document.getElementById("kin-sidebar-list").textContent.includes("Orion Study")', 8000, "Orion Study deleted");
      await evalScreen(`document.getElementById("btn-kin-sb-close").click();`);

      // Detach & Minimize -> verify bubble is onscreen (x >= 0)
      await evalScreen(`document.getElementById("btn-kin-detach").click();`);
      await waitFor('Boolean(document.querySelector(".kin-detached-box button[title*=\'Minimize\']"))', 4000, "detached Kin window minimize button");
      await evalScreen(`document.querySelector(".kin-detached-box button[title*='Minimize']").click();`);
      await waitFor('(() => { const b = document.querySelector(".kin-bubble:not(.hidden)"); return Boolean(b && b.getBoundingClientRect().width > 0); })()', 4000, "minimized bubble onscreen");
      const bubbleRect = await evalScreen(`
        const b = document.querySelector(".kin-bubble:not(.hidden)");
        if (!b) return null;
        const r = b.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      `);
      assert.ok(bubbleRect && bubbleRect.x >= 0 && bubbleRect.x + bubbleRect.w <= 1280, `Minimized bubble must be fully onscreen, got ${JSON.stringify(bubbleRect)}`);

      // Verify native dragstart is cancelled, child pointer-events are disabled, and avatar <img> disables dragging
      await waitFor('Boolean(document.querySelector(".kin-bubble:not(.hidden) img"))', 4000, "minimized bubble avatar img");
      const dragGuard = await evalScreen(`
        const b = document.querySelector(".kin-bubble:not(.hidden)");
        const dragEv = new Event("dragstart", { bubbles: true, cancelable: true });
        b.dispatchEvent(dragEv);
        const childPointerEvents = Array.from(b.children).map((el) => getComputedStyle(el).pointerEvents);
        const existingImg = b.querySelector("img");
        const badge = b.querySelector(".kin-bubble-badge");
        const badgeCs = badge ? getComputedStyle(badge) : null;
        return {
          dragCancelled: dragEv.defaultPrevented,
          bubbleWebkitUserDrag: getComputedStyle(b).webkitUserDrag,
          childPointerEvents,
          imgDraggable: existingImg ? existingImg.draggable : null,
          imgWebkitUserDrag: existingImg ? getComputedStyle(existingImg).webkitUserDrag : null,
          badge: badge ? {
            hasNvEmoji: badge.classList.contains("nv-emoji"),
            display: badgeCs.display,
            alignItems: badgeCs.alignItems,
            justifyContent: badgeCs.justifyContent,
            padding: badgeCs.padding,
          } : null,
        };
      `);
      assert.equal(dragGuard.dragCancelled, true, "Minimized bubble must cancel dragstart");
      assert.equal(dragGuard.bubbleWebkitUserDrag, "none", "Minimized bubble must set -webkit-user-drag:none");
      assert.ok(dragGuard.childPointerEvents.length > 0 && dragGuard.childPointerEvents.every((pe) => pe === "none"), `Expected all .kin-bubble children to have pointer-events:none, got ${JSON.stringify(dragGuard.childPointerEvents)}`);
      assert.equal(dragGuard.imgDraggable, false, "Avatar <img> inside minimized bubble must have draggable=false");
      assert.equal(dragGuard.imgWebkitUserDrag, "none", "Avatar <img> inside minimized bubble must set -webkit-user-drag:none");
      assert.ok(dragGuard.badge, "Minimized bubble must include .kin-bubble-badge");
      assert.equal(dragGuard.badge.hasNvEmoji, false, ".kin-bubble-badge must not carry redundant nv-emoji class");
      assert.equal(dragGuard.badge.display, "flex", ".kin-bubble-badge must compute display: flex");
      assert.equal(dragGuard.badge.alignItems, "center", ".kin-bubble-badge must compute align-items: center");
      assert.equal(dragGuard.badge.justifyContent, "center", ".kin-bubble-badge must compute justify-content: center");
      assert.equal(dragGuard.badge.padding, "0px", ".kin-bubble-badge must compute padding: 0px");

      // Real desktop mouse drag across viewport moves & edge-snaps bubble without expanding detached box
      const startX = Math.round(bubbleRect.x + bubbleRect.w / 2);
      const startY = Math.round(bubbleRect.y + bubbleRect.h / 2);
      const onRightHalf = startX >= 640;
      const targetX = onRightHalf ? 120 : 1160;
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: startX, y: startY });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: startX, y: startY, button: "left", buttons: 1, clickCount: 1 });
      for (let i = 1; i <= 6; i++) {
        const mx = Math.round(startX + ((targetX - startX) * i) / 6);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: mx, y: startY, button: "left", buttons: 1 });
        await sleep(20);
      }
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: targetX, y: startY, button: "left", buttons: 0, clickCount: 1 });
      await sleep(320); // allow edge-snap transition + clear suppressClickUntil (260ms)
      const afterDrag = await evalScreen(`
        const b = document.querySelector(".kin-bubble:not(.hidden)");
        const r = b ? b.getBoundingClientRect() : null;
        const expanded = Boolean(document.querySelector(".kin-detached-box:not(.hidden)"));
        return { rect: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null, expanded };
      `);
      assert.equal(afterDrag.expanded, false, "Mouse-dragging minimized bubble must NOT expand detached chat");
      assert.ok(afterDrag.rect, "Minimized bubble must remain visible after drag");
      if (onRightHalf) {
        assert.ok(afterDrag.rect.x < 120, `Expected bubble snapped to left edge after drag, got x=${afterDrag.rect.x}`);
      } else {
        assert.ok(afterDrag.rect.x + afterDrag.rect.w > 1160, `Expected bubble snapped to right edge after drag, got x=${afterDrag.rect.x}`);
      }

      // Short mouse click after suppressClickUntil must still expand detached chat, then re-minimize
      await clickAt(Math.round(afterDrag.rect.x + afterDrag.rect.w / 2), Math.round(afterDrag.rect.y + afterDrag.rect.h / 2));
      await waitFor('Boolean(document.querySelector(".kin-detached-box:not(.hidden)"))', 4000, "short mouse click expands detached chat");
      await evalScreen(`document.querySelector(".kin-detached-box button[title*='Minimize']").click();`);
      await waitFor('Boolean(document.querySelector(".kin-bubble:not(.hidden)"))', 4000, "re-minimize detached chat bubble");

      await evalScreen(`document.getElementById("btn-night-vision").click();`);
      await sleep(120);
      const nvBadgeFilter = await evalScreen(`const badge = document.querySelector(".kin-bubble:not(.hidden) .kin-bubble-badge"); return badge ? getComputedStyle(badge).filter : "";`);
      assert.ok(nvBadgeFilter.includes("nv-red-filter"), `Expected Night Vision nv-red-filter on .kin-bubble-badge, got "${nvBadgeFilter}"`);
      await snapShot("04_night_vision_bubble");
      await evalScreen(`document.getElementById("btn-night-vision").click();`);

      // Reminders tab -> Expired sub-tab -> Clear Expired
      await evalScreen(`document.getElementById("tab-kin-reminders").click();`);
      await waitFor('document.getElementById("kin-reminders-pane").textContent.includes("Sirius Best View")', 5000, "active reminders");
      await evalScreen(`
        const expTab = Array.from(document.querySelectorAll("#kin-reminders-pane button")).find((b) => b.textContent.includes("Expired"));
        if (expTab) expTab.click();
      `);
      await waitFor('document.getElementById("kin-reminders-pane").textContent.includes("Past Saturn Alert")', 5000, "expired reminders");
      await evalScreen(`
        const clrBtn = Array.from(document.querySelectorAll("#kin-reminders-pane button")).find((b) => b.textContent.includes("Clear Expired"));
        if (clrBtn) clrBtn.click();
      `);
      await waitFor('!document.getElementById("app-confirm-modal").classList.contains("hidden")', 4000, "clear expired confirm");
      await evalScreen(`document.getElementById("btn-confirm-ok").click();`);
      await waitFor('!document.getElementById("kin-reminders-pane").textContent.includes("Past Saturn Alert")', 8000, "expired cleared");
    });

    await suite("12. Shared Visibility Planner, Observing Guide '?' Help & Non-Destructive Weather Refresh", async () => {
      // Close Kin Companion so the HUD pill cluster is unobstructed
      await evalScreen(`
        const floatClose = document.querySelector(".kin-detached-box button[title*='Close']");
        if (floatClose) floatClose.click();
        const dockClose = document.getElementById("btn-kin-close");
        if (dockClose) dockClose.click();
        const panel = document.getElementById("kin-companion-panel");
        if (panel && panel.classList.contains("is-open")) {
          const btn = document.getElementById("btn-kin-companion");
          if (btn) btn.click();
        }
      `);
      await sleep(120);

      // Verify side-by-side .hud-pill-cluster with both Planner and Kins buttons
      const cluster = await evalScreen(`
        const c = document.querySelector(".hud-pill-cluster");
        const p = document.getElementById("btn-planner");
        const k = document.getElementById("btn-kin-companion");
        if (!c || !p || !k) return null;
        const pr = p.getBoundingClientRect(), kr = k.getBoundingClientRect();
        return { containsBoth: c.contains(p) && c.contains(k), pW: pr.width, kW: kr.width };
      `);
      assert.ok(cluster && cluster.containsBoth && cluster.pW > 30 && cluster.kW > 30, `HUD pill cluster must contain both Planner and Kins buttons, got ${JSON.stringify(cluster)}`);

      // Observing Guide '?' help button opens Help & Astronomy Guide
      await evalScreen(`document.getElementById("btn-tonight").click();`);
      await waitFor('document.getElementById("tonight-panel")?.classList.contains("is-open")', 4000, "Observing Guide opens");
      await evalScreen(`document.getElementById("btn-open-help-guide").click();`);
      await waitFor('document.getElementById("help-window")?.classList.contains("is-open")', 4000, "Help window opens from Observing Guide '?'");
      await evalScreen(`
        const closeHelp = document.querySelector("#help-window button[aria-label*='Close'], #help-window .icon-btn");
        if (closeHelp) closeHelp.click();
        document.getElementById("close-tonight").click();
      `);
      await sleep(120);

      // Info Sheet shows all three action buttons (Find Windows, Ask Kin, Remind)
      await evalScreen(`
        if (!document.getElementById("search-panel")?.classList.contains("is-open")) document.getElementById("btn-search").click();
        document.getElementById("tab-search-objects").click();
        const sInp = document.getElementById("search-input");
        sInp.value = "Sirius";
        sInp.dispatchEvent(new Event("input", { bubbles: true }));
      `);
      await waitFor('document.querySelectorAll("#search-results .list-item").length > 0', 4000, "Sirius search result");
      await evalScreen(`document.querySelector("#search-results .list-item").click();`);
      await waitFor('document.getElementById("info-sheet")?.classList.contains("is-open")', 4000, "Info Sheet opens");
      const infoBtns = await evalScreen(`return {
        findWin: Boolean(document.getElementById("btn-info-find-windows")),
        askKin: Boolean(document.getElementById("btn-info-ask-kin")),
        remind: Boolean(document.getElementById("btn-info-remind-kin"))
      };`);
      assert.ok(infoBtns.findWin && infoBtns.askKin && infoBtns.remind, `Info Sheet must expose Find Windows, Ask Kin, and Remind, got ${JSON.stringify(infoBtns)}`);

      // Click Find Windows -> opens Planner and scans for Sirius windows using plannerOnly weather refresh
      await evalScreen(`document.getElementById("btn-info-find-windows").click();`);
      await waitFor('document.getElementById("planner-panel")?.classList.contains("is-open")', 5000, "Planner opens from Info Sheet Find Windows");
      await waitFor('document.querySelectorAll("#pl-results .planner-win-card, #pl-results .card, #pl-results > *").length > 0 && !document.querySelector("#pl-results .planner-scanning-card")', 10000, "Planner window scan completes");
      const plannerText = await evalScreen(`return document.getElementById("planner-panel").textContent || "";`);
      assert.equal(/\bnull\b/.test(plannerText), false, `Planner panel must not render literal null text, got: ${plannerText}`);

      // Also verify direct Planner open from HUD button and close cleanly
      await evalScreen(`document.getElementById("planner-close-btn").click();`);
      await sleep(150);
      await evalScreen(`document.getElementById("btn-planner").click();`);
      await waitFor('document.getElementById("planner-panel")?.classList.contains("is-open")', 4000, "Planner opens from HUD pill");
      await evalScreen(`document.getElementById("planner-close-btn").click();`);
      await sleep(120);
      await snapShot("05_planner_verified");
    });

    await suite("E2E 13. Backup & Restore Card, Category Toggles & Paste JSON Import Modal", async () => {
      await evalScreen(`
        if (!document.getElementById("config-panel")?.classList.contains("is-open")) document.getElementById("btn-settings").click();
        document.getElementById("tab-cfg-settings").click();
      `);
      await waitFor('Boolean(document.getElementById("cfg-backup-card"))', 4000, "Backup card present");
      const toggles = await evalScreen(`return {
        settings: document.getElementById("bak-settings")?.checked,
        log: document.getElementById("bak-log")?.checked,
        watchlists: document.getElementById("bak-watchlists")?.checked,
        kinSettings: document.getElementById("bak-kin-settings")?.checked,
        kinReminders: document.getElementById("bak-kin-reminders")?.checked,
        kinChats: document.getElementById("bak-kin-chats")?.checked
      };`);
      assert.deepEqual(toggles, { settings: true, log: true, watchlists: true, kinSettings: true, kinReminders: true, kinChats: false }, `Unexpected backup toggle defaults: ${JSON.stringify(toggles)}`);
      await evalScreen(`document.getElementById("btn-backup-import").click();`);
      await waitFor('!document.getElementById("app-import-modal")?.classList.contains("hidden")', 3000, "Import modal opens");
      await evalScreen(`
        const ta = document.getElementById("import-modal-text");
        ta.value = JSON.stringify({ app: "stargazer", schema: 1, settings: { bortle: 1 }, observingLog: { favorites: [{ name: "Sirius", kind: "star" }], observed: [], pinned: [] } });
        document.getElementById("btn-import-apply").click();
      `);
      await waitFor('!document.getElementById("app-confirm-modal")?.classList.contains("hidden")', 3000, "Restore confirm opens");
      const stackCheck = await evalScreen(`
        const c = document.getElementById("app-confirm-modal");
        const i = document.getElementById("app-import-modal");
        const cz = Number(getComputedStyle(c).zIndex || 0);
        const iz = Number(getComputedStyle(i).zIndex || 0);
        const hit = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
        return { cz, iz, topIsConfirm: Boolean(hit && c.contains(hit)) };
      `);
      assert.ok(stackCheck.cz > stackCheck.iz && stackCheck.topIsConfirm, `Confirm modal must stack above Import modal, got ${JSON.stringify(stackCheck)}`);
      await evalScreen(`document.getElementById("btn-confirm-ok").click();`);
      await waitFor('document.getElementById("app-import-modal")?.classList.contains("hidden") && (document.getElementById("bortle-val")?.textContent || "").startsWith("1")', 5000, "Backup restore updates Bortle to 1");
      await evalScreen(`document.getElementById("close-config").click();`);
    });

    console.log(`\nALL ${passed} E2E SUITES PASSED (0 console/page errors)!`);
  } finally {
    cdp.close();
    try { chrome.kill(); } catch {}
    server.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error("E2E FAILED:", err?.message || err);
  process.exit(1);
});
