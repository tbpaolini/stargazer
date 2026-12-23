/** @file Modular Kin Sky Reminders UI built on shared query_form_ui with pagination, tabs, sorting, and reactivation */
import { isEmbeddedInKindroid, readKinJson, writeKinFile, submitMailboxJob } from "./kin_bridge.js";
import { checkReminderFeasibility } from "./reminder_feasibility.js";
import { OPTICS_LABELS, buildAutoQueryTitle, appendQueryFormRows, createQueryForm } from "./query_form_ui.js";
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
 const errTxt = mk("span", null, ""), errBanner = el("div", { class: "kin-err-banner hidden" }, errTxt, mkBtn("mini-btn accent", "Retry", () => loadAndRender()));
 const noKinsNote = mk("div", "kin-warn hidden", "Connect at least one Kin in Kindroid Apps settings to create and receive proactive Sky Reminders.");
 const createToggleBtn = mkBtn("kin-rem-create-btn", "＋ Create new reminder...", () => setFormExpanded(!formExpanded, !formExpanded));
 const formTitle = el("strong", { id: "kin-rem-form-title", style: "font-size:12px;", text: "New Sky Reminder" });
 const cancelBtn = mkBtn("mini-btn", "Collapse", () => setFormExpanded(false, false), { id: "btn-kin-rem-cancel" });
 const kinSel = el("select", { id: "rem-kin-select", class: "input-dark input-compact" });
 const kinRow = el("div", { id: "rem-kin-row", class: "coord-row hidden row-center" }, el("label", { for: "rem-kin-select", class: "muted-small", text: "Target Kin:" }), kinSel);
 const destSel = el("select", { id: "rem-dest", class: "input-dark input-compact" });
 const delivSel = el("select", { id: "rem-delivery", class: "input-dark input-compact" }, [["soon", "Reach out soon (within ~1h of set time)"], ["now", "Exact time (1-on-1 only)"], ["memory", "Memory only (no proactive message)"]].map(([v, t]) => mkOpt(v, t)));
 const recSel = el("select", { id: "rem-recurrence", class: "input-dark input-compact" }, [["once", "Once"], ["count", "Fixed count (N times)"], ["until_date", "Until date"], ["forever", "Until disabled"]].map(([v, t]) => mkOpt(v, t)));
 const recCountInp = el("input", { id: "rem-rec-count", type: "number", min: "1", max: "100", value: "5", class: "input-dark input-compact hidden w-sm" });
 const recUntilInp = el("input", { id: "rem-rec-until", type: "date", class: "input-dark input-compact hidden" });
 const recExtra = el("div", { id: "rem-rec-extra", class: "coord-row hidden" }, recCountInp, recUntilInp);
 const delivWarn = el("div", { id: "rem-delivery-warn", class: "kin-warn hidden" });
 const feasErr = el("div", { id: "rem-feas-error", class: "kin-warn hidden rem-feas-err" });
 const saveBtn = mkBtn("mini-btn accent", "Save Reminder & Schedule", () => saveFromForm(), { id: "btn-rem-save" });
 const qf = createQueryForm({ prefix: "rem", host, onFormChange: syncFormExtras, onClearError: () => feasErr.classList.add("hidden"), useViewMode: "camera" });
 const f = qf.els;
 const formCard = el("div", { class: "kin-rem-form-card hidden" }, el("div", { class: "coord-row row-between" }, formTitle, cancelBtn), kinRow);
 appendQueryFormRows(formCard, qf, { triggerExtra: destSel, afterLocRow: el("div", { class: "coord-row" }, delivSel, recSel) });
 formCard.insertBefore(recExtra, formCard.querySelector(".coord-row.row-between.row-wrap"));
 formCard.insertBefore(delivWarn, formCard.querySelector(".coord-row.row-between.row-wrap"));
 formCard.append(feasErr, saveBtn);
 const showAllChk = el("input", { id: "rem-show-all-kins", type: "checkbox" });
 const showAllLbl = el("label", { class: "toggle" }, showAllChk, mk("span", "muted-small", "Show all reminders"));
 const filterHint = mk("span", "muted-small"), filterBar = el("div", { class: "kin-rem-filter-bar" }, showAllLbl, filterHint);
 const tabActiveBtn = mkBtn("tab-btn active", "Active", () => { activeSubTab = "active"; page = 1; renderList(); });
 const tabExpiredBtn = mkBtn("tab-btn", "Expired", () => { activeSubTab = "expired"; page = 1; renderList(); });
 const subTabsBar = el("div", { class: "tab-bar kin-rem-subtabs hidden" }, tabActiveBtn, tabExpiredBtn);
 const sortSelect = mk("select", "input-dark input-compact");
 const sortDirBtn = mkBtn("mini-btn", "↑", () => { sortPrefs[activeSubTab].dir = sortPrefs[activeSubTab].dir === "asc" ? "desc" : "asc"; page = 1; renderList(); }, { title: "Toggle sort order" });
 const clearExpBtn = mkBtn("mini-btn danger hidden", "Clear Expired", () => bulkClear("expired"));
 const clearAllBtn = mkBtn("mini-btn danger hidden", "Clear All", () => bulkClear("all"));
 const ctrlRow = el("div", { class: "kin-rem-ctrl-row" }, el("div", { class: "coord-row row-center" }, sortSelect, sortDirBtn), el("div", { class: "btn-row" }, clearExpBtn, clearAllBtn));
 const listBox = mk("div", "list-stack"), pagBar = mk("div", "pagination-bar hidden"), busyLabel = mk("span", "muted-small", "Clearing reminders…");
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
	destSel.replaceChildren(mkOpt("main", `1-on-1 Main Chat (${kin?.name || "Kin"})`), ...(kin?.groups || []).map((g) => mkOpt(`group:${g.id}`, `Group: ${g.name}`)));
 }
 function syncFormExtras() {
	const rec = recSel.value, isGroup = destSel.value.startsWith("group:"), deliv = delivSel.value;
	recExtra.classList.toggle("hidden", rec === "once" || rec === "forever");
	recCountInp.classList.toggle("hidden", rec !== "count"); recUntilInp.classList.toggle("hidden", rec !== "until_date");
	const nowOpt = delivSel.querySelector('option[value="now"]');
	if (nowOpt) nowOpt.disabled = isGroup;
	if (isGroup && deliv === "now") delivSel.value = "soon";
	if (isGroup && deliv === "now") { delivWarn.textContent = "Group chats only support 'Reach out soon' or 'Memory only'."; delivWarn.classList.remove("hidden"); }
	else if (delivSel.value === "now") { delivWarn.textContent = "Kindroid limits '--reach-out now' to 12/day per account and honors quiet hours."; delivWarn.classList.remove("hidden"); }
	else delivWarn.classList.add("hidden");
 }
 const syncFormUi = () => { qf.sync(); syncFormExtras(); };
 function setFormExpanded(open, resetDefaults = false) {
	formExpanded = Boolean(open); formCard.classList.toggle("hidden", !formExpanded);
	createToggleBtn.textContent = formExpanded ? "− Hide reminder form" : "＋ Create new reminder...";
	if (!formExpanded) { editingId = null; feasErr.classList.add("hidden"); return; }
	if (resetDefaults) {
		const cfg = getKinSettings?.() || {};
		editingId = null; formTitle.textContent = "New Sky Reminder"; saveBtn.textContent = "Save Reminder & Schedule";
		recSel.value = "once"; recCountInp.value = "5"; recUntilInp.value = "";
		delivSel.value = cfg.reminderDefaults?.delivery || "soon"; feasErr.classList.add("hidden");
		qf.resetFields({ useLight: cfg.reminderDefaults?.useLightSettings !== false }); syncFormExtras();
	}
 }
 const syncSortOptions = () => {
	const opts = (activeSubTab === "expired" ? [["last_run", "Sort: Last run"], ["recent", "Sort: Recently added"]] : [["next_run", "Sort: Next run"], ["last_run", "Sort: Last run"], ["recent", "Sort: Recently added"]]).map(([v, t]) => mkOpt(v, t));
	const pref = sortPrefs[activeSubTab] || (sortPrefs[activeSubTab] = { by: opts[0].value, dir: activeSubTab === "expired" ? "desc" : "asc" });
	if (!opts.some((o) => o.value === pref.by)) pref.by = opts[0].value;
	sortSelect.replaceChildren(...opts); sortSelect.value = pref.by;
	sortDirBtn.textContent = pref.dir === "asc" ? "↑ Asc" : "↓ Desc";
 };
 const sortList = (list) => {
	const pref = sortPrefs[activeSubTab] || { by: "next_run", dir: "asc" }, mul = pref.dir === "asc" ? 1 : -1, far = pref.dir === "asc" ? Number.MAX_SAFE_INTEGER : -1;
	return [...list].sort((a, b) => pref.by === "next_run" ? ((a.nextEventIso ? Date.parse(a.nextEventIso) : far) - (b.nextEventIso ? Date.parse(b.nextEventIso) : far)) * mul : pref.by === "last_run" ? ((a.lastFiredIso ? Date.parse(a.lastFiredIso) : 0) - (b.lastFiredIso ? Date.parse(b.lastFiredIso) : 0)) * mul : ((a.createdAtMs || 0) - (b.createdAtMs || 0)) * mul);
 };
 const persistAndSync = (successMsg, listOverride = null) => {
	const run = async () => {
		if (isEmbeddedInKindroid()) {
		if (!(await writeKinFile(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders: listOverride || reminders }))) throw new Error("Failed to save reminders to storage.");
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
	catch (err) { revertFn?.(); host.showToast(`Failed: ${err.message}`); }
	finally { pendingOps.delete(remId); renderList(); }
 };
 const populateFormForEdit = (r) => {
	editingId = r.id; formTitle.textContent = "Edit Sky Reminder"; saveBtn.textContent = "Update Reminder";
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
		kinId: getFormTargetKin()?.id || null, title: buildAutoQueryTitle(fields).slice(0, 80),
		recurrence: rec, remainingCount: rec === "count" ? Math.max(1, Number(recCountInp.value) || 5) : null,
		untilIso: rec === "until_date" ? recUntilInp.value : null,
		delivery: isGroup && delivSel.value === "now" ? "soon" : delivSel.value,
		destination: isGroup ? { type: "group", groupId: destVal.slice(6) } : { type: "main" }, nextWakeIso: null
	};
	const feas = checkReminderFeasibility(rem, { loc: fields.locationSpec.snapshot, bortle: fields.bortle, equipmentMode: rem.equipmentMode, cats: host.getCatalogs(), dynamicEvents: host.getState().dynamicEvents, nowMs: Date.now() });
	if (!feas.ok) { feasErr.textContent = feas.hardErrors.join(" "); feasErr.classList.remove("hidden"); return; }
	feasErr.classList.add("hidden");
	if (feas.softWarnings.length && !(await host.showConfirmDialog({ title: "Feasibility Warning", message: `${feas.softWarnings.join(" ")}\n\nSave this reminder anyway?`, confirmLabel: "Save anyway", cancelLabel: "Edit" }))) return;
	if (feas.resolvedTargets?.length && fields.triggerType === "object_best_vis") {
		rem.targets = feas.resolvedTargets.map((rt, i) => ({ query: fields.targets[i]?.query || rt.name, name: rt.name, kind: rt.kind, id: rt.id || rt.messier || rt.hip || null, ra: Number.isFinite(rt.ra) ? rt.ra : null, dec: Number.isFinite(rt.dec) ? rt.dec : null, mag: Number.isFinite(rt.mag) ? rt.mag : null, eventType: rt.eventType || null, orbit: rt.orbit || null }));
		rem.ra = rem.targets[0]?.ra ?? null; rem.dec = rem.targets[0]?.dec ?? null; rem.mag = rem.targets[0]?.mag ?? null; rem.objectKind = rem.targets[0]?.kind ?? null;
	}
	const isEdit = Boolean(editingId);
	if (!isEdit && reminders.length >= MAX_REMINDERS) { feasErr.textContent = `Maximum of ${MAX_REMINDERS} reminders reached.`; feasErr.classList.remove("hidden"); return; }
	const prevSnap = reminders.map((x) => ({ ...x })), idx = reminders.findIndex((x) => x.id === rem.id);
	if (idx >= 0) reminders[idx] = rem; else reminders.unshift(rem);
	flashReminderId = rem.id; activeSubTab = "active"; setFormExpanded(false, false);
	await runCardMutation(rem.id, isEdit ? "Updating reminder…" : "Creating & scheduling reminder…", null, isEdit ? "Reminder updated!" : "Reminder scheduled!", null, () => { reminders = prevSnap; flashReminderId = null; });
 }
 const getVisibleReminderSet = () => {
	const allKins = getKins() || [], activeKin = getActiveKin(), effAll = isActiveAiAssistant() || showAllKins || !activeKin;
	const list = effAll ? reminders : reminders.filter((r) => !r.kinId ? activeKin.id === allKins[0]?.id : r.kinId === activeKin.id);
	return { list, effAll, activeKin, allKins, scopeLabel: !effAll && activeKin ? `for ${activeKin.name}` : "across all Kins" };
 };
 function renderList() {
	errBanner.classList.toggle("hidden", !readError);
	if (readError) errTxt.textContent = readError;
	const { list: visible, effAll, activeKin, allKins } = getVisibleReminderSet(), aiSelected = isActiveAiAssistant();
	showAllLbl.classList.toggle("hidden", aiSelected || allKins.length <= 1); showAllChk.checked = showAllKins;
	filterHint.textContent = aiSelected ? "Showing all Kins' reminders" : (!effAll && activeKin ? `Filtered to ${activeKin.name}` : (allKins.length > 1 ? "Showing all Kins" : ""));
	filterBar.classList.toggle("hidden", !aiSelected && allKins.length <= 1);
	const nowMs = Date.now(), activeItems = [], expiredItems = [];
	for (const r of visible) (isExpiredRem(r, nowMs) ? expiredItems : activeItems).push(r);
	const hasExpired = expiredItems.length > 0;
	subTabsBar.classList.toggle("hidden", !hasExpired);
	if (!hasExpired && activeSubTab === "expired") activeSubTab = "active";
	tabActiveBtn.textContent = `Active (${activeItems.length})`; tabExpiredBtn.replaceChildren(document.createTextNode(`Expired (${expiredItems.length})`));
	if (clearingScope === "expired" && activeSubTab !== "expired") tabExpiredBtn.appendChild(el("span", { class: "vis-spinner", style: "width:10px;height:10px;margin-left:5px;vertical-align:middle;" }));
	tabActiveBtn.classList.toggle("active", activeSubTab === "active"); tabExpiredBtn.classList.toggle("active", activeSubTab === "expired");
	clearExpBtn.classList.toggle("hidden", !hasExpired); clearAllBtn.classList.toggle("hidden", visible.length === 0);
	clearExpBtn.disabled = clearAllBtn.disabled = createToggleBtn.disabled = clearingScope !== null;
	busyLabel.textContent = clearingScope === "expired" ? "Clearing expired reminders…" : "Clearing reminders…";
	busyOverlay.classList.toggle("hidden", !(clearingScope === "all" || (clearingScope === "expired" && activeSubTab === "expired")));
	syncSortOptions();
	const tabItems = activeSubTab === "expired" ? expiredItems : activeItems, sorted = partitionPendingReminders(tabItems, pendingOps, sortList);
	if (tabItems.some((r) => pendingOps.has(r.id))) page = 1;
	else if (flashReminderId) { const fi = sorted.findIndex((r) => r.id === flashReminderId); if (fi >= 0) page = Math.floor(fi / PAGE_SIZE) + 1; }
	const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
	page = Math.max(1, Math.min(totalPages, page)); listBox.replaceChildren();
	if (readError && !reminders.length) return;
	if (!sorted.length) {
		const msg = activeSubTab === "expired" ? "No expired reminders." : (!effAll && reminders.length > 0 && activeKin ? `No active reminders for ${activeKin.name}. Toggle "Show all reminders" to view other Kins.` : 'No active sky reminders yet. Tap "Create new reminder..." above.');
		listBox.appendChild(el("div", { class: "muted-small", style: "padding:8px;", text: msg })); pagBar.classList.add("hidden"); return;
	}
	let flashCardEl = null;
	for (const r of sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)) {
		const isExp = isExpiredRem(r, nowMs), pendingText = pendingOps.get(r.id) || null, shouldFlash = !pendingText && r.id === flashReminderId;
		const card = mk("div", `kin-rem-card${pendingText ? " is-pending" : ""}${shouldFlash ? " kin-rem-flash" : ""}`);
		if (shouldFlash) flashCardEl = card;
		const rKin = allKins.find((k) => k.id === r.kinId) || allKins[0] || null, rKinName = rKin?.name || "Kin";
		const destChat = r.destination?.type === "group" && r.destination.groupId ? `Group: ${rKin?.groups?.find((g) => g.id === r.destination.groupId)?.name || r.destination.groupId}` : "1-on-1 Main Chat";
		const av = mk("div", "kin-rem-avatar"), avUrl = rKin?.id ? getAvatarUrl(rKin.id) : null;
		if (avUrl) av.appendChild(el("img", { src: avUrl, alt: rKinName }));
		else { av.textContent = rKinName.slice(0, 1).toUpperCase(); if (rKin?.id) ensureAvatar(rKin.id).then((u) => { if (u && av.isConnected) av.replaceChildren(el("img", { src: u, alt: rKinName })); }).catch(() => {}); }
		card.append(
		el("div", { class: "kin-rem-kin-row" }, av, mk("span", "muted-small kin-rem-kin-meta", `${rKinName} • ${destChat}`)),
		el("div", { class: "coord-row row-between" }, mk("strong", null, `${r.title || r.targetQuery || r.eventQuery || r.triggerType}${r.targets?.length > 1 ? ` (${r.matchMode === "any" ? "Any" : r.matchMode === "at_least" ? `>=${r.matchMinCount}` : "All"})` : ""}`), mk("span", "muted-small", pendingText ? "Syncing…" : isExp ? "Expired" : r.enabled ? "Active" : "Paused"))
		);
		if (pendingText) { card.appendChild(el("div", { class: "kin-rem-pending-row" }, mk("span", "vis-spinner"), mk("span", "muted-small", pendingText))); listBox.appendChild(card); continue; }
		const twLbl = formatTimeWindowLabel(r.timeWindow), delivLbl = r.delivery === "now" ? "Exact time" : r.delivery === "memory" ? "Memory only" : "Within ~1h";
		card.append(
		mk("div", "muted-small", `${r.detail || r.triggerType} • Next: ${r.nextEventIso ? new Date(r.nextEventIso).toLocaleString() : (r.enabled ? "Scanning" : "—")}`),
		mk("div", "muted-small", `Loc: ${r.locationSpec?.snapshot?.name || r.location?.name || "Active Location"}${twLbl ? ` • Window: ${twLbl}` : ""} • ${OPTICS_LABELS[r.equipmentMode || r.locationSpec?.snapshot?.equipmentMode] || "Naked Eye"} • ${delivLbl} • ${r.recurrence}${r.lastStatus ? ` • ${r.lastStatus}` : ""}`)
		);
		if (isExp && r.expiredAtMs > 0) { const dl = Math.max(0, Math.ceil((EXPIRED_RETENTION_MS - (nowMs - Number(r.expiredAtMs))) / 86400000)); card.appendChild(mk("div", "muted-small", `Auto-deletes in ${dl} day${dl === 1 ? "" : "s"}`)); }
		const delBtn = mkBtn("mini-btn danger", "Delete", async () => {
		if (await host.showConfirmDialog({ title: "Delete Reminder", message: `Delete reminder "${r.title || r.targetQuery || r.eventQuery || r.triggerType}"?`, confirmLabel: "Delete", danger: true })) {
			await runCardMutation(r.id, "Deleting reminder…", null, "Reminder deleted.", reminders.filter((x) => x.id !== r.id));
		}
		});
		card.appendChild(el("div", { class: "btn-row" },
		isExp ? mkBtn("mini-btn accent", "↻ Reactivate", () => { reactivatingId = reactivatingId === r.id ? null : r.id; renderList(); })
			: [mkBtn("mini-btn", r.enabled ? "Pause" : "Enable", () => { const pe = r.enabled, ps = r.status, nextOn = !r.enabled; runCardMutation(r.id, "Updating reminder…", () => { r.enabled = nextOn; r.status = nextOn ? "active" : "paused"; }, nextOn ? "Reminder enabled." : "Reminder paused.", null, () => { r.enabled = pe; r.status = ps; }); }), mkBtn("mini-btn", "Edit", () => populateFormForEdit(r))],
		delBtn
		));
		if (isExp && reactivatingId === r.id) {
		const modeSel = el("select", { class: "input-dark input-compact" }, [["once", "Run once more"], ["count", "Run N more times"], ["until_date", "Run until date"]].map(([v, t]) => mkOpt(v, t)));
		const nIn = el("input", { type: "number", min: "1", max: "100", value: "3", class: "input-dark input-compact hidden w-sm" }), dIn = el("input", { type: "date", class: "input-dark input-compact hidden" });
		modeSel.addEventListener("change", () => { nIn.classList.toggle("hidden", modeSel.value !== "count"); dIn.classList.toggle("hidden", modeSel.value !== "until_date"); });
		card.appendChild(el("div", { class: "kin-rem-react-box" }, modeSel, nIn, dIn,
			mkBtn("mini-btn accent", "Confirm", async () => {
			const m = modeSel.value;
			if (m === "until_date" && (!dIn.value || parseUntilMs(dIn.value) < Date.now())) { host.showToast("Choose a valid future date."); return; }
			const prev = { ...r }; reactivatingId = null; activeSubTab = "active"; flashReminderId = r.id;
			await runCardMutation(r.id, "Reactivating reminder…", () => Object.assign(r, { recurrence: m, remainingCount: m === "count" ? Math.max(1, Math.round(Number(nIn.value) || 3)) : null, untilIso: m === "until_date" ? dIn.value : null, enabled: true, status: "active", expiredAtMs: null, searchAfterMs: Date.now() + 60000, nextWakeIso: null }), "Reminder reactivated!", null, () => { Object.assign(r, prev); flashReminderId = null; });
			}),
			mkBtn("mini-btn", "Cancel", () => { reactivatingId = null; renderList(); })
		));
		}
		listBox.appendChild(card);
	}
	if (flashCardEl) { flashReminderId = null; requestAnimationFrame(() => flashCardEl.scrollIntoView({ behavior: "smooth", block: "nearest" })); }
	pagBar.replaceChildren();
	if (totalPages > 1) {
		pagBar.classList.remove("hidden");
		pagBar.append(mkBtn("mini-btn", "◀ Prev", () => { page = Math.max(1, page - 1); renderList(); }, { disabled: page <= 1 }), mk("span", "muted-small", `Page ${page} / ${totalPages} (${sorted.length})`), mkBtn("mini-btn", "Next ▶", () => { page = Math.min(totalPages, page + 1); renderList(); }, { disabled: page >= totalPages }));
	} else pagBar.classList.add("hidden");
 }
 async function loadAndRender() {
	readError = null;
	if (isEmbeddedInKindroid()) {
		const res = await readKinJson(REMINDERS_PATH, 7000);
		if (!res.ok) { readError = res.timeout ? "Timed out reading reminders. Tap Retry — saved reminders were not overwritten." : "Could not read reminders from Kindroid storage."; renderList(); return; }
		reminders = Array.isArray(res.data?.reminders) ? res.data.reminders : [];
	}
	onRemindersUpdated?.(reminders); renderList();
 }
 async function bulkClear(scope) {
	const { list, scopeLabel } = getVisibleReminderSet(), delSet = new Set((scope === "expired" ? list.filter((r) => isExpiredRem(r)) : list).map((r) => r.id));
	if (!delSet.size || clearingScope || !(await host.showConfirmDialog({ title: scope === "expired" ? "Clear Expired Reminders" : "Clear Reminders", message: `Delete ${delSet.size} ${scope === "expired" ? "expired " : ""}reminder${delSet.size === 1 ? "" : "s"} ${scopeLabel}?`, confirmLabel: scope === "expired" ? "Clear Expired" : "Delete All", danger: true }))) return;
	clearingScope = scope; host.showToast(scope === "expired" ? "Clearing expired reminders…" : "Clearing reminders…"); renderList();
	try { await persistAndSync(`Cleared ${delSet.size} reminder${delSet.size === 1 ? "" : "s"}.`, reminders.filter((r) => !delSet.has(r.id))); }
	catch (err) { host.showToast(`Clear failed: ${err.message}`); }
	finally { clearingScope = null; renderList(); }
 }
 for (const node of [destSel, delivSel, recSel]) node.addEventListener("change", syncFormExtras);
 kinSel.addEventListener("change", () => { syncDestinations(); syncFormUi(); });
 showAllChk.addEventListener("change", () => { showAllKins = showAllChk.checked; page = 1; renderList(); });
 sortSelect.addEventListener("change", () => { sortPrefs[activeSubTab].by = sortSelect.value; page = 1; renderList(); });
 qf.renderObjectRows();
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
