/** @file Modular Kin Sky Reminders UI: collapsible form, autocomplete, multi-obj targets, location selector, feasibility checks, pagination, tabs, sorting and reactivation */
import { isEmbeddedInKindroid, readKinJson, writeKinFile, submitMailboxJob } from "./kin_bridge.js";
import { searchObjectsWithFuzzy, searchCitiesWithFuzzy } from "./search_utils.js";
import { searchEvents } from "./events_engine.js";
import { checkReminderFeasibility, normalizeReminderTargets } from "./reminder_feasibility.js";
import {
 REMINDERS_PATH,
 EXPIRED_RETENTION_MS,
 parseUntilMs,
 isReminderExpired as isExpiredRem,
 parseTimeMinutes,
 formatTimeMinutes,
 normalizeTimeWindow,
 formatTimeWindowLabel,
 uid,
 mk,
 mkOpt
} from "./shared_utils.js";
export { REMINDERS_PATH };
/* Constants & DOM Helpers                                                    */
const PAGE_SIZE = 10;
const OPTICS_LABELS = {
 naked_eye: "Naked Eye",
 amateur: "Binoculars / Scope",
 long_exposure: "Long Exposure"
};
function parseCoordsInput(raw) {
 const m = String(raw || "").trim().match(/^(-?\d+(?:\.\d+)?)\s*(?:,\s*|\s+)(-?\d+(?:\.\d+)?)$/);
 if (!m) return null;
 const lat = Number(m[1]), lon = Number(m[2]);
 return Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 ? { lat, lon } : null;
}
/* Reusable Keyboard + Click Typeahead Autocomplete                           */
function attachAutocomplete(inputEl, listEl, getSuggestions, onSelect) {
 let activeIdx = -1;
 let items = [];
 const close = () => {
 items = [];
 activeIdx = -1;
 listEl.replaceChildren();
 listEl.classList.add("hidden");
 };
 const render = () => {
 const q = inputEl.value.trim();
 items = q ? (getSuggestions(q) || []).slice(0, 8) : [];
 activeIdx = -1;
 listEl.replaceChildren();
 if (!items.length) { listEl.classList.add("hidden"); return; }
 items.forEach((it, idx) => {
	const btn = mk("button", "kin-ac-item");
	btn.type = "button";
	const main = mk("strong", null, it.label);
	const sub = mk("span", "muted-small", it.sub || "");
	btn.append(main, sub);
	btn.addEventListener("pointerdown", (ev) => {
	ev.preventDefault();
	onSelect(it);
	close();
	});
	listEl.appendChild(btn);
	btn.dataset.idx = String(idx);
 });
 listEl.classList.remove("hidden");
 };
 const highlight = () => {
 const btns = listEl.querySelectorAll(".kin-ac-item");
 btns.forEach((b, i) => b.classList.toggle("active", i === activeIdx));
 };
 inputEl.addEventListener("input", render);
 inputEl.addEventListener("focus", render);
 inputEl.addEventListener("blur", () => setTimeout(close, 160));
 inputEl.addEventListener("keydown", (ev) => {
 if (listEl.classList.contains("hidden") || !items.length) return;
 if (ev.key === "ArrowDown") { ev.preventDefault(); activeIdx = (activeIdx + 1) % items.length; highlight(); }
 else if (ev.key === "ArrowUp") { ev.preventDefault(); activeIdx = (activeIdx - 1 + items.length) % items.length; highlight(); }
 else if (ev.key === "Enter" && activeIdx >= 0 && items[activeIdx]) { ev.preventDefault(); ev.stopPropagation(); onSelect(items[activeIdx]); close(); }
 else if (ev.key === "Escape") { ev.stopPropagation(); close(); }
 });
}
/* Reminders Controller Factory                                               */
/** Partition reminders so any pending ("Saving..."/"Updating...") items stay pinned at the top while all remaining items follow the active sort order @param {Array<obj>} list Reminders in the cur tab/filter @param {Set<str>|Map<str,any>} pendingMap Pending reminder IDs @param {Function} sortFn Comparator/sorter function for non-pending items @returns {Array<obj>} Ordered reminders with pending cards pinned first */
export function partitionPendingReminders(list, pendingMap, sortFn) {
 const pending = [];
 const regular = [];
 for (const r of list || []) {
 if (r && pendingMap && pendingMap.has(r.id)) pending.push(r);
 else regular.push(r);
 }
 return [...pending, ...sortFn(regular)];
}
/** Mount and manage the upgraded Kin Reminders tab inside the Kins panel @param {obj} opts Controller config @param {HTMLElement} opts.container Target `#kin-reminders-pane` element @param {obj} opts.host App host bridge (`getState`, `getCatalogs`, `getUnifiedEvents`, `getSnapshotDate`, `showConfirmDialog`, `showToast`) @param {Function} opts.getActiveKin Callback returning active Kin `{ id,name,groups }` or null when an AI assistant is active @param {Function} [opts.getKins] Callback returning all attached Kins @param {Function} [opts.getAvatarUrl] Callback returning cached avatar obj URL for a Kin ID @param {Function} [opts.ensureAvatar] Callback fetching a Kin avatar asynchronously @param {Function} [opts.isActiveAiAssistant] Callback returning true when an AI assistant is selected @param {Function} opts.getKinSettings Callback returning cur Integration opts @param {Function} [opts.onRemindersUpdated] callback notified whenever reminders list loads/updates @returns {obj} Public Reminders UI controller (`loadAndRender`, `syncDestinations`, `openCreateForSubject`, `getReminders`, `refreshIfMounted`) */
export function createRemindersUi({
 container,
 host,
 getActiveKin,
 getKins = () => { const k = getActiveKin?.(); return k ? [k] : []; },
 getAvatarUrl = () => null,
 ensureAvatar = async () => null,
 isActiveAiAssistant = () => false,
 getKinSettings,
 onRemindersUpdated
}) {
 let reminders = [];
 let readError = null;
 let formExpanded = false;
 let editingId = null;
 let activeSubTab = "active";
 let page = 1;
 const sortPrefs = {
 active: { by: "next_run", dir: "asc" },
 expired: { by: "last_run", dir: "desc" }
 };
 let showAllKins = false;
 let flashReminderId = null;
 let reactivatingId = null;
 let draftTargets = [{ query: "", resolved: null }];
 let draftCustomLoc = null;
 let clearingScope = null; // null | "expired" | "all"
 let persistQueue = Promise.resolve();
 const pendingOps = new Map();
 const MAX_REMINDERS = 100;
 container.replaceChildren();
 const root = mk("div", "kin-rem-root");
 // Error banner for `files.read` ok:false
 const errBanner = mk("div", "kin-err-banner hidden");
 const errTxt = mk("span", null, "");
 const errRetry = mk("button", "mini-btn accent", "Retry");
 errRetry.type = "button";
 errBanner.append(errTxt, errRetry);
 // Note banner when 0 Kins are attached
 const noKinsNote = mk("div", "kin-warn hidden", "Connect at least one Kin in Kindroid Apps settings to create and receive proactive Sky Reminders.");
 // Distinct collapsible creation CTA + form container
 const createToggleBtn = mk("button", "kin-rem-create-btn", "＋ Create new reminder...");
 createToggleBtn.type = "button";
 const formCard = mk("div", "kin-rem-form-card hidden");
 formCard.innerHTML = `
 <div class="coord-row" style="justify-content:space-between;align-items:center;">
	<strong id="kin-rem-form-title" style="font-size:12px;">New Sky Reminder</strong>
	<button id="btn-kin-rem-cancel" type="button" class="mini-btn">Collapse</button>
 </div>
 <div id="rem-kin-row" class="coord-row hidden" style="align-items:center;">
	<label for="rem-kin-select" class="muted-small">Target Kin:</label>
	<select id="rem-kin-select" class="input-dark input-compact"></select>
 </div>
 <div class="coord-row">
	<select id="rem-trigger-type" class="input-dark input-compact">
	<option value="object_best_vis">Object Best Visibility</option>
	<option value="visible_count">Visible Objects / Events Count</option>
	<option value="event_before">Before Event Starts</option>
	<option value="event_best_vis">Event Peak Visibility</option>
	</select>
	<select id="rem-dest" class="input-dark input-compact"></select>
 </div>
 <div id="rem-objects-box" class="kin-rem-objects-box">
	<div id="rem-objects-rows" class="list-stack"></div>
	<div class="coord-row" style="align-items:center;justify-content:space-between;margin-top:4px;">
	<button id="btn-rem-add-obj" type="button" class="mini-btn">＋ Add object</button>
	<div id="rem-match-wrap" class="coord-row hidden" style="align-items:center;">
	 <select id="rem-match-mode" class="input-dark input-compact">
	 <option value="all">All objects</option>
	 <option value="any">Any object</option>
	 <option value="at_least">At least K</option>
	 </select>
	 <input id="rem-match-k" type="number" min="1" max="10" value="2" class="input-dark input-compact hidden" style="max-width:58px;" />
	</div>
	</div>
 </div>
 <div id="rem-event-wrap" class="kin-ac-wrap hidden">
	<input id="rem-event-query" type="text" class="input-dark input-compact" autocomplete="off" placeholder="Event (e.g. Perseids, Total Solar Eclipse, Full Moon)..." />
	<div id="rem-event-ac" class="kin-ac-list hidden"></div>
 </div>
 <div id="rem-row-count" class="coord-row hidden">
	<input id="rem-min-count" type="number" min="1" max="50" value="3" class="input-dark input-compact" style="max-width:74px;" />
	<select id="rem-count-cat" class="input-dark input-compact">
	<option value="any">Objects or Events</option>
	<option value="planets">Planets</option>
	<option value="dsos">Deep-Sky Objects</option>
	<option value="events">Celestial Events</option>
	</select>
 </div>
 <div id="rem-row-lead" class="coord-row hidden">
	<label for="rem-lead-min" class="muted-small" style="align-self:center;">Lead (min):</label>
	<input id="rem-lead-min" type="number" min="5" max="720" value="30" class="input-dark input-compact" style="max-width:84px;" />
 </div>
 <div class="coord-row" style="align-items:center;">
	<select id="rem-loc-mode" class="input-dark input-compact">
	<option value="current">Location: Current (snapshot)</option>
	<option value="default">Location: Default (Home)</option>
	<option value="preset">Location: Saved preset</option>
	<option value="custom">Location: Custom city / coords</option>
	</select>
	<select id="rem-loc-preset" class="input-dark input-compact hidden"></select>
 </div>
 <div id="rem-loc-custom-wrap" class="kin-ac-wrap hidden">
	<input id="rem-loc-custom-input" type="text" class="input-dark input-compact" autocomplete="off" placeholder="Type city/country or lat, lon..." />
	<div id="rem-loc-ac" class="kin-ac-list hidden"></div>
 </div>
 <div class="coord-row" style="align-items:center;">
	<label for="rem-optics-mode" class="muted-small">Optics / Exposure:</label>
	<select id="rem-optics-mode" class="input-dark input-compact">
	<option value="naked_eye">Naked Eye</option>
	<option value="amateur">Binoculars / Scope</option>
	<option value="long_exposure">Long Exposure</option>
	</select>
 </div>
 <div id="rem-loc-summary" class="muted-small"></div>
 <div class="coord-row">
	<select id="rem-delivery" class="input-dark input-compact">
	<option value="soon">Reach out soon (within ~1h of set time)</option>
	<option value="now">Exact time (1-on-1 only)</option>
	<option value="memory">Memory only (no proactive message)</option>
	</select>
	<select id="rem-recurrence" class="input-dark input-compact">
	<option value="once">Once</option>
	<option value="count">Fixed count (N times)</option>
	<option value="until_date">Until date</option>
	<option value="forever">Until disabled</option>
	</select>
 </div>
 <div id="rem-rec-extra" class="coord-row hidden">
	<input id="rem-rec-count" type="number" min="1" max="100" value="5" class="input-dark input-compact hidden" style="max-width:90px;" />
	<input id="rem-rec-until" type="date" class="input-dark input-compact hidden" />
 </div>
 <div id="rem-delivery-warn" class="kin-warn hidden"></div>
 <div class="coord-row" style="align-items:center;justify-content:space-between;">
	<label class="toggle"><input id="rem-use-light" type="checkbox" checked /><span>Use Light &amp; Weather Filters</span></label>
	<select id="rem-region-mode" class="input-dark input-compact" style="max-width:145px;">
	<option value="none">Any Sky Direction</option>
	<option value="cardinal">Cardinal Sector</option>
	<option value="custom">Custom Az/Alt</option>
	</select>
 </div>
 <div class="coord-row" style="align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;">
	<label class="kin-rem-field" for="rem-tw-mode" style="min-width:130px;flex:1;">
	<span class="muted-small">Time Window</span>
	<select id="rem-tw-mode" class="input-dark input-compact">
	 <option value="any">Any time</option>
	 <option value="custom">Custom hours</option>
	</select>
	</label>
	<div id="rem-tw-box" class="coord-row hidden" style="gap:6px;align-items:flex-end;">
	<label class="kin-rem-field" for="rem-tw-start">
	 <span class="muted-small">Start</span>
	 <input id="rem-tw-start" type="time" value="19:00" class="input-dark input-compact" />
	</label>
	<label class="kin-rem-field" for="rem-tw-end">
	 <span class="muted-small">End</span>
	 <input id="rem-tw-end" type="time" value="23:30" class="input-dark input-compact" />
	</label>
	</div>
 </div>
 <div id="rem-tw-hint" class="muted-small hidden"></div>
 <div id="rem-region-box" class="kin-rem-region-grid hidden">
	<label id="rem-region-cardinal-wrap" class="kin-rem-field hidden" for="rem-region-cardinal">
	<span class="muted-small">Direction</span>
	<select id="rem-region-cardinal" class="input-dark input-compact">
	 <option>N</option><option>NE</option><option>E</option><option>SE</option><option>S</option><option>SW</option><option>W</option><option>NW</option>
	</select>
	</label>
	<label id="rem-az-min-wrap" class="kin-rem-field hidden" for="rem-az-min">
	<span class="muted-small">Az min (°)</span>
	<input id="rem-az-min" type="number" min="0" max="360" placeholder="0" class="input-dark input-compact" />
	</label>
	<label id="rem-az-max-wrap" class="kin-rem-field hidden" for="rem-az-max">
	<span class="muted-small">Az max (°)</span>
	<input id="rem-az-max" type="number" min="0" max="360" placeholder="360" class="input-dark input-compact" />
	</label>
	<label id="rem-alt-min-wrap" class="kin-rem-field" for="rem-alt-min">
	<span class="muted-small">Min Alt (°)</span>
	<input id="rem-alt-min" type="number" min="0" max="90" value="10" placeholder="10" class="input-dark input-compact" />
	</label>
	<button id="btn-rem-use-view" type="button" class="mini-btn" style="align-self:flex-end;" title="Capture current map view"><span class="nv-emoji">🎯</span> Current View</button>
 </div>
 <div id="rem-feas-error" class="kin-warn hidden" style="border-color:rgba(248,113,113,0.6);color:#fca5a5;"></div>
 <button id="btn-rem-save" type="button" class="mini-btn accent">Save Reminder &amp; Schedule</button>
 `;
 // Filter bar: default to selected Kin + "Show all reminders" toggle
 const filterBar = mk("div", "kin-rem-filter-bar");
 const showAllLbl = mk("label", "toggle");
 const showAllChk = document.createElement("input");
 showAllChk.type = "checkbox";
 showAllChk.id = "rem-show-all-kins";
 const showAllSpan = mk("span", "muted-small", "Show all reminders");
 showAllLbl.append(showAllChk, showAllSpan);
 const filterHint = mk("span", "muted-small");
 filterBar.append(showAllLbl, filterHint);
 // Active / Expired sub-tabs (shown only when >= 1 expired reminder exists)
 const subTabsBar = mk("div", "tab-bar kin-rem-subtabs hidden");
 const tabActiveBtn = mk("button", "tab-btn active", "Active");
 tabActiveBtn.type = "button";
 const tabExpiredBtn = mk("button", "tab-btn", "Expired");
 tabExpiredBtn.type = "button";
 subTabsBar.append(tabActiveBtn, tabExpiredBtn);
 // Controls: sort + clear buttons
 const ctrlRow = mk("div", "kin-rem-ctrl-row");
 const sortWrap = mk("div", "coord-row");
 sortWrap.style.alignItems = "center";
 const sortSelect = mk("select", "input-dark input-compact");
 const sortDirBtn = mk("button", "mini-btn", "↑");
 sortDirBtn.type = "button";
 sortDirBtn.title = "Toggle ascending / descending sort";
 sortWrap.append(sortSelect, sortDirBtn);
 const bulkActions = mk("div", "btn-row");
 const clearExpBtn = mk("button", "mini-btn danger hidden", "Clear Expired");
 clearExpBtn.type = "button";
 const clearAllBtn = mk("button", "mini-btn danger hidden", "Clear All");
 clearAllBtn.type = "button";
 bulkActions.append(clearExpBtn, clearAllBtn);
 ctrlRow.append(sortWrap, bulkActions);
 const listWrap = mk("div", "kin-rem-list-wrap");
 const listBox = mk("div", "list-stack");
 const pagBar = mk("div", "pagination-bar hidden");
 const busyOverlay = mk("div", "kin-list-busy-overlay hidden");
 const busySpinner = mk("span", "vis-spinner");
 const busyLabel = mk("span", "muted-small", "Clearing reminders…");
 busyOverlay.append(busySpinner, busyLabel);
 listWrap.append(listBox, pagBar, busyOverlay);
 root.append(errBanner, noKinsNote, createToggleBtn, formCard, filterBar, subTabsBar, ctrlRow, listWrap);
 container.appendChild(root);
 const q = (sel) => formCard.querySelector(sel);
 function getResolvedFormLocation() {
 const st = host.getState();
 const mode = q("#rem-loc-mode").value;
 const eqMode = q("#rem-optics-mode")?.value || st.equipmentMode || "naked_eye";
 if (mode === "default" && st.defaultLocation) {
	const def = st.defaultLocation;
	return {
	mode: "default",
	snapshot: {
	 name: def.name, lat: def.lat, lon: def.lon, tz: def.tz || null,
	 bortle: def.lightSettings?.bortle ?? def.bortle ?? st.bortle,
	 equipmentMode: eqMode
	}
	};
 }
 if (mode === "preset") {
	const idx = Number(q("#rem-loc-preset").value);
	const p = st.presets?.[idx];
	if (p) {
	return {
	 mode: "preset",
	 presetName: p.name,
	 snapshot: {
	 name: p.name, lat: p.lat, lon: p.lon, tz: p.tz || null,
	 bortle: p.lightSettings?.bortle ?? p.bortle ?? st.bortle,
	 equipmentMode: eqMode
	 }
	};
	}
 }
 if (mode === "custom" && draftCustomLoc) {
	return {
	mode: "custom",
	snapshot: {
	 name: draftCustomLoc.name, lat: draftCustomLoc.lat, lon: draftCustomLoc.lon,
	 tz: draftCustomLoc.tz || null, bortle: draftCustomLoc.bortle ?? st.bortle, equipmentMode: eqMode
	}
	};
 }
 return {
	mode: "current",
	snapshot: {
	name: st.location.name, lat: st.location.lat, lon: st.location.lon,
	tz: st.location.tz || null, bortle: st.bortle, equipmentMode: eqMode
	}
 };
 }
 function renderObjectRows() {
 const box = q("#rem-objects-rows");
 box.replaceChildren();
 const cats = host.getCatalogs();
 const locSpec = getResolvedFormLocation();
 const refDate = host.getSnapshotDate();
 draftTargets.forEach((entry, idx) => {
	const row = mk("div", "kin-rem-obj-row");
	const wrap = mk("div", "kin-ac-wrap");
	wrap.style.flex = "1";
	const inp = mk("input", "input-dark input-compact");
	inp.type = "text";
	inp.autocomplete = "off";
	inp.placeholder = idx === 0 ? "Object (e.g. Saturn, M31, Sirius)" : `Object #${idx + 1}...`;
	inp.value = entry.query || "";
	inp.addEventListener("input", () => {
	entry.query = inp.value.trim();
	entry.resolved = null;
	q("#rem-feas-error").classList.add("hidden");
	});
	const ac = mk("div", "kin-ac-list hidden");
	attachAutocomplete(
	inp,
	ac,
	(term) => searchObjectsWithFuzzy(term, cats, refDate, { lat: locSpec.snapshot.lat, lon: locSpec.snapshot.lon, showHidden: true, limit: 8 }).map((m) => {
	 const o = m.obj;
	 const label = o.name || o.messier || o.id || o.bf || `HIP ${o.hip}`;
	 return {
	 label,
	 sub: `${o.type || o.kind}${Number.isFinite(o.mag) ? ` • mag ${o.mag.toFixed(1)}` : ""}${m.visible ? "" : ` • ${m.reason}`}`,
	 item: o
	 };
	}),
	(sel) => {
	 inp.value = sel.label;
	 entry.query = sel.label;
	 entry.resolved = sel.item;
	}
	);
	wrap.append(inp, ac);
	row.appendChild(wrap);
	if (draftTargets.length > 1) {
	const rm = mk("button", "mini-btn danger", "✕");
	rm.type = "button";
	rm.title = "Remove object";
	rm.addEventListener("click", () => {
	 draftTargets.splice(idx, 1);
	 renderObjectRows();
	 syncFormUi();
	});
	row.appendChild(rm);
	}
	box.appendChild(row);
 });
 }
 function getFormTargetKin() {
 const allKins = getKins() || [];
 if (!allKins.length) return null;
 if (isActiveAiAssistant()) {
	const chosenId = q("#rem-kin-select")?.value;
	return allKins.find((k) => k.id === chosenId) || allKins[0];
 }
 return getActiveKin() || allKins[0];
 }
 function syncDestinations() {
 const allKins = getKins() || [];
 const hasKins = allKins.length > 0;
 noKinsNote.classList.toggle("hidden", hasKins);
 createToggleBtn.disabled = !hasKins;
 if (!hasKins && formExpanded) setFormExpanded(false, false);
 const kinRow = q("#rem-kin-row");
 const kinSel = q("#rem-kin-select");
 if (kinRow && kinSel) {
	const prevVal = kinSel.value;
	kinSel.replaceChildren(...allKins.map((k) => mkOpt(k.id, k.name)));
	if (prevVal && allKins.some((k) => k.id === prevVal)) kinSel.value = prevVal;
	kinRow.classList.toggle("hidden", !isActiveAiAssistant() || allKins.length <= 1);
 }
 const kin = getFormTargetKin();
 const opts = [mkOpt("main", `1-on-1 Main Chat (${kin?.name || "Kin"})`)];
 for (const g of kin?.groups || []) opts.push(mkOpt(`group:${g.id}`, `Group: ${g.name}`));
 q("#rem-dest").replaceChildren(...opts);
 }
 function syncLocationControls() {
 const st = host.getState();
 const modeSel = q("#rem-loc-mode");
 const defOpt = modeSel.querySelector('option[value="default"]');
 if (defOpt) {
	defOpt.disabled = !st.defaultLocation;
	defOpt.textContent = st.defaultLocation ? `Location: Default (${st.defaultLocation.name})` : "Location: Default (not set)";
 }
 const presetSel = q("#rem-loc-preset");
 const presets = st.presets || [];
 presetSel.replaceChildren(...presets.map((p, i) => mkOpt(String(i), `${p.name} (B${p.lightSettings?.bortle ?? p.bortle ?? 4})`)));
 presetSel.classList.toggle("hidden", modeSel.value !== "preset");
 q("#rem-loc-custom-wrap").classList.toggle("hidden", modeSel.value !== "custom");
 const resolved = getResolvedFormLocation();
 const eqLbl = OPTICS_LABELS[resolved.snapshot.equipmentMode] || "Naked Eye";
 q("#rem-loc-summary").textContent = `Evaluates for ${resolved.snapshot.name} (${resolved.snapshot.lat.toFixed(2)}°, ${resolved.snapshot.lon.toFixed(2)}°, B${resolved.snapshot.bortle} • ${eqLbl})`;
 }
 function syncFormUi() {
 const type = q("#rem-trigger-type").value;
 const deliv = q("#rem-delivery").value;
 const rec = q("#rem-recurrence").value;
 const reg = q("#rem-region-mode").value;
 const isGroup = q("#rem-dest").value.startsWith("group:");
 q("#rem-objects-box").classList.toggle("hidden", type !== "object_best_vis");
 q("#rem-match-wrap").classList.toggle("hidden", type !== "object_best_vis" || draftTargets.length <= 1);
 q("#rem-match-k").classList.toggle("hidden", q("#rem-match-mode").value !== "at_least");
 q("#rem-event-wrap").classList.toggle("hidden", type !== "event_before" && type !== "event_best_vis");
 q("#rem-row-count").classList.toggle("hidden", type !== "visible_count");
 q("#rem-row-lead").classList.toggle("hidden", type !== "event_before");
 q("#rem-rec-extra").classList.toggle("hidden", rec === "once" || rec === "forever");
 q("#rem-rec-count").classList.toggle("hidden", rec !== "count");
 q("#rem-rec-until").classList.toggle("hidden", rec !== "until_date");
 q("#rem-region-box").classList.toggle("hidden", reg === "none");
 q("#rem-region-cardinal-wrap").classList.toggle("hidden", reg !== "cardinal");
 q("#rem-az-min-wrap").classList.toggle("hidden", reg !== "custom");
 q("#rem-az-max-wrap").classList.toggle("hidden", reg !== "custom");
 const twCustom = q("#rem-tw-mode").value === "custom";
 q("#rem-tw-box").classList.toggle("hidden", !twCustom);
 const twHint = q("#rem-tw-hint");
 if (twCustom) {
	const locTz = getResolvedFormLocation().snapshot.tz;
	twHint.textContent = `Local hours (${locTz || "UTC fallback"}). Overnight windows (e.g. 21:00–02:00) supported.`;
	twHint.classList.remove("hidden");
 } else {
	twHint.classList.add("hidden");
 }
 syncLocationControls();
 const nowOpt = q('#rem-delivery option[value="now"]');
 if (nowOpt) nowOpt.disabled = isGroup;
 if (isGroup && deliv === "now") q("#rem-delivery").value = "soon";
 const warnEl = q("#rem-delivery-warn"), curDeliv = q("#rem-delivery").value;
 if (isGroup && deliv === "now") {
	warnEl.textContent = "Group chats only support 'Reach out soon' or 'Memory only'.";
	warnEl.classList.remove("hidden");
 } else if (curDeliv === "now") {
	warnEl.textContent = "Kindroid limits '--reach-out now' to 12/day per account and honors quiet hours.";
	warnEl.classList.remove("hidden");
 } else {
	warnEl.classList.add("hidden");
 }
 }
 function setFormExpanded(open, resetDefaults = false) {
 formExpanded = Boolean(open);
 formCard.classList.toggle("hidden", !formExpanded);
 createToggleBtn.textContent = formExpanded ? "− Hide reminder form" : "＋ Create new reminder...";
 if (!formExpanded) {
	editingId = null;
	q("#rem-feas-error").classList.add("hidden");
 } else if (resetDefaults) {
	const cfg = getKinSettings?.() || {};
	editingId = null;
	q("#kin-rem-form-title").textContent = "New Sky Reminder";
	q("#btn-rem-save").textContent = "Save Reminder & Schedule";
	q("#rem-trigger-type").value = "object_best_vis";
	q("#rem-event-query").value = "";
	q("#rem-min-count").value = "3";
	q("#rem-count-cat").value = "any";
	q("#rem-lead-min").value = "30";
	q("#rem-match-mode").value = "all";
	q("#rem-match-k").value = "2";
	q("#rem-recurrence").value = "once";
	q("#rem-rec-count").value = "5";
	q("#rem-rec-until").value = "";
	q("#rem-region-mode").value = "none";
	q("#rem-az-min").value = "";
	q("#rem-az-max").value = "";
	q("#rem-alt-min").value = "10";
	q("#rem-loc-custom-input").value = "";
	q("#rem-tw-mode").value = "any";
	q("#rem-tw-start").value = "19:00";
	q("#rem-tw-end").value = "23:30";
	q("#rem-delivery").value = cfg.reminderDefaults?.delivery || "soon";
	q("#rem-use-light").checked = cfg.reminderDefaults?.useLightSettings !== false;
	q("#rem-optics-mode").value = host.getState().equipmentMode || "naked_eye";
	draftTargets = [{ query: "", resolved: null }];
	draftCustomLoc = null;
	q("#rem-loc-mode").value = "current";
	q("#rem-feas-error").classList.add("hidden");
	renderObjectRows();
	syncFormUi();
 }
 }
 function syncSortOptions() {
 const opts = activeSubTab === "expired"
	? [mkOpt("last_run", "Sort: Last run"), mkOpt("recent", "Sort: Recently added")]
	: [mkOpt("next_run", "Sort: Next run"), mkOpt("last_run", "Sort: Last run"), mkOpt("recent", "Sort: Recently added")];
 const allowed = opts.map((o) => o.value);
 const pref = sortPrefs[activeSubTab] || (sortPrefs[activeSubTab] = { by: allowed[0], dir: activeSubTab === "expired" ? "desc" : "asc" });
 if (!allowed.includes(pref.by)) pref.by = allowed[0];
 sortSelect.replaceChildren(...opts);
 sortSelect.value = pref.by;
 sortDirBtn.textContent = pref.dir === "asc" ? "↑ Asc" : "↓ Desc";
 }
 function sortList(list) {
 const pref = sortPrefs[activeSubTab] || { by: "next_run", dir: "asc" };
 const mul = pref.dir === "asc" ? 1 : -1;
 const far = pref.dir === "asc" ? Number.MAX_SAFE_INTEGER : -1;
 return [...list].sort((a, b) => {
	if (pref.by === "next_run") {
	const ta = a.nextEventIso ? Date.parse(a.nextEventIso) : far;
	const tb = b.nextEventIso ? Date.parse(b.nextEventIso) : far;
	return (ta - tb) * mul;
	}
	if (pref.by === "last_run") {
	const ta = a.lastFiredIso ? Date.parse(a.lastFiredIso) : 0;
	const tb = b.lastFiredIso ? Date.parse(b.lastFiredIso) : 0;
	return (ta - tb) * mul;
	}
	return ((a.createdAtMs || 0) - (b.createdAtMs || 0)) * mul;
 });
 }
 function persistAndSync(successMsg, listOverride = null) {
 const run = async () => {
	const payloadList = listOverride || reminders;
	if (isEmbeddedInKindroid()) {
	const wrote = await writeKinFile(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders: payloadList });
	if (!wrote) throw new Error("Failed to save reminders to storage.");
	await submitMailboxJob("kin_reminders_sync", {});
	}
	if (listOverride) reminders = listOverride;
	await loadAndRender();
	if (successMsg) host.showToast(successMsg);
 };
 const next = persistQueue.then(run, run);
 persistQueue = next.catch(() => {});
 return next;
 }
 function populateFormForEdit(r) {
 editingId = r.id;
 q("#kin-rem-form-title").textContent = "Edit Sky Reminder";
 q("#btn-rem-save").textContent = "Update Reminder";
 if (q("#rem-kin-select") && r.kinId) {
	q("#rem-kin-select").value = r.kinId;
	syncDestinations();
 }
 q("#rem-trigger-type").value = r.triggerType || "object_best_vis";
 q("#rem-dest").value = r.destination?.type === "group" && r.destination.groupId ? `group:${r.destination.groupId}` : "main";
 const normT = normalizeReminderTargets(r);
 draftTargets = normT.length ? normT.map((t) => ({ query: t.query || t.name, resolved: Number.isFinite(t.ra) ? t : null })) : [{ query: "", resolved: null }];
 q("#rem-match-mode").value = r.matchMode || "all";
 q("#rem-match-k").value = String(r.matchMinCount || 2);
 q("#rem-event-query").value = r.eventQuery || r.targetQuery || "";
 q("#rem-min-count").value = String(r.minCount || 3);
 q("#rem-count-cat").value = r.category || "any";
 q("#rem-lead-min").value = String(r.leadMinutes || 30);
 q("#rem-delivery").value = r.delivery || "soon";
 q("#rem-recurrence").value = r.recurrence || "once";
 q("#rem-rec-count").value = String(r.remainingCount || 5);
 q("#rem-rec-until").value = r.untilIso ? String(r.untilIso).slice(0, 10) : "";
 q("#rem-use-light").checked = r.useLightSettings !== false;
 const tw = normalizeTimeWindow(r.timeWindow);
 q("#rem-tw-mode").value = tw.enabled ? "custom" : "any";
 q("#rem-tw-start").value = formatTimeMinutes(tw.startMin);
 q("#rem-tw-end").value = formatTimeMinutes(tw.endMin);
 q("#rem-optics-mode").value = r.equipmentMode || r.locationSpec?.snapshot?.equipmentMode || host.getState().equipmentMode || "naked_eye";
 q("#rem-region-mode").value = r.skyRegion?.enabled ? (r.skyRegion.mode || "custom") : "none";
 if (r.skyRegion?.cardinal) q("#rem-region-cardinal").value = r.skyRegion.cardinal;
 if (Number.isFinite(r.skyRegion?.minAz)) q("#rem-az-min").value = String(Math.round(r.skyRegion.minAz));
 if (Number.isFinite(r.skyRegion?.maxAz)) q("#rem-az-max").value = String(Math.round(r.skyRegion.maxAz));
 if (Number.isFinite(r.skyRegion?.minAlt)) q("#rem-alt-min").value = String(Math.round(r.skyRegion.minAlt));
 const mode = r.locationSpec?.mode || "current";
 q("#rem-loc-mode").value = mode;
 if (mode === "custom" && r.locationSpec?.snapshot) {
	draftCustomLoc = r.locationSpec.snapshot;
	q("#rem-loc-custom-input").value = draftCustomLoc.name || "";
 } else if (mode === "preset" && r.locationSpec?.presetName) {
	const idx = (host.getState().presets || []).findIndex((p) => p.name === r.locationSpec.presetName);
	if (idx >= 0) q("#rem-loc-preset").value = String(idx);
 }
 q("#rem-feas-error").classList.add("hidden");
 setFormExpanded(true, false);
 renderObjectRows();
 syncFormUi();
 formCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
 }
 async function saveFromForm() {
 const type = q("#rem-trigger-type").value;
 const locSpec = getResolvedFormLocation();
 const destVal = q("#rem-dest").value, isGroup = destVal.startsWith("group:");
 const regMode = q("#rem-region-mode").value, rec = q("#rem-recurrence").value;
 const targets = draftTargets.map((d) => {
	const qTxt = d.query.trim();
	const o = d.resolved;
	return qTxt ? {
	query: qTxt,
	name: o?.name || qTxt,
	kind: o?.kind || null,
	id: o?.id || o?.messier || o?.hip || null,
	ra: Number.isFinite(o?.ra) ? o.ra : null,
	dec: Number.isFinite(o?.dec) ? o.dec : null,
	mag: Number.isFinite(o?.mag) ? o.mag : null,
	eventType: o?.eventType || null,
	orbit: o?.orbit || null
	} : null;
 }).filter(Boolean);
 const eventQ = q("#rem-event-query").value.trim();
 const matchMode = q("#rem-match-mode").value;
 const matchK = Math.max(1, Math.min(Math.max(1, targets.length), Math.round(Number(q("#rem-match-k").value) || 2)));
 const rem = {
	id: editingId || uid(),
	enabled: true,
	status: "active",
	expiredAtMs: null,
	createdAtMs: editingId ? (reminders.find((x) => x.id === editingId)?.createdAtMs || Date.now()) : Date.now(),
	kinId: getFormTargetKin()?.id || null,
	title: type === "visible_count"
	? `${q("#rem-min-count").value}+ ${q("#rem-count-cat").value}`
	: type === "object_best_vis"
	? targets.map((t) => t.name).join(", ").slice(0, 80)
	: eventQ,
	triggerType: type,
	targets: type === "object_best_vis" ? targets : [],
	matchMode,
	matchMinCount: matchK,
	targetQuery: targets[0]?.query || eventQ,
	eventQuery: eventQ,
	minCount: Number(q("#rem-min-count").value) || 3,
	category: q("#rem-count-cat").value,
	leadMinutes: Number(q("#rem-lead-min").value) || 30,
	useLightSettings: q("#rem-use-light").checked,
	equipmentMode: locSpec.snapshot.equipmentMode,
	locationSpec: locSpec,
	location: { ...locSpec.snapshot },
	bortle: locSpec.snapshot.bortle,
	timeWindow: (() => {
	if (q("#rem-tw-mode").value !== "custom") return { enabled: false, startMin: 1140, endMin: 1410 };
	const s = parseTimeMinutes(q("#rem-tw-start").value), e = parseTimeMinutes(q("#rem-tw-end").value);
	return normalizeTimeWindow({ enabled: true, startMin: s ?? 1140, endMin: e ?? 1410 });
	})(),
	skyRegion: {
	enabled: regMode !== "none",
	mode: regMode === "none" ? "custom" : regMode,
	cardinal: q("#rem-region-cardinal").value,
	minAz: Number(q("#rem-az-min").value) || 0,
	maxAz: Number(q("#rem-az-max").value) || 360,
	minAlt: Number(q("#rem-alt-min").value) || 0,
	maxAlt: 90
	},
	recurrence: rec,
	remainingCount: rec === "count" ? Math.max(1, Number(q("#rem-rec-count").value) || 5) : null,
	untilIso: rec === "until_date" ? q("#rem-rec-until").value : null,
	delivery: isGroup && q("#rem-delivery").value === "now" ? "soon" : q("#rem-delivery").value,
	destination: isGroup ? { type: "group", groupId: destVal.slice(6) } : { type: "main" },
	nextWakeIso: null
 };
 // Astronomical & logical pre-save feasibility check
 const feas = checkReminderFeasibility(rem, {
	loc: locSpec.snapshot,
	bortle: locSpec.snapshot.bortle,
	equipmentMode: rem.equipmentMode,
	cats: host.getCatalogs(),
	dynamicEvents: host.getState().dynamicEvents,
	nowMs: Date.now()
 });
 const errBox = q("#rem-feas-error");
 if (!feas.ok) {
	errBox.textContent = feas.hardErrors.join(" ");
	errBox.classList.remove("hidden");
	return;
 }
 errBox.classList.add("hidden");
 if (feas.softWarnings.length > 0) {
	const proceed = await host.showConfirmDialog({
	title: "Feasibility Warning",
	message: `${feas.softWarnings.join(" ")}\n\nSave this reminder anyway?`,
	confirmLabel: "Save anyway",
	cancelLabel: "Edit"
	});
	if (!proceed) return;
 }
 if (feas.resolvedTargets?.length && type === "object_best_vis") {
	rem.targets = feas.resolvedTargets.map((rt, i) => ({
	query: targets[i]?.query || rt.name,
	name: rt.name,
	kind: rt.kind,
	id: rt.id || rt.messier || rt.hip || null,
	ra: Number.isFinite(rt.ra) ? rt.ra : null,
	dec: Number.isFinite(rt.dec) ? rt.dec : null,
	mag: Number.isFinite(rt.mag) ? rt.mag : null,
	eventType: rt.eventType || null,
	orbit: rt.orbit || null
	}));
	rem.ra = rem.targets[0]?.ra ?? null;
	rem.dec = rem.targets[0]?.dec ?? null;
	rem.mag = rem.targets[0]?.mag ?? null;
	rem.objectKind = rem.targets[0]?.kind ?? null;
 }
 const isEdit = Boolean(editingId);
 if (!isEdit && reminders.length >= MAX_REMINDERS) {
	errBox.textContent = `Maximum of ${MAX_REMINDERS} reminders reached. Delete an existing reminder first.`;
	errBox.classList.remove("hidden");
	return;
 }
 const prevSnapshot = reminders.map((x) => ({ ...x }));
 const idx = reminders.findIndex((x) => x.id === rem.id);
 if (idx >= 0) reminders[idx] = rem;
 else reminders.unshift(rem);
 pendingOps.set(rem.id, isEdit ? "Updating reminder…" : "Creating & scheduling reminder…");
 flashReminderId = rem.id;
 activeSubTab = "active";
 setFormExpanded(false, false);
 renderList();
 try {
	await persistAndSync(isEdit ? "Reminder updated!" : "Reminder scheduled!");
 } catch (err) {
	reminders = prevSnapshot;
	flashReminderId = null;
	host.showToast(`Schedule sync failed: ${err.message}`);
 } finally {
	pendingOps.delete(rem.id);
	renderList();
 }
 }
 function renderList() {
 errBanner.classList.toggle("hidden", !readError);
 if (readError) errTxt.textContent = readError;
 const allKins = getKins() || [];
 const activeKin = getActiveKin();
 const aiSelected = isActiveAiAssistant();
 const effectiveShowAll = aiSelected || showAllKins || !activeKin;
 showAllLbl.classList.toggle("hidden", aiSelected || allKins.length <= 1);
 showAllChk.checked = showAllKins;
 filterHint.textContent = aiSelected
	? "Showing all Kins' reminders"
	: (!effectiveShowAll && activeKin ? `Filtered to ${activeKin.name}` : (allKins.length > 1 ? "Showing all Kins" : ""));
 filterBar.classList.toggle("hidden", !aiSelected && allKins.length <= 1);
 const visibleReminders = effectiveShowAll
	? reminders
	: reminders.filter((r) => !r.kinId ? activeKin.id === allKins[0]?.id : r.kinId === activeKin.id);
 const nowMs = Date.now();
 const activeItems = [];
 const expiredItems = [];
 for (const r of visibleReminders) {
	if (isExpiredRem(r, nowMs)) expiredItems.push(r);
	else activeItems.push(r);
 }
 const hasExpired = expiredItems.length > 0;
 subTabsBar.classList.toggle("hidden", !hasExpired);
 if (!hasExpired && activeSubTab === "expired") activeSubTab = "active";
 tabActiveBtn.textContent = `Active (${activeItems.length})`;
 tabExpiredBtn.replaceChildren(document.createTextNode(`Expired (${expiredItems.length})`));
 if (clearingScope === "expired" && activeSubTab !== "expired") {
	const sp = mk("span", "vis-spinner");
	sp.style.cssText = "width:10px;height:10px;margin-left:5px;vertical-align:middle;";
	tabExpiredBtn.appendChild(sp);
 }
 tabActiveBtn.classList.toggle("active", activeSubTab === "active");
 tabExpiredBtn.classList.toggle("active", activeSubTab === "expired");
 clearExpBtn.classList.toggle("hidden", !hasExpired);
 clearAllBtn.classList.toggle("hidden", visibleReminders.length === 0);
 const isBusyClearing = clearingScope !== null;
 clearExpBtn.disabled = isBusyClearing;
 clearAllBtn.disabled = isBusyClearing;
 createToggleBtn.disabled = isBusyClearing;
 const showOverlay = clearingScope === "all" || (clearingScope === "expired" && activeSubTab === "expired");
 busyLabel.textContent = clearingScope === "expired" ? "Clearing expired reminders…" : "Clearing reminders…";
 busyOverlay.classList.toggle("hidden", !showOverlay);
 syncSortOptions();
 const tabItems = activeSubTab === "expired" ? expiredItems : activeItems;
 const sorted = partitionPendingReminders(tabItems, pendingOps, sortList);
 const hasPendingInTab = tabItems.some((r) => pendingOps.has(r.id));
 if (hasPendingInTab) {
	page = 1;
 } else if (flashReminderId) {
	const fIdx = sorted.findIndex((r) => r.id === flashReminderId);
	if (fIdx >= 0) page = Math.floor(fIdx / PAGE_SIZE) + 1;
 }
 const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
 page = Math.max(1, Math.min(totalPages, page));
 const slice = sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
 listBox.replaceChildren();
 if (readError && !reminders.length) {
	return;
 }
 if (!sorted.length) {
	const emptyTxt = activeSubTab === "expired"
	? "No expired reminders."
	: (!effectiveShowAll && reminders.length > 0 && activeKin
	 ? `No active reminders for ${activeKin.name}. Toggle "Show all reminders" to view other Kins.`
	 : "No active sky reminders yet. Tap \"Create new reminder...\" above.");
	const empty = mk("div", "muted-small", emptyTxt);
	empty.style.padding = "8px";
	listBox.appendChild(empty);
	pagBar.classList.add("hidden");
	return;
 }
 let flashCardEl = null;
 for (const r of slice) {
	const isExp = isExpiredRem(r, nowMs);
	const pendingText = pendingOps.get(r.id) || null;
	const shouldFlash = !pendingText && r.id === flashReminderId;
	const card = mk("div", `kin-rem-card${pendingText ? " is-pending" : ""}${shouldFlash ? " kin-rem-flash" : ""}`);
	if (shouldFlash) flashCardEl = card;
	// Kin avatar + Kin name + destination chat header badge
	const rKin = allKins.find((k) => k.id === r.kinId) || allKins[0] || null;
	const rKinName = rKin?.name || "Kin";
	const destChat = r.destination?.type === "group" && r.destination.groupId
	? `Group: ${rKin?.groups?.find((g) => g.id === r.destination.groupId)?.name || r.destination.groupId}`
	: "1-on-1 Main Chat";
	const kinRow = mk("div", "kin-rem-kin-row");
	const av = mk("div", "kin-rem-avatar");
	const avUrl = rKin?.id ? getAvatarUrl(rKin.id) : null;
	if (avUrl) {
	const img = document.createElement("img");
	img.src = avUrl;
	img.alt = rKinName;
	av.appendChild(img);
	} else {
	av.textContent = rKinName.slice(0, 1).toUpperCase();
	if (rKin?.id) {
	 ensureAvatar(rKin.id).then((url) => {
	 if (url && av.isConnected) {
		av.replaceChildren();
		const img = document.createElement("img");
		img.src = url;
		img.alt = rKinName;
		av.appendChild(img);
	 }
	 }).catch(() => {});
	}
	}
	const kinMeta = mk("span", "muted-small kin-rem-kin-meta", `${rKinName} • ${destChat}`);
	kinRow.append(av, kinMeta);
	const head = mk("div");
	head.style.cssText = "display:flex;justify-content:space-between;gap:6px;align-items:center;";
	const locLbl = r.locationSpec?.snapshot?.name || r.location?.name || "Active Location";
	const matchLbl = r.targets?.length > 1 ? ` (${r.matchMode === "any" ? "Any" : r.matchMode === "at_least" ? `>=${r.matchMinCount}` : "All"})` : "";
	head.append(
	mk("strong", null, `${r.title || r.targetQuery || r.eventQuery || r.triggerType}${matchLbl}`),
	mk("span", "muted-small", pendingText ? "Syncing…" : isExp ? "Expired" : r.enabled ? "Active" : "Paused")
	);
	if (pendingText) {
	const pRow = mk("div", "kin-rem-pending-row");
	pRow.append(mk("span", "vis-spinner"), mk("span", "muted-small", pendingText));
	card.append(kinRow, head, pRow);
	listBox.appendChild(card);
	continue;
	}
	const nextStr = r.nextEventIso ? new Date(r.nextEventIso).toLocaleString() : (r.enabled ? "Scanning" : "—");
	const sub1 = mk("div", "muted-small", `${r.detail || r.triggerType} • Next: ${nextStr}`);
	const delivLbl = r.delivery === "now" ? "Exact time" : r.delivery === "memory" ? "Memory only" : "Within ~1h";
	const optLbl = OPTICS_LABELS[r.equipmentMode || r.locationSpec?.snapshot?.equipmentMode] || "Naked Eye";
	const twLbl = formatTimeWindowLabel(r.timeWindow);
	const sub2 = mk("div", "muted-small", `Loc: ${locLbl}${twLbl ? ` • Window: ${twLbl}` : ""} • ${optLbl} • ${delivLbl} • ${r.recurrence}${r.lastStatus ? ` • ${r.lastStatus}` : ""}`);
	card.append(kinRow, head, sub1, sub2);
	if (isExp && r.expiredAtMs != null && Number(r.expiredAtMs) > 0 && Number.isFinite(Number(r.expiredAtMs))) {
	const daysLeft = Math.max(0, Math.ceil((EXPIRED_RETENTION_MS - (nowMs - Number(r.expiredAtMs))) / 86400000));
	card.appendChild(mk("div", "muted-small", `Auto-deletes in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`));
	}
	const row = mk("div", "btn-row");
	if (isExp) {
	const reactBtn = mk("button", "mini-btn accent", "↻ Reactivate");
	reactBtn.type = "button";
	reactBtn.addEventListener("click", () => { reactivatingId = reactivatingId === r.id ? null : r.id; renderList(); });
	row.appendChild(reactBtn);
	} else {
	const tog = mk("button", "mini-btn", r.enabled ? "Pause" : "Enable");
	tog.type = "button";
	tog.addEventListener("click", async () => {
	 const prevEnabled = r.enabled, prevStatus = r.status;
	 r.enabled = !r.enabled;
	 r.status = r.enabled ? "active" : "paused";
	 pendingOps.set(r.id, "Updating reminder…");
	 renderList();
	 try {
	 await persistAndSync(r.enabled ? "Reminder enabled." : "Reminder paused.");
	 } catch (err) {
	 r.enabled = prevEnabled; r.status = prevStatus;
	 host.showToast(`Update failed: ${err.message}`);
	 } finally {
	 pendingOps.delete(r.id);
	 renderList();
	 }
	});
	const editBtn = mk("button", "mini-btn", "Edit");
	editBtn.type = "button";
	editBtn.addEventListener("click", () => populateFormForEdit(r));
	row.append(tog, editBtn);
	}
	const delBtn = mk("button", "mini-btn danger", "Delete");
	delBtn.type = "button";
	delBtn.addEventListener("click", async () => {
	const ok = await host.showConfirmDialog({
	 title: "Delete Reminder",
	 message: `Delete reminder "${r.title || r.targetQuery || r.eventQuery || r.triggerType}"?`,
	 confirmLabel: "Delete",
	 danger: true
	});
	if (!ok) return;
	pendingOps.set(r.id, "Deleting reminder…");
	renderList();
	try {
	 await persistAndSync("Reminder deleted.", reminders.filter((x) => x.id !== r.id));
	} catch (err) {
	 host.showToast(`Delete failed: ${err.message}`);
	} finally {
	 pendingOps.delete(r.id);
	 renderList();
	}
	});
	row.appendChild(delBtn);
	card.appendChild(row);
	if (isExp && reactivatingId === r.id) {
	const rBox = mk("div", "kin-rem-react-box");
	const modeSel = mk("select", "input-dark input-compact");
	modeSel.append(mkOpt("once", "Run once more"), mkOpt("count", "Run N more times"), mkOpt("until_date", "Run until date"));
	const nIn = mk("input", "input-dark input-compact hidden");
	nIn.type = "number"; nIn.min = "1"; nIn.max = "100"; nIn.value = "3"; nIn.style.maxWidth = "72px";
	const dIn = mk("input", "input-dark input-compact hidden");
	dIn.type = "date";
	modeSel.addEventListener("change", () => {
	 nIn.classList.toggle("hidden", modeSel.value !== "count");
	 dIn.classList.toggle("hidden", modeSel.value !== "until_date");
	});
	const applyBtn = mk("button", "mini-btn accent", "Confirm");
	applyBtn.type = "button";
	applyBtn.addEventListener("click", async () => {
	 const m = modeSel.value;
	 if (m === "until_date" && (!dIn.value || parseUntilMs(dIn.value) < Date.now())) {
	 host.showToast("Choose a valid future date."); return;
	 }
	 const prevCopy = { ...r };
	 r.recurrence = m;
	 r.remainingCount = m === "count" ? Math.max(1, Math.round(Number(nIn.value) || 3)) : null;
	 r.untilIso = m === "until_date" ? dIn.value : null;
	 r.enabled = true;
	 r.status = "active";
	 r.expiredAtMs = null;
	 r.searchAfterMs = Date.now() + 60000;
	 r.nextWakeIso = null;
	 reactivatingId = null;
	 activeSubTab = "active";
	 flashReminderId = r.id;
	 pendingOps.set(r.id, "Reactivating reminder…");
	 renderList();
	 try {
	 await persistAndSync("Reminder reactivated!");
	 } catch (err) {
	 Object.assign(r, prevCopy);
	 flashReminderId = null;
	 host.showToast(`Reactivation failed: ${err.message}`);
	 } finally {
	 pendingOps.delete(r.id);
	 renderList();
	 }
	});
	const cancelBtn = mk("button", "mini-btn", "Cancel");
	cancelBtn.type = "button";
	cancelBtn.addEventListener("click", () => { reactivatingId = null; renderList(); });
	rBox.append(modeSel, nIn, dIn, applyBtn, cancelBtn);
	card.appendChild(rBox);
	}
	listBox.appendChild(card);
 }
 if (flashCardEl) {
	flashReminderId = null;
	requestAnimationFrame(() => flashCardEl.scrollIntoView({ behavior: "smooth", block: "nearest" }));
 }
 pagBar.replaceChildren();
 if (totalPages > 1) {
	pagBar.classList.remove("hidden");
	const prev = mk("button", "mini-btn", "◀ Prev");
	prev.type = "button"; prev.disabled = page <= 1;
	prev.addEventListener("click", () => { page = Math.max(1, page - 1); renderList(); });
	const next = mk("button", "mini-btn", "Next ▶");
	next.type = "button"; next.disabled = page >= totalPages;
	next.addEventListener("click", () => { page = Math.min(totalPages, page + 1); renderList(); });
	pagBar.append(prev, mk("span", "muted-small", `Page ${page} / ${totalPages} (${sorted.length})`), next);
 } else {
	pagBar.classList.add("hidden");
 }
 }
 async function loadAndRender() {
 readError = null;
 if (isEmbeddedInKindroid()) {
	const res = await readKinJson(REMINDERS_PATH, 7000);
	if (!res.ok) {
	readError = res.timeout ? "Timed out reading reminders. Tap Retry — saved reminders were not overwritten." : "Could not read reminders from Kindroid storage.";
	renderList();
	return;
	}
	reminders = Array.isArray(res.data?.reminders) ? res.data.reminders : [];
 }
 onRemindersUpdated?.(reminders);
 renderList();
 }
 // Event bindings
 errRetry.addEventListener("click", () => loadAndRender());
 createToggleBtn.addEventListener("click", () => setFormExpanded(!formExpanded, !formExpanded));
 q("#btn-kin-rem-cancel").addEventListener("click", () => setFormExpanded(false, false));
 q("#btn-rem-add-obj").addEventListener("click", () => {
 if (draftTargets.length >= 10) { host.showToast("Maximum 10 objects per reminder."); return; }
 draftTargets.push({ query: "", resolved: null });
 renderObjectRows();
 syncFormUi();
 });
 attachAutocomplete(
 q("#rem-event-query"),
 q("#rem-event-ac"),
 (term) => {
	const all = host.getUnifiedEvents(host.getSnapshotDate());
	return searchEvents(all, term, { limit: 8 }).map((ev) => ({
	label: ev.name,
	sub: ev.dateIso ? ev.dateIso.slice(0, 10) : (ev.eventType || "Event"),
	ev
	}));
 },
 (sel) => { q("#rem-event-query").value = sel.label; }
 );
 attachAutocomplete(
 q("#rem-loc-custom-input"),
 q("#rem-loc-ac"),
 (term) => {
	const coords = parseCoordsInput(term);
	if (coords) {
	return [{
	 label: `Custom (${coords.lat.toFixed(2)}, ${coords.lon.toFixed(2)})`,
	 sub: "Manual coordinates",
	 loc: { name: `Custom (${coords.lat.toFixed(2)}, ${coords.lon.toFixed(2)})`, lat: coords.lat, lon: coords.lon, tz: null, bortle: host.getState().bortle }
	}];
	}
	return searchCitiesWithFuzzy(host.getCatalogs().cities, term, { limit: 8 }).results.map((c) => ({
	label: [c.n, c.s, c.c].filter(Boolean).join(", "),
	sub: `Bortle ${c.b} • ${c.lat.toFixed(2)}°, ${c.lon.toFixed(2)}°`,
	loc: { name: [c.n, c.s, c.c].filter(Boolean).join(", "), lat: c.lat, lon: c.lon, tz: c.tz || null, bortle: c.b }
	}));
 },
 (sel) => {
	draftCustomLoc = sel.loc;
	q("#rem-loc-custom-input").value = sel.label;
	syncLocationControls();
 }
 );
 for (const sel of ["#rem-trigger-type", "#rem-dest", "#rem-delivery", "#rem-recurrence", "#rem-region-mode", "#rem-match-mode", "#rem-loc-mode", "#rem-loc-preset", "#rem-optics-mode", "#rem-tw-mode"]) {
 q(sel).addEventListener("change", syncFormUi);
 }
 q("#btn-rem-use-view").addEventListener("click", () => {
 const cam = host.getState().camera, half = Math.min(85, Math.max(8, cam.fov * 0.5));
 q("#rem-region-mode").value = "custom";
 q("#rem-az-min").value = String(Math.round((cam.az - half + 360) % 360));
 q("#rem-az-max").value = String(Math.round((cam.az + half) % 360));
 q("#rem-alt-min").value = String(Math.max(0, Math.round(cam.alt - half * 0.7)));
 syncFormUi();
 host.showToast("Captured current sky view bounds.");
 });
 q("#btn-rem-save").addEventListener("click", saveFromForm);
 q("#rem-kin-select")?.addEventListener("change", () => { syncDestinations(); syncFormUi(); });
 showAllChk.addEventListener("change", () => { showAllKins = showAllChk.checked; page = 1; renderList(); });
 tabActiveBtn.addEventListener("click", () => { activeSubTab = "active"; page = 1; renderList(); });
 tabExpiredBtn.addEventListener("click", () => { activeSubTab = "expired"; page = 1; renderList(); });
 sortSelect.addEventListener("change", () => { sortPrefs[activeSubTab].by = sortSelect.value; page = 1; renderList(); });
 sortDirBtn.addEventListener("click", () => { sortPrefs[activeSubTab].dir = sortPrefs[activeSubTab].dir === "asc" ? "desc" : "asc"; page = 1; renderList(); });
 function getVisibleReminderSet() {
 const allKins = getKins() || [], activeKin = getActiveKin(), aiSelected = isActiveAiAssistant();
 const effAll = aiSelected || showAllKins || !activeKin;
 const list = effAll ? reminders : reminders.filter((r) => !r.kinId ? activeKin.id === allKins[0]?.id : r.kinId === activeKin.id);
 const scopeLabel = !effAll && activeKin ? `for ${activeKin.name}` : "across all Kins";
 return { list, scopeLabel };
 }
 clearExpBtn.addEventListener("click", async () => {
 const { list, scopeLabel } = getVisibleReminderSet();
 const expSet = new Set(list.filter((r) => isExpiredRem(r)).map((r) => r.id));
 if (!expSet.size || clearingScope) return;
 const ok = await host.showConfirmDialog({
	title: "Clear Expired Reminders",
	message: `Delete ${expSet.size} expired reminder${expSet.size === 1 ? "" : "s"} ${scopeLabel}?`,
	confirmLabel: "Clear Expired",
	danger: true
 });
 if (!ok) return;
 clearingScope = "expired";
 host.showToast("Clearing expired reminders…");
 renderList();
 try {
	await persistAndSync(`Cleared ${expSet.size} expired reminder${expSet.size === 1 ? "" : "s"}.`, reminders.filter((r) => !expSet.has(r.id)));
 } catch (err) {
	host.showToast(`Clear failed: ${err.message}`);
 } finally {
	clearingScope = null;
	renderList();
 }
 });
 clearAllBtn.addEventListener("click", async () => {
 const { list, scopeLabel } = getVisibleReminderSet();
 if (!list.length || clearingScope) return;
 const delSet = new Set(list.map((r) => r.id));
 const ok = await host.showConfirmDialog({
	title: "Clear Reminders",
	message: `Delete ${delSet.size} reminder${delSet.size === 1 ? "" : "s"} ${scopeLabel} and cancel their schedules?`,
	confirmLabel: "Delete All",
	danger: true
 });
 if (!ok) return;
 clearingScope = "all";
 host.showToast("Clearing reminders…");
 renderList();
 try {
	await persistAndSync(`Cleared ${delSet.size} reminder${delSet.size === 1 ? "" : "s"}.`, reminders.filter((r) => !delSet.has(r.id)));
 } catch (err) {
	host.showToast(`Clear failed: ${err.message}`);
 } finally {
	clearingScope = null;
	renderList();
 }
 });
 renderObjectRows();
 return {
 loadAndRender,
 syncDestinations,
 syncFormUi,
 getReminders: () => reminders.slice(),
 refreshIfMounted: () => loadAndRender(),
 openCreateForSubject(item) {
	if (!item) return;
	setFormExpanded(true, true);
	const isEv = item.kind === "event";
	q("#rem-trigger-type").value = isEv ? "event_before" : "object_best_vis";
	if (isEv) {
	q("#rem-event-query").value = item.name || item.id || "";
	} else {
	draftTargets = [{ query: item.name || item.messier || item.id || "", resolved: item }];
	renderObjectRows();
	}
	syncFormUi();
 }
 };
}
