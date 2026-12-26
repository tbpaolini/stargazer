/** @file Modular Kin Sky Reminders UI built on shared query_form_ui with pagination, tabs, sorting, and reactivation */
import { isEmbeddedInKindroid, readKinJson, writeKinFile, submitMailboxJob } from "./kin_bridge.js";
import { checkReminderFeasibility } from "./reminder_feasibility.js";
import { OPTICS_LABELS, getOpticsLabel, formatFeasibilityMessage, buildAutoQueryTitle, appendQueryFormRows, createQueryForm } from "./query_form_ui.js";
import { t, tDom, onI18nChange, localizeLocationString, formatLocaleDateTime } from "./i18n.js";
import { REMINDERS_PATH, EXPIRED_RETENTION_MS, parseUntilMs, isReminderExpired as isExpiredRem, formatTimeWindowLabel, uid, mk, mkOpt, el, mkBtn } from "./shared_utils.js";
export { REMINDERS_PATH };
const PAGE_SIZE = 10, MAX_REMINDERS = 100;
/** Partition reminders so pending ("Saving..."/"Updating...") items stay pinned at the top. */
export function partitionPendingReminders(list, pendingMap, sortFn) {
 const pending = [], regular = [];
 for (const r of list || []) (r && pendingMap?.has(r.id) ? pending : regular).push(r);
 return [...pending, ...sortFn(regular)];
}
/** Mount and manage the Kin Reminders tab inside the Kins panel. */
export function createRemindersUi({ container, host, getActiveKin, getKins = () => { const k = getActiveKin?.(); return k ? [k] : []; }, getAvatarUrl = () => null, ensureAvatar = async () => null, isActiveAiAssistant = () => false, getKinSettings, onRemindersUpdated }) {
 let reminders = [], readError = null, formExpanded = false, editingId = null;
 let activeSubTab = "active", page = 1, showAllKins = false, flashReminderId = null, reactivatingId = null, clearingScope = null, persistQueue = Promise.resolve();
 const sortPrefs = { active: { by: "next_run", dir: "asc" }, expired: { by: "last_run", dir: "desc" } }, pendingOps = new Map();
 container.replaceChildren();
 const errTxt = mk("span", null, ""), errBanner = el("div", { class: "kin-err-banner hidden" }, errTxt, mkBtn("mini-btn accent", t("kin.retry"), () => loadAndRender(), { "data-i18n": "kin.retry" }));
 const noKinsNote = el("div", { class: "kin-warn hidden", "data-i18n": "kin.rem_no_kins", text: t("kin.rem_no_kins") });
 const createToggleBtn = mkBtn("kin-rem-create-btn", t("kin.rem_create"), () => setFormExpanded(!formExpanded, !formExpanded));
 const formTitle = el("strong", { id: "kin-rem-form-title", style: "font-size:12px;", text: t("kin.rem_new_title") });
 const cancelBtn = mkBtn("mini-btn", t("kin.rem_collapse"), () => setFormExpanded(false, false), { id: "btn-kin-rem-cancel", "data-i18n": "kin.rem_collapse" });
 const kinSel = el("select", { id: "rem-kin-select", class: "input-dark input-compact" });
 const kinRow = el("div", { id: "rem-kin-row", class: "coord-row hidden row-center" }, el("label", { for: "rem-kin-select", class: "muted-small", "data-i18n": "kin.rem_target_kin", text: t("kin.rem_target_kin") }), kinSel);
 const destSel = el("select", { id: "rem-dest", class: "input-dark input-compact" });
 const delivSel = el("select", { id: "rem-delivery", class: "input-dark input-compact" }, [["soon", t("kin.rem_deliv_soon")], ["now", t("kin.rem_deliv_now")], ["memory", t("kin.rem_deliv_memory")]].map(([v, lbl]) => mkOpt(v, lbl)));
 const recSel = el("select", { id: "rem-recurrence", class: "input-dark input-compact" }, [["once", t("kin.rem_rec_once")], ["count", t("kin.rem_rec_count")], ["until_date", t("kin.rem_rec_until")], ["forever", t("kin.rem_rec_forever")]].map(([v, lbl]) => mkOpt(v, lbl)));
 const recCountInp = el("input", { id: "rem-rec-count", type: "number", min: "1", max: "100", value: "5", class: "input-dark input-compact hidden w-sm" });
 const recUntilInp = el("input", { id: "rem-rec-until", type: "date", class: "input-dark input-compact hidden" });
 const recExtra = el("div", { id: "rem-rec-extra", class: "coord-row hidden" }, recCountInp, recUntilInp);
 const delivWarn = el("div", { id: "rem-delivery-warn", class: "kin-warn hidden" });
 const feasErr = el("div", { id: "rem-feas-error", class: "kin-warn hidden rem-feas-err" });
 const saveBtn = mkBtn("mini-btn accent", t("kin.rem_save"), () => saveFromForm(), { id: "btn-rem-save" });
 const qf = createQueryForm({ prefix: "rem", host, onFormChange: syncFormExtras, onClearError: () => feasErr.classList.add("hidden"), useViewMode: "camera" });
 const f = qf.els;
 const formCard = el("div", { class: "kin-rem-form-card hidden" }, el("div", { class: "coord-row row-between" }, formTitle, cancelBtn), kinRow);
 appendQueryFormRows(formCard, qf, { triggerExtra: destSel, afterLocRow: el("div", { class: "coord-row" }, delivSel, recSel) });
 formCard.insertBefore(recExtra, formCard.querySelector(".coord-row.row-between.row-wrap"));
 formCard.insertBefore(delivWarn, formCard.querySelector(".coord-row.row-between.row-wrap"));
 formCard.append(feasErr, saveBtn);
 const showAllChk = el("input", { id: "rem-show-all-kins", type: "checkbox" });
 const showAllLbl = el("label", { class: "toggle" }, showAllChk, el("span", { class: "muted-small", "data-i18n": "kin.rem_show_all", text: t("kin.rem_show_all") }));
 const filterHint = mk("span", "muted-small"), filterBar = el("div", { class: "kin-rem-filter-bar" }, showAllLbl, filterHint);
 const tabActiveBtn = mkBtn("tab-btn active", t("kin.rem_active"), () => { activeSubTab = "active"; page = 1; renderList(); });
 const tabExpiredBtn = mkBtn("tab-btn", t("kin.rem_expired"), () => { activeSubTab = "expired"; page = 1; renderList(); });
 const subTabsBar = el("div", { class: "tab-bar kin-rem-subtabs hidden" }, tabActiveBtn, tabExpiredBtn);
 const sortSelect = mk("select", "input-dark input-compact");
 const sortDirBtn = mkBtn("mini-btn", "↑", () => { sortPrefs[activeSubTab].dir = sortPrefs[activeSubTab].dir === "asc" ? "desc" : "asc"; page = 1; renderList(); }, { title: t("kin.rem_sort_toggle") });
 const clearExpBtn = mkBtn("mini-btn danger hidden", t("kin.rem_clear_expired"), () => bulkClear("expired"), { "data-i18n": "kin.rem_clear_expired" });
 const clearAllBtn = mkBtn("mini-btn danger hidden", t("kin.rem_clear_all"), () => bulkClear("all"), { "data-i18n": "kin.rem_clear_all" });
 const ctrlRow = el("div", { class: "kin-rem-ctrl-row" }, el("div", { class: "coord-row row-center" }, sortSelect, sortDirBtn), el("div", { class: "btn-row" }, clearExpBtn, clearAllBtn));
 const listBox = mk("div", "list-stack"), pagBar = mk("div", "pagination-bar hidden"), busyLabel = mk("span", "muted-small", t("kin.rem_clearing"));
 const busyOverlay = el("div", { class: "kin-list-busy-overlay hidden" }, mk("span", "vis-spinner"), busyLabel);
 container.appendChild(el("div", { class: "kin-rem-root" }, errBanner, noKinsNote, createToggleBtn, formCard, filterBar, subTabsBar, ctrlRow, el("div", { class: "kin-rem-list-wrap" }, listBox, pagBar, busyOverlay)));
 const getFormTargetKin = () => {
	const all = getKins() || [];
	return !all.length ? null : isActiveAiAssistant() ? (all.find((k) => k.id === kinSel.value) || all[0]) : (getActiveKin() || all[0]);
 };
 function syncDestinations() {
	const all = getKins() || [], hasKins = all.length > 0;
	noKinsNote.classList.toggle("hidden", hasKins); createToggleBtn.disabled = !hasKins;
	if (!hasKins && formExpanded) setFormExpanded(false, false);
	const prev = kinSel.value;
	kinSel.replaceChildren(...all.map((k) => mkOpt(k.id, k.name)));
	if (prev && all.some((k) => k.id === prev)) kinSel.value = prev;
	kinRow.classList.toggle("hidden", !isActiveAiAssistant() || all.length <= 1);
	const kin = getFormTargetKin();
	destSel.replaceChildren(mkOpt("main", t("kin.rem_main_chat", { name: kin?.name || "Kin" })), ...(kin?.groups || []).map((g) => mkOpt(`group:${g.id}`, t("kin.rem_group_chat", { name: g.name }))));
 }
 function syncFormExtras() {
	const rec = recSel.value, isGroup = destSel.value.startsWith("group:"), deliv = delivSel.value;
	recExtra.classList.toggle("hidden", rec === "once" || rec === "forever");
	recCountInp.classList.toggle("hidden", rec !== "count"); recUntilInp.classList.toggle("hidden", rec !== "until_date");
	const nowOpt = delivSel.querySelector('option[value="now"]');
	if (nowOpt) nowOpt.disabled = isGroup;
	if (isGroup && deliv === "now") delivSel.value = "soon";
	if (isGroup && deliv === "now") { delivWarn.textContent = t("kin.rem_group_warn"); delivWarn.classList.remove("hidden"); }
	else if (delivSel.value === "now") { delivWarn.textContent = t("kin.rem_now_warn"); delivWarn.classList.remove("hidden"); }
	else delivWarn.classList.add("hidden");
 }
 const syncFormUi = () => { qf.sync(); syncFormExtras(); };
 function setFormExpanded(open, resetDefaults = false) {
	formExpanded = Boolean(open); formCard.classList.toggle("hidden", !formExpanded);
	createToggleBtn.textContent = formExpanded ? t("kin.rem_hide_form") : t("kin.rem_create");
	if (!formExpanded) { editingId = null; feasErr.classList.add("hidden"); return; }
	if (resetDefaults) {
		const cfg = getKinSettings?.() || {};
		editingId = null; formTitle.textContent = t("kin.rem_new_title"); saveBtn.textContent = t("kin.rem_save");
		recSel.value = "once"; recCountInp.value = "5"; recUntilInp.value = "";
		delivSel.value = cfg.reminderDefaults?.delivery || "soon"; feasErr.classList.add("hidden");
		qf.resetFields({ useLight: cfg.reminderDefaults?.useLightSettings !== false }); syncFormExtras();
	}
 }
 const syncSortOptions = () => {
	const opts = (activeSubTab === "expired" ? [["last_run", t("kin.rem_sort_last")], ["recent", t("kin.rem_sort_recent")]] : [["next_run", t("kin.rem_sort_next")], ["last_run", t("kin.rem_sort_last")], ["recent", t("kin.rem_sort_recent")]]).map(([v, lbl]) => mkOpt(v, lbl));
	const pref = sortPrefs[activeSubTab] || (sortPrefs[activeSubTab] = { by: opts[0].value, dir: activeSubTab === "expired" ? "desc" : "asc" });
	if (!opts.some((o) => o.value === pref.by)) pref.by = opts[0].value;
	sortSelect.replaceChildren(...opts); sortSelect.value = pref.by;
	sortDirBtn.textContent = pref.dir === "asc" ? t("kin.rem_sort_asc") : t("kin.rem_sort_desc");
 };
 const sortList = (list) => {
	const pref = sortPrefs[activeSubTab] || { by: "next_run", dir: "asc" }, mul = pref.dir === "asc" ? 1 : -1, far = pref.dir === "asc" ? Number.MAX_SAFE_INTEGER : -1;
	return [...list].sort((a, b) => pref.by === "next_run" ? ((a.nextEventIso ? Date.parse(a.nextEventIso) : far) - (b.nextEventIso ? Date.parse(b.nextEventIso) : far)) * mul : pref.by === "last_run" ? ((a.lastFiredIso ? Date.parse(a.lastFiredIso) : 0) - (b.lastFiredIso ? Date.parse(b.lastFiredIso) : 0)) * mul : ((a.createdAtMs || 0) - (b.createdAtMs || 0)) * mul);
 };
 const persistAndSync = (successMsg, listOverride = null) => {
	const run = async () => {
		if (isEmbeddedInKindroid()) {
		if (!(await writeKinFile(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders: listOverride || reminders }))) throw new Error(t("kin.rem_save_storage_err"));
		await submitMailboxJob("kin_reminders_sync", {});
		}
		if (listOverride) reminders = listOverride;
		await loadAndRender();
		if (successMsg) host.showToast(successMsg);
	};
	const next = persistQueue.then(run, run);
	persistQueue = next.catch(() => {});
	return next;
 };
 const runCardMutation = async (remId, label, actionFn, okMsg, listOverride = null, revertFn = null) => {
	pendingOps.set(remId, label); renderList();
	try { actionFn?.(); await persistAndSync(okMsg, listOverride); }
	catch (err) { revertFn?.(); host.showToast(t("kin.rem_failed", { err: err.message })); }
	finally { pendingOps.delete(remId); renderList(); }
 };
 const populateFormForEdit = (r) => {
	editingId = r.id; formTitle.textContent = t("kin.rem_edit_title"); saveBtn.textContent = t("kin.rem_update");
	if (r.kinId) { kinSel.value = r.kinId; syncDestinations(); }
	destSel.value = r.destination?.type === "group" && r.destination.groupId ? `group:${r.destination.groupId}` : "main";
	delivSel.value = r.delivery || "soon"; recSel.value = r.recurrence || "once";
	recCountInp.value = String(r.remainingCount || 5); recUntilInp.value = r.untilIso ? String(r.untilIso).slice(0, 10) : "";
	feasErr.classList.add("hidden"); setFormExpanded(true, false); qf.loadFields(r); syncFormExtras();
	formCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
 };
 async function saveFromForm() {
	const fields = qf.readFields({ strictLocation: false }), destVal = destSel.value, isGroup = destVal.startsWith("group:"), rec = recSel.value;
	const rem = {
		...fields, id: editingId || uid(), enabled: true, status: "active", expiredAtMs: null,
		createdAtMs: editingId ? (reminders.find((x) => x.id === editingId)?.createdAtMs || Date.now()) : Date.now(),
		// Keep persisted Kin reminder titles strictly canonical English for backend `kin tell` isolation
		kinId: getFormTargetKin()?.id || null, title: buildAutoQueryTitle(fields, { canonical: true }).slice(0, 80),
		recurrence: rec, remainingCount: rec === "count" ? Math.max(1, Number(recCountInp.value) || 5) : null,
		untilIso: rec === "until_date" ? recUntilInp.value : null,
		delivery: isGroup && delivSel.value === "now" ? "soon" : delivSel.value,
		destination: isGroup ? { type: "group", groupId: destVal.slice(6) } : { type: "main" }, nextWakeIso: null
	};
	const feas = checkReminderFeasibility(rem, { loc: fields.locationSpec.snapshot, bortle: fields.bortle, equipmentMode: rem.equipmentMode, cats: host.getCatalogs(), dynamicEvents: host.getState().dynamicEvents, nowMs: Date.now() });
	if (!feas.ok) { feasErr.textContent = feas.hardErrors.map(formatFeasibilityMessage).join(" "); feasErr.classList.remove("hidden"); return; }
	feasErr.classList.add("hidden");
	if (feas.softWarnings.length && !(await host.showConfirmDialog({ title: t("kin.rem_feas_title"), message: `${feas.softWarnings.map(formatFeasibilityMessage).join(" ")}`, confirmLabel: t("kin.rem_feas_save"), cancelLabel: t("planner.edit") }))) return;
	if (feas.resolvedTargets?.length && fields.triggerType === "object_best_vis") {
		rem.targets = feas.resolvedTargets.map((rt, i) => ({ query: fields.targets[i]?.query || rt.name, name: rt.name, kind: rt.kind, id: rt.id || rt.messier || rt.hip || null, ra: Number.isFinite(rt.ra) ? rt.ra : null, dec: Number.isFinite(rt.dec) ? rt.dec : null, mag: Number.isFinite(rt.mag) ? rt.mag : null, eventType: rt.eventType || null, orbit: rt.orbit || null }));
		rem.ra = rem.targets[0]?.ra ?? null; rem.dec = rem.targets[0]?.dec ?? null; rem.mag = rem.targets[0]?.mag ?? null; rem.objectKind = rem.targets[0]?.kind ?? null;
	}
	const isEdit = Boolean(editingId);
	if (!isEdit && reminders.length >= MAX_REMINDERS) { feasErr.textContent = t("kin.rem_max_reached", { max: MAX_REMINDERS }); feasErr.classList.remove("hidden"); return; }
	const prevSnap = reminders.map((x) => ({ ...x })), idx = reminders.findIndex((x) => x.id === rem.id);
	if (idx >= 0) reminders[idx] = rem; else reminders.unshift(rem);
	flashReminderId = rem.id; activeSubTab = "active"; setFormExpanded(false, false);
	await runCardMutation(rem.id, isEdit ? t("kin.rem_updating") : t("kin.rem_creating"), null, isEdit ? t("kin.rem_updated") : t("kin.rem_scheduled_ok"), null, () => { reminders = prevSnap; flashReminderId = null; });
 }
 const getVisibleReminderSet = () => {
	const allKins = getKins() || [], activeKin = getActiveKin(), effAll = isActiveAiAssistant() || showAllKins || !activeKin;
	const list = effAll ? reminders : reminders.filter((r) => !r.kinId ? activeKin.id === allKins[0]?.id : r.kinId === activeKin.id);
	return { list, effAll, activeKin, allKins, scopeLabel: !effAll && activeKin ? t("kin.rem_scope_for", { name: activeKin.name }) : t("kin.rem_scope_all") };
 };
 function renderList() {
	errBanner.classList.toggle("hidden", !readError);
	if (readError) errTxt.textContent = readError;
	const { list: visible, effAll, activeKin, allKins } = getVisibleReminderSet(), aiSelected = isActiveAiAssistant();
	showAllLbl.classList.toggle("hidden", aiSelected || allKins.length <= 1); showAllChk.checked = showAllKins;
	filterHint.textContent = aiSelected ? t("kin.rem_showing_all") : (!effAll && activeKin ? t("kin.rem_filtered_to", { name: activeKin.name }) : (allKins.length > 1 ? t("kin.rem_showing_kins") : ""));
	filterBar.classList.toggle("hidden", !aiSelected && allKins.length <= 1);
	const nowMs = Date.now(), activeItems = [], expiredItems = [];
	for (const r of visible) (isExpiredRem(r, nowMs) ? expiredItems : activeItems).push(r);
	const hasExpired = expiredItems.length > 0;
	subTabsBar.classList.toggle("hidden", !hasExpired);
	if (!hasExpired && activeSubTab === "expired") activeSubTab = "active";
	tabActiveBtn.textContent = `${t("kin.rem_active")} (${activeItems.length})`; tabExpiredBtn.replaceChildren(document.createTextNode(`${t("kin.rem_expired")} (${expiredItems.length})`));
	if (clearingScope === "expired" && activeSubTab !== "expired") tabExpiredBtn.appendChild(el("span", { class: "vis-spinner", style: "width:10px;height:10px;margin-left:5px;vertical-align:middle;" }));
	tabActiveBtn.classList.toggle("active", activeSubTab === "active"); tabExpiredBtn.classList.toggle("active", activeSubTab === "expired");
	clearExpBtn.classList.toggle("hidden", !hasExpired); clearAllBtn.classList.toggle("hidden", visible.length === 0);
	clearExpBtn.disabled = clearAllBtn.disabled = createToggleBtn.disabled = clearingScope !== null;
	busyLabel.textContent = clearingScope === "expired" ? t("kin.rem_clearing_exp") : t("kin.rem_clearing");
	busyOverlay.classList.toggle("hidden", !(clearingScope === "all" || (clearingScope === "expired" && activeSubTab === "expired")));
	syncSortOptions();
	const tabItems = activeSubTab === "expired" ? expiredItems : activeItems, sorted = partitionPendingReminders(tabItems, pendingOps, sortList);
	if (tabItems.some((r) => pendingOps.has(r.id))) page = 1;
	else if (flashReminderId) { const fi = sorted.findIndex((r) => r.id === flashReminderId); if (fi >= 0) page = Math.floor(fi / PAGE_SIZE) + 1; }
	const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
	page = Math.max(1, Math.min(totalPages, page)); listBox.replaceChildren();
	if (readError && !reminders.length) return;
	if (!sorted.length) {
		const msg = activeSubTab === "expired" ? t("kin.rem_empty_expired") : t("kin.rem_empty_active");
		listBox.appendChild(el("div", { class: "muted-small", style: "padding:8px;", text: msg })); pagBar.classList.add("hidden"); return;
	}
	let flashCardEl = null;
	for (const r of sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)) {
		const isExp = isExpiredRem(r, nowMs), pendingText = pendingOps.get(r.id) || null, shouldFlash = !pendingText && r.id === flashReminderId;
		const card = mk("div", `kin-rem-card${pendingText ? " is-pending" : ""}${shouldFlash ? " kin-rem-flash" : ""}`);
		if (shouldFlash) flashCardEl = card;
		const rKin = allKins.find((k) => k.id === r.kinId) || allKins[0] || null, rKinName = rKin?.name || "Kin";
		const destChat = r.destination?.type === "group" && r.destination.groupId ? t("kin.rem_group_chat", { name: rKin?.groups?.find((g) => g.id === r.destination.groupId)?.name || r.destination.groupId }) : t("kin.rem_main_chat_short");
		const av = mk("div", "kin-rem-avatar"), avUrl = rKin?.id ? getAvatarUrl(rKin.id) : null;
		if (avUrl) av.appendChild(el("img", { src: avUrl, alt: rKinName }));
		else { av.textContent = rKinName.slice(0, 1).toUpperCase(); if (rKin?.id) ensureAvatar(rKin.id).then((u) => { if (u && av.isConnected) av.replaceChildren(el("img", { src: u, alt: rKinName })); }).catch(() => {}); }
		// Localize auto-generated reminder titles at render time while preserving custom titles verbatim
		const remCanonAuto = buildAutoQueryTitle(r, { canonical: true });
		const remDispTitle = !r.title || r.title === remCanonAuto ? buildAutoQueryTitle(r) : r.title;
		card.append(
		el("div", { class: "kin-rem-kin-row" }, av, mk("span", "muted-small kin-rem-kin-meta", `${rKinName} • ${destChat}`)),
		el("div", { class: "coord-row row-between" }, mk("strong", null, `${remDispTitle || r.targetQuery || r.eventQuery || r.triggerType}${r.targets?.length > 1 ? ` (${r.matchMode === "any" ? t("kin.rem_match_any") : r.matchMode === "at_least" ? `>=${r.matchMinCount}` : t("kin.rem_match_all")})` : ""}`), mk("span", "muted-small", pendingText ? t("kin.rem_syncing") : isExp ? t("kin.rem_expired") : r.enabled ? t("kin.rem_active") : t("kin.rem_paused")))
		);
		if (pendingText) { card.appendChild(el("div", { class: "kin-rem-pending-row" }, mk("span", "vis-spinner"), mk("span", "muted-small", pendingText))); listBox.appendChild(card); continue; }
		const twLbl = formatTimeWindowLabel(r.timeWindow), delivLbl = r.delivery === "now" ? t("kin.rem_deliv_exact") : r.delivery === "memory" ? t("kin.rem_deliv_mem") : t("kin.rem_deliv_1h");
		const recKey = r.recurrence === "until_date" ? "kin.rem_rec_until" : `kin.rem_rec_${r.recurrence}`, recLbl = t(recKey) !== recKey ? t(recKey) : r.recurrence;
		card.append(
		mk("div", "muted-small", `${r.detail || r.triggerType} • ${t("kin.rem_next")} ${r.nextEventIso ? formatLocaleDateTime(r.nextEventIso, { dateStyle: "short", timeStyle: "short" }) : (r.enabled ? t("kin.rem_scanning") : "—")}`),
		mk("div", "muted-small", `${t("kin.rem_loc")} ${localizeLocationString(r.locationSpec?.snapshot?.name || r.location?.name || "") || t("kin.rem_active_loc")}${twLbl ? ` • ${t("kin.rem_window")} ${twLbl}` : ""} • ${getOpticsLabel(r.equipmentMode || r.locationSpec?.snapshot?.equipmentMode || "naked_eye")} • ${delivLbl} • ${recLbl}${r.lastStatus ? ` • ${r.lastStatus}` : ""}`)
		);
		if (isExp && r.expiredAtMs > 0) { const dl = Math.max(0, Math.ceil((EXPIRED_RETENTION_MS - (nowMs - Number(r.expiredAtMs))) / 86400000)); card.appendChild(mk("div", "muted-small", t("kin.rem_auto_del", { days: dl }))); }
		const delBtn = mkBtn("mini-btn danger", t("hud.delete"), async () => {
		if (await host.showConfirmDialog({ title: t("kin.rem_del_title"), message: t("kin.rem_del_body", { title: remDispTitle || r.targetQuery || r.eventQuery || r.triggerType }), confirmLabel: t("hud.delete"), danger: true })) {
			await runCardMutation(r.id, t("kin.rem_deleting"), null, t("kin.rem_deleted"), reminders.filter((x) => x.id !== r.id));
		}
		});
		card.appendChild(el("div", { class: "btn-row" },
		isExp ? mkBtn("mini-btn accent", t("kin.rem_reactivate"), () => { reactivatingId = reactivatingId === r.id ? null : r.id; renderList(); })
			: [mkBtn("mini-btn", r.enabled ? t("kin.rem_pause") : t("kin.rem_enable"), () => { const pe = r.enabled, ps = r.status, nextOn = !r.enabled; runCardMutation(r.id, t("kin.rem_syncing"), () => { r.enabled = nextOn; r.status = nextOn ? "active" : "paused"; }, nextOn ? t("kin.rem_enable") : t("kin.rem_pause"), null, () => { r.enabled = pe; r.status = ps; }); }), mkBtn("mini-btn", t("planner.edit"), () => populateFormForEdit(r))],
		delBtn
		));
		if (isExp && reactivatingId === r.id) {
		const modeSel = el("select", { class: "input-dark input-compact" }, [["once", t("kin.rem_run_once")], ["count", t("kin.rem_run_count")], ["until_date", t("kin.rem_run_until")]].map(([v, lbl]) => mkOpt(v, lbl)));
		const nIn = el("input", { type: "number", min: "1", max: "100", value: "3", class: "input-dark input-compact hidden w-sm" }), dIn = el("input", { type: "date", class: "input-dark input-compact hidden" });
		modeSel.addEventListener("change", () => { nIn.classList.toggle("hidden", modeSel.value !== "count"); dIn.classList.toggle("hidden", modeSel.value !== "until_date"); });
		card.appendChild(el("div", { class: "kin-rem-react-box" }, modeSel, nIn, dIn,
			mkBtn("mini-btn accent", t("hud.confirm"), async () => {
			const m = modeSel.value;
			if (m === "until_date" && (!dIn.value || parseUntilMs(dIn.value) < Date.now())) { host.showToast(t("kin.rem_invalid_date")); return; }
			const prev = { ...r }; reactivatingId = null; activeSubTab = "active"; flashReminderId = r.id;
			await runCardMutation(r.id, t("kin.rem_reactivating"), () => Object.assign(r, { recurrence: m, remainingCount: m === "count" ? Math.max(1, Math.round(Number(nIn.value) || 3)) : null, untilIso: m === "until_date" ? dIn.value : null, enabled: true, status: "active", expiredAtMs: null, searchAfterMs: Date.now() + 60000, nextWakeIso: null }), t("kin.rem_reactivated"), null, () => { Object.assign(r, prev); flashReminderId = null; });
			}),
			mkBtn("mini-btn", t("hud.cancel"), () => { reactivatingId = null; renderList(); })
		));
		}
		listBox.appendChild(card);
	}
	if (flashCardEl) { flashReminderId = null; requestAnimationFrame(() => flashCardEl.scrollIntoView({ behavior: "smooth", block: "nearest" })); }
	pagBar.replaceChildren();
	if (totalPages > 1) {
		pagBar.classList.remove("hidden");
		pagBar.append(mkBtn("mini-btn", t("kin.rem_prev"), () => { page = Math.max(1, page - 1); renderList(); }, { disabled: page <= 1 }), mk("span", "muted-small", t("kin.rem_page_of", { page, total: totalPages, count: sorted.length })), mkBtn("mini-btn", t("kin.rem_next_page"), () => { page = Math.min(totalPages, page + 1); renderList(); }, { disabled: page >= totalPages }));
	} else pagBar.classList.add("hidden");
 }
 async function loadAndRender() {
	readError = null;
	if (isEmbeddedInKindroid()) {
		const res = await readKinJson(REMINDERS_PATH, 7000);
		if (!res.ok) { readError = res.timeout ? t("kin.rem_read_timeout") : t("kin.rem_read_err"); renderList(); return; }
		reminders = Array.isArray(res.data?.reminders) ? res.data.reminders : [];
	}
	onRemindersUpdated?.(reminders); renderList();
 }
 async function bulkClear(scope) {
	const { list, scopeLabel } = getVisibleReminderSet(), delSet = new Set((scope === "expired" ? list.filter((r) => isExpiredRem(r)) : list).map((r) => r.id));
	if (!delSet.size || clearingScope || !(await host.showConfirmDialog({ title: scope === "expired" ? t("kin.rem_clear_exp_title") : t("kin.rem_clear_title"), message: scope === "expired" ? t("kin.rem_clear_exp_msg", { count: delSet.size, scope: scopeLabel }) : t("kin.rem_clear_all_msg", { count: delSet.size, scope: scopeLabel }), confirmLabel: scope === "expired" ? t("kin.rem_clear_expired") : t("debug.delete_all"), danger: true }))) return;
	clearingScope = scope; host.showToast(scope === "expired" ? t("kin.rem_clearing_exp") : t("kin.rem_clearing")); renderList();
	try { await persistAndSync(t("kin.rem_cleared", { count: delSet.size }), reminders.filter((r) => !delSet.has(r.id))); }
	catch (err) { host.showToast(t("kin.clear_failed", { err: err.message })); }
	finally { clearingScope = null; renderList(); }
 }
 for (const node of [destSel, delivSel, recSel]) node.addEventListener("change", syncFormExtras);
 kinSel.addEventListener("change", () => { syncDestinations(); syncFormUi(); });
 showAllChk.addEventListener("change", () => { showAllKins = showAllChk.checked; page = 1; renderList(); });
 sortSelect.addEventListener("change", () => { sortPrefs[activeSubTab].by = sortSelect.value; page = 1; renderList(); });
 qf.renderObjectRows();
 onI18nChange(() => {
	tDom(container);
	createToggleBtn.textContent = formExpanded ? t("kin.rem_hide_form") : t("kin.rem_create");
	formTitle.textContent = editingId ? t("kin.rem_edit_title") : t("kin.rem_new_title");
	saveBtn.textContent = editingId ? t("kin.rem_update") : t("kin.rem_save");
	const setOpts = (sel, pairs) => { const c = sel.value; for (let i = 0; i < pairs.length && i < sel.options.length; i++) sel.options[i].textContent = pairs[i][1]; sel.value = c; };
	setOpts(delivSel, [["soon", t("kin.rem_deliv_soon")], ["now", t("kin.rem_deliv_now")], ["memory", t("kin.rem_deliv_memory")]]);
	setOpts(recSel, [["once", t("kin.rem_rec_once")], ["count", t("kin.rem_rec_count")], ["until_date", t("kin.rem_rec_until")], ["forever", t("kin.rem_rec_forever")]]);
	sortDirBtn.title = t("kin.rem_sort_toggle");
	syncDestinations(); syncFormExtras(); renderList();
 });
 return {
	loadAndRender, syncDestinations, syncFormUi, getReminders: () => reminders.slice(), refreshIfMounted: () => loadAndRender(),
	openCreateForSubject(item) {
		if (!item) return;
		setFormExpanded(true, true); f.triggerSel.value = item.kind === "event" ? "event_before" : "object_best_vis";
		if (item.kind === "event") f.eventInp.value = item.name || item.id || "";
		else qf.setTargets([{ query: item.name || item.messier || item.id || "", resolved: item }]);
		syncFormUi();
	}
 };
}
