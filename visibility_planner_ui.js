import { t, tDom, onI18nChange, formatTzDateTime, localizeLocationString } from "./i18n.js";
/** @file Floating Visibility Planner & Watchlists UI shared across Kindroid, web (GH Pages), and offline builds */
import { isEmbeddedInKindroid, readKinJson, writeKinFile, saveKinFile, fetchPlannerWeather } from "./platform_bridge.js";
import { resolveIanaOffsetMinutes, formatUtcOffset } from "./events_engine.js";
import { checkReminderFeasibility } from "./reminder_feasibility.js";
import { resolveReminderLocation } from "./visibility_engine.js";
import { findUpcomingWindows, buildWindowIcs } from "./planner_engine.js";
import { OPTICS_LABELS, getOpticsLabel, formatFeasibilityMessage, buildAutoQueryTitle, appendQueryFormRows, createQueryForm } from "./query_form_ui.js";
import { appendTextWithNvEmojis, formatTimeWindowLabel, uid, mkOpt, el, mkBtn, mkField } from "./shared_utils.js";
const WATCHLISTS_PATH = "state/planner_watchlists.json", MAX_WATCHLISTS = 50;
const getTriggerBadge = (type) => ({ object_best_vis: t("planner.trig_badge_obj"), visible_count: t("planner.trig_badge_count"), event_best_vis: t("planner.trig_badge_ev_peak"), event_before: t("planner.trig_badge_ev_before") })[type] || type;
/** Format Win Range @param {*} win @param {*} loc @param {*} host @returns {*} */
function formatWinRange(win, loc, host) {
 const sDt = new Date(win.startMs), pDt = new Date(win.peakMs ?? win.startMs), eDt = new Date(win.endMs);
 const locOff = loc?.tz ? resolveIanaOffsetMinutes(loc.tz, pDt) : null;
 const offMin = locOff !== null ? locOff : (host?.getDisplayTzInfo?.(pDt)?.offsetMin ?? 0);
 const tzLbl = locOff !== null ? `${loc.tz.split("/").pop().replace(/_/g, " ")} (${formatUtcOffset(offMin)})` : formatUtcOffset(offMin);
 const startStr = formatTzDateTime(sDt, offMin, { includeDate: true, includeTime: true, includeYear: true });
 const sameDay = formatTzDateTime(sDt, offMin, { includeDate: true, includeTime: false }) === formatTzDateTime(eDt, offMin, { includeDate: true, includeTime: false });
 const endStr = formatTzDateTime(eDt, offMin, { includeDate: !sameDay, includeTime: true });
 return { header: `${startStr} – ${endStr} ${tzLbl}`, peak: win.peakMs && Math.abs(win.peakMs - win.startMs) > 60000 ? t("planner.peak_at", { time: formatTzDateTime(pDt, offMin, { includeDate: false, includeTime: true }) }) : "" };
}
const sanitizeSlug = (str) => String(str || "window").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "window";
const waitNextFrame = () => new Promise((r) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => setTimeout(r, 0)) : setTimeout(r, 16)));
/** Create and mount the floating Visibility Planner & Watchlists window. */
export function createVisibilityPlanner(host) {
 let watchlists = [], activeTab = "finder", editingId = null, lastScan = null, lastQuery = null;
 let titleUserEdited = false, opticsUserEdited = false, scanRequestId = 0, watchScanInFlight = false;
 const closeBtn = mkBtn("icon-btn", "✕", () => close(), { id: "planner-close-btn", title: t("planner.close_title"), "data-i18n-title": "planner.close_title", "aria-label": t("planner.close_title"), "data-i18n-aria": "planner.close_title" });
 const head = el("div", { id: "planner-drag-handle", class: "drawer-header sheet-header", title: t("ui.drag_to_move") },
	el("div", { class: "obj-title-wrap" }, el("span", { class: "drag-grip", "aria-hidden": "true", text: "⋮⋮" }), el("span", { class: "planner-head-icon", "aria-hidden": "true", text: "✦" }), el("h2", { class: "help-win-title planner-head-title", "data-i18n": "planner.title", text: t("planner.title") })),
	closeBtn
 );
 const tabFinderBtn = mkBtn("tab-btn active", t("planner.tab_finder"), () => switchTab("finder"), { id: "tab-planner-finder" });
 const tabWatchBtn = mkBtn("tab-btn", t("planner.tab_watchlists", { count: 0 }), () => switchTab("watch"), { id: "tab-planner-watch" });
 const tabBar = el("div", { class: "tab-bar" }, tabFinderBtn, tabWatchBtn);
 const horizonSel = el("select", { id: "pl-horizon-days", class: "input-dark input-compact" }, [["30", t("planner.next_days", { days: 30 })], ["90", t("planner.next_days", { days: 90 })], ["180", t("planner.next_days", { days: 180 })], ["365", t("planner.next_days", { days: 365 })]].map(([v, t]) => mkOpt(v, t)));
 horizonSel.value = "90";
 const maxWinInp = el("input", { id: "pl-max-windows", type: "number", min: "1", max: "10", value: "5", class: "input-dark input-compact w-xs" });
 const wlTitleInp = el("input", { id: "pl-wl-title", type: "text", class: "input-dark input-compact", placeholder: t("planner.wl_ph") });
 const feasBox = el("div", { id: "pl-feas-box", class: "planner-feas hidden" });
 const scanBtn = mkBtn("mini-btn accent", t("planner.find_btn"), () => runScan(null, { scroll: true }), { id: "btn-pl-scan", "data-i18n": "planner.find_btn" });
 const saveWlBtn = mkBtn("mini-btn", t("planner.save_wl"), null, { id: "btn-pl-save-wl" });
 const cancelEditBtn = mkBtn("mini-btn hidden", t("planner.cancel_edit"), () => { editingId = null; titleUserEdited = false; opticsUserEdited = false; clearFeasBox(); resultsHeader.classList.add("hidden"); resultsBox.replaceChildren(); lastScan = null; syncButtons(); }, { id: "btn-pl-cancel-edit" });
 const resultsHeader = el("div", { class: "planner-res-head hidden" }), resultsBox = el("div", { id: "pl-results", class: "list-stack" });
 const clearFeasBox = () => { feasBox.replaceChildren(); feasBox.classList.add("hidden"); };
 const showFeasReport = (hardErrors = [], softWarnings = []) => {
	feasBox.replaceChildren();
	if (!hardErrors.length && !softWarnings.length) { feasBox.classList.add("hidden"); return; }
	if (hardErrors.length) feasBox.appendChild(el("div", { class: "planner-feas-err" }, hardErrors.map((m) => el("div", { text: `✕ ${formatFeasibilityMessage(m)}` }))));
	if (softWarnings.length) feasBox.appendChild(el("div", { class: "kin-warn" }, softWarnings.map((m) => el("div", { text: `⚠ ${formatFeasibilityMessage(m)}` }))));
	feasBox.classList.remove("hidden");
 };
 const syncButtons = () => { saveWlBtn.textContent = editingId ? t("planner.save_wl_changes") : t("planner.save_wl"); cancelEditBtn.classList.toggle("hidden", !editingId); };
 const qf = createQueryForm({ prefix: "pl", host, onFormChange: (node) => {
	if (node === qf.els.triggerSel) {
		scanRequestId++; scanBtn.disabled = false; clearFeasBox(); resultsHeader.classList.add("hidden"); resultsBox.replaceChildren(); lastScan = null;
		if (!editingId && !titleUserEdited) wlTitleInp.value = "";
	}
	syncButtons();
 }, onClearError: clearFeasBox, useViewMode: "planner" });
 const formCard = el("div", { class: "kin-rem-form-card" });
 appendQueryFormRows(formCard, qf, {
	opticsExtras: [(() => { const f1 = mkField(t("planner.scan_horizon"), horizonSel); f1.querySelector("span")?.setAttribute("data-i18n", "planner.scan_horizon"); return f1; })(), (() => { const f2 = mkField(t("planner.max_wins"), maxWinInp, { class: "kin-rem-field planner-max-field" }); f2.querySelector("span")?.setAttribute("data-i18n", "planner.max_wins"); return f2; })()],
	lightLabelKey: "planner.respect_env"
 });
 formCard.append(wlTitleInp, feasBox, el("div", { class: "btn-row" }, scanBtn, saveWlBtn, cancelEditBtn));
 const finderPane = el("div", { class: "drawer-body planner-body" }, formCard, resultsHeader, resultsBox);
 const scanAllBtn = mkBtn("mini-btn accent", t("planner.scan_all"), null, { id: "btn-pl-scan-all" });
 const clearAllBtn = mkBtn("mini-btn danger", t("guide.clear_all"), null, { id: "btn-pl-clear-wl" });
 const storageHint = el("span", { class: "muted-small", text: isEmbeddedInKindroid() ? t("planner.saved_app") : t("planner.saved_browser") });
 const wlListBox = el("div", { id: "pl-watchlists-list", class: "list-stack" });
 const watchPane = el("div", { class: "drawer-body planner-body hidden" }, el("div", { class: "kin-rem-ctrl-row" }, storageHint, el("div", { class: "btn-row" }, scanAllBtn, clearAllBtn)), wlListBox);
 const resizeHandle = el("div", { id: "planner-resize-handle", class: "resize-grip", title: t("info.resize_title"), "data-i18n-title": "info.resize_title", "aria-label": t("planner.resize_title"), "data-i18n-aria": "planner.resize_title" });
 const win = el("aside", { id: "planner-panel", class: "sheet planner-sheet anim-panel", role: "dialog", "aria-label": t("planner.aria_label"), "aria-hidden": "true", inert: true }, head, tabBar, finderPane, watchPane, resizeHandle);
 (document.getElementById("app") || document.body).appendChild(win);
 host?.makeDraggableResizable?.(win, head, resizeHandle);
 host?.windowManager?.registerWindow?.(win);
 const scrollTo = (targetEl) => {
	if (!targetEl) return;
	const reduce = document.documentElement.classList.contains("no-animations") || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
	const top = Math.max(0, finderPane.scrollTop + (targetEl.getBoundingClientRect().top - finderPane.getBoundingClientRect().top) - 8);
	if (typeof finderPane.scrollTo === "function") finderPane.scrollTo({ top, behavior: reduce ? "auto" : "smooth" });
	else finderPane.scrollTop = top;
 };
 const scanningCard = (title, sub = "") => el("div", { class: "card planner-scanning-card", role: "status", "aria-live": "polite" },
	el("span", { class: "vis-spinner", "aria-hidden": "true" }),
	el("div", {}, el("div", { class: "planner-scanning-title", text: title }), sub ? el("div", { class: "planner-scanning-sub", text: sub }) : null)
 );
 const readQuery = ({ strict = false } = {}) => {
	const fields = qf.readFields({ strictLocation: strict });
	if (fields.error) return fields;
	const q = { ...fields, scanDays: Math.max(1, Math.min(365, parseInt(horizonSel.value, 10) || 90)), maxWindows: Math.max(1, Math.min(10, parseInt(maxWinInp.value, 10) || 5)) };
	q.title = wlTitleInp.value.trim() || buildAutoQueryTitle(q);
	return q;
 };
 const loadQuery = (q) => {
	qf.loadFields(q);
	horizonSel.value = ["30", "90", "180", "365"].includes(String(q.scanDays)) ? String(q.scanDays) : "90";
	maxWinInp.value = String(Math.max(1, Math.min(10, q.maxWindows || 5)));
	const autoT = buildAutoQueryTitle(q);
	wlTitleInp.value = q.title && (editingId || q.title !== autoT) ? q.title : "";
	titleUserEdited = Boolean(wlTitleInp.value.trim());
	syncButtons();
 };
 const renderScanResults = (q, scan, weatherMeta = null) => {
	resultsBox.replaceChildren();
	if (!scan?.windows.length) {
		resultsHeader.classList.add("hidden");
		resultsBox.appendChild(el("div", { class: "card muted-small", text: t("planner.no_windows") }));
		return;
	}
	const displayTitle = titleUserEdited || editingId ? q.title : buildAutoQueryTitle(q);
	resultsHeader.textContent = t("planner.found_windows", { windows: t("count.windows", { count: scan.windows.length }), days: scan.scanDays, title: `${displayTitle} (${localizeLocationString(scan.location.name)})` });
	resultsHeader.classList.remove("hidden");
	if (q.useLightSettings && weatherMeta?.source === "unavailable") resultsBox.appendChild(el("div", { class: "planner-weather-note", text: t("planner.weather_unavail_note") }));
	const nowMs = Date.now();
	scan.windows.forEach((w, idx) => {
		const tFmt = formatWinRange(w, scan.location, host);
		const weatherTxt = !q.useLightSettings ? t("planner.filters_off") : w.cloudPct != null ? t("planner.clouds_forecast", { pct: w.cloudPct }) : (w.startMs - nowMs > 16 * 86400000) ? t("planner.clear_sky_16d") : weatherMeta?.source === "unavailable" ? t("planner.clear_sky_unavail") : t("planner.clear_sky_16d");
		const jumpBtn = mkBtn("mini-btn accent", "", () => { host.jumpToSkyWindow?.({ date: new Date(w.peakMs || w.startMs), location: scan.location, targets: w.matchedTargets }); host.showToast?.(t("planner.jumped_window", { idx: idx + 1, title: displayTitle })); });
		appendTextWithNvEmojis(jumpBtn, `🔭 ${t("planner.jump_window")}`);
		const icsBtn = mkBtn("mini-btn", "", async () => {
		const ics = buildWindowIcs({ title: `Stargazer: ${displayTitle}`, window: w, location: scan.location, summaryNote: `Optics: ${OPTICS_LABELS[scan.location.equipmentMode] || scan.location.equipmentMode} | Bortle ${scan.location.bortle}` });
		const fname = `stargazer_${sanitizeSlug(displayTitle)}_${new Date(w.startMs).toISOString().slice(0, 10)}.ics`;
		const res = await saveKinFile(fname, ics);
		if (res.ok) host.showToast?.(t("planner.ics_exported"));
		else host.showExportFallbackModal?.({ filename: fname, content: ics });
		});
		appendTextWithNvEmojis(icsBtn, t("planner.ics_export"));
		resultsBox.appendChild(el("div", { class: "card planner-win-card" },
		el("div", { class: "planner-win-head" }, el("span", { class: "badge", text: `#${idx + 1}` }), el("strong", { class: "planner-win-time", text: tFmt.header })),
		el("div", { class: "planner-win-detail", text: w.detail }),
		el("div", { class: "planner-badge-row" }, q.triggerType === "event_before" ? el("span", { class: "badge muted", text: t("planner.lead_before_start", { min: q.leadMinutes || 30 }) }) : null, tFmt.peak ? el("span", { class: "badge muted", text: tFmt.peak }) : null, el("span", { class: "badge muted", text: t("planner.win_duration", { hours: Number(w.durationHours || 1).toFixed(1) }) }), el("span", { class: "badge muted", text: weatherTxt })),
		el("div", { class: "btn-row planner-win-actions" }, jumpBtn, icsBtn)
		));
	});
 };
 async function runScan(providedQuery = null, { scroll = true } = {}) {
	const reqId = ++scanRequestId, q = providedQuery || readQuery({ strict: true });
	if (q?.error) { showFeasReport([q.error], []); resultsHeader.classList.add("hidden"); resultsBox.replaceChildren(); lastScan = null; if (scroll) scrollTo(feasBox); return null; }
	const st = host.getState(), cats = host.getCatalogs(), locSnap = q.locationSpec.snapshot;
	clearFeasBox(); resultsHeader.classList.add("hidden");
	resultsBox.replaceChildren(scanningCard(q.useLightSettings ? t("planner.checking_feas") : t("planner.scanning"), `${localizeLocationString(locSnap.name)} • ${t("planner.next_days", { days: q.scanDays })}`));
	scanBtn.disabled = true;
	if (scroll) scrollTo(resultsBox);
	await waitNextFrame();
	if (reqId !== scanRequestId) return null;
	try {
		const feas = checkReminderFeasibility(q, { loc: locSnap, bortle: q.bortle, equipmentMode: q.equipmentMode, cats, dynamicEvents: st.dynamicEvents, nowMs: Date.now() });
		if (reqId !== scanRequestId) return null;
		showFeasReport(feas.hardErrors, feas.softWarnings);
		if (feas.hardErrors.length) { resultsHeader.classList.add("hidden"); resultsBox.replaceChildren(); lastScan = null; if (scroll) scrollTo(feasBox); return null; }
		let weatherMeta = { payload: null, source: "disabled" };
		if (q.useLightSettings) {
		resultsBox.replaceChildren(scanningCard(t("planner.fetching_wx"), `${localizeLocationString(locSnap.name)} • Open-Meteo`));
		weatherMeta = await fetchPlannerWeather(locSnap.lat, locSnap.lon, { existingPayload: host.getWeatherPayload?.() || null });
		if (reqId !== scanRequestId) return null;
		if (!locSnap.tz && weatherMeta.payload?.timezone && resolveIanaOffsetMinutes(weatherMeta.payload.timezone, new Date()) !== null) {
			locSnap.tz = weatherMeta.payload.timezone;
			if (q.locationSpec.mode === "custom") { qf.setCustomLocation({ ...locSnap }); qf.sync(); }
		}
		resultsBox.replaceChildren(scanningCard(t("planner.scanning_days", { days: q.scanDays }), `${localizeLocationString(locSnap.name)} • ${weatherMeta.payload ? t("planner.fetching_wx") : t("planner.clear_sky_unavail")}`));
		await waitNextFrame();
		if (reqId !== scanRequestId) return null;
		}
		const scan = findUpcomingWindows(q, { maxWindows: q.maxWindows, scanDays: q.scanDays, nowMs: Date.now(), settings: st, cats, dynamicEvents: st.dynamicEvents, weatherPayload: weatherMeta.payload });
		if (reqId !== scanRequestId) return null;
		lastQuery = q; lastScan = scan; renderScanResults(q, scan, weatherMeta);
		if (scroll) scrollTo(feas.softWarnings.length ? feasBox : (resultsHeader.classList.contains("hidden") ? resultsBox : resultsHeader));
		return scan;
	} finally { if (reqId === scanRequestId) scanBtn.disabled = false; }
 }
 const saveWatchlists = async () => { await writeKinFile(WATCHLISTS_PATH, { version: 1, updatedAtMs: Date.now(), items: watchlists.slice(0, MAX_WATCHLISTS) }); tabWatchBtn.textContent = t("planner.tab_watchlists", { count: watchlists.length }); };
 const renderWatchlists = () => {
	tabWatchBtn.textContent = t("planner.tab_watchlists", { count: watchlists.length }); wlListBox.replaceChildren();
	clearAllBtn.classList.toggle("hidden", !watchlists.length); scanAllBtn.classList.toggle("hidden", !watchlists.length);
	if (!watchlists.length) { wlListBox.appendChild(el("div", { class: "card muted-small", text: t("planner.no_watchlists") })); return; }
	watchlists.forEach((item) => {
		const twLabel = item.timeWindow?.enabled ? formatTimeWindowLabel(item.timeWindow) : "";
		const nextTxt = item.lastWindow ? t("planner.next_win", { when: formatWinRange(item.lastWindow, item.lastLocation || item.locationSpec?.snapshot, host).header }) : item.lastScanEmpty ? t("planner.no_win_days", { days: item.scanDays || 90 }) : t("planner.not_scanned");
		const jumpBtn = item.lastWindow ? mkBtn("mini-btn", "", () => { host.jumpToSkyWindow?.({ date: new Date(item.lastWindow.peakMs || item.lastWindow.startMs), location: item.lastLocation || item.locationSpec?.snapshot, targets: item.lastWindow.matchedTargets || [] }); host.showToast?.(t("planner.jumped_to", { title: item.title })); }) : null;
		if (jumpBtn) appendTextWithNvEmojis(jumpBtn, `🔭 ${t("planner.jump")}`);
		wlListBox.appendChild(el("div", { class: "card planner-wl-card" },
		el("div", { class: "planner-win-head" }, el("strong", { text: item.title || buildAutoQueryTitle(item) })),
		el("div", { class: "planner-badge-row" }, el("span", { class: "badge muted", text: getTriggerBadge(item.triggerType) }), el("span", { class: "badge muted", text: localizeLocationString(item.locationSpec?.snapshot?.name || "") || t("planner.loc_current") }), el("span", { class: "badge muted", text: getOpticsLabel(item.equipmentMode) }), twLabel ? el("span", { class: "badge muted", text: twLabel }) : null),
		el("div", { class: "muted-small", text: nextTxt }),
		el("div", { class: "btn-row planner-win-actions" },
			mkBtn("mini-btn accent", t("planner.scan_now"), async () => { editingId = null; loadQuery(item); switchTab("finder"); await waitNextFrame(); runScan(null, { scroll: true }); }),
			jumpBtn,
			mkBtn("mini-btn", t("planner.edit"), () => { editingId = item.id; loadQuery(item); switchTab("finder"); }),
			mkBtn("mini-btn danger", t("hud.delete"), async () => { watchlists = watchlists.filter((w) => w.id !== item.id); if (editingId === item.id) { editingId = null; titleUserEdited = false; syncButtons(); } await saveWatchlists(); renderWatchlists(); host.showToast?.(t("planner.removed_item")); })
		)
		));
	});
 };
 const switchTab = (tab) => {
	activeTab = tab === "watch" ? "watch" : "finder";
	tabFinderBtn.classList.toggle("active", activeTab === "finder"); tabWatchBtn.classList.toggle("active", activeTab === "watch");
	finderPane.classList.toggle("hidden", activeTab !== "finder"); watchPane.classList.toggle("hidden", activeTab !== "watch");
	if (activeTab === "watch") renderWatchlists();
 };
 const reloadWatchlists = async () => {
	const rd = await readKinJson(WATCHLISTS_PATH);
	watchlists = rd?.ok && !rd.missing && Array.isArray(rd.data?.items) ? rd.data.items : [];
	tabWatchBtn.textContent = t("planner.tab_watchlists", { count: watchlists.length });
	if (activeTab === "watch") renderWatchlists();
 };
 qf.els.opticsSel.addEventListener("change", () => { opticsUserEdited = true; });
 const open = (tab = "finder") => { if (typeof window !== "undefined" && window.innerWidth < 600) { host?.closeAllDrawers?.(); host?.closeFloatingSheets?.("planner-panel"); } if (!editingId && !opticsUserEdited && !lastScan) qf.els.opticsSel.value = host.getState().equipmentMode || "naked_eye"; qf.renderObjectRows(); qf.sync(); syncButtons(); switchTab(tab); host.setPanelOpen(win, true); host.windowManager?.bringToFront?.(win); };
 const close = () => { scanRequestId++; scanBtn.disabled = false; host.setPanelOpen(win, false); };
 const isOpen = () => Boolean(host.isPanelOpen?.(win));
 async function openForSubject(obj) {
	editingId = null; titleUserEdited = false;
	if (!obj) { open("finder"); return; }
	qf.resetFields({ useLight: true }); wlTitleInp.value = ""; clearFeasBox();
	if (obj.kind === "event") {
		qf.els.triggerSel.value = "event_best_vis"; qf.els.eventInp.value = obj.name || ""; qf.setTargets([{ query: "", resolved: null }]);
		if (["meteor_shower", "solar_eclipse", "lunar_eclipse", "season"].includes(obj.eventType)) horizonSel.value = "365";
	} else {
		qf.els.triggerSel.value = "object_best_vis"; qf.els.eventInp.value = "";
		qf.setTargets([{ query: obj.name || obj.messier || obj.id || obj.bf || (obj.hip ? `HIP ${obj.hip}` : "Target"), resolved: obj }]);
	}
	open("finder"); await waitNextFrame(); runScan(null, { scroll: true });
 }
 wlTitleInp.addEventListener("input", () => { titleUserEdited = Boolean(wlTitleInp.value.trim()); });
 window.addEventListener("keydown", (ev) => {
	if (ev.key !== "Escape" || !isOpen()) return;
	const openLists = win.querySelectorAll(".kin-ac-list:not(.hidden)");
	if (openLists.length) { ev.preventDefault(); ev.stopImmediatePropagation(); openLists.forEach((l) => { l.replaceChildren(); l.classList.add("hidden"); }); }
 }, true);
 saveWlBtn.addEventListener("click", async () => {
	const q = readQuery({ strict: true });
	if (q?.error) { showFeasReport([q.error], []); scrollTo(feasBox); return; }
	const st = host.getState(), feas = checkReminderFeasibility(q, { loc: q.locationSpec.snapshot, bortle: q.bortle, equipmentMode: q.equipmentMode, cats: host.getCatalogs(), dynamicEvents: st.dynamicEvents, nowMs: Date.now() });
	showFeasReport(feas.hardErrors, feas.softWarnings);
	if (feas.hardErrors.length) { scrollTo(feasBox); return; }
	if (editingId) { const i = watchlists.findIndex((w) => w.id === editingId); if (i >= 0) watchlists[i] = { ...watchlists[i], ...q, id: editingId, updatedAtMs: Date.now() }; editingId = null; opticsUserEdited = false; }
	else {
		if (watchlists.length >= MAX_WATCHLISTS) { host.showToast?.(t("planner.wl_limit", { max: MAX_WATCHLISTS })); return; }
		const match = lastScan && lastQuery?.title === q.title;
		watchlists.unshift({ ...q, id: uid("wl"), createdAtMs: Date.now(), lastWindow: match ? (lastScan.windows[0] || null) : null, lastLocation: match ? lastScan.location : q.locationSpec.snapshot });
	}
	await saveWatchlists(); syncButtons(); host.showToast?.(t("planner.saved_item", { title: q.title }));
 });
 scanAllBtn.addEventListener("click", async () => {
	if (watchScanInFlight || !watchlists.length) return;
	watchScanInFlight = true; scanAllBtn.disabled = true;
	try {
		const st = host.getState(), cats = host.getCatalogs(), existingW = host.getWeatherPayload?.() || null, wMap = new Map();
		wlListBox.prepend(scanningCard(t("planner.scanning_watchlists", { count: watchlists.length }), t("planner.fetching_forecasts")));
		await waitNextFrame();
		for (let i = 0; i < watchlists.length; i++) {
		const item = watchlists[i], sub = wlListBox.querySelector(".planner-scanning-sub");
		if (sub) sub.textContent = t("planner.checking_item", { idx: i + 1, total: watchlists.length, title: item.title || buildAutoQueryTitle(item) });
		const loc = resolveReminderLocation(item, st);
		let wp = null;
		if (item.useLightSettings !== false && loc) { const k = `${loc.lat.toFixed(2)},${loc.lon.toFixed(2)}`; if (!wMap.has(k)) wMap.set(k, (await fetchPlannerWeather(loc.lat, loc.lon, { existingPayload: existingW })).payload); wp = wMap.get(k) || null; }
		await waitNextFrame();
		const res = findUpcomingWindows(item, { maxWindows: 1, scanDays: item.scanDays || 90, nowMs: Date.now(), settings: st, cats, dynamicEvents: st.dynamicEvents, weatherPayload: wp });
		item.lastWindow = res.windows[0] || null; item.lastLocation = res.location; item.lastScanEmpty = res.windows.length === 0;
		}
		await saveWatchlists(); renderWatchlists(); host.showToast?.(t("planner.scanned_toast"));
	} finally { watchScanInFlight = false; scanAllBtn.disabled = false; }
 });
 clearAllBtn.addEventListener("click", async () => {
	if (!watchlists.length || !(await host.showConfirmDialog({ title: t("planner.clear_title"), message: t("planner.clear_msg", { count: watchlists.length }), confirmLabel: t("planner.clear_all"), danger: true }))) return;
	watchlists = []; editingId = null; titleUserEdited = false; syncButtons(); await saveWatchlists(); renderWatchlists();
 });
   onI18nChange(() => {
    const tEl = win.querySelector(".planner-head-title"); if (tEl) tEl.textContent = t("planner.title");
    head.title = t("ui.drag_to_move");
    win.setAttribute("aria-label", t("planner.aria_label"));
    tabFinderBtn.textContent = t("planner.tab_finder");
    tabWatchBtn.textContent = t("planner.tab_watchlists", { count: watchlists.length });
    wlTitleInp.placeholder = t("planner.wl_ph");
    tDom(win);
    scanBtn.textContent = t("planner.find_btn");
    syncButtons();
    cancelEditBtn.textContent = t("planner.cancel_edit");
    scanAllBtn.textContent = t("planner.scan_all");
    clearAllBtn.textContent = t("guide.clear_all");
    storageHint.textContent = isEmbeddedInKindroid() ? t("planner.saved_app") : t("planner.saved_browser");
    const opts = horizonSel.options;
    if (opts && opts.length >= 4) {
      opts[0].textContent = t("planner.next_days", { days: 30 });
      opts[1].textContent = t("planner.next_days", { days: 90 });
      opts[2].textContent = t("planner.next_days", { days: 180 });
      opts[3].textContent = t("planner.next_days", { days: 365 });
    }
    if (activeTab === "watch") renderWatchlists();
  });
  return { init: async () => { qf.els.opticsSel.value = host.getState().equipmentMode || "naked_eye"; await reloadWatchlists(); qf.renderObjectRows(); qf.sync(); syncButtons(); }, open, close, isOpen, openForSubject, reloadWatchlists, runScan, getWatchlists: () => watchlists.slice() };
}
