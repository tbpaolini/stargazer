import { t, tDom, onI18nChange, localizeCardinal, localizeCityRecord, localizeLocationString, localizeConstellationName, localizeObjectName, localizeObjectType, localizeEventText, localizeEventType } from "./i18n.js";
/** @file Shared query-form builder, layout helpers & autocomplete used by Kin Sky Reminders and Visibility Planner */
import { searchObjectsWithFuzzy, searchCitiesWithFuzzy } from "./search_utils.js";
import { searchEvents } from "./events_engine.js";
import { normalizeReminderTargets } from "./reminder_feasibility.js";
import { parseTimeMinutes, formatTimeMinutes, normalizeTimeWindow, appendTextWithNvEmojis, parseCoordQuery, mk, mkOpt, el, mkBtn, mkField } from "./shared_utils.js";
export { el };
/** User-facing optics mode labels shared across forms, cards, and feasibility warnings. */
export const OPTICS_LABELS = { naked_eye: "Naked Eye", amateur: "Binoculars / Scope", long_exposure: "Long Exposure" };
/** Get Optics Label @param {*} mode @returns {*} */
export function getOpticsLabel(mode) { return t(`planner.optics_${mode}`) || OPTICS_LABELS[mode] || mode; }
const mkSelect = (id, opts, cls = "input-dark input-compact") => el("select", { id, class: cls }, opts.map(([v, t]) => mkOpt(v, t)));
/** Format a feasibility message with human-readable optics names across ASCII and fullwidth parentheses.
 * @param {string} msg Raw feasibility message from `checkReminderFeasibility()`
 * @returns {string} Message with optics mode tokens replaced by localized labels
 */
export function formatFeasibilityMessage(msg) {
 return String(msg || "")
	.replace(/([(（])naked_eye([)）])/g, `$1${getOpticsLabel("naked_eye")}$2`)
	.replace(/([(（])amateur([)）])/g, `$1${getOpticsLabel("amateur")}$2`)
	.replace(/([(（])long_exposure([)）])/g, `$1${getOpticsLabel("long_exposure")}$2`);
}
/** Derive a short display title for a reminder or planner query.
 * When `canonical` is false (default), target and event names are localized at display time
 * so language switches always update cleanly. Pass `canonical: true` when persisting titles
 * consumed by the strictly-English backend (`kin tell`).
 * @param {object} q Reminder or planner query object
 * @param {{canonical?:boolean}} [opts] Pass `canonical: true` to preserve canonical English names
 * @returns {string} Derived title string
 */
export function buildAutoQueryTitle(q, { canonical = false } = {}) {
 if (q.triggerType === "object_best_vis") {
	const names = (q.targets || []).map((tgt) => {
		const rawName = tgt.name || tgt.query;
		if (!rawName) return "";
		return canonical ? rawName : (localizeObjectName(tgt.name ? tgt : { ...tgt, name: tgt.query }) || rawName);
	}).filter(Boolean);
	if (!names.length) return t("planner.auto_title_default");
	if (names.length === 1) return names[0];
	const joined = `${names.slice(0, 3).join(", ")}${names.length > 3 ? "…" : ""}`;
	return q.matchMode === "any" ? t("planner.auto_any_of", { names: joined }) : q.matchMode === "at_least" ? t("planner.auto_at_least", { min: q.matchMinCount, names: joined }) : joined;
 }
 if (q.triggerType === "visible_count") return t("planner.auto_count_title", { min: q.minCount, cat: q.category === "any" ? t("feas.cat_any") : (t(`planner.cat_${q.category}`) || q.category) });
 if (!q.eventQuery) return t("planner.auto_event_default");
 return canonical ? q.eventQuery : localizeEventText(q.eventQuery);
}
/** Format a GeoNames city entry as an autocomplete option with location snapshot. */
export function formatCityEntry(city, fallbackBortle = 4) {
 const canonName = [city.n, city.s && city.s !== city.n ? city.s : "", city.c].filter(Boolean).join(", ");
 const lc = localizeCityRecord(city);
 const displayName = [lc.name, lc.state && lc.state !== lc.name ? lc.state : "", city.c].filter(Boolean).join(", ");
 const regionLabel = [lc.state && lc.state !== lc.name ? lc.state : "", lc.country || city.c].filter(Boolean).join(", ");
 return { label: displayName, sub: `${regionLabel}${Number.isFinite(city.b) ? ` • B${city.b}` : ""}`, item: { name: canonName, lat: city.lat, lon: city.lon, tz: city.tz || null, bortle: city.b ?? fallbackBortle } };
}
/** Attach keyboard + click typeahead autocomplete to an input/dropdown pair. */
export function attachAutocomplete(inputEl, listEl, getSuggestions, onSelect) {
 let activeIdx = -1, items = [];
 const close = () => { listEl.classList.add("hidden"); listEl.replaceChildren(); activeIdx = -1; items = []; };
 const highlight = () => listEl.querySelectorAll(".kin-ac-item").forEach((btn, idx) => btn.classList.toggle("active", idx === activeIdx));
 const render = () => {
	const query = inputEl.value.trim();
	if (query.length < 2) { close(); return; }
	items = getSuggestions(query) || [];
	activeIdx = -1; listEl.replaceChildren();
	if (!items.length) { close(); return; }
	items.forEach((entry, idx) => {
		const btn = el("button", { type: "button", class: "kin-ac-item", "data-idx": idx }, mk("strong", null, entry.label), mk("span", "muted-small", entry.sub || ""));
		btn.addEventListener("pointerdown", (ev) => { ev.preventDefault(); onSelect(entry); close(); });
		listEl.appendChild(btn);
	});
	listEl.classList.remove("hidden");
 };
 inputEl.addEventListener("input", render);
 inputEl.addEventListener("focus", render);
 inputEl.addEventListener("blur", () => setTimeout(close, 160));
 inputEl.addEventListener("keydown", (ev) => {
	if (listEl.classList.contains("hidden") || !items.length) return;
	if (ev.key === "ArrowDown") { ev.preventDefault(); activeIdx = (activeIdx + 1) % items.length; highlight(); }
	else if (ev.key === "ArrowUp") { ev.preventDefault(); activeIdx = (activeIdx - 1 + items.length) % items.length; highlight(); }
	else if (ev.key === "Enter" && activeIdx >= 0 && items[activeIdx]) { ev.preventDefault(); ev.stopPropagation(); onSelect(items[activeIdx]); close(); }
	else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation(); close(); }
 });
}
/** Append the shared target, location, optics, sky-region, and time-window rows to a form card. */
export function appendQueryFormRows(card, qf, { triggerExtra = null, opticsExtras = [], lightLabel = null, lightLabelKey = "planner.use_light_wx", afterLocRow = null } = {}) {
 const f = qf.els;
 card.append(
	...[
	 el("div", { class: "coord-row" }, f.triggerSel, triggerExtra),
	 f.objectsBox, f.eventWrap, f.countRow, f.leadRow,
	 el("div", { class: "coord-row row-center" }, f.locModeSel, f.locPresetSel),
	 f.locCustomWrap, f.locSummary, afterLocRow,
	 el("div", { class: "coord-row row-center" }, (() => { const fld = mkField(t("planner.optics"), f.opticsSel); fld.querySelector?.("span")?.setAttribute("data-i18n", "planner.optics"); return fld; })(), ...opticsExtras),
	 el("div", { class: "coord-row row-between row-wrap" }, el("label", { class: "toggle" }, f.useLightChk, el("span", { "data-i18n": lightLabelKey, text: lightLabel || t(lightLabelKey) })), f.regionModeSel),
	 f.regionBox,
	 el("div", { class: "coord-row row-end row-between row-wrap row-tight" }, (() => { const fld = mkField(t("planner.time_window"), f.twModeSel, { class: "kin-rem-field planner-tw-field" }); fld.querySelector?.("span")?.setAttribute("data-i18n", "planner.time_window"); return fld; })(), f.twBox),
	 f.twHint
	].filter(Boolean)
 );
}
/** Build a reusable query form controller for Reminders (`prefix="rem"`) or Planner (`prefix="pl"`). */
export function createQueryForm({ prefix, host, onFormChange, onClearError, useViewMode = "camera" }) {
 let draftTargets = [{ query: "", resolved: null }], draftCustomLoc = null, draftEventCanon = "";
 const id = (s) => `${prefix}-${s}`;
 const triggerSel = mkSelect(id("trigger-type"), [["object_best_vis", t("planner.trig_obj")], ["visible_count", t("planner.trig_count")], ["event_best_vis", t("planner.trig_ev_peak")], ["event_before", t("planner.trig_ev_before")]]);
 const objectsRows = el("div", { id: id("objects-rows"), class: "list-stack" });
 const addObjBtn = mkBtn("mini-btn", t("planner.add_obj"), () => {
	if (draftTargets.length >= 10) { host.showToast?.(t("planner.max_10_obj")); return; }
	draftTargets.push({ query: "", resolved: null }); renderObjectRows(); sync();
 }, { id: `btn-${prefix}-add-obj` });
 const matchModeSel = mkSelect(id("match-mode"), [["all", t("planner.match_all")], ["any", t("planner.match_any")], ["at_least", t("planner.match_at_least")]]);
 const matchKInp = el("input", { id: id("match-k"), type: "number", min: "1", max: "10", value: "2", class: "input-dark input-compact hidden w-xs" });
 const matchWrap = el("div", { id: id("match-wrap"), class: "coord-row hidden row-center" }, matchModeSel, matchKInp);
 const objectsBox = el("div", { id: id("objects-box"), class: "kin-rem-objects-box" }, objectsRows, el("div", { class: "coord-row row-between mt-6" }, addObjBtn, matchWrap));
 const eventInp = el("input", { id: id("event-query"), type: "text", class: "input-dark input-compact", autocomplete: "off", placeholder: t("planner.ev_placeholder"), "data-i18n-placeholder": "planner.ev_placeholder" });
 const eventAc = el("div", { id: id("event-ac"), class: "kin-ac-list hidden" });
 const eventWrap = el("div", { id: id("event-wrap"), class: "kin-ac-wrap hidden" }, eventInp, eventAc);
 const minCountInp = el("input", { id: id("min-count"), type: "number", min: "1", max: "50", value: "3", class: "input-dark input-compact w-xs" });
 const countCatSel = mkSelect(id("count-cat"), [["any", t("planner.cat_any")], ["planets", t("planner.cat_planets")], ["dsos", t("planner.cat_dsos")], ["events", t("planner.cat_events")]]);
 const countRow = el("div", { id: id("row-count"), class: "coord-row hidden" }, minCountInp, countCatSel);
 const leadInp = el("input", { id: id("lead-min"), type: "number", min: "5", max: "720", value: "30", class: "input-dark input-compact w-sm" });
 const leadRow = el("div", { id: id("row-lead"), class: "coord-row hidden row-center" }, el("label", { for: id("lead-min"), class: "muted-small", "data-i18n": "planner.lead_min", text: t("planner.lead_min") }), leadInp);
 const locModeSel = mkSelect(id("loc-mode"), [["current", t("planner.loc_current")], ["default", t("planner.loc_default")], ["preset", t("planner.loc_preset")], ["custom", t("planner.loc_custom")]]);
 const locPresetSel = mkSelect(id("loc-preset"), [], "input-dark input-compact hidden");
 const locCustomInp = el("input", { id: id("loc-custom-input"), type: "text", class: "input-dark input-compact", autocomplete: "off", placeholder: t("planner.loc_placeholder"), "data-i18n-placeholder": "planner.loc_placeholder" });
 const locCustomAc = el("div", { id: id("loc-ac"), class: "kin-ac-list hidden" });
 const locCustomWrap = el("div", { id: id("loc-custom-wrap"), class: "kin-ac-wrap hidden" }, locCustomInp, locCustomAc);
 const locSummary = el("div", { id: id("loc-summary"), class: "muted-small" });
 const opticsSel = mkSelect(id("optics-mode"), [["naked_eye", getOpticsLabel("naked_eye")], ["amateur", getOpticsLabel("amateur")], ["long_exposure", getOpticsLabel("long_exposure")]]);
 const useLightChk = el("input", { id: id("use-light"), type: "checkbox", checked: true });
 const regionModeSel = mkSelect(id("region-mode"), [["none", t("planner.sky_any")], ["cardinal", t("planner.sky_cardinal")], ["custom", t("planner.sky_custom")]], "input-dark input-compact w-md");
 const cardSel = mkSelect(id("region-cardinal"), ["N", "NE", "E", "SE", "S", "SW", "W", "NW"].map((d) => [d, localizeCardinal(d)]));
 const cardWrap = mkField(t("planner.direction"), cardSel, { id: id("region-cardinal-wrap"), class: "kin-rem-field hidden" }); cardWrap.querySelector("span")?.setAttribute("data-i18n", "planner.direction");
 const azMinInp = el("input", { id: id("az-min"), type: "number", min: "0", max: "360", placeholder: "0", class: "input-dark input-compact" });
 const azMinWrap = mkField(t("planner.az_min"), azMinInp, { id: id("az-min-wrap"), class: "kin-rem-field hidden" }); azMinWrap.querySelector("span")?.setAttribute("data-i18n", "planner.az_min");
 const azMaxInp = el("input", { id: id("az-max"), type: "number", min: "0", max: "360", placeholder: "360", class: "input-dark input-compact" });
 const azMaxWrap = mkField(t("planner.az_max"), azMaxInp, { id: id("az-max-wrap"), class: "kin-rem-field hidden" }); azMaxWrap.querySelector("span")?.setAttribute("data-i18n", "planner.az_max");
 const altMinInp = el("input", { id: id("alt-min"), type: "number", min: "0", max: "90", value: "10", placeholder: "10", class: "input-dark input-compact" });
 const altMinWrap = mkField(t("planner.min_alt"), altMinInp, { id: id("alt-min-wrap") }); altMinWrap.querySelector("span")?.setAttribute("data-i18n", "planner.min_alt");
 const curViewBtn = mkBtn("mini-btn", "", () => {
	const cam = host.getState().camera || { az: 180, alt: 30, fov: 60 };
	const half = useViewMode === "camera" ? Math.min(85, Math.max(8, cam.fov * 0.5)) : 30;
	regionModeSel.value = "custom";
	azMinInp.value = String(Math.round((cam.az - half + 360) % 360));
	azMaxInp.value = String(Math.round((cam.az + half) % 360));
	altMinInp.value = String(Math.max(0, Math.round(cam.alt - (useViewMode === "camera" ? half * 0.7 : 15))));
	sync(); host.showToast?.(t("planner.captured_view"));
 }, { id: `btn-${prefix}-use-view`, title: t("planner.capture_view_title") });
 curViewBtn.style.alignSelf = "flex-end";
 appendTextWithNvEmojis(curViewBtn, `🎯 ${t("planner.cur_view")}`);
 const regionBox = el("div", { id: id("region-box"), class: "kin-rem-region-grid hidden" }, cardWrap, azMinWrap, azMaxWrap, altMinWrap, curViewBtn);
 const twModeSel = mkSelect(id("tw-mode"), [["any", t("planner.time_any")], ["custom", t("planner.time_custom")]]);
 const twStartInp = el("input", { id: id("tw-start"), type: "time", value: "19:00", class: "input-dark input-compact" });
 const twEndInp = el("input", { id: id("tw-end"), type: "time", value: "23:30", class: "input-dark input-compact" });
 const twSField = mkField(t("planner.start"), twStartInp); twSField.querySelector("span")?.setAttribute("data-i18n", "planner.start");
 const twEField = mkField(t("planner.end"), twEndInp); twEField.querySelector("span")?.setAttribute("data-i18n", "planner.end");
 const twBox = el("div", { id: id("tw-box"), class: "coord-row hidden row-tight row-end" }, twSField, twEField);
 const twHint = el("div", { id: id("tw-hint"), class: "muted-small hidden" });
 const tryResolveCustom = () => {
	const term = locCustomInp.value.trim();
	if (!term) return null;
	const coords = parseCoordQuery(term);
	if (coords) return { name: t("planner.custom_coords_name", { lat: coords.lat.toFixed(2), lon: coords.lon.toFixed(2) }), lat: coords.lat, lon: coords.lon, tz: null, bortle: host.getState().bortle };
	host.ensureCitiesLoaded?.();
	const first = searchCitiesWithFuzzy(host.getCatalogs()?.cities || [], term, { limit: 1 }).results[0];
	return first ? formatCityEntry(first, host.getState().bortle).item : null;
 };
 const syncLocPresets = () => {
	const st = host.getState(), prev = locPresetSel.value;
	locPresetSel.replaceChildren(...(st.presets || []).map((p, i) => mkOpt(String(i), `${localizeLocationString(p.name)} (B${p.lightSettings?.bortle ?? p.bortle ?? 4})`)));
	if (prev && [...locPresetSel.options].some((o) => o.value === prev)) locPresetSel.value = prev;
 };
 const getLocationSpec = ({ strict = false } = {}) => {
	const st = host.getState(), mode = locModeSel.value, eqMode = opticsSel.value || st.equipmentMode || "naked_eye";
	const snap = { name: st.location.name, lat: st.location.lat, lon: st.location.lon, tz: st.location.tz || null, bortle: st.bortle, equipmentMode: eqMode };
	if (mode === "default") {
		if (st.defaultLocation) { const d = st.defaultLocation; return { mode, snapshot: { name: d.name, lat: d.lat, lon: d.lon, tz: d.tz || null, bortle: d.lightSettings?.bortle ?? d.bortle ?? st.bortle, equipmentMode: eqMode } }; }
		return strict ? { mode, error: t("planner.err_no_default") } : { mode, missingNotice: t("planner.err_no_default"), snapshot: snap };
	}
	if (mode === "preset") {
		const p = st.presets?.[Number(locPresetSel.value)];
		if (p) return { mode, presetName: p.name, snapshot: { name: p.name, lat: p.lat, lon: p.lon, tz: p.tz || null, bortle: p.lightSettings?.bortle ?? p.bortle ?? st.bortle, equipmentMode: eqMode } };
		if (strict) return { mode, error: t("planner.err_no_preset") };
	}
	if (mode === "custom") {
		if (draftCustomLoc) return { mode, snapshot: { ...draftCustomLoc, bortle: draftCustomLoc.bortle ?? st.bortle, equipmentMode: eqMode } };
		if (strict) {
		const resolved = tryResolveCustom();
		if (resolved) { draftCustomLoc = resolved; locCustomInp.value = resolved.name; sync(); return { mode, snapshot: { ...resolved, equipmentMode: eqMode } }; }
		return { mode, error: t("planner.err_custom_loc") };
		}
		const typed = locCustomInp.value.trim();
		return { mode, missingNotice: typed ? t("planner.will_resolve_loc", { typed }) : t("planner.enter_loc_hint"), snapshot: snap };
	}
	return { mode: "current", snapshot: snap };
 };
 const renderObjectRows = () => {
	objectsRows.replaceChildren();
	const cats = host.getCatalogs(), loc = getLocationSpec().snapshot, refDate = host.getSnapshotDate();
	draftTargets.forEach((entry, idx) => {
		const inp = el("input", { type: "text", class: "input-dark input-compact", autocomplete: "off", placeholder: idx === 0 ? t("planner.obj_ph") : t("planner.obj_n_ph", { n: idx + 1 }) });
		// Display localized name for resolved targets while keeping canonical target metadata intact
		const dispVal = entry.resolved ? (entry.resolved.kind === "constellation" ? localizeConstellationName(entry.resolved) : (localizeObjectName(entry.resolved) || entry.query || "")) : (entry.query || "");
		inp.value = dispVal;
		inp.addEventListener("input", () => { entry.query = inp.value.trim(); entry.resolved = null; onClearError?.(); });
		const ac = mk("div", "kin-ac-list hidden");
		attachAutocomplete(inp, ac,
		(term) => searchObjectsWithFuzzy(term, cats, refDate, { lat: loc.lat, lon: loc.lon, showHidden: true, limit: 8 }).map(({ obj: o, visible, reason }) => ({ label: o.kind === "constellation" ? localizeConstellationName(o) : (localizeObjectName(o) || o.name || o.messier || o.id || o.bf || `HIP ${o.hip}`), sub: `${localizeObjectType(o.type || o.kind)}${Number.isFinite(o.mag) ? ` • ${t("ui.mag_short")} ${o.mag.toFixed(1)}` : ""}${visible ? "" : ` • ${localizeEventText(reason)}`}`, item: o })),
		(sel) => { inp.value = sel.label; entry.query = sel.label; entry.resolved = sel.item; onClearError?.(); }
		);
		const rm = draftTargets.length > 1 ? mkBtn("mini-btn danger", "✕", () => { draftTargets.splice(idx, 1); renderObjectRows(); sync(); }, { title: t("planner.remove_obj") }) : null;
		objectsRows.appendChild(el("div", { class: "kin-rem-obj-row" }, el("div", { class: "kin-ac-wrap flex-1" }, inp, ac), rm));
	});
	matchWrap.classList.toggle("hidden", triggerSel.value !== "object_best_vis" || draftTargets.length < 2);
	matchKInp.classList.toggle("hidden", matchModeSel.value !== "at_least");
	matchKInp.max = String(Math.max(1, draftTargets.length));
 };
 const sync = () => {
	const trigType = triggerSel.value, reg = regionModeSel.value, twOn = twModeSel.value === "custom", st = host.getState();
	objectsBox.classList.toggle("hidden", trigType !== "object_best_vis");
	matchWrap.classList.toggle("hidden", trigType !== "object_best_vis" || draftTargets.length < 2);
	matchKInp.classList.toggle("hidden", matchModeSel.value !== "at_least");
	eventWrap.classList.toggle("hidden", trigType !== "event_before" && trigType !== "event_best_vis");
	countRow.classList.toggle("hidden", trigType !== "visible_count");
	leadRow.classList.toggle("hidden", trigType !== "event_before");
	const defOpt = locModeSel.querySelector('option[value="default"]');
	if (defOpt) { defOpt.disabled = !st.defaultLocation && useViewMode === "camera"; defOpt.textContent = st.defaultLocation ? t("planner.loc_default_named", { name: localizeLocationString(st.defaultLocation.name) }) : t("planner.loc_default"); }
	syncLocPresets();
	locPresetSel.classList.toggle("hidden", locModeSel.value !== "preset");
	locCustomWrap.classList.toggle("hidden", locModeSel.value !== "custom");
	const spec = getLocationSpec();
	locSummary.textContent = spec.missingNotice || `${localizeLocationString(spec.snapshot.name)} (${spec.snapshot.lat.toFixed(2)}°, ${spec.snapshot.lon.toFixed(2)}°, B${spec.snapshot.bortle} • ${getOpticsLabel(spec.snapshot.equipmentMode)})`;
	regionBox.classList.toggle("hidden", reg === "none");
	cardWrap.classList.toggle("hidden", reg !== "cardinal");
	azMinWrap.classList.toggle("hidden", reg !== "custom");
	azMaxWrap.classList.toggle("hidden", reg !== "custom");
	twBox.classList.toggle("hidden", !twOn);
	if (twOn) {
		const sMin = parseTimeMinutes(twStartInp.value), eMin = parseTimeMinutes(twEndInp.value);
		twHint.textContent = sMin !== null && eMin !== null && sMin > eMin ? t("planner.overnight_hint") : t("planner.local_hours_hint", { tz: spec.snapshot.tz || "UTC" });
		twHint.classList.remove("hidden");
	} else twHint.classList.add("hidden");
 };
 const readFields = ({ strictLocation = false } = {}) => {
	const locSpec = getLocationSpec({ strict: strictLocation });
	if (locSpec.error) return { error: locSpec.error };
	const triggerType = triggerSel.value, rm = regionModeSel.value;
	const targets = triggerType === "object_best_vis" ? draftTargets.filter((t) => t.query?.trim()).map((t) => {
		const o = t.resolved;
		return { query: t.query.trim(), name: o?.name || o?.messier || o?.id || t.query.trim(), kind: o?.kind || null, id: o?.id || o?.messier || (o?.hip ? `HIP ${o.hip}` : null), ra: Number.isFinite(o?.ra) ? o.ra : null, dec: Number.isFinite(o?.dec) ? o.dec : null, mag: Number.isFinite(o?.mag) ? o.mag : null, eventType: o?.eventType || null, orbit: o?.orbit || null };
	}) : [];
	const tw = twModeSel.value === "custom" ? normalizeTimeWindow({ enabled: true, startMin: parseTimeMinutes(twStartInp.value) ?? 1140, endMin: parseTimeMinutes(twEndInp.value) ?? 1410 }) : { enabled: false, startMin: 1140, endMin: 1410 };
	return {
		triggerType, targets, targetQuery: targets[0]?.query || "", matchMode: matchModeSel.value || "all",
		matchMinCount: Math.max(1, Math.min(Math.max(1, targets.length || 1), Math.round(Number(matchKInp.value) || 2))),
		eventQuery: draftEventCanon || eventInp.value.trim(), minCount: Math.max(1, Math.min(50, Math.round(Number(minCountInp.value) || 3))),
		category: countCatSel.value || "any", leadMinutes: Math.max(5, Math.min(720, Math.round(Number(leadInp.value) || 30))),
		useLightSettings: Boolean(useLightChk.checked), equipmentMode: locSpec.snapshot.equipmentMode, locationSpec: locSpec,
		location: { ...locSpec.snapshot }, bortle: locSpec.snapshot.bortle, timeWindow: tw,
		skyRegion: { enabled: rm !== "none", mode: rm === "none" ? "custom" : rm, cardinal: cardSel.value, minAz: rm === "custom" ? (azMinInp.value === "" ? 0 : Number(azMinInp.value)) : undefined, maxAz: rm === "custom" ? (azMaxInp.value === "" ? 360 : Number(azMaxInp.value)) : undefined, minAlt: altMinInp.value === "" ? 0 : Number(altMinInp.value), maxAlt: 90 }
	};
 };
 const loadFields = (q) => {
	triggerSel.value = q.triggerType || "object_best_vis";
	const normT = normalizeReminderTargets(q);
	draftTargets = normT.length ? normT.map((t) => ({ query: t.query || t.name || "", resolved: Number.isFinite(t.ra) ? t : null })) : [{ query: "", resolved: null }];
	matchModeSel.value = q.matchMode || "all"; matchKInp.value = String(q.matchMinCount || 2);
	draftEventCanon = String(q.eventQuery || q.targetQuery || "").trim();
	eventInp.value = draftEventCanon ? localizeEventText(draftEventCanon) : ""; minCountInp.value = String(q.minCount || 3); countCatSel.value = q.category || "any"; leadInp.value = String(q.leadMinutes || 30);
	useLightChk.checked = q.useLightSettings !== false;
	const tw = normalizeTimeWindow(q.timeWindow);
	twModeSel.value = tw.enabled ? "custom" : "any"; twStartInp.value = formatTimeMinutes(tw.startMin); twEndInp.value = formatTimeMinutes(tw.endMin);
	opticsSel.value = q.equipmentMode || q.locationSpec?.snapshot?.equipmentMode || host.getState().equipmentMode || "naked_eye";
	const reg = q.skyRegion;
	regionModeSel.value = reg?.enabled ? (reg.mode === "custom" ? "custom" : "cardinal") : "none";
	if (reg?.cardinal) cardSel.value = reg.cardinal;
	azMinInp.value = Number.isFinite(reg?.minAz) ? String(Math.round(reg.minAz)) : ""; azMaxInp.value = Number.isFinite(reg?.maxAz) ? String(Math.round(reg.maxAz)) : ""; altMinInp.value = Number.isFinite(reg?.minAlt) ? String(Math.round(reg.minAlt)) : "10";
	const spec = q.locationSpec;
	if (spec?.mode === "custom" && spec.snapshot) { locModeSel.value = "custom"; draftCustomLoc = { ...spec.snapshot }; locCustomInp.value = localizeLocationString(spec.snapshot.name || ""); }
	else if (spec?.mode === "preset") { locModeSel.value = "preset"; syncLocPresets(); const idx = (host.getState().presets || []).findIndex((p) => p.name === spec.presetName); if (idx >= 0) locPresetSel.value = String(idx); }
	else locModeSel.value = spec?.mode === "default" ? "default" : "current";
	renderObjectRows(); sync();
 };
 const resetFields = ({ useLight = true } = {}) => {
	triggerSel.value = "object_best_vis"; draftEventCanon = ""; eventInp.value = ""; minCountInp.value = "3"; countCatSel.value = "any"; leadInp.value = "30";
	matchModeSel.value = "all"; matchKInp.value = "2"; regionModeSel.value = "none"; azMinInp.value = ""; azMaxInp.value = ""; altMinInp.value = "10";
	locCustomInp.value = ""; twModeSel.value = "any"; twStartInp.value = "19:00"; twEndInp.value = "23:30";
	useLightChk.checked = useLight; opticsSel.value = host.getState().equipmentMode || "naked_eye";
	draftTargets = [{ query: "", resolved: null }]; draftCustomLoc = null; locModeSel.value = "current";
	renderObjectRows(); sync();
 };
 attachAutocomplete(eventInp, eventAc,
	(term) => searchEvents(host.getUnifiedEvents?.(host.getSnapshotDate()) || [], term, { limit: 8 }).map((ev) => ({ label: localizeEventText(ev.name), sub: ev.dateIso ? ev.dateIso.slice(0, 10) : (ev.eventType ? localizeEventType(ev.eventType) : t("ev.celestial_event")), item: ev })),
	(sel) => { draftEventCanon = sel.item?.name || sel.label; eventInp.value = sel.label; onClearError?.(); }
 );
 eventInp.addEventListener("input", () => { draftEventCanon = ""; onClearError?.(); });
 attachAutocomplete(locCustomInp, locCustomAc,
	(term) => {
		const coords = parseCoordQuery(term);
		if (coords) { const name = t("planner.custom_coords_name", { lat: coords.lat.toFixed(2), lon: coords.lon.toFixed(2) }); return [{ label: name, sub: t("planner.manual_coords"), item: { name, lat: coords.lat, lon: coords.lon, tz: null, bortle: host.getState().bortle } }]; }
		host.ensureCitiesLoaded?.();
		return searchCitiesWithFuzzy(host.getCatalogs()?.cities || [], term, { limit: 8 }).results.map((c) => formatCityEntry(c, host.getState().bortle));
	},
	(sel) => { draftCustomLoc = sel.item; locCustomInp.value = sel.label; onClearError?.(); sync(); }
 );
 locCustomInp.addEventListener("input", () => { draftCustomLoc = null; onClearError?.(); sync(); });
 for (const node of [triggerSel, matchModeSel, locModeSel, locPresetSel, opticsSel, regionModeSel, twModeSel]) {
	node.addEventListener("change", () => {
		if (node === locModeSel && locModeSel.value === "custom") host.ensureCitiesLoaded?.();
		if (node === locModeSel || node === locPresetSel || node === regionModeSel) onClearError?.();
		sync(); onFormChange?.(node);
	});
 }
 for (const inp of [twStartInp, twEndInp]) inp.addEventListener("input", () => { onClearError?.(); sync(); });
 const refreshI18n = () => {
	const setOpts = (sel, pairs) => {
		const cur = sel.value;
		for (let i = 0; i < pairs.length && i < sel.options.length; i++) sel.options[i].textContent = pairs[i][1];
		sel.value = cur;
	};
	setOpts(triggerSel, [["object_best_vis", t("planner.trig_obj")], ["visible_count", t("planner.trig_count")], ["event_best_vis", t("planner.trig_ev_peak")], ["event_before", t("planner.trig_ev_before")]]);
	setOpts(locModeSel, [["current", t("planner.loc_current")], ["default", t("planner.loc_default")], ["preset", t("planner.loc_preset")], ["custom", t("planner.loc_custom")]]);
	setOpts(regionModeSel, [["none", t("planner.sky_any")], ["cardinal", t("planner.sky_cardinal")], ["custom", t("planner.sky_custom")]]);
	setOpts(cardSel, ["N", "NE", "E", "SE", "S", "SW", "W", "NW"].map((d) => [d, localizeCardinal(d)]));
	setOpts(twModeSel, [["any", t("planner.time_any")], ["custom", t("planner.time_custom")]]);
	setOpts(matchModeSel, [["all", t("planner.match_all")], ["any", t("planner.match_any")], ["at_least", t("planner.match_at_least")]]);
	setOpts(countCatSel, [["any", t("planner.cat_any")], ["planets", t("planner.cat_planets")], ["dsos", t("planner.cat_dsos")], ["events", t("planner.cat_events")]]);
	setOpts(opticsSel, [["naked_eye", getOpticsLabel("naked_eye")], ["amateur", getOpticsLabel("amateur")], ["long_exposure", getOpticsLabel("long_exposure")]]);
	eventInp.placeholder = t("planner.ev_placeholder");
	if (draftEventCanon) eventInp.value = localizeEventText(draftEventCanon);
	if (draftCustomLoc?.name) locCustomInp.value = localizeLocationString(draftCustomLoc.name);
	locCustomInp.placeholder = t("planner.loc_placeholder");
	for (const box of [leadRow, regionBox, twBox]) tDom(box);
	addObjBtn.textContent = t("planner.add_obj");
	curViewBtn.title = t("planner.capture_view_title");
	curViewBtn.replaceChildren();
	appendTextWithNvEmojis(curViewBtn, `🎯 ${t("planner.cur_view")}`);
	renderObjectRows();
	sync();
 };
 onI18nChange(refreshI18n);
 return {
	els: { triggerSel, objectsBox, eventWrap, eventInp, countRow, leadRow, locModeSel, locPresetSel, locCustomWrap, locCustomInp, locSummary, opticsSel, useLightChk, regionModeSel, regionBox, twModeSel, twBox, twHint },
	getLocationSpec, renderObjectRows, sync, readFields, loadFields, resetFields,
	/** Store a canonical event name while displaying its localized label in the input. @param {string} canonName Canonical English event name */
	setEventQuery(canonName) { draftEventCanon = String(canonName || "").trim(); eventInp.value = draftEventCanon ? localizeEventText(draftEventCanon) : ""; },
	setTargets(list) { draftTargets = list?.length ? list : [{ query: "", resolved: null }]; renderObjectRows(); },
	setCustomLocation(loc) { draftCustomLoc = loc; }
 };
}
