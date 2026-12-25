/** @file Hidden in-app Debug & AI Rate Limiter UI mounted inside the Help window (7 clicks on `?` within 15s); Built strictly with DOM nodes and `textContent` (no HTML str injection) and styled for Night Vision mode */
import { isEmbeddedInKindroid, readKinJson, writeKinFile, submitMailboxJob } from "./kin_bridge.js";
import { t, onI18nChange } from "./i18n.js";
import { mk, mkOpt, el, mkBtn, mkField, setStatusBadge } from "./shared_utils.js";
export const DEBUG_CATEGORIES = [
	"kin_ask", "kin_tell", "kin_flash", "kin_mid", "chat_summary", "kin_avatar",
	"errors", "rate_limiter", "mailbox", "wake_scheduler", "kin_actions",
	"reminders", "packs", "weather", "events"
];
const AI_ONLY_CATS = ["kin_ask", "kin_tell", "kin_flash", "kin_mid", "chat_summary", "kin_avatar", "errors", "rate_limiter"];
const DEBUG_CONFIG_PATH = "state/debug_config.json", AI_GUARD_PATH = "state/ai_rate_limit.json", DEBUG_INDEX_PATH = "debug_logs/index.json";
const DEFAULT_CFG = { enabled: false, detail_level: "full", include_raw_payloads: true, max_files: 40, max_payload_chars: 16000, categories: [...DEBUG_CATEGORIES] };
const DEFAULT_LIMITS = {
	perRun: { autoAi: 8, autoTell: 6, interactiveAi: 4, interactiveTell: 4 },
	auto: { globalHour: 12, globalDay: 48, kin_flash: { hour: 10, day: 40 }, kin_mid: { hour: 6, day: 24 }, kin_tell: { hour: 6, day: 24 }, kin_ask: { hour: 0, day: 0 } },
	interactive: { globalHour: 30, globalDay: 150, kin_flash: { hour: 25, day: 120 }, kin_mid: { hour: 12, day: 60 }, kin_ask: { hour: 15, day: 75 }, kin_tell: { hour: 15, day: 75 } },
	circuitBreaker: { maxConsecutiveFailures: 3, cooldownMs: 30 * 60000, creditsCooldownMs: 60 * 60000 }
};
/** Merge Limits @param {*} raw @returns {*} */
function mergeLimits(raw) {
	const r = raw && typeof raw === "object" ? raw : {}, out = JSON.parse(JSON.stringify(DEFAULT_LIMITS));
	if (r.perRun) Object.assign(out.perRun, r.perRun);
	for (const mode of ["auto", "interactive"]) {
		if (!r[mode]) continue;
		if (Number.isFinite(Number(r[mode].globalHour))) out[mode].globalHour = Number(r[mode].globalHour);
		if (Number.isFinite(Number(r[mode].globalDay))) out[mode].globalDay = Number(r[mode].globalDay);
		for (const k of ["kin_flash", "kin_mid", "kin_tell", "kin_ask"]) if (r[mode][k]) Object.assign(out[mode][k], r[mode][k]);
	}
	if (r.circuitBreaker) Object.assign(out.circuitBreaker, r.circuitBreaker);
	return out;
}
/** Count Window @param {*} events @param {*} mode @param {*} type @param {*} windowMs @param {*} nowMs @param {*} excludeTell @returns {*} */
function countWindow(events, mode, type, windowMs, nowMs, excludeTell = false) {
	let n = 0;
	for (const e of events || []) {
		if (!e || nowMs - Number(e.t || 0) > windowMs || (mode && e.m !== mode) || (type && e.k !== type) || (!type && excludeTell && e.k === "kin_tell")) continue;
		n++;
	}
	return n;
}
/** Create the interactive Debug Logging & AI Rate Limiter pane mounted inside `#help-window` @param {obj} opts Dependencies (`host`, `onBack`) @returns {{el:HTMLElement,refresh:() => Promise<void>}} Debug pane controller */
export function createDebugPane({ host, onBack }) {
	let activeSubTab = "config", cfg = { ...DEFAULT_CFG, categories: [...DEBUG_CATEGORIES] }, guardState = null, logIndex = [], filterCat = "all", logsBusy = false, guardBusy = false;
	const selectedLogs = new Set(), expandedPayloads = new Map(), statusTimers = new Map();
	const statusEl = el("span", { class: "kin-opt-status", "aria-live": "polite" });
	const refreshBtn = mkBtn("mini-btn", t("debug.refresh"), () => refresh());
	const tabBtns = {};
	const tabs = el("div", { class: "tab-bar" }, [["config", t("debug.tab_config")], ["guard", t("debug.tab_guard")], ["logs", t("debug.tab_logs")]].map(([id, label]) => (tabBtns[id] = mkBtn(`tab-btn${id === activeSubTab ? " active" : ""}`, label, () => { activeSubTab = id; renderSubTab(); }))));
	const body = mk("div", "dbg-body");
	const backBtn = mkBtn("mini-btn", t("debug.back_help"), () => onBack?.());
	const root = el("div", { class: "dbg-pane hidden" }, el("div", { class: "dbg-subhead" }, backBtn, statusEl, refreshBtn), tabs, body);
	const setStatus = (state, text) => setStatusBadge(statusEl, state, text, statusTimers, "dbg", 2400);
	async function persistConfig() {
		setStatus("saving", t("debug.saving"));
		try {
			if (isEmbeddedInKindroid()) {
				try { await submitMailboxJob("debug_set_config", { config: cfg }); }
				catch { if (!(await writeKinFile(DEBUG_CONFIG_PATH, cfg))) throw new Error("Write failed"); }
			}
			setStatus("saved", t("debug.saved"));
		} catch (err) { setStatus("error", t("debug.save_failed")); host?.showToast?.(`Could not save debug config: ${err.message}`); }
	}
	const mkChk = (checked, label, cls, onChange) => {
		const c = el("input", { type: "checkbox", checked });
		c.addEventListener("change", () => onChange(c.checked));
		return el("label", { class: cls }, c, label);
	};
	const mkNumField = (lbl, val, min, max, step, onChange) => {
		const i = el("input", { type: "number", class: "input-dark input-compact", min, max, ...(step ? { step } : {}), value: val });
		if (onChange) i.addEventListener("change", () => onChange(i));
		return { f: mkField(lbl, i), i };
	};
	function renderConfigTab() {
		body.replaceChildren();
		const detSel = el("select", { class: "input-dark input-compact" }, ["minimal", "standard", "full"].map((lv) => mkOpt(lv, lv)));
		detSel.value = cfg.detail_level || "full";
		detSel.addEventListener("change", () => { cfg.detail_level = detSel.value; persistConfig(); });
		const mf = mkNumField("Max Files (5–200)", cfg.max_files || 40, 5, 200, null, (i) => { cfg.max_files = Math.max(5, Math.min(200, Math.round(Number(i.value) || 40))); i.value = String(cfg.max_files); persistConfig(); });
		const mp = mkNumField("Max Payload Chars", cfg.max_payload_chars || 16000, 500, 64000, 500, (i) => { cfg.max_payload_chars = Math.max(500, Math.min(64000, Math.round(Number(i.value) || 16000))); i.value = String(cfg.max_payload_chars); persistConfig(); });
		const activeSet = new Set(cfg.categories || []);
		body.append(
			el("section", { class: "card" },
				mk("h3", null, t("debug.disk_logging")),
				!isEmbeddedInKindroid() ? mk("div", "kin-warn mb-8", "Standalone mode: changes stay in memory; connect inside Kindroid to persist logs to kin files.") : null,
				mkChk(Boolean(cfg.enabled), " " + t("debug.enable_logging"), "toggle mb-8", (v) => { cfg.enabled = v; persistConfig(); }),
				mkChk(cfg.include_raw_payloads !== false, " " + t("debug.include_raw"), "toggle mb-8", (v) => { cfg.include_raw_payloads = v; persistConfig(); }),
				el("div", { class: "coord-row mb-8" }, mkField(t("debug.detail_level"), detSel), mf.f, mp.f)
			),
			el("section", { class: "card" },
				mk("h3", null, t("debug.tracked_cats")),
				mk("div", "muted-small mb-8", "Toggling a category off stops future writes only—existing logs remain until deleted or rotated."),
				el("div", { class: "btn-row mb-8" }, [["All", DEBUG_CATEGORIES], ["AI + Errors", AI_ONLY_CATS], ["None", []]].map(([lbl, list]) => mkBtn("mini-btn", lbl, () => { cfg.categories = [...list]; renderConfigTab(); persistConfig(); }))),
				el("div", { class: "toggle-grid" }, DEBUG_CATEGORIES.map((cat) => mkChk(activeSet.has(cat), ` ${cat}`, "toggle", (v) => { const s = new Set(cfg.categories || []); if (v) s.add(cat); else s.delete(cat); cfg.categories = [...s]; persistConfig(); })))
			)
		);
	}
	function renderGuardTab() {
		body.replaceChildren();
		const nowMs = Date.now(), limits = mergeLimits(guardState?.limits), events = Array.isArray(guardState?.events) ? guardState.events : [], br = guardState?.breaker || {}, brs = guardState?.breakers || {};
		const openMs = Math.max(0, Number(br.openUntilMs || 0) - nowMs), badgeRow = el("div", { class: "badge-row mb-8" }, mk("span", `badge${openMs > 0 ? "" : " muted"}`, openMs > 0 ? `Global 402: OPEN (${Math.ceil(openMs / 60000)}m)` : "Global 402: OK"));
		const activeReasons = br.reason && openMs > 0 ? [br.reason] : [];
		for (const k of ["kin_flash", "kin_mid", "kin_tell", "kin_ask"]) {
			const mb = brs[k] || {}, mOpen = Math.max(0, Number(mb.openUntilMs || 0) - nowMs);
			if (mOpen > 0) { badgeRow.appendChild(mk("span", "badge", `${k}: OPEN (${Math.ceil(mOpen / 60000)}m)`)); if (mb.reason) activeReasons.push(mb.reason); }
			else if ((mb.consecutiveFailures || 0) > 0) badgeRow.appendChild(mk("span", "badge muted", `${k}: ${mb.consecutiveFailures} fail${mb.consecutiveFailures === 1 ? "" : "s"}`));
		}
		const cw = (m, k, w, ex = false) => countWindow(events, m, k, w, nowMs, ex);
		const rows = [
			["Auto AI Global (1h/24h)", `${cw("auto", null, 3600000, true)}/${limits.auto.globalHour} • ${cw("auto", null, 86400000, true)}/${limits.auto.globalDay}`],
			["Interactive (1h/24h)", `${cw("interactive", null, 3600000)}/${limits.interactive.globalHour} • ${cw("interactive", null, 86400000)}/${limits.interactive.globalDay}`],
			...["kin_flash", "kin_mid", "kin_tell", "kin_ask"].map((k) => [`${k} (1h A/I)`, `${cw("auto", k, 3600000)} / ${cw("interactive", k, 3600000)}`])
		];
		const runReset = async (resetCounters, doneMsg) => {
			if (guardBusy) return;
			guardBusy = true; setStatus("saving", "Resetting..."); host?.showToast?.(resetCounters ? "Resetting AI counters & breaker..." : "Resetting circuit breaker...");
			resetBrBtn.disabled = resetAllBtn.disabled = true;
			try {
				if (isEmbeddedInKindroid()) await submitMailboxJob("debug_reset_ai_guard", { resetBreaker: true, resetCounters });
				else if (guardState) { guardState.breaker = { openUntilMs: 0, reason: "" }; guardState.breakers = {}; if (resetCounters) guardState.events = []; }
				await refresh(); setStatus("saved", doneMsg); host?.showToast?.(doneMsg);
			} catch (err) { setStatus("error", "Reset failed"); host?.showToast?.(err.message); }
			finally { guardBusy = false; }
		};
		const resetBrBtn = mkBtn("mini-btn accent", t("debug.reset_breaker"), () => runReset(false, "Breaker reset!"), { disabled: guardBusy });
		const resetAllBtn = mkBtn("mini-btn danger", t("debug.reset_all"), async () => { if (await host?.showConfirmDialog?.({ title: "Reset AI Rate Limiter", message: "Clear all sliding-window AI call counters and reset the circuit breaker?", confirmLabel: "Reset All", danger: true })) await runReset(true, "AI counters & breaker reset!"); }, { disabled: guardBusy });
		body.appendChild(el("section", { class: "card" },
			mk("h3", null, "Circuit Breaker & Live Usage"), badgeRow,
			activeReasons.length ? mk("div", "kin-warn mb-8", `Breaker reason: ${activeReasons.join(" | ")}`) : null,
			el("div", { class: "spec-grid mb-8" }, rows.map(([k, v]) => el("div", { class: "spec-cell" }, mk("div", "spec-label", k), mk("div", "spec-val", v)))),
			el("div", { class: "btn-row" }, resetBrBtn, resetAllBtn)
		));
		const inputs = {}, limCard = el("section", { class: "card" }, mk("h3", null, "Rate Limit Caps"));
		const addNumRow = (title, defs) => {
			limCard.append(mk("div", "muted-small mb-8", title), el("div", { class: "coord-row mb-8" }, defs.map(([key, lbl, val, max]) => { const { f, i } = mkNumField(lbl, val, 0, max); inputs[key] = i; return f; })));
		};
		addNumRow("Global Caps (Automated vs Interactive)", [["autoH1", "Auto / 1h", limits.auto.globalHour, 500], ["autoH24", "Auto / 24h", limits.auto.globalDay, 2000], ["intH1", "User / 1h", limits.interactive.globalHour, 500], ["intH24", "User / 24h", limits.interactive.globalDay, 2000]]);
		addNumRow("Circuit Breaker Thresholds", [["brFail", "Fail Streak", limits.circuitBreaker.maxConsecutiveFailures, 20], ["brCool", "Cooldown (m)", Math.round(limits.circuitBreaker.cooldownMs / 60000), 720], ["br402", "402 Cool (m)", Math.round(limits.circuitBreaker.creditsCooldownMs / 60000), 1440]]);
		limCard.appendChild(mkBtn("mini-btn accent", t("debug.save_limits"), async () => {
			const next = mergeLimits(limits);
			next.auto.globalHour = Math.max(0, Number(inputs.autoH1.value) || 0); next.auto.globalDay = Math.max(0, Number(inputs.autoH24.value) || 0);
			next.interactive.globalHour = Math.max(0, Number(inputs.intH1.value) || 0); next.interactive.globalDay = Math.max(0, Number(inputs.intH24.value) || 0);
			next.circuitBreaker.maxConsecutiveFailures = Math.max(1, Number(inputs.brFail.value) || 3);
			next.circuitBreaker.cooldownMs = Math.max(1, Number(inputs.brCool.value) || 30) * 60000;
			next.circuitBreaker.creditsCooldownMs = Math.max(5, Number(inputs.br402.value) || 60) * 60000;
			setStatus("saving", "Saving...");
			try {
				if (isEmbeddedInKindroid()) await submitMailboxJob("debug_update_ai_limits", { limits: next }); else guardState = { ...(guardState || {}), limits: next };
				await refresh(); setStatus("saved", "Saved!");
			} catch (err) { setStatus("error", "Save failed"); host?.showToast?.(err.message); }
		}));
		body.appendChild(limCard);
	}
	function renderLogsTab() {
		body.replaceChildren();
		const sel = el("select", { class: "input-dark input-compact", disabled: logsBusy }, [mkOpt("all", `All categories (${logIndex.length})`), ...DEBUG_CATEGORIES.map((c) => mkOpt(c, c))]);
		sel.value = filterCat; sel.addEventListener("change", () => { filterCat = sel.value; renderLogsTab(); });
		const filtered = filterCat === "all" ? logIndex : logIndex.filter((e) => Array.isArray(e.categories) ? e.categories.includes(filterCat) : e.category === filterCat);
		const runDelete = async (all) => {
			if (logsBusy) return;
			const paths = all ? [] : [...selectedLogs], count = all ? logIndex.length : paths.length;
			if (!(await host?.showConfirmDialog?.({ title: all ? "Delete All Debug Logs" : "Delete Selected Logs", message: all ? `Permanently delete all ${count} stored debug logs?` : `Permanently delete ${count} debug log file${count === 1 ? "" : "s"}?`, confirmLabel: all ? "Delete All" : `Delete ${count}`, danger: true }))) return;
			logsBusy = true; setStatus("saving", "Deleting..."); host?.showToast?.(all ? "Deleting all debug logs..." : `Deleting ${count} debug log${count === 1 ? "" : "s"}...`); renderLogsTab();
			try {
				if (isEmbeddedInKindroid()) await submitMailboxJob("debug_delete_logs", all ? { all: true } : { ids: paths, all: false });
				else logIndex = all ? [] : logIndex.filter((x) => !selectedLogs.has(x.file_path));
				if (all) expandedPayloads.clear(); else for (const p of paths) expandedPayloads.delete(p);
				selectedLogs.clear(); await refresh(); setStatus("saved", "Deleted!");
				host?.showToast?.(all ? "All debug logs deleted." : `Deleted ${count} debug log${count === 1 ? "" : "s"}.`);
			} catch (err) { setStatus("error", "Delete failed"); host?.showToast?.(err.message); }
			finally { logsBusy = false; renderLogsTab(); }
		};
		body.appendChild(el("div", { class: "coord-row mb-8" }, sel, mkBtn("mini-btn danger", logsBusy ? "Deleting..." : `Delete (${selectedLogs.size})`, () => runDelete(false), { disabled: logsBusy || !selectedLogs.size }), mkBtn("mini-btn danger", logsBusy ? "Deleting..." : "Delete All", () => runDelete(true), { disabled: logsBusy || !logIndex.length })));
		if (!filtered.length) { body.appendChild(mk("div", "muted-small", "No debug logs recorded yet. Enable logging in Config to start capturing events.")); return; }
		const list = el("div", { class: "list-stack" }, filtered.map((entry) => {
			const fp = entry.file_path, cb = el("input", { type: "checkbox", checked: selectedLogs.has(fp), disabled: logsBusy });
			cb.addEventListener("click", (ev) => ev.stopPropagation());
			cb.addEventListener("change", () => { if (cb.checked) selectedLogs.add(fp); else selectedLogs.delete(fp); renderLogsTab(); });
			const catsStr = (Array.isArray(entry.categories) ? entry.categories : [entry.category]).filter(Boolean).join(", ");
			const toggleBtn = mkBtn("mini-btn", expandedPayloads.has(fp) ? t("debug.hide") : t("debug.inspect"), async () => {
				if (expandedPayloads.has(fp)) { expandedPayloads.delete(fp); renderLogsTab(); return; }
				toggleBtn.disabled = true; toggleBtn.textContent = "Loading…";
				try { const rd = await readKinJson(fp, 6000); expandedPayloads.set(fp, rd.ok && rd.data ? JSON.stringify(rd.data, null, 2) : (rd.error || "Unable to read log file.")); }
				catch (err) { expandedPayloads.set(fp, err.message); }
				renderLogsTab();
			}, { disabled: logsBusy });
			return el("div", { class: "dbg-log-card" },
				el("div", { class: "dbg-log-top" }, cb, el("div", { class: "dbg-log-meta" }, mk("strong", null, `${entry.event || "event"}`), mk("div", "muted-small", `${catsStr} • ${entry.ts ? new Date(entry.ts).toLocaleString() : ""}${entry.status ? ` • ${entry.status}` : ""}`)), toggleBtn),
				expandedPayloads.has(fp) ? mk("pre", "dbg-pre", expandedPayloads.get(fp)) : null
			);
		}));
		body.appendChild(el("div", { class: "kin-rem-list-wrap" }, logsBusy ? el("div", { class: "kin-list-busy-overlay" }, mk("span", "kin-spinner"), mk("span", null, "Deleting debug logs...")) : null, list));
	}
	function renderSubTab() {
		for (const [id, b] of Object.entries(tabBtns)) b.classList.toggle("active", id === activeSubTab);
		if (activeSubTab === "config") renderConfigTab(); else if (activeSubTab === "guard") renderGuardTab(); else renderLogsTab();
	}
	async function refresh() {
		if (isEmbeddedInKindroid()) {
			const [cfgRes, guardRes, idxRes] = await Promise.all([DEBUG_CONFIG_PATH, AI_GUARD_PATH, DEBUG_INDEX_PATH].map((p) => readKinJson(p, 5000).catch(() => ({ ok: false }))));
			if (cfgRes?.ok && cfgRes.data && typeof cfgRes.data === "object") cfg = { ...DEFAULT_CFG, ...cfgRes.data, categories: Array.isArray(cfgRes.data.categories) ? cfgRes.data.categories : [...DEBUG_CATEGORIES] };
			if (guardRes?.ok && guardRes.data) guardState = guardRes.data;
			if (idxRes?.ok && Array.isArray(idxRes.data?.logs)) logIndex = idxRes.data.logs;
		}
		renderSubTab();
	}
	onI18nChange(() => { backBtn.textContent = t("debug.back_help"); refreshBtn.textContent = t("debug.refresh"); tabBtns.config.textContent = t("debug.tab_config"); tabBtns.guard.textContent = t("debug.tab_guard"); tabBtns.logs.textContent = t("debug.tab_logs"); renderSubTab(); });
	return { el: root, refresh };
}
