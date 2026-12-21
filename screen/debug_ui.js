/** @file Hidden in-app Debug & AI Rate Limiter UI mounted inside the Help window (7 clicks on `?` within 15s); Built strictly with DOM nodes and `textContent` (no HTML str injection) and styled for Night Vision mode */
import { isEmbeddedInKindroid, readKinJson, writeKinFile, submitMailboxJob } from "./kin_bridge.js";
import { mk, mkOpt, setStatusBadge } from "./shared_utils.js";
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
 perRun: { autoAi: 8, autoTell: 6, interactiveAi: 4, interactiveTell: 4 },
 auto: {
 globalHour: 12, globalDay: 48,
 kin_flash: { hour: 10, day: 40 },
 kin_mid: { hour: 6, day: 24 },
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
function countWindow(events, mode, type, windowMs, nowMs, excludeTell = false) {
 let n = 0;
 for (const e of events || []) {
 if (!e || nowMs - Number(e.t || 0) > windowMs) continue;
 if (mode && e.m !== mode) continue;
 if (type && e.k !== type) continue;
 if (!type && excludeTell && e.k === "kin_tell") continue;
 n++;
 }
 return n;
}
/** Create the interactive Debug Logging & AI Rate Limiter pane mounted inside `#help-window` @param {obj} opts Dependencies (`host`, `onBack`) @returns {{el:HTMLElement,refresh:() => Promise<void>}} Debug pane controller */
export function createDebugPane({ host, onBack }) {
 let activeSubTab = "config";
 let cfg = { ...DEFAULT_CFG, categories: [...DEBUG_CATEGORIES] };
 let guardState = null;
 let logIndex = [];
 let filterCat = "all";
 const selectedLogs = new Set();
 const expandedPayloads = new Map();
 const statusTimers = new Map();
 let logsBusy = false;
 let guardBusy = false;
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
 const setStatus = (state, text) => setStatusBadge(statusEl, state, text, statusTimers, "dbg", 2400);
 async function persistConfig() {
 setStatus("saving", "Saving...");
 try {
	if (isEmbeddedInKindroid()) {
	try {
	 await submitMailboxJob("debug_set_config", { config: cfg });
	} catch {
	 const ok = await writeKinFile(DEBUG_CONFIG_PATH, cfg);
	 if (!ok) throw new Error("Write failed");
	}
	}
	setStatus("saved", "Saved!");
 } catch (err) {
	setStatus("error", "Save failed");
	host?.showToast?.(`Could not save debug config: ${err.message}`);
 }
 }
 const mkBtn = (cls, txt, onClick) => { const b = mk("button", cls, txt); b.type = "button"; if (onClick) b.addEventListener("click", onClick); return b; };
 const mkChk = (checked, label, cls, onChange) => {
	const l = mk("label", cls), c = document.createElement("input");
	c.type = "checkbox"; c.checked = checked;
	c.addEventListener("change", () => onChange(c.checked));
	l.append(c, document.createTextNode(label));
	return l;
 };
 const mkNumField = (lbl, val, min, max, step, onChange) => {
	const f = mk("label", "kin-rem-field"), i = mk("input", "input-dark input-compact");
	i.type = "number"; i.min = String(min); i.max = String(max); if (step) i.step = String(step); i.value = String(val);
	if (onChange) i.addEventListener("change", () => onChange(i));
	f.append(mk("span", "muted-small", lbl), i);
	return { f, i };
 };
 function renderConfigTab() {
 body.replaceChildren();
 const card1 = mk("section", "card");
 card1.appendChild(mk("h3", null, "Disk Debug Logging"));
 if (!isEmbeddedInKindroid()) {
	card1.appendChild(mk("div", "kin-warn mb-8", "Standalone mode: changes stay in memory; connect inside Kindroid to persist logs to kin files."));
 }
 card1.append(
	mkChk(Boolean(cfg.enabled), " Enable disk debug logging", "toggle mb-8", (v) => { cfg.enabled = v; persistConfig(); }),
	mkChk(cfg.include_raw_payloads !== false, " Include raw prompts & payloads", "toggle mb-8", (v) => { cfg.include_raw_payloads = v; persistConfig(); })
 );
 const row1 = mk("div", "coord-row mb-8");
 const detField = mk("label", "kin-rem-field");
 const detSel = mk("select", "input-dark input-compact");
 for (const lv of ["minimal", "standard", "full"]) detSel.appendChild(mkOpt(lv, lv));
 detSel.value = cfg.detail_level || "full";
 detSel.addEventListener("change", () => { cfg.detail_level = detSel.value; persistConfig(); });
 detField.append(mk("span", "muted-small", "Detail Level"), detSel);
 const mf = mkNumField("Max Files (5–200)", cfg.max_files || 40, 5, 200, null, (i) => {
	cfg.max_files = Math.max(5, Math.min(200, Math.round(Number(i.value) || 40)));
	i.value = String(cfg.max_files);
	persistConfig();
 });
 const mp = mkNumField("Max Payload Chars", cfg.max_payload_chars || 16000, 500, 64000, 500, (i) => {
	cfg.max_payload_chars = Math.max(500, Math.min(64000, Math.round(Number(i.value) || 16000)));
	i.value = String(cfg.max_payload_chars);
	persistConfig();
 });
 row1.append(detField, mf.f, mp.f);
 card1.appendChild(row1);
 body.appendChild(card1);
 const card2 = mk("section", "card");
 card2.append(
	mk("h3", null, "Tracked Categories"),
	mk("div", "muted-small mb-8", "Toggling a category off stops future writes only—existing logs remain until deleted or rotated.")
 );
 const quickRow = mk("div", "btn-row mb-8");
 for (const [lbl, list] of [["All", DEBUG_CATEGORIES], ["AI + Errors", AI_ONLY_CATS], ["None", []]]) {
	quickRow.appendChild(mkBtn("mini-btn", lbl, () => { cfg.categories = [...list]; renderConfigTab(); persistConfig(); }));
 }
 const grid = mk("div", "toggle-grid");
 const activeSet = new Set(cfg.categories || []);
 for (const cat of DEBUG_CATEGORIES) {
	grid.appendChild(mkChk(activeSet.has(cat), ` ${cat}`, "toggle", (v) => {
	const s = new Set(cfg.categories || []);
	if (v) s.add(cat); else s.delete(cat);
	cfg.categories = [...s];
	persistConfig();
	}));
 }
 card2.append(quickRow, grid);
 body.appendChild(card2);
 }
 function renderGuardTab() {
 body.replaceChildren();
 const nowMs = Date.now(), limits = mergeLimits(guardState?.limits), events = Array.isArray(guardState?.events) ? guardState.events : [], br = guardState?.breaker || {}, brs = guardState?.breakers || {};
 const openMs = Math.max(0, Number(br.openUntilMs || 0) - nowMs);
 const statCard = mk("section", "card");
 const badgeRow = mk("div", "badge-row mb-8");
 badgeRow.append(
	mk("span", `badge${openMs > 0 ? "" : " muted"}`, openMs > 0 ? `Global 402: OPEN (${Math.ceil(openMs / 60000)}m)` : "Global 402: OK")
 );
 const activeReasons = [];
 if (br.reason && openMs > 0) activeReasons.push(br.reason);
 for (const k of ["kin_flash", "kin_mid", "kin_tell", "kin_ask"]) {
	const mb = brs[k] || {};
	const mOpen = Math.max(0, Number(mb.openUntilMs || 0) - nowMs);
	if (mOpen > 0) {
	badgeRow.appendChild(mk("span", "badge", `${k}: OPEN (${Math.ceil(mOpen / 60000)}m)`));
	if (mb.reason) activeReasons.push(mb.reason);
	} else if ((mb.consecutiveFailures || 0) > 0) {
	badgeRow.appendChild(mk("span", "badge muted", `${k}: ${mb.consecutiveFailures} fail${mb.consecutiveFailures === 1 ? "" : "s"}`));
	}
 }
 statCard.append(mk("h3", null, "Circuit Breaker & Live Usage"), badgeRow);
 if (activeReasons.length) statCard.appendChild(mk("div", "kin-warn mb-8", `Breaker reason: ${activeReasons.join(" | ")}`));
 const usageGrid = mk("div", "spec-grid mb-8");
 const cw = (m, k, w, ex = false) => countWindow(events, m, k, w, nowMs, ex);
 const rows = [
	["Auto AI Global (1h/24h)", `${cw("auto", null, 3600000, true)}/${limits.auto.globalHour} • ${cw("auto", null, 86400000, true)}/${limits.auto.globalDay}`],
	["Interactive (1h/24h)", `${cw("interactive", null, 3600000)}/${limits.interactive.globalHour} • ${cw("interactive", null, 86400000)}/${limits.interactive.globalDay}`],
	...["kin_flash", "kin_mid", "kin_tell", "kin_ask"].map((k) => [`${k} (1h A/I)`, `${cw("auto", k, 3600000)} / ${cw("interactive", k, 3600000)}`])
 ];
 for (const [k, v] of rows) {
	const cell = mk("div", "spec-cell");
	cell.append(mk("div", "spec-label", k), mk("div", "spec-val", v));
	usageGrid.appendChild(cell);
 }
 const runReset = async (resetCounters, doneMsg) => {
	if (guardBusy) return;
	guardBusy = true;
	setStatus("saving", "Resetting...");
	host?.showToast?.(resetCounters ? "Resetting AI counters & breaker..." : "Resetting circuit breaker...");
	resetBrBtn.disabled = resetAllBtn.disabled = true;
	try {
	if (isEmbeddedInKindroid()) await submitMailboxJob("debug_reset_ai_guard", { resetBreaker: true, resetCounters });
	else if (guardState) {
	 guardState.breaker = { openUntilMs: 0, reason: "" };
	 guardState.breakers = {};
	 if (resetCounters) guardState.events = [];
	}
	await refresh();
	setStatus("saved", doneMsg);
	host?.showToast?.(doneMsg);
	} catch (err) { setStatus("error", "Reset failed"); host?.showToast?.(err.message); }
	finally { guardBusy = false; }
 };
 const actRow = mk("div", "btn-row");
 const resetBrBtn = mkBtn("mini-btn accent", "Reset Breaker", () => runReset(false, "Breaker reset!"));
 const resetAllBtn = mkBtn("mini-btn danger", "Reset Counters & Breaker", async () => {
	const ok = await host?.showConfirmDialog?.({ title: "Reset AI Rate Limiter", message: "Clear all sliding-window AI call counters and reset the circuit breaker?", confirmLabel: "Reset All", danger: true });
	if (ok) await runReset(true, "AI counters & breaker reset!");
 });
 resetBrBtn.disabled = resetAllBtn.disabled = guardBusy;
 actRow.append(resetBrBtn, resetAllBtn);
 statCard.append(usageGrid, actRow);
 body.appendChild(statCard);
 const limCard = mk("section", "card");
 limCard.appendChild(mk("h3", null, "Rate Limit Caps"));
 const inputs = {};
 const addNumRow = (title, defs) => {
	limCard.appendChild(mk("div", "muted-small mb-8", title));
	const r = mk("div", "coord-row mb-8");
	for (const [key, lbl, val, max] of defs) {
	const { f, i } = mkNumField(lbl, val, 0, max);
	inputs[key] = i;
	r.appendChild(f);
	}
	limCard.appendChild(r);
 };
 addNumRow("Global Caps (Automated vs Interactive)", [
	["autoH1", "Auto / 1h", limits.auto.globalHour, 500], ["autoH24", "Auto / 24h", limits.auto.globalDay, 2000],
	["intH1", "User / 1h", limits.interactive.globalHour, 500], ["intH24", "User / 24h", limits.interactive.globalDay, 2000]
 ]);
 addNumRow("Circuit Breaker Thresholds", [
	["brFail", "Fail Streak", limits.circuitBreaker.maxConsecutiveFailures, 20],
	["brCool", "Cooldown (m)", Math.round(limits.circuitBreaker.cooldownMs / 60000), 720],
	["br402", "402 Cool (m)", Math.round(limits.circuitBreaker.creditsCooldownMs / 60000), 1440]
 ]);
 limCard.appendChild(mkBtn("mini-btn accent", "Save Limits", async () => {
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
	if (isEmbeddedInKindroid()) await submitMailboxJob("debug_update_ai_limits", { limits: next });
	else guardState = { ...(guardState || {}), limits: next };
	await refresh();
	setStatus("saved", "Saved!");
	} catch (err) { setStatus("error", "Save failed"); host?.showToast?.(err.message); }
 }));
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
 const filtered = filterCat === "all" ? logIndex : logIndex.filter((e) => Array.isArray(e.categories) ? e.categories.includes(filterCat) : e.category === filterCat);
 const runDelete = async (all) => {
	if (logsBusy) return;
	const paths = all ? [] : [...selectedLogs];
	const count = all ? logIndex.length : paths.length;
	const ok = await host?.showConfirmDialog?.({
	title: all ? "Delete All Debug Logs" : "Delete Selected Logs",
	message: all ? `Permanently delete all ${count} stored debug logs?` : `Permanently delete ${count} debug log file${count === 1 ? "" : "s"}?`,
	confirmLabel: all ? "Delete All" : `Delete ${count}`,
	danger: true
	});
	if (!ok) return;
	logsBusy = true;
	setStatus("saving", "Deleting...");
	host?.showToast?.(all ? "Deleting all debug logs..." : `Deleting ${count} debug log${count === 1 ? "" : "s"}...`);
	renderLogsTab();
	try {
	if (isEmbeddedInKindroid()) await submitMailboxJob("debug_delete_logs", all ? { all: true } : { ids: paths, all: false });
	else logIndex = all ? [] : logIndex.filter((x) => !selectedLogs.has(x.file_path));
	if (all) expandedPayloads.clear();
	else for (const p of paths) expandedPayloads.delete(p);
	selectedLogs.clear();
	await refresh();
	setStatus("saved", "Deleted!");
	host?.showToast?.(all ? "All debug logs deleted." : `Deleted ${count} debug log${count === 1 ? "" : "s"}.`);
	} catch (err) { setStatus("error", "Delete failed"); host?.showToast?.(err.message); }
	finally { logsBusy = false; renderLogsTab(); }
 };
 const delSelBtn = mkBtn("mini-btn danger", logsBusy ? "Deleting..." : `Delete (${selectedLogs.size})`, () => runDelete(false));
 delSelBtn.disabled = logsBusy || selectedLogs.size === 0;
 const delAllBtn = mkBtn("mini-btn danger", logsBusy ? "Deleting..." : "Delete All", () => runDelete(true));
 delAllBtn.disabled = logsBusy || logIndex.length === 0;
 sel.disabled = logsBusy;
 ctrl.append(sel, delSelBtn, delAllBtn);
 body.appendChild(ctrl);
 if (!filtered.length) {
	body.appendChild(mk("div", "muted-small", "No debug logs recorded yet. Enable logging in Config to start capturing events."));
	return;
 }
 const listWrap = mk("div", "kin-rem-list-wrap");
 if (logsBusy) {
	const ov = mk("div", "kin-list-busy-overlay");
	ov.append(mk("span", "kin-spinner"), mk("span", null, "Deleting debug logs..."));
	listWrap.appendChild(ov);
 }
 const list = mk("div", "list-stack");
 for (const entry of filtered) {
	const fp = entry.file_path, card = mk("div", "dbg-log-card"), top = mk("div", "dbg-log-top");
	const cb = document.createElement("input");
	cb.type = "checkbox"; cb.checked = selectedLogs.has(fp); cb.disabled = logsBusy;
	cb.addEventListener("click", (ev) => ev.stopPropagation());
	cb.addEventListener("change", () => { if (cb.checked) selectedLogs.add(fp); else selectedLogs.delete(fp); renderLogsTab(); });
	const tsStr = entry.ts ? new Date(entry.ts).toLocaleString() : "";
	const catsStr = (Array.isArray(entry.categories) ? entry.categories : [entry.category]).filter(Boolean).join(", ");
	const info = mk("div", "dbg-log-meta");
	info.append(mk("strong", null, `${entry.event || "event"}`), mk("div", "muted-small", `${catsStr} • ${tsStr}${entry.status ? ` • ${entry.status}` : ""}`));
	const toggleBtn = mkBtn("mini-btn", expandedPayloads.has(fp) ? "Hide" : "Inspect", async () => {
	if (expandedPayloads.has(fp)) { expandedPayloads.delete(fp); renderLogsTab(); return; }
	toggleBtn.disabled = true; toggleBtn.textContent = "Loading…";
	try {
	 const rd = await readKinJson(fp, 6000);
	 expandedPayloads.set(fp, rd.ok && rd.data ? JSON.stringify(rd.data, null, 2) : (rd.error || "Unable to read log file."));
	} catch (err) { expandedPayloads.set(fp, err.message); }
	renderLogsTab();
	});
	toggleBtn.disabled = logsBusy;
	top.append(cb, info, toggleBtn);
	card.appendChild(top);
	if (expandedPayloads.has(fp)) card.appendChild(mk("pre", "dbg-pre", expandedPayloads.get(fp)));
	list.appendChild(card);
 }
 listWrap.appendChild(list);
 body.appendChild(listWrap);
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
