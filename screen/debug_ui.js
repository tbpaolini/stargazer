/**
 * @file Hidden in-app Debug & AI Rate Limiter UI mounted inside the Help window (7 clicks on `?` within 15s).
 * Built strictly with DOM nodes and `textContent` (no HTML string injection) and styled for Night Vision mode.
 */
import { isEmbeddedInKindroid, readKinJson, writeKinFile, submitMailboxJob } from "./kin_bridge.js";
import { mk, mkOpt } from "./shared_utils.js";

export const DEBUG_CATEGORIES = [
 "kin_ask", "kin_tell", "kin_flash", "kin_mid", "chat_summary", "kin_avatar",
 "errors", "rate_limiter", "mailbox", "wake_scheduler", "kin_actions",
 "reminders", "packs", "weather", "events"
];

const AI_ONLY_CATS = ["kin_ask", "kin_tell", "kin_flash", "kin_mid", "chat_summary", "kin_avatar", "errors", "rate_limiter"];
const DEBUG_CONFIG_PATH = "state/debug_config.json";
const AI_GUARD_PATH = "state/ai_rate_limit.json";
const DEBUG_INDEX_PATH = "debug_logs/index.json";

const DEFAULT_CFG = {
 enabled: false,
 detail_level: "full",
 include_raw_payloads: true,
 max_files: 40,
 max_payload_chars: 16000,
 categories: [...DEBUG_CATEGORIES]
};

const DEFAULT_LIMITS = {
 perRun: { autoAi: 4, autoTell: 6, interactiveAi: 4, interactiveTell: 4 },
 auto: {
  globalHour: 6, globalDay: 24,
  kin_flash: { hour: 4, day: 16 },
  kin_mid: { hour: 2, day: 8 },
  kin_tell: { hour: 6, day: 24 },
  kin_ask: { hour: 0, day: 0 }
 },
 interactive: {
  globalHour: 30, globalDay: 150,
  kin_flash: { hour: 25, day: 120 },
  kin_mid: { hour: 12, day: 60 },
  kin_ask: { hour: 15, day: 75 },
  kin_tell: { hour: 15, day: 75 }
 },
 circuitBreaker: { maxConsecutiveFailures: 3, cooldownMs: 30 * 60000, creditsCooldownMs: 60 * 60000 }
};

function mergeLimits(raw) {
 const r = raw && typeof raw === "object" ? raw : {};
 const out = JSON.parse(JSON.stringify(DEFAULT_LIMITS));
 if (r.perRun) Object.assign(out.perRun, r.perRun);
 for (const mode of ["auto", "interactive"]) {
  if (r[mode]) {
   if (Number.isFinite(Number(r[mode].globalHour))) out[mode].globalHour = Number(r[mode].globalHour);
   if (Number.isFinite(Number(r[mode].globalDay))) out[mode].globalDay = Number(r[mode].globalDay);
   for (const k of ["kin_flash", "kin_mid", "kin_tell", "kin_ask"]) {
    if (r[mode][k]) Object.assign(out[mode][k], r[mode][k]);
   }
  }
 }
 if (r.circuitBreaker) Object.assign(out.circuitBreaker, r.circuitBreaker);
 return out;
}

function countWindow(events, mode, type, windowMs, nowMs) {
 let n = 0;
 for (const e of events || []) {
  if (!e || nowMs - Number(e.t || 0) > windowMs) continue;
  if (mode && e.m !== mode) continue;
  if (type && e.k !== type) continue;
  n++;
 }
 return n;
}

/**
 * Create the interactive Debug Logging & AI Rate Limiter pane mounted inside `#help-window`.
 * @param {object} opts Dependencies (`host`, `onBack`).
 * @returns {{el: HTMLElement, refresh: () => Promise<void>}} Debug pane controller.
 */
export function createDebugPane({ host, onBack }) {
 let activeSubTab = "config";
 let cfg = { ...DEFAULT_CFG, categories: [...DEBUG_CATEGORIES] };
 let guardState = null;
 let logIndex = [];
 let filterCat = "all";
 const selectedLogs = new Set();
 const expandedPayloads = new Map();
 let statusTimer = null;

 const root = mk("div", "dbg-pane hidden");

 // Top navigation strip
 const head = mk("div", "dbg-subhead");
 const backBtn = mk("button", "mini-btn", "← Back to Help");
 backBtn.type = "button";
 backBtn.addEventListener("click", () => onBack?.());
 const statusEl = mk("span", "kin-opt-status");
 statusEl.setAttribute("aria-live", "polite");
 const refreshBtn = mk("button", "mini-btn", "↻ Refresh");
 refreshBtn.type = "button";
 head.append(backBtn, statusEl, refreshBtn);

 // Sub-tabs
 const tabs = mk("div", "tab-bar");
 const tabBtns = {};
 for (const [id, label] of [["config", "Config"], ["guard", "AI Guard"], ["logs", "Logs"]]) {
  const b = mk("button", `tab-btn${id === activeSubTab ? " active" : ""}`, label);
  b.type = "button";
  b.addEventListener("click", () => { activeSubTab = id; renderSubTab(); });
  tabBtns[id] = b;
  tabs.appendChild(b);
 }

 const body = mk("div", "dbg-body");
 root.append(head, tabs, body);

 function setStatus(state, text) {
  if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
  statusEl.textContent = text || "";
  statusEl.classList.remove("is-saving", "is-saved", "is-error");
  if (state === "saving") statusEl.classList.add("is-saving");
  else if (state === "saved") {
   statusEl.classList.add("is-saved");
   statusTimer = setTimeout(() => { statusEl.textContent = ""; statusEl.classList.remove("is-saved"); }, 2400);
  } else if (state === "error") statusEl.classList.add("is-error");
 }

 async function persistConfig() {
  setStatus("saving", "Saving...");
  try {
   if (isEmbeddedInKindroid()) {
    const ok = await writeKinFile(DEBUG_CONFIG_PATH, cfg);
    if (!ok) throw new Error("Write failed");
   }
   setStatus("saved", "Saved!");
  } catch (err) {
   setStatus("error", "Save failed");
   host?.showToast?.(`Could not save debug config: ${err.message}`);
  }
 }

 function renderConfigTab() {
  body.replaceChildren();
  const card1 = mk("section", "card");
  card1.appendChild(mk("h3", null, "Disk Debug Logging"));
  if (!isEmbeddedInKindroid()) {
   card1.appendChild(mk("div", "kin-warn mb-8", "Standalone mode: changes stay in memory; connect inside Kindroid to persist logs to kin files."));
  }

  const enLbl = mk("label", "toggle mb-8");
  const enChk = document.createElement("input");
  enChk.type = "checkbox";
  enChk.checked = Boolean(cfg.enabled);
  enChk.addEventListener("change", () => { cfg.enabled = enChk.checked; persistConfig(); });
  enLbl.append(enChk, document.createTextNode(" Enable disk debug logging"));
  card1.appendChild(enLbl);

  const rawLbl = mk("label", "toggle mb-8");
  const rawChk = document.createElement("input");
  rawChk.type = "checkbox";
  rawChk.checked = cfg.include_raw_payloads !== false;
  rawChk.addEventListener("change", () => { cfg.include_raw_payloads = rawChk.checked; persistConfig(); });
  rawLbl.append(rawChk, document.createTextNode(" Include raw prompts & payloads"));
  card1.appendChild(rawLbl);

  const row1 = mk("div", "coord-row mb-8");
  const detField = mk("label", "kin-rem-field");
  detField.appendChild(mk("span", "muted-small", "Detail Level"));
  const detSel = mk("select", "input-dark input-compact");
  for (const lv of ["minimal", "standard", "full"]) detSel.appendChild(mkOpt(lv, lv));
  detSel.value = cfg.detail_level || "full";
  detSel.addEventListener("change", () => { cfg.detail_level = detSel.value; persistConfig(); });
  detField.appendChild(detSel);

  const mfField = mk("label", "kin-rem-field");
  mfField.appendChild(mk("span", "muted-small", "Max Files (5–200)"));
  const mfInp = mk("input", "input-dark input-compact");
  mfInp.type = "number"; mfInp.min = "5"; mfInp.max = "200"; mfInp.value = String(cfg.max_files || 40);
  mfInp.addEventListener("change", () => {
   cfg.max_files = Math.max(5, Math.min(200, Math.round(Number(mfInp.value) || 40)));
   mfInp.value = String(cfg.max_files);
   persistConfig();
  });
  mfField.appendChild(mfInp);

  const mpField = mk("label", "kin-rem-field");
  mpField.appendChild(mk("span", "muted-small", "Max Payload Chars"));
  const mpInp = mk("input", "input-dark input-compact");
  mpInp.type = "number"; mpInp.min = "500"; mpInp.max = "64000"; mpInp.step = "500"; mpInp.value = String(cfg.max_payload_chars || 16000);
  mpInp.addEventListener("change", () => {
   cfg.max_payload_chars = Math.max(500, Math.min(64000, Math.round(Number(mpInp.value) || 16000)));
   mpInp.value = String(cfg.max_payload_chars);
   persistConfig();
  });
  mpField.appendChild(mpInp);

  row1.append(detField, mfField, mpField);
  card1.appendChild(row1);
  body.appendChild(card1);

  // Categories card
  const card2 = mk("section", "card");
  card2.appendChild(mk("h3", null, "Tracked Categories"));
  card2.appendChild(mk("div", "muted-small mb-8", "Toggling a category off stops future writes only—existing logs remain until deleted or rotated."));
  const quickRow = mk("div", "btn-row mb-8");
  for (const [lbl, list] of [["All", DEBUG_CATEGORIES], ["AI + Errors", AI_ONLY_CATS], ["None", []]]) {
   const qb = mk("button", "mini-btn", lbl);
   qb.type = "button";
   qb.addEventListener("click", () => {
    cfg.categories = [...list];
    renderConfigTab();
    persistConfig();
   });
   quickRow.appendChild(qb);
  }
  card2.appendChild(quickRow);

  const grid = mk("div", "toggle-grid");
  const activeSet = new Set(cfg.categories || []);
  for (const cat of DEBUG_CATEGORIES) {
   const lbl = mk("label", "toggle");
   const chk = document.createElement("input");
   chk.type = "checkbox";
   chk.checked = activeSet.has(cat);
   chk.addEventListener("change", () => {
    const s = new Set(cfg.categories || []);
    if (chk.checked) s.add(cat); else s.delete(cat);
    cfg.categories = [...s];
    persistConfig();
   });
   lbl.append(chk, document.createTextNode(` ${cat}`));
   grid.appendChild(lbl);
  }
  card2.appendChild(grid);
  body.appendChild(card2);
 }

 function renderGuardTab() {
  body.replaceChildren();
  const nowMs = Date.now();
  const limits = mergeLimits(guardState?.limits);
  const events = Array.isArray(guardState?.events) ? guardState.events : [];
  const br = guardState?.breaker || {};
  const openMs = Math.max(0, Number(br.openUntilMs || 0) - nowMs);

  const statCard = mk("section", "card");
  statCard.appendChild(mk("h3", null, "Circuit Breaker & Live Usage"));
  const badgeRow = mk("div", "badge-row mb-8");
  const brBadge = mk("span", `badge${openMs > 0 ? "" : " muted"}`, openMs > 0 ? `OPEN (${Math.ceil(openMs / 60000)}m left)` : "Closed (Healthy)");
  const failBadge = mk("span", "badge muted", `Consecutive fails: ${br.consecutiveFailures || 0}`);
  badgeRow.append(brBadge, failBadge);
  statCard.appendChild(badgeRow);
  if (br.reason) statCard.appendChild(mk("div", "kin-warn mb-8", `Last breaker reason: ${br.reason}`));

  const usageGrid = mk("div", "spec-grid mb-8");
  const rows = [
   ["Auto Global (1h/24h)", `${countWindow(events, "auto", null, 3600000, nowMs)}/${limits.auto.globalHour} • ${countWindow(events, "auto", null, 86400000, nowMs)}/${limits.auto.globalDay}`],
   ["Interactive (1h/24h)", `${countWindow(events, "interactive", null, 3600000, nowMs)}/${limits.interactive.globalHour} • ${countWindow(events, "interactive", null, 86400000, nowMs)}/${limits.interactive.globalDay}`],
   ["kin_flash (1h A/I)", `${countWindow(events, "auto", "kin_flash", 3600000, nowMs)} / ${countWindow(events, "interactive", "kin_flash", 3600000, nowMs)}`],
   ["kin_mid (1h A/I)", `${countWindow(events, "auto", "kin_mid", 3600000, nowMs)} / ${countWindow(events, "interactive", "kin_mid", 3600000, nowMs)}`],
   ["kin_tell (1h A/I)", `${countWindow(events, "auto", "kin_tell", 3600000, nowMs)} / ${countWindow(events, "interactive", "kin_tell", 3600000, nowMs)}`],
   ["kin_ask (1h A/I)", `${countWindow(events, "auto", "kin_ask", 3600000, nowMs)} / ${countWindow(events, "interactive", "kin_ask", 3600000, nowMs)}`]
  ];
  for (const [k, v] of rows) {
   const cell = mk("div", "spec-cell");
   cell.append(mk("div", "spec-label", k), mk("div", "spec-val", v));
   usageGrid.appendChild(cell);
  }
  statCard.appendChild(usageGrid);

  const actRow = mk("div", "btn-row");
  const resetBrBtn = mk("button", "mini-btn accent", "Reset Breaker");
  resetBrBtn.type = "button";
  resetBrBtn.addEventListener("click", async () => {
   setStatus("saving", "Resetting...");
   try {
    if (isEmbeddedInKindroid()) await submitMailboxJob("debug_reset_ai_guard", { resetBreaker: true, resetCounters: false });
    await refresh();
    setStatus("saved", "Breaker reset!");
   } catch (err) { setStatus("error", "Reset failed"); host?.showToast?.(err.message); }
  });
  const resetAllBtn = mk("button", "mini-btn danger", "Reset Counters & Breaker");
  resetAllBtn.type = "button";
  resetAllBtn.addEventListener("click", async () => {
   const ok = await host?.showConfirmDialog?.({
    title: "Reset AI Rate Limiter",
    message: "Clear all sliding-window AI call counters and reset the circuit breaker?",
    confirmLabel: "Reset All",
    danger: true
   });
   if (!ok) return;
   setStatus("saving", "Resetting...");
   try {
    if (isEmbeddedInKindroid()) await submitMailboxJob("debug_reset_ai_guard", { resetBreaker: true, resetCounters: true });
    await refresh();
    setStatus("saved", "Reset!");
   } catch (err) { setStatus("error", "Reset failed"); host?.showToast?.(err.message); }
  });
  actRow.append(resetBrBtn, resetAllBtn);
  statCard.appendChild(actRow);
  body.appendChild(statCard);

  // Editable Limits Card
  const limCard = mk("section", "card");
  limCard.appendChild(mk("h3", null, "Rate Limit Caps"));
  const inputs = {};
  const addNumRow = (title, defs) => {
   limCard.appendChild(mk("div", "muted-small mb-8", title));
   const r = mk("div", "coord-row mb-8");
   for (const [key, lbl, val, max] of defs) {
    const f = mk("label", "kin-rem-field");
    f.appendChild(mk("span", "muted-small", lbl));
    const inp = mk("input", "input-dark input-compact");
    inp.type = "number"; inp.min = "0"; inp.max = String(max); inp.value = String(val);
    inputs[key] = inp;
    f.appendChild(inp);
    r.appendChild(f);
   }
   limCard.appendChild(r);
  };
  addNumRow("Global Caps (Automated vs Interactive)", [
   ["autoH1", "Auto / 1h", limits.auto.globalHour, 500],
   ["autoH24", "Auto / 24h", limits.auto.globalDay, 2000],
   ["intH1", "User / 1h", limits.interactive.globalHour, 500],
   ["intH24", "User / 24h", limits.interactive.globalDay, 2000]
  ]);
  addNumRow("Circuit Breaker Thresholds", [
   ["brFail", "Fail Streak", limits.circuitBreaker.maxConsecutiveFailures, 20],
   ["brCool", "Cooldown (m)", Math.round(limits.circuitBreaker.cooldownMs / 60000), 720],
   ["br402", "402 Cool (m)", Math.round(limits.circuitBreaker.creditsCooldownMs / 60000), 1440]
  ]);
  const saveLimBtn = mk("button", "mini-btn accent", "Save Limits");
  saveLimBtn.type = "button";
  saveLimBtn.addEventListener("click", async () => {
   const next = mergeLimits(limits);
   next.auto.globalHour = Math.max(0, Number(inputs.autoH1.value) || 0);
   next.auto.globalDay = Math.max(0, Number(inputs.autoH24.value) || 0);
   next.interactive.globalHour = Math.max(0, Number(inputs.intH1.value) || 0);
   next.interactive.globalDay = Math.max(0, Number(inputs.intH24.value) || 0);
   next.circuitBreaker.maxConsecutiveFailures = Math.max(1, Number(inputs.brFail.value) || 3);
   next.circuitBreaker.cooldownMs = Math.max(1, Number(inputs.brCool.value) || 30) * 60000;
   next.circuitBreaker.creditsCooldownMs = Math.max(5, Number(inputs.br402.value) || 60) * 60000;
   setStatus("saving", "Saving...");
   try {
    if (isEmbeddedInKindroid()) {
     await submitMailboxJob("debug_update_ai_limits", { limits: next });
    } else {
     guardState = { ...(guardState || {}), limits: next };
    }
    await refresh();
    setStatus("saved", "Saved!");
   } catch (err) { setStatus("error", "Save failed"); host?.showToast?.(err.message); }
  });
  limCard.appendChild(saveLimBtn);
  body.appendChild(limCard);
 }

 function renderLogsTab() {
  body.replaceChildren();
  const ctrl = mk("div", "coord-row mb-8");
  const sel = mk("select", "input-dark input-compact");
  sel.appendChild(mkOpt("all", `All categories (${logIndex.length})`));
  for (const c of DEBUG_CATEGORIES) sel.appendChild(mkOpt(c, c));
  sel.value = filterCat;
  sel.addEventListener("change", () => { filterCat = sel.value; renderLogsTab(); });

  const filtered = filterCat === "all"
   ? logIndex
   : logIndex.filter((e) => Array.isArray(e.categories) ? e.categories.includes(filterCat) : e.category === filterCat);

  const delSelBtn = mk("button", "mini-btn danger", `Delete (${selectedLogs.size})`);
  delSelBtn.type = "button";
  delSelBtn.disabled = selectedLogs.size === 0;
  delSelBtn.addEventListener("click", async () => {
   const paths = [...selectedLogs];
   const ok = await host?.showConfirmDialog?.({
    title: "Delete Selected Logs",
    message: `Permanently delete ${paths.length} debug log file${paths.length === 1 ? "" : "s"}?`,
    confirmLabel: `Delete ${paths.length}`,
    danger: true
   });
   if (!ok) return;
   setStatus("saving", "Deleting...");
   try {
    if (isEmbeddedInKindroid()) await submitMailboxJob("debug_delete_logs", { ids: paths, all: false });
    else logIndex = logIndex.filter((x) => !selectedLogs.has(x.file_path));
    selectedLogs.clear();
    await refresh();
    setStatus("saved", "Deleted!");
   } catch (err) { setStatus("error", "Delete failed"); host?.showToast?.(err.message); }
  });

  const delAllBtn = mk("button", "mini-btn danger", "Delete All");
  delAllBtn.type = "button";
  delAllBtn.disabled = logIndex.length === 0;
  delAllBtn.addEventListener("click", async () => {
   const ok = await host?.showConfirmDialog?.({
    title: "Delete All Debug Logs",
    message: `Permanently delete all ${logIndex.length} stored debug logs?`,
    confirmLabel: "Delete All",
    danger: true
   });
   if (!ok) return;
   setStatus("saving", "Deleting...");
   try {
    if (isEmbeddedInKindroid()) await submitMailboxJob("debug_delete_logs", { all: true });
    else logIndex = [];
    selectedLogs.clear();
    expandedPayloads.clear();
    await refresh();
    setStatus("saved", "Deleted!");
   } catch (err) { setStatus("error", "Delete failed"); host?.showToast?.(err.message); }
  });
  ctrl.append(sel, delSelBtn, delAllBtn);
  body.appendChild(ctrl);

  if (!filtered.length) {
   body.appendChild(mk("div", "muted-small", "No debug logs recorded yet. Enable logging in Config to start capturing events."));
   return;
  }

  const list = mk("div", "list-stack");
  for (const entry of filtered) {
   const fp = entry.file_path;
   const card = mk("div", "dbg-log-card");
   const top = mk("div", "dbg-log-top");
   const cb = document.createElement("input");
   cb.type = "checkbox";
   cb.checked = selectedLogs.has(fp);
   cb.addEventListener("click", (ev) => ev.stopPropagation());
   cb.addEventListener("change", () => {
    if (cb.checked) selectedLogs.add(fp); else selectedLogs.delete(fp);
    renderLogsTab();
   });
   const tsStr = entry.ts ? new Date(entry.ts).toLocaleString() : "";
   const catsStr = (Array.isArray(entry.categories) ? entry.categories : [entry.category]).filter(Boolean).join(", ");
   const info = mk("div", "dbg-log-meta");
   info.append(
    mk("strong", null, `${entry.event || "event"}`),
    mk("div", "muted-small", `${catsStr} • ${tsStr}${entry.status ? ` • ${entry.status}` : ""}`)
   );
   const toggleBtn = mk("button", "mini-btn", expandedPayloads.has(fp) ? "Hide" : "Inspect");
   toggleBtn.type = "button";
   toggleBtn.addEventListener("click", async () => {
    if (expandedPayloads.has(fp)) {
     expandedPayloads.delete(fp);
     renderLogsTab();
     return;
    }
    toggleBtn.disabled = true;
    toggleBtn.textContent = "Loading…";
    try {
     const rd = await readKinJson(fp, 6000);
     expandedPayloads.set(fp, rd.ok && rd.data ? JSON.stringify(rd.data, null, 2) : (rd.error || "Unable to read log file."));
    } catch (err) {
     expandedPayloads.set(fp, err.message);
    }
    renderLogsTab();
   });
   top.append(cb, info, toggleBtn);
   card.appendChild(top);
   if (expandedPayloads.has(fp)) {
    const pre = mk("pre", "dbg-pre", expandedPayloads.get(fp));
    card.appendChild(pre);
   }
   list.appendChild(card);
  }
  body.appendChild(list);
 }

 function renderSubTab() {
  for (const [id, b] of Object.entries(tabBtns)) b.classList.toggle("active", id === activeSubTab);
  if (activeSubTab === "config") renderConfigTab();
  else if (activeSubTab === "guard") renderGuardTab();
  else renderLogsTab();
 }

 async function refresh() {
  if (isEmbeddedInKindroid()) {
   const [cfgRes, guardRes, idxRes] = await Promise.all([
    readKinJson(DEBUG_CONFIG_PATH, 5000).catch(() => ({ ok: false })),
    readKinJson(AI_GUARD_PATH, 5000).catch(() => ({ ok: false })),
    readKinJson(DEBUG_INDEX_PATH, 5000).catch(() => ({ ok: false }))
   ]);
   if (cfgRes?.ok && cfgRes.data && typeof cfgRes.data === "object") {
    cfg = { ...DEFAULT_CFG, ...cfgRes.data, categories: Array.isArray(cfgRes.data.categories) ? cfgRes.data.categories : [...DEBUG_CATEGORIES] };
   }
   if (guardRes?.ok && guardRes.data) guardState = guardRes.data;
   if (idxRes?.ok && Array.isArray(idxRes.data?.logs)) logIndex = idxRes.data.logs;
  }
  renderSubTab();
 }

 refreshBtn.addEventListener("click", () => refresh());
 return { el: root, refresh };
}
