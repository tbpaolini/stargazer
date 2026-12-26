/** @file Modular Kin Companion UI controller: instant loading shell, unified chat sidebar & bulk delete, detached floating boxes & edge-snapping avatar bubbles, AI summarization triggers, Integration opts and TXT/JSON export */
import {
 isEmbeddedInKindroid,
 getAttachedKins,
 onAttachedKinsChanged,
 getKinAvatarObjectUrl,
 readKinJson,
 writeKinFile,
 saveKinFile,
 submitMailboxJob
} from "./kin_bridge.js";
import {
 DEFAULT_KIN_SETTINGS,
 StorageReadError,
 loadKinSettingsSafe,
 saveKinSettingsSafe,
 chatIndexKey,
 subjectBadgeIcon,
 createChatStore
} from "./kin_chat_store.js";
import { createRemindersUi, REMINDERS_PATH } from "./kin_reminders_ui.js";
import { searchObjectsWithFuzzy, normalizeSearchText } from "./search_utils.js";
import { checkReminderFeasibility } from "./reminder_feasibility.js";
import { AI_ASSISTANTS, AI_ASSISTANT_IDS, isAiAssistantId, getAiAssistant, getLocalizedAiAssistant, buildAiAvatarSvg } from "./ai_assistants.js";
import { t, tDom, onI18nChange, formatLocaleDateTime } from "./i18n.js";
import {
 uid, mk, mkOpt, el, mkBtn, MAX_CHAT_MSGS, appendTextWithNvEmojis,
 copyTextSafe, setStatusBadge as setSharedStatusBadge, isReminderExpired, normalizeTimeWindow
} from "./shared_utils.js";
export { appendTextWithNvEmojis };
/* Constants & Small Helpers                                                  */
const MAX_DETACHED = 5;
const SIDEBAR_PAGE_SIZE = 15;
const CHAT_RENDER_BATCH = 25;
const FILTER_LABEL_KEYS = { lightPollution: "cfg.tog_lp", daylight: "cfg.tog_daylight", weather: "cfg.tog_weather", constellations: "cfg.tog_const", constellationLabels: "cfg.tog_const_lbl", starLabels: "cfg.tog_star_lbl", dsos: "cfg.tog_dsos", planets: "cfg.tog_planets", events: "cfg.tog_events", milkyWay: "cfg.tog_mw", horizon: "cfg.tog_horizon", altAzGrid: "cfg.tog_altaz", eqGrid: "cfg.tog_eq", ecliptic: "cfg.tog_ecliptic", nightVision: "hud.night_vision_title" };
/** Format a sanitized Kin/assistant UI action into a concise, human-readable label @param {obj} act Sanitized action obj @returns {str} Human-readable action description */
export function formatActionLabel(act) {
	if (!act || !act.type) return t("kin.act_action");
	const actType = String(act.type).toLowerCase(), q = act.query;
	if (actType === "slew") return t("kin.act_slew");
	if (actType === "select_object") return q ? t("kin.act_select", { q }) : t("kin.act_select_obj");
	if (actType === "jump_event") return q ? t("kin.act_jump", { q }) : t("kin.act_jump_ev");
	if (actType === "set_location") return (act.name || q) ? t("kin.act_set_loc_named", { name: act.name || q }) : t("kin.act_set_loc");
	if (actType === "set_time") return act.live ? t("kin.act_live_time") : t("kin.act_set_time");
	if (actType === "playback") return Number(act.speed) === 0 ? t("kin.act_pause") : t("kin.act_speed");
	if (actType === "pin") return act.clearAll ? t("kin.act_clear_pins") : act.remove ? (q ? t("kin.act_unpin", { q }) : t("kin.act_unpin_obj")) : (q ? t("kin.act_pin", { q }) : t("kin.act_pin_obj"));
	if (actType === "follow") return act.stop ? t("kin.act_stop_follow") : (q ? t("kin.act_follow", { q }) : t("kin.act_follow_obj"));
	if (actType === "toggle_filter") { const keys = Object.keys(act).filter((k) => k !== "type" && typeof act[k] === "boolean"); return keys.length === 1 ? t("kin.act_toggle", { name: FILTER_LABEL_KEYS[keys[0]] ? t(FILTER_LABEL_KEYS[keys[0]]) : keys[0] }) : t("kin.act_toggle_filters"); }
	if (actType === "set_optics") return t("kin.act_set_optics");
	if (actType === "log_object") {
		if (act.favorite !== undefined && act.observed === undefined) return act.favorite ? t("kin.act_fav", { q: q || "" }).trim() : t("kin.act_unfav", { q: q || "" }).trim();
		if (act.observed !== undefined && act.favorite === undefined) return act.observed ? (q ? t("kin.act_mark_obs", { q }) : t("kin.act_mark_obs_obj")) : (q ? t("kin.act_unmark_obs", { q }) : t("kin.act_unmark_obs_obj"));
		return q ? t("kin.act_log", { q }) : t("kin.act_log_obj");
	}
	if (actType === "manage_reminder") return act.mode === "cancel" ? t("kin.act_cancel_rem") : t("kin.act_create_rem");
	if (actType === "find_visibility_windows") return q ? t("kin.act_open_planner_for", { q }) : t("kin.act_open_planner");
	return actType.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}
const INLINE_MD_RE = /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*(?!\s)[^*\n]+?(?<!\s)\*)/g;
/** Append Inline Markdown @param {*} node @param {*} text */
function appendInlineMarkdown(node, text) {
	const str = String(text ?? ""); if (!str) return;
	INLINE_MD_RE.lastIndex = 0; let last = 0, m;
	while ((m = INLINE_MD_RE.exec(str)) !== null) {
		if (m.index > last) appendTextWithNvEmojis(node, str.slice(last, m.index));
		const tok = m[0];
		if (tok.startsWith("`")) node.appendChild(mk("code", "kin-md-code", tok.slice(1, -1)));
		else { const tag = mk(tok.startsWith("**") ? "strong" : "em"); appendTextWithNvEmojis(tag, tok.startsWith("**") ? tok.slice(2, -2) : tok.slice(1, -1)); node.appendChild(tag); }
		last = m.index + tok.length;
	}
	if (last < str.length) appendTextWithNvEmojis(node, str.slice(last));
}
/** Safely render basic Markdown (`**bold**`, `*italic*`, inline code, fenced code blocks, `#`/`##`/`###` headings, bullet/numbered lists and line breaks) using DOM nodes & `textContent` only (zero `innerHTML`) @param {HTMLElement} container Target DOM container @param {str} rawText Raw message text */
export function renderMarkdownInto(container, rawText) {
	container.replaceChildren();
	const norm = String(rawText ?? "").replace(/\r\n/g, "\n"); if (!norm) return;
	const lines = norm.split("\n"), ulRe = /^\s*[-*•]\s+/, olRe = /^\s*\d+\.\s+/;
	let i = 0;
	while (i < lines.length) {
		const line = lines[i];
		if (/^```/.test(line.trim())) {
			const codeLines = []; i++;
			while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) codeLines.push(lines[i++]);
			if (i < lines.length) i++;
			container.appendChild(el("pre", { class: "kin-md-pre" }, mk("code", null, codeLines.join("\n"))));
			continue;
		}
		const hMatch = line.match(/^(#{1,3})\s+(.+)$/);
		if (hMatch) { const h = mk("div", `kin-md-h${hMatch[1].length}`); appendInlineMarkdown(h, hMatch[2].trim()); container.appendChild(h); i++; continue; }
		const listRe = ulRe.test(line) ? ulRe : olRe.test(line) ? olRe : null;
		if (listRe) {
			const listEl = mk(listRe === ulRe ? "ul" : "ol", "kin-md-list");
			while (i < lines.length && listRe.test(lines[i])) { const li = mk("li"); appendInlineMarkdown(li, lines[i++].replace(listRe, "")); listEl.appendChild(li); }
			container.appendChild(listEl); continue;
		}
		if (!line.trim()) { i++; continue; }
		const p = mk("p", "kin-md-p"); let first = true;
		while (i < lines.length && lines[i].trim() && !/^```/.test(lines[i].trim()) && !/^(#{1,3})\s+/.test(lines[i]) && !ulRe.test(lines[i]) && !olRe.test(lines[i])) {
			if (!first) p.appendChild(mk("br"));
			appendInlineMarkdown(p, lines[i++]); first = false;
		}
		container.appendChild(p);
	}
}
/** Build Copy Icon Svg @returns {*} */
function buildCopyIconSvg() {
	const ns = "http://www.w3.org/2000/svg", mkNs = (t, a) => { const n = document.createElementNS(ns, t); for (const [k, v] of Object.entries(a)) n.setAttribute(k, v); return n; };
	const svg = mkNs("svg", { viewBox: "0 0 16 16", width: "12", height: "12", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "aria-hidden": "true" });
	svg.append(mkNs("rect", { x: "5", y: "5", width: "8", height: "9", rx: "1.5" }), mkNs("path", { d: "M3 11V3.5A1.5 1.5 0 0 1 4.5 2H11" }));
	return svg;
}
/** Ret local calendar date key (`YYYY-MM-DD`) for a timestamp @param {num} tsMs Timestamp ms @returns {str} Local calendar key */
export function getLocalDateKey(tsMs) {
	const d = new Date(Number.isFinite(Number(tsMs)) ? Number(tsMs) : Date.now());
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** Format a timestamp into a WhatsApp-style chat date divider label ("Today", "Yesterday" or localized date) @param {num} tsMs Message timestamp ms @param {num} [nowMs=Date.now()] Ref "now" timestamp ms @returns {str} Human-readable date pill text */
export function formatChatDateLabel(tsMs, nowMs = Date.now()) {
	const d = new Date(Number.isFinite(Number(tsMs)) ? Number(tsMs) : nowMs), now = new Date(nowMs);
	const diffDays = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000);
	return diffDays === 0 ? t("kin.today") : diffDays === 1 ? t("kin.yesterday") : formatLocaleDateTime(d, { month: "short", day: "numeric", year: "numeric" });
}
/* Kin Companion Controller                                                   */
/** Create the modular Kin Companion UI and background controller @param {obj} host Host application adapter providing state, windowManager, modals, catalogs and actions @returns {obj} Public Kin Companion lifecycle & navigation API */
export function createKinCompanion(host) {
 let mountedEl = null;
 let kins = [];
 let activeKinId = null;
 let activeTab = "messages";
 let activeThreadId = "main";
 let inOptionsView = false;
 let sidebarOpen = false;
 let sidebarLimit = SIDEBAR_PAGE_SIZE;
 let bulkDeleteMode = false;
 let sidebarDeleting = false;
 const selectedDeleteKeys = new Set();
 let optionsDirty = false;
 let optionsSaveInFlight = false;
 let optionsSavePending = false;
 let optionsPendingKinId = null;
 const statusTimers = new Map();
 let kinSettings = { ...DEFAULT_KIN_SETTINGS };
 let avatarsByKin = new Map();
 let sendingKeys = new Set();
 let groupsLoaded = false;
 let globalError = null;
 let suppressOutsideMinUntil = 0;
 /** @type {Map<str,obj>} */
 const detachedChats = new Map();
 let remindersUi = null;
 let cachedReminders = [];
 const chatStore = createChatStore({
 submitMailboxJob,
 onSummaryEvent: ({ ok, error }) => {
	if (!ok && error) host.showToast(t("kin.summary_paused", { err: error }));
 }
 });
 const listRenderLimits = new WeakMap();
 const listThreadKeys = new WeakMap();
 const listScrollBound = new WeakSet();
 const listFloatTimers = new WeakMap();
 const q = (s) => mountedEl?.querySelector(s);
 const isEnabled = () => Boolean(isEmbeddedInKindroid() && host.getState().toggles.kinIntegration !== false);
 const isValidSelectionId = (id) => Boolean(id && (isAiAssistantId(id) || kins.some((k) => k.id === id)));
 const getActiveKin = () => {
 if (isAiAssistantId(activeKinId)) return null;
 return kins.find((k) => k.id === activeKinId) || kins[0] || null;
 };
 const getKinName = (kid) => getLocalizedAiAssistant(kid)?.displayName || kins.find((k) => k.id === kid)?.name || "Kin";
 /* Avatars & Status Synchronization                                         */
 async function ensureAvatar(kinId) {
 if (!kinId || isAiAssistantId(kinId)) return null;
 if (avatarsByKin.has(kinId)) return avatarsByKin.get(kinId);
 const url = await getKinAvatarObjectUrl(kinId);
 if (url) {
	avatarsByKin.set(kinId, url);
	if (activeKinId === kinId) renderAvatarInto(q("#kin-avatar-box"), kinId);
	for (const d of detachedChats.values()) {
	if (d.kinId === kinId) {
	 renderAvatarInto(d.boxAvatarEl, kinId);
	 renderAvatarInto(d.bubbleAvatarEl, kinId);
	}
	}
 }
 return url;
 }
 /**
 * Render a Kin or built-in AI assistant avatar inside `box`.
 * Disables native HTML image dragging so desktop mouse drags move parent bubbles instead.
 * @param {HTMLElement|null} box Target avatar container.
 * @param {string|null} kinId Kin or built-in assistant ID.
 */
function renderAvatarInto(box, kinId) {
 if (!box) return;
 box.replaceChildren();
 if (isAiAssistantId(kinId)) {
	const svg = buildAiAvatarSvg(kinId);
	if (svg) { box.appendChild(svg); return; }
 }
 const url = kinId ? avatarsByKin.get(kinId) : null;
 const name = getKinName(kinId);
 if (url) {
	const img = document.createElement("img");
	img.src = url;
	img.alt = name;
	img.draggable = false;
	img.style.cssText = "width:100%;height:100%;border-radius:50%;object-fit:cover;";
	box.appendChild(img);
 } else {
	box.textContent = (name || "K").slice(0, 1).toUpperCase();
 }
 }
 function resolvePreferredSelectionId(current = null) {
 if (isValidSelectionId(activeKinId)) return activeKinId;
 if (isValidSelectionId(kinSettings.lastSelectedId)) return kinSettings.lastSelectedId;
 if (typeof current === "string" && isValidSelectionId(current)) return current;
 return kins[0]?.id || AI_ASSISTANT_IDS.SKY_ASSISTANT;
 }
 function applyKinsData(list, current = null, replaceGroups = false) {
 if (!Array.isArray(list)) return;
 const prevGroups = new Map(kins.map((k) => [k.id, k.groups || []]));
 kins = list.filter((k) => k && k.id).map((k) => ({
	id: String(k.id),
	name: String(k.name || "Kin"),
	groups: replaceGroups || (Array.isArray(k.groups) && k.groups.length) ? (k.groups || []) : (prevGroups.get(String(k.id)) || [])
 }));
 activeKinId = resolvePreferredSelectionId(current);
 syncVisibility();
 if (activeKinId && isEnabled()) ensureAvatar(activeKinId);
 }
 function populateKinSelect() {
 const sel = q("#kin-select"); if (!sel) return;
 const prev = activeKinId || sel.value; sel.replaceChildren();
 if (kins.length) { const ogK = document.createElement("optgroup"); ogK.label = t("kin.your_kins"); for (const k of kins) ogK.appendChild(mkOpt(k.id, k.name)); sel.appendChild(ogK); }
 const ogAi = document.createElement("optgroup"); ogAi.label = t("kin.ai_assistants"); for (const a of AI_ASSISTANTS) ogAi.appendChild(mkOpt(a.id, getLocalizedAiAssistant(a.id)?.displayName || a.name)); sel.appendChild(ogAi);
 if (prev) sel.value = prev;
 }
 async function refreshKins({ withGroups = false, fallbackBackend = false } = {}) {
 const hostRes = await getAttachedKins({ fresh: withGroups });
 if (hostRes.ok) applyKinsData(hostRes.kins, hostRes.current, false);
 if ((withGroups && isEnabled() && kins.length > 0 && !groupsLoaded) || (fallbackBackend && !hostRes.ok && isEmbeddedInKindroid() && !kins.length)) {
	try {
	const res = await submitMailboxJob("kin_list_kins", {}, null, { timeoutMs: 15000 });
	if (Array.isArray(res?.kins) && res.kins.length) {
	 groupsLoaded = true;
	 applyKinsData(res.kins, null, true);
	 if (mountedEl) populateKinSelect();
	 remindersUi?.syncDestinations?.();
	}
	} catch {}
 }
 }
 function syncVisibility() {
 const on = isEnabled(), $id = (id) => document.getElementById(id);
 for (const id of ["btn-kin-companion", "btn-info-ask-kin", "btn-info-remind-kin"]) {
	$id(id)?.classList.toggle("hidden", !on);
 }
 $id("app")?.classList.toggle("has-kin-btn", on);
 if (!on) {
	if (mountedEl && host.isPanelOpen(mountedEl)) host.setPanelOpen(mountedEl, false);
	for (const k of [...detachedChats.keys()]) reattachChat(k, { silent: true });
 }
 const togInt = $id("tog-kin-integration"), stat = $id("kin-integration-status");
 if (togInt) {
	togInt.disabled = !isEmbeddedInKindroid();
	togInt.checked = on;
 }
 if (stat) {
	stat.textContent = !isEmbeddedInKindroid()
	? t("kin.standalone_disabled")
	: !on
	? t("kin.opted_out")
	: !kins.length
	? t("kin.assistants_ready")
	: t("kin.connected_kins", { count: kins.length, names: kins.map((k) => k.name).join(", ") });
 }
 }
 /* Message Card Rendering & Sending                                         */
 function updateFloatingDatePill(listEl, showNow = true) {
	const pill = listEl?.parentElement?.querySelector?.(".kin-float-date"); if (!pill) return;
	const listRect = listEl.getBoundingClientRect(); let topLabel = "", inlineAtTop = false;
	for (const child of listEl.children) {
		const lbl = child.dataset?.dateLabel; if (!lbl) continue;
		const r = child.getBoundingClientRect();
		if (r.bottom > listRect.top + 8) { topLabel = lbl; inlineAtTop = child.classList.contains("kin-date-divider") && r.top >= listRect.top - 4 && r.top <= listRect.top + 28; break; }
	}
	if (!topLabel || inlineAtTop || !showNow) { pill.classList.remove("is-visible"); return; }
	pill.textContent = topLabel; pill.classList.add("is-visible");
	const prevT = listFloatTimers.get(listEl); if (prevT) clearTimeout(prevT);
	listFloatTimers.set(listEl, setTimeout(() => { pill.classList.remove("is-visible"); listFloatTimers.delete(listEl); }, 1200));
 }
 function renderMessagesInto(listEl, doc, kinId, chatId, { preserveScroll = false, scrollToBottom = true } = {}) {
	if (!listEl) return;
	const threadKey = chatIndexKey(kinId, chatId);
	if (listThreadKeys.get(listEl) !== threadKey) { listThreadKeys.set(listEl, threadKey); listRenderLimits.set(listEl, CHAT_RENDER_BATCH); }
	const prevHeight = listEl.scrollHeight, prevTop = listEl.scrollTop, assistant = getAiAssistant(kinId), storedMsgs = doc?.messages || [];
	const locAi = assistant ? getLocalizedAiAssistant(kinId) : null;
	const allMsgs = [...(locAi && chatId === "main" ? [{ id: `__intro_${locAi.key}`, role: "kin", text: locAi.localizedIntro, synthetic: true, ts: doc?.createdAtMs || Date.now() }] : []), ...storedMsgs];
	if (!listScrollBound.has(listEl)) {
		listScrollBound.add(listEl);
		listEl.addEventListener("scroll", () => {
			updateFloatingDatePill(listEl, true); if (listEl.scrollTop > 48) return;
			const curLim = listRenderLimits.get(listEl) || CHAT_RENDER_BATCH;
			if (curLim >= Number(listEl.dataset.totalMsgs || 0)) return;
			listRenderLimits.set(listEl, curLim + CHAT_RENDER_BATCH);
			const k = listEl.dataset.kinId, c = listEl.dataset.chatId;
			if (k && c) chatStore.loadChatDoc(k, c, { createIfMissing: false }).then((d) => { if (d) renderMessagesInto(listEl, d, k, c, { preserveScroll: true, scrollToBottom: false }); }).catch(() => {});
		});
	}
	listEl.dataset.kinId = kinId; listEl.dataset.chatId = chatId; listEl.dataset.totalMsgs = String(allMsgs.length); listEl.replaceChildren();
	const kinName = getKinName(kinId);
	if (!allMsgs.length) {
		listEl.appendChild(el("div", { class: "muted-small", style: "padding:10px", text: doc?.kind === "subject" ? t("kin.start_discussing", { title: doc.title, name: kinName }) : t("kin.ask_tonight", { name: kinName }) }));
		updateFloatingDatePill(listEl, false); return;
	}
	const limit = listRenderLimits.get(listEl) || CHAT_RENDER_BATCH, hiddenCount = Math.max(0, allMsgs.length - limit);
	const visibleMsgs = hiddenCount > 0 ? allMsgs.slice(allMsgs.length - limit) : allMsgs;
	if (hiddenCount > 0) listEl.appendChild(mkBtn("mini-btn kin-load-older-btn", t("kin.load_earlier", { count: hiddenCount }), () => { listRenderLimits.set(listEl, limit + CHAT_RENDER_BATCH); renderMessagesInto(listEl, doc, kinId, chatId, { preserveScroll: true, scrollToBottom: false }); }));
	const autoApply = kinSettings.autoApplyActions !== false, nowMs = Date.now(); let lastDateKey = null;
	for (const m of visibleMsgs) {
		let dateLabel = null;
		if (!m.synthetic) {
			const dk = getLocalDateKey(m.ts || nowMs); dateLabel = formatChatDateLabel(m.ts || nowMs, nowMs);
			if (dk !== lastDateKey) { lastDateKey = dk; const divEl = mk("div", "kin-date-divider", dateLabel); divEl.dataset.dateKey = dk; divEl.dataset.dateLabel = dateLabel; listEl.appendChild(divEl); }
		}
		const card = mk("div", `kin-msg ${m.role === "user" ? "kin-msg-user" : "kin-msg-kin"}${m.synthetic ? " kin-msg-intro" : ""}${m.failed ? " kin-msg-failed" : ""}`);
		if (dateLabel) card.dataset.dateLabel = dateLabel;
		const tsLabel = m.synthetic ? (m.failed ? `${kinName} • ${t("kin.error")}` : kinName) : `${m.role === "user" ? t("kin.you") : kinName} • ${formatLocaleDateTime(m.ts || nowMs, { hour: "2-digit", minute: "2-digit" })}${m.failed ? ` • ${t("kin.failed")}` : ""}`;
		const copyBtn = mkBtn("kin-msg-copy", [buildCopyIconSvg()], async () => {
			if (await copyTextSafe(m.text)) { copyBtn.classList.add("is-copied"); copyBtn.replaceChildren(document.createTextNode("✓")); setTimeout(() => { copyBtn.classList.remove("is-copied"); copyBtn.replaceChildren(buildCopyIconSvg()); }, 1500); }
			else host.showToast(t("kin.copy_unavailable"));
		}, { title: t("kin.copy_msg"), "aria-label": t("kin.copy_msg") });
		const metaActs = el("span", { class: "kin-msg-meta-actions" }, copyBtn);
		if (!m.synthetic || m.failed) {
			const del = mkBtn("kin-msg-del", "✕", async () => {
				if (!m.synthetic && !(await host.showConfirmDialog({ title: t("kin.del_msg_title"), message: t("kin.del_msg_body"), confirmLabel: t("hud.delete"), danger: true }))) return;
				del.disabled = true; if (!m.synthetic) host.showToast(t("kin.deleting_msg"));
				try { doc.messages = doc.messages.filter((x) => x.id !== m.id); await chatStore.saveChatDoc(doc); refreshChatViews(kinId, chatId); if (!m.synthetic) host.showToast(t("kin.msg_deleted")); }
				catch (err) { del.disabled = false; host.showToast(t("toast.delete_failed", { err: err.message })); }
			}, { title: m.synthetic ? t("kin.dismiss_err") : t("kin.del_msg_title") });
			metaActs.appendChild(del);
		}
		const bodyEl = mk("div", "kin-msg-body"); renderMarkdownInto(bodyEl, m.text);
		card.append(el("div", { class: "kin-msg-meta" }, mk("span", null, tsLabel), metaActs), bodyEl);
		if (m.searchUsed?.query || m.actions?.length || m.undoSnap || (m.failed && m.retryPrompt)) {
			const chips = mk("div", "kin-chips");
			if (m.failed && m.retryPrompt) {
				const retryBtn = mkBtn("kin-chip", m.retryBoost ? t("kin.retry_boost") : `↻ ${t("kin.retry")}`, () => {
					const inp = q("#kin-chat-input"), sb = q("#btn-kin-send");
					sendChatMessage(kinId, chatId, inp, sb, { retryText: m.retryPrompt, retryWithBoost: Boolean(m.retryBoost), retryUserMsgId: m.retryUserMsgId || null, errorMsgId: m.id });
				}, { disabled: sendingKeys.has(chatIndexKey(kinId, chatId)) });
				chips.appendChild(retryBtn);
			}
			if (m.searchUsed?.query) { const sc = mk("span", "kin-chip"); appendTextWithNvEmojis(sc, `🔍 ${m.searchUsed.scope}: "${m.searchUsed.query}" (${m.searchUsed.count})`); chips.appendChild(sc); }
			// Render a localized one-tap button to open the Visibility Planner pre-filled with the 2-pass query
			const hasSearchPlannerBtn = Boolean(m.searchUsed?.scope === "visibility" && m.searchUsed?.plannerQuery);
			if (hasSearchPlannerBtn) {
				const pq = m.searchUsed.plannerQuery;
				const pBtn = mkBtn("kin-chip accent", "", () => host.executeUiAction(pq));
				appendTextWithNvEmojis(pBtn, `🔭 ${formatActionLabel(pq)}`);
				chips.appendChild(pBtn);
			}
			for (const act of m.actions || []) {
				// Avoid duplicating the Planner button when both searchUsed.plannerQuery and an explicit action exist
				if (act.type === "find_visibility_windows") {
					if (hasSearchPlannerBtn) continue;
					const pBtn = mkBtn("kin-chip accent", "", () => host.executeUiAction(act));
					appendTextWithNvEmojis(pBtn, `🔭 ${formatActionLabel(act)}`);
					chips.appendChild(pBtn);
					continue;
				}
				const lbl = formatActionLabel(act), applied = autoApply || Boolean(m.appliedManual);
				chips.appendChild(mkBtn("kin-chip", applied ? `✓ ${lbl}` : t("kin.apply_action", { label: lbl }), async () => {
					const snap = host.captureViewSnapshot(act), receipt = await host.executeUiAction(act);
					if (receipt?.reminderUndo) snap.reminderUndos = [receipt.reminderUndo];
					m.undoSnap = snap; m.appliedManual = true; pruneOldUndoSnaps(doc); await chatStore.saveChatDoc(doc);
					renderMessagesInto(listEl, doc, kinId, chatId, { preserveScroll: false, scrollToBottom: false });
				}));
			}
			if (m.undoSnap) chips.appendChild(mkBtn("kin-chip", t("kin.undo"), async () => { await host.restoreViewSnapshot(m.undoSnap); host.showToast(t("kin.reverted")); }));
			card.appendChild(chips);
		}
		listEl.appendChild(card);
	}
	if (preserveScroll) listEl.scrollTop = Math.max(0, listEl.scrollHeight - prevHeight + prevTop);
	else if (scrollToBottom) listEl.scrollTop = listEl.scrollHeight;
	updateFloatingDatePill(listEl, false);
 }
 function pruneOldUndoSnaps(doc) {
	if (!doc || !Array.isArray(doc.messages)) return;
	let kept = 0; for (let i = doc.messages.length - 1; i >= 0; i--) if (doc.messages[i]?.undoSnap && ++kept > 3) delete doc.messages[i].undoSnap;
 }
 async function sendChatMessage(kinId, chatId, inpEl, sendBtn, retryOpts = null) {
	const key = chatIndexKey(kinId, chatId); if (!kinId || sendingKeys.has(key)) return;
	const isRetry = Boolean(retryOpts?.retryText);
	const text = (isRetry ? String(retryOpts.retryText) : String(inpEl?.value || "")).trim().slice(0, 2000); if (!text) return;
	const kinName = getKinName(kinId); let doc;
	try { doc = await chatStore.loadChatDoc(kinId, chatId); } catch (err) { host.showToast(err.message); return; }
	if (isRetry && retryOpts.errorMsgId) doc.messages = doc.messages.filter((x) => x.id !== retryOpts.errorMsgId);
	let userMsg = isRetry && retryOpts.retryUserMsgId ? doc.messages.find((x) => x.id === retryOpts.retryUserMsgId) : null;
	const priorHistory = doc.messages.filter((m) => m && m !== userMsg && !m.failed && !m.synthetic).slice(-10).map((m) => ({ role: m.role, text: String(m.text || "").slice(0, 650) }));
	const assistant = getAiAssistant(kinId);
	if (userMsg) { delete userMsg.failed; } else { userMsg = { id: uid(), role: "user", text, ts: Date.now() }; doc.messages.push(userMsg); }
	if (!assistant) { doc.unsummarizedCount = Number(doc.unsummarizedCount || 0) + 1; doc.unsummarizedChars = Number(doc.unsummarizedChars || 0) + text.length; }
	if (doc.messages.length > MAX_CHAT_MSGS) doc.messages = doc.messages.slice(-MAX_CHAT_MSGS);
	if (!isRetry && inpEl) inpEl.value = "";
	sendingKeys.add(key); if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = t("kin.thinking"); }
	refreshChatViews(kinId, chatId); await chatStore.saveChatDoc(doc);
	try {
		const aiConfig = assistant ? (kinSettings.assistants?.[assistant.key] || { personality: assistant.defaultPersonality, temperature: assistant.defaultTemperature, maxTokens: assistant.defaultMaxTokens, ...(assistant.model === "kin/flash" ? { noReasoning: false } : {}) }) : null;
		const canonKinName = getAiAssistant(kinId)?.name || kins.find((k) => k.id === kinId)?.name || "Kin";
		const res = await submitMailboxJob("kin_chat_ask", { kinId, kinName: canonKinName, userMessage: text, threadKind: doc.kind || "main", threadMeta: doc.subject || null, history: priorHistory, skyContext: host.getSkyContext(), ...(aiConfig ? { aiConfig } : {}), ...(retryOpts?.retryWithBoost ? { retryWithBoost: true } : {}) });
		const actions = Array.isArray(res?.actions) ? res.actions : []; let undoSnap = null;
		// Never auto-open the Visibility Planner over the chat reply; it renders as an explicit button chip instead
		const autoActs = actions.filter((a) => a.type !== "find_visibility_windows");
		if (autoActs.length && kinSettings.autoApplyActions !== false) {
			undoSnap = host.captureViewSnapshot(autoActs); const reminderUndos = [];
			for (const a of autoActs) { const receipt = await host.executeUiAction(a); if (receipt?.reminderUndo) reminderUndos.push(receipt.reminderUndo); }
			if (reminderUndos.length) undoSnap.reminderUndos = reminderUndos;
		}
		const replyText = res?.reply || t("kin.no_response"), searchUsed = res?.searchUsed?.query ? { scope: res.searchUsed.scope, query: res.searchUsed.query, count: res.searchUsed.count || 0, ...(res.searchUsed.plannerQuery ? { plannerQuery: res.searchUsed.plannerQuery } : {}) } : null;
		// Re-read summary metadata before saving so a concurrent background summary isn't clobbered.
		try {
			const latest = await chatStore.loadChatDoc(kinId, chatId, { createIfMissing: false, fresh: true });
			if (latest) for (const f of ["summaryText", "summaries", "summarizedUpToMsgId", "summarizedUpToTs", "pendingSummary", "summaryFailCount", "summaryNextRetryAtMs", "summaryPaused"]) if (latest[f] !== undefined) doc[f] = latest[f];
		} catch {}
		doc.messages.push({ id: uid(), role: "kin", text: replyText, actions, searchUsed, undoSnap, ts: Date.now() });
		if (!assistant) { doc.unsummarizedCount = Number(doc.unsummarizedCount || 0) + 1; doc.unsummarizedChars = Number(doc.unsummarizedChars || 0) + replyText.length; }
		if (doc.messages.length > MAX_CHAT_MSGS) doc.messages = doc.messages.slice(-MAX_CHAT_MSGS);
		pruneOldUndoSnaps(doc); await chatStore.saveChatDoc(doc);
		const det = detachedChats.get(key); if (det?.minimized) { det.unread = true; syncBubbleAppearance(det); }
		if (!assistant) chatStore.notifyChatActivity(kinId, chatId, kinName, kinSettings);
		refreshChatViews(kinId, chatId);
	} catch (err) {
		userMsg.failed = true;
		if (!assistant && doc.unsummarizedCount > 0) { doc.unsummarizedCount = Math.max(0, Number(doc.unsummarizedCount || 0) - 1); doc.unsummarizedChars = Math.max(0, Number(doc.unsummarizedChars || 0) - text.length); }
		const isLen = err?.errorKind === "length_truncated" || /max_tokens/i.test(String(err?.message || ""));
		doc.messages.push({ id: uid(), role: "kin", text: err?.message || t("kin.reply_failed_short", { name: kinName }), ts: Date.now(), failed: true, synthetic: true, retryPrompt: text, retryUserMsgId: userMsg.id, retryBoost: isLen });
		if (doc.messages.length > MAX_CHAT_MSGS) doc.messages = doc.messages.slice(-MAX_CHAT_MSGS);
		await chatStore.saveChatDoc(doc).catch(() => {}); refreshChatViews(kinId, chatId); host.showToast(t("kin.reply_failed", { name: kinName, err: err.message }));
	} finally { sendingKeys.delete(key); if (sendBtn) { sendBtn.disabled = false; sendBtn.textContent = t("kin.send"); } refreshChatViews(kinId, chatId); }
 }
 async function refreshChatViews(kinId, chatId) {
 const key = chatIndexKey(kinId, chatId);
 const det = detachedChats.get(key);
 let doc = null;
 try {
	doc = await chatStore.loadChatDoc(kinId, chatId, { createIfMissing: false });
 } catch {}
 if (det && det.msgsEl && doc) {
	renderMessagesInto(det.msgsEl, doc, kinId, chatId);
 }
 if (mountedEl && activeKinId === kinId && activeThreadId === chatId) {
	await renderMainChatArea();
 }
 if (sidebarOpen) renderSidebarList();
 }
 /* Unified Slide-Over Sidebar & Bulk Deletion                               */
 function setSidebarOpen(open) {
 sidebarOpen = Boolean(open);
 if (!mountedEl) return;
 q("#kin-sidebar").classList.toggle("is-open", sidebarOpen);
 q("#kin-sidebar-backdrop").classList.toggle("hidden", !sidebarOpen);
 if (sidebarOpen) {
	sidebarLimit = SIDEBAR_PAGE_SIZE;
	renderSidebarList();
	q("#kin-sidebar-search")?.focus();
 }
 }
 function renderSidebarList() {
 if (!mountedEl || !activeKinId) return;
 const searchVal = q("#kin-sidebar-search")?.value || "";
 const { items, total, hasMore, allFilteredKeys } = chatStore.listChatsForKin(activeKinId, {
	search: searchVal,
	offset: 0,
	limit: sidebarLimit
 });
 const bulkControls = q("#kin-bulk-bar");
 bulkControls.classList.toggle("hidden", !bulkDeleteMode);
 const bulkModeBtn = q("#btn-kin-bulk-mode");
 bulkModeBtn.textContent = bulkDeleteMode ? t("kin.done") : t("kin.select_delete");
 bulkModeBtn.disabled = sidebarDeleting;
 const chkAll = q("#chk-kin-check-all");
 const deletableKeys = allFilteredKeys;
 const allChecked = deletableKeys.length > 0 && deletableKeys.every((k) => selectedDeleteKeys.has(k));
 chkAll.checked = allChecked;
 chkAll.disabled = sidebarDeleting || deletableKeys.length === 0;
 let selectedInScope = 0;
 for (const k of selectedDeleteKeys) if (deletableKeys.includes(k)) selectedInScope++;
 const delBtn = q("#btn-kin-bulk-delete");
 delBtn.textContent = sidebarDeleting ? t("kin.deleting") : t("kin.delete_count", { count: selectedInScope });
 delBtn.disabled = sidebarDeleting || selectedInScope === 0;
 const list = q("#kin-sidebar-list");
 list.replaceChildren();
 if (sidebarDeleting) {
	const ov = mk("div", "kin-list-busy-overlay");
	ov.append(mk("span", "kin-spinner"), mk("span", null, t("kin.deleting_chats")));
	list.appendChild(ov);
 }
 if (!items.length) {
	list.appendChild(el("div", { class: "muted-small", style: "padding:10px;", text: searchVal ? t("kin.no_chats_match", { q: searchVal }) : t("kin.no_chats") }));
	return;
 }
 for (const meta of items) {
	const k = chatIndexKey(meta.kinId, meta.chatId), isMain = meta.chatId === "main", isDetached = detachedChats.has(k);
	const row = mk("div", `kin-sb-item${activeThreadId === meta.chatId ? " active" : ""}`);
	if (bulkDeleteMode && !isMain) {
	 const cb = el("input", { type: "checkbox", checked: selectedDeleteKeys.has(k), disabled: sidebarDeleting });
	 cb.addEventListener("click", (ev) => ev.stopPropagation());
	 cb.addEventListener("change", () => { if (cb.checked) selectedDeleteKeys.add(k); else selectedDeleteKeys.delete(k); renderSidebarList(); });
	 row.appendChild(cb);
	}
	const timeTxt = meta.lastMessageAtMs ? formatLocaleDateTime(meta.lastMessageAtMs, { dateStyle: "short" }) : t("kin.empty");
	row.append(mk("span", "kin-sb-icon", subjectBadgeIcon(meta.subjectKind)), el("div", { class: "kin-sb-info" }, mk("strong", null, isMain ? t("kin.main_chat") : (meta.title || meta.chatId)), mk("div", "muted-small", `${t("kin.msg_count", { count: meta.messageCount || 0 })} • ${timeTxt}${isDetached ? ` • ${t("kin.detached")}` : ""}`)));
	row.addEventListener("click", async () => {
	 if (sidebarDeleting) return;
	 if (bulkDeleteMode && !isMain) { if (selectedDeleteKeys.has(k)) selectedDeleteKeys.delete(k); else selectedDeleteKeys.add(k); renderSidebarList(); return; }
	 activeThreadId = meta.chatId; setSidebarOpen(false); await renderMainChatArea();
	});
	list.appendChild(row);
 }
 if (hasMore) list.appendChild(mkBtn("mini-btn accent", t("kin.load_more", { count: total - items.length }), () => { sidebarLimit += SIDEBAR_PAGE_SIZE; renderSidebarList(); }, { style: "align-self:center;" }));
 }
 /* Detached Chat Boxes & Edge-Snapping Avatar Bubbles                       */
 function getVisibleZoomRailRect(appEl) {
 const zr = document.getElementById("zoom-rail");
 if (!zr) return null;
 const cs = typeof getComputedStyle === "function" ? getComputedStyle(zr) : null;
 if (cs && (cs.display === "none" || cs.visibility === "hidden")) return null;
 const r = zr.getBoundingClientRect();
 if (!r || r.width < 2 || r.height < 2) return null;
 const ar = appEl?.getBoundingClientRect?.() || { left: 0, top: 0 };
 return { left: r.left - ar.left, top: r.top - ar.top, right: r.right - ar.left, bottom: r.bottom - ar.top, width: r.width, height: r.height };
 }
 function repositionBubbles() {
 const app = document.getElementById("app"), vw = app?.clientWidth || window.innerWidth || 390, vh = app?.clientHeight || window.innerHeight || 640;
 const size = 48, gap = 10, minY = 58, maxY = Math.max(minY, vh - 76 - size), zoomRect = getVisibleZoomRailRect(app);
 const leftSlots = [], rightSlots = [];
 for (const d of detachedChats.values()) if (d.minimized && d.bubbleEl) (d.side === "left" ? leftSlots : rightSlots).push(d);
 const placeSide = (arr, isLeft) => {
	if (!arr.length) return;
	const defaultStart = Math.max(minY, Math.round((vh - arr.length * (size + gap)) * 0.5));
	const items = arr.map((d, idx) => ({ d, y: Number.isFinite(d.y) ? Math.max(minY, Math.min(maxY, d.y)) : Math.max(minY, Math.min(maxY, defaultStart + idx * (size + gap))) })).sort((a, b) => a.y - b.y);
	// Resolve vertical overlap between bubbles on the same edge
	for (let i = 1; i < items.length; i++) if (items[i].y < items[i - 1].y + size + gap) items[i].y = items[i - 1].y + size + gap;
	if (items[items.length - 1].y > maxY) {
	 let cur = maxY;
	 for (let i = items.length - 1; i >= 0; i--) { items[i].y = Math.max(minY, Math.min(items[i].y, cur)); cur = items[i].y - size - gap; }
	}
	for (const it of items) {
	 let top = Math.round(Math.max(minY, Math.min(maxY, it.y))), left = isLeft ? 8 : Math.max(8, vw - size - 8);
	 // Avoid overlapping visible .zoom-rail on the right edge
	 if (!isLeft && zoomRect && top + size > zoomRect.top - 8 && top < zoomRect.bottom + 8) {
		const aboveY = Math.round(zoomRect.top - 8 - size), belowY = Math.round(zoomRect.bottom + 8);
		const canAbove = aboveY >= minY && !items.some((o) => o !== it && Math.abs(o.y - aboveY) < size + gap - 2);
		const canBelow = belowY <= maxY && !items.some((o) => o !== it && Math.abs(o.y - belowY) < size + gap - 2);
		if (canAbove && (!canBelow || Math.abs(top - aboveY) <= Math.abs(top - belowY))) top = it.y = aboveY;
		else if (canBelow) top = it.y = belowY;
		else left = Math.max(8, Math.round(zoomRect.left - size - 8));
	 }
	 Object.assign(it.d.bubbleEl.style, { top: `${top}px`, left: `${left}px`, right: "auto" });
	}
 };
 placeSide(leftSlots, true); placeSide(rightSlots, false);
 }
 /**
 * Attach pointer-based drag and horizontal edge-snapping behavior to a minimized Kin bubble.
 * Cancels native dragstart and mouse pointerdown defaults so desktop browsers do not hijack
 * the gesture to drag the avatar image, while preserving short clicks (<= 6px) to expand.
 * @param {object} det Detached chat state object holding `bubbleEl`, `side`, `y`, and `suppressClickUntil`.
 */
function attachBubbleDrag(det) {
 const bubbleNode = det.bubbleEl;
 if (!bubbleNode) return;
 let dragging = false, moved = false, startX = 0, startY = 0, origL = 0, origT = 0;
 bubbleNode.addEventListener("dragstart", (ev) => ev.preventDefault());
 bubbleNode.addEventListener("pointerdown", (ev) => {
	if (ev.button !== 0 && ev.pointerType === "mouse") return;
	if (ev.pointerType === "mouse") ev.preventDefault();
	dragging = true; moved = false; startX = ev.clientX; startY = ev.clientY;
	origL = parseFloat(bubbleNode.style.left) || 8; origT = parseFloat(bubbleNode.style.top) || 66;
	try { bubbleNode.setPointerCapture(ev.pointerId); } catch {}
 });
 bubbleNode.addEventListener("pointermove", (ev) => {
	if (!dragging) return;
	const dx = ev.clientX - startX, dy = ev.clientY - startY;
	if (!moved && Math.hypot(dx, dy) > 6) { moved = true; bubbleNode.classList.add("is-dragging"); }
	if (!moved) return;
	const app = document.getElementById("app"), vw = app?.clientWidth || window.innerWidth || 390, vh = app?.clientHeight || window.innerHeight || 640;
	bubbleNode.style.left = `${Math.round(Math.max(4, Math.min(vw - 52, origL + dx)))}px`;
	bubbleNode.style.top = `${Math.round(Math.max(54, Math.min(vh - 120, origT + dy)))}px`;
 });
 const finishDrag = (ev) => {
	if (!dragging) return;
	dragging = false; try { bubbleNode.releasePointerCapture(ev.pointerId); } catch {}
	bubbleNode.classList.remove("is-dragging");
	if (moved) {
	 const vw = document.getElementById("app")?.clientWidth || window.innerWidth || 390;
	 det.side = (parseFloat(bubbleNode.style.left) || origL) + 24 < vw * 0.5 ? "left" : "right";
	 det.y = parseFloat(bubbleNode.style.top) || origT; det.suppressClickUntil = Date.now() + 260; repositionBubbles();
	}
 };
 bubbleNode.addEventListener("pointerup", finishDrag); bubbleNode.addEventListener("pointercancel", finishDrag);
 }
 function syncBubbleAppearance(det) {
 if (!det.bubbleEl) return;
 det.bubbleEl.classList.toggle("hidden", !det.minimized);
 det.unreadEl?.classList.toggle("hidden", !det.unread);
 if (det.minimized) repositionBubbles();
 }
 function minimizeDetached(key) {
 const det = detachedChats.get(key);
 if (!det || det.minimized) return;
 if (det.boxEl) {
	const r = det.boxEl.getBoundingClientRect();
	det.side = r.left + r.width * 0.5 < (window.innerWidth || 390) * 0.5 ? "left" : "right";
	det.boxEl.classList.add("hidden");
 }
 det.minimized = true; syncBubbleAppearance(det);
 }
 function expandDetached(key) {
 const det = detachedChats.get(key);
 if (!det) return;
 if ((window.innerWidth || 390) < 640) for (const [otherKey, other] of detachedChats.entries()) if (otherKey !== key && !other.minimized) minimizeDetached(otherKey);
 suppressOutsideMinUntil = Date.now() + 260; det.minimized = false; det.unread = false; syncBubbleAppearance(det);
 if (det.boxEl) { det.boxEl.classList.remove("hidden"); clampFloatingBox(det.boxEl); host.windowManager?.bringToFront(det.boxEl); det.inputEl?.focus(); }
 refreshChatViews(det.kinId, det.chatId);
 }
 function reattachChat(key, { silent = false } = {}) {
 const det = detachedChats.get(key);
 if (!det) return;
 detachedChats.delete(key);
 for (const node of [det.boxEl, det.bubbleEl]) if (node) { host.windowManager?.unregisterWindow(node); node.remove(); }
 repositionBubbles();
 if (!silent && mountedEl && activeKinId === det.kinId && activeThreadId === det.chatId) renderMainChatArea();
 if (sidebarOpen) renderSidebarList();
 }
 async function detachChat(kinId, chatId) {
 const key = chatIndexKey(kinId, chatId);
 if (detachedChats.has(key)) { expandDetached(key); return; }
 if (detachedChats.size >= MAX_DETACHED) { host.showToast(t("kin.max_detached", { max: MAX_DETACHED })); return; }
 if ((window.innerWidth || 390) < 640) for (const [k, other] of detachedChats.entries()) if (!other.minimized) minimizeDetached(k);
 const doc = await chatStore.loadChatDoc(kinId, chatId), kinName = getKinName(kinId);
 const subjectKind = doc.subjectKind || doc.subject?.kind || (chatId === "main" ? "main" : "object");
 // Floating lean detached chat window
 const app = document.getElementById("app"), vw = app?.clientWidth || 390, vh = app?.clientHeight || 640;
 const bw = Math.min(340, vw - 20), bh = Math.min(380, vh - 110), offset = detachedChats.size * 16;
 const box = el("aside", { class: "kin-detached-box", style: `width:${bw}px;height:${bh}px;left:${Math.max(8, Math.round((vw - bw) * 0.5 + offset - 16))}px;top:${Math.max(54, Math.round((vh - bh) * 0.5 + offset - 16))}px;` });
 const avatarBox = mk("div", "kin-avatar kin-avatar-sm"), titleEl = mk("strong");
 const detTitle = doc.chatId === "main" ? t("kin.main_chat") : (doc.title || "Chat");
 appendTextWithNvEmojis(titleEl, `${subjectBadgeIcon(subjectKind)} ${detTitle}`);
 const minBtn = mkBtn("icon-btn kin-sm-icon", "−", (ev) => { ev.stopPropagation(); minimizeDetached(key); }, { title: t("kin.minimize_bubble") });
 const reBtn = mkBtn("icon-btn kin-sm-icon", "↙", (ev) => { ev.stopPropagation(); reattachChat(key); }, { title: t("kin.reattach_win") });
 const head = el("div", { class: "kin-head kin-detached-head" }, el("div", { class: "kin-head-left" }, mk("span", "drag-grip", "⋮⋮"), avatarBox, el("div", { class: "kin-detached-title-wrap" }, titleEl, mk("div", "muted-small", kinName))), el("div", { class: "btn-row" }, minBtn, reBtn));
 const msgsEl = mk("div", "kin-msgs kin-detached-msgs"), resizer = mk("div", "resize-grip");
 const inp = el("input", { class: "input-dark input-compact", type: "text", maxlength: "2000", placeholder: t("kin.msg_placeholder", { name: kinName }) });
 const sendBtn = mkBtn("mini-btn accent", t("kin.send"), () => sendChatMessage(kinId, chatId, inp, sendBtn));
 box.append(head, el("div", { class: "kin-msgs-wrap" }, el("div", { class: "kin-float-date", "aria-hidden": "true" }), msgsEl), el("div", { class: "kin-compose" }, inp, sendBtn), resizer);
 app.appendChild(box);
 // Minimized circular edge bubble
 const bAvatar = mk("div", "kin-bubble-avatar"), bUnread = mk("span", "kin-bubble-unread hidden");
 const bubble = el("button", { class: "kin-bubble hidden", type: "button", title: `${kinName}: ${detTitle} (${t("ui.drag_to_move")})` }, bAvatar, mk("span", "kin-bubble-badge nv-emoji", subjectBadgeIcon(subjectKind)), bUnread);
 app.appendChild(bubble);
 const detEntry = { key, kinId, chatId, title: doc.title, subjectKind, minimized: false, unread: false, side: "right", y: null, suppressClickUntil: 0, boxEl: box, boxAvatarEl: avatarBox, msgsEl, inputEl: inp, sendBtn, minBtn, reBtn, titleEl, bubbleEl: bubble, bubbleAvatarEl: bAvatar, unreadEl: bUnread };
 detachedChats.set(key, detEntry); attachBubbleDrag(detEntry); host.makeDraggableResizable(box, head, resizer);
 host.windowManager?.registerWindow(box); host.windowManager?.registerWindow(bubble); host.windowManager?.bringToFront(box);
 ensureAvatar(kinId); renderAvatarInto(avatarBox, kinId); renderAvatarInto(bAvatar, kinId); renderMessagesInto(msgsEl, doc, kinId, chatId);
 bubble.addEventListener("click", (ev) => { ev.stopPropagation(); if (Date.now() >= (detEntry.suppressClickUntil || 0)) expandDetached(key); });
 inp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); sendChatMessage(kinId, chatId, inp, sendBtn); } });
 suppressOutsideMinUntil = Date.now() + 260; await renderMainChatArea(); if (sidebarOpen) renderSidebarList();
 }
 function clampFloatingBox(el) {
 if (!el || el.classList.contains("hidden")) return;
 const vw = window.innerWidth || 390, vh = window.innerHeight || 640;
 const r = el.getBoundingClientRect();
 const w = Math.max(240, Math.min(vw - 16, r.width || 320));
 const h = Math.max(200, Math.min(vh - 16, r.height || 340));
 el.style.width = `${Math.round(w)}px`;
 el.style.height = `${Math.round(h)}px`;
 const curL = parseFloat(el.style.left) || 8, curT = parseFloat(el.style.top) || 8;
 el.style.left = `${Math.round(Math.max(8, Math.min(vw - w - 8, curL)))}px`;
 el.style.top = `${Math.round(Math.max(8, Math.min(vh - h - 8, curT)))}px`;
 }
 if (typeof document !== "undefined") {
 document.addEventListener("pointerdown", (ev) => {
	if (Date.now() < suppressOutsideMinUntil) return;
	if (ev.target.closest(".app-modal, .kin-detached-box, .kin-bubble, .resize-grip")) return;
	for (const [k, d] of detachedChats.entries()) {
	if (!d.minimized) minimizeDetached(k);
	}
 });
 }
 /* Export & Integration Options Screens                                     */
 async function runExport(scope, format) {
 q("#kin-export-menu")?.classList.add("hidden");
 if (!activeKinId) return;
 try {
	host.showToast(t("kin.export_preparing"));
	const { filename, body, count } = await chatStore.buildChatExport({
	scope,
	format,
	activeKinId,
	activeChatId: activeThreadId,
	kins
	});
	if (!count) { host.showToast(t("kin.export_none")); return; }
	const saveRes = await saveKinFile(filename, body);
	if (saveRes.ok) {
	host.showToast(t("kin.export_done", { filename }));
	} else {
	host.showExportFallbackModal({ filename, content: body });
	}
 } catch (err) {
	host.showToast(t("kin.export_failed", { err: err.message }));
 }
 }
	const SUM_NUM_FIELDS = [["#opt-sum-flash-tokens", "flashMaxTokens", 4000], ["#opt-sum-mid-tokens", "midMaxTokens", 6000], ["#opt-sum-idle", "inactivityMinutes"], ["#opt-sum-msgs", "checkpointMessages"], ["#opt-sum-chars", "checkpointChars"], ["#opt-sum-ttl", "ttlHours"], ["#opt-sum-slots", "maxSlotsPerKin"]];
	const RET_AGE_PRESETS = ["30", "90", "180", "365"], RET_BYTES_PRESETS = ["1048576", "2097152", "5242880", "10485760"];
	const syncPresetOrCustom = (selId, customId, val, presets, scale = 1) => {
		const sel = q(selId), inp = q(customId);
		if (val === null) sel.value = "unlimited";
		else if (presets.includes(String(val))) sel.value = String(val);
		else { sel.value = "custom"; inp.value = String(scale > 1 ? Math.max(1, Math.round(val / scale)) : val); }
		inp.classList.toggle("hidden", sel.value !== "custom");
		return sel.value;
	};
	function populateOptionsForm() {
		if (!mountedEl) return;
		const s = kinSettings, ai = getAiAssistant(activeKinId);
		q("#opt-auto-actions").checked = s.autoApplyActions !== false;
		q("#opt-sec-ai").classList.toggle("hidden", !ai);
		q("#opt-sec-summaries").classList.toggle("hidden", Boolean(ai));
		q("#opt-sec-rem-defaults").classList.toggle("hidden", Boolean(ai));
		const locAi = ai ? getLocalizedAiAssistant(activeKinId) : null;
		q("#kin-opt-title").textContent = locAi ? t("kin.assistant_opts", { name: locAi.displayName }) : t("kin.integration_opts");
		if (ai) {
			const cfg = s.assistants?.[ai.key] || { personality: ai.defaultPersonality, temperature: ai.defaultTemperature, maxTokens: ai.defaultMaxTokens, noReasoning: false };
			q("#opt-ai-about-summary").textContent = t("kin.about_assistant", { name: locAi.displayName });
			q("#opt-ai-about-text").textContent = locAi.localizedAbout;
			q("#opt-ai-about-details").open = false;
			q("#opt-ai-personality").value = cfg.personality;
			q("#opt-ai-temp").value = String(cfg.temperature);
			q("#opt-ai-temp-val").textContent = Number(cfg.temperature).toFixed(2);
			q("#opt-ai-max-tokens").value = String(cfg.maxTokens ?? ai.defaultMaxTokens);
			const isFlashAi = ai.model === "kin/flash";
			q("#opt-ai-noreason-wrap").classList.toggle("hidden", !isFlashAi);
			q("#opt-ai-noreason").checked = isFlashAi && cfg.noReasoning === true;
		}
		q("#opt-sum-enabled").checked = s.summarization.enabled !== false;
		q("#opt-sum-model").value = s.summarization.model === "kin/mid" ? "kin/mid" : "kin/flash";
		q("#opt-sum-flash-noreason").checked = s.summarization.flashNoReasoning !== false;
		for (const [id, key, def] of SUM_NUM_FIELDS) q(id).value = String(def !== undefined ? (s.summarization[key] ?? def) : s.summarization[key]);
		const ageMode = syncPresetOrCustom("#opt-ret-age", "#opt-ret-age-custom", s.retention.maxChatAgeDays, RET_AGE_PRESETS);
		const byteMode = syncPresetOrCustom("#opt-ret-bytes", "#opt-ret-bytes-custom", s.retention.maxStorageBytes, RET_BYTES_PRESETS, 1048576);
		q("#opt-ret-unlimited-warn").classList.toggle("hidden", ageMode !== "unlimited" && byteMode !== "unlimited");
		q("#opt-rem-delivery").value = s.reminderDefaults?.delivery || "soon";
		q("#opt-rem-light").checked = s.reminderDefaults?.useLightSettings !== false;
		optionsDirty = false;
		const optBody = q("#kin-options-body"); if (optBody) optBody.scrollTop = 0;
	}
	const setStatusBadge = (node, state, text = "", timerKey = "opt") => setSharedStatusBadge(node, state, text, statusTimers, timerKey, 2500);
	function collectOptionsFromForm(targetKinId = activeKinId) {
		const readRet = (selId, customId, def, scale = 1) => { const v = q(selId).value; return v === "unlimited" ? null : v === "custom" ? (Number(q(customId).value) || def) * scale : Number(v); };
		const ai = getAiAssistant(targetKinId), nextAssistants = { sky_assistant: { ...(kinSettings.assistants?.sky_assistant || {}) }, sky_expert: { ...(kinSettings.assistants?.sky_expert || {}) } };
		if (ai) nextAssistants[ai.key] = { personality: q("#opt-ai-personality").value.trim() || ai.defaultPersonality, temperature: Number(q("#opt-ai-temp").value), maxTokens: Number(q("#opt-ai-max-tokens").value), ...(ai.model === "kin/flash" ? { noReasoning: q("#opt-ai-noreason").checked } : {}) };
		const summarization = { enabled: q("#opt-sum-enabled").checked, model: q("#opt-sum-model").value === "kin/mid" ? "kin/mid" : "kin/flash", flashNoReasoning: q("#opt-sum-flash-noreason").checked };
		for (const [id, key] of SUM_NUM_FIELDS) summarization[key] = Number(q(id).value);
		return {
			version: 1, autoApplyActions: q("#opt-auto-actions").checked, lastSelectedId: activeKinId || kinSettings.lastSelectedId || null,
			assistants: nextAssistants, summarization,
			retention: { maxChatAgeDays: readRet("#opt-ret-age", "#opt-ret-age-custom", 90), maxStorageBytes: readRet("#opt-ret-bytes", "#opt-ret-bytes-custom", 2, 1048576) },
			reminderDefaults: { delivery: q("#opt-rem-delivery").value, useLightSettings: q("#opt-rem-light").checked }
		};
	}
	async function triggerAutoSaveOptions({ targetKinId = activeKinId, force = false } = {}) {
		if (!mountedEl || (!force && !optionsDirty)) return;
		if (optionsSaveInFlight) { optionsSavePending = true; optionsPendingKinId = targetKinId; return; }
		const statusEl = q("#kin-opt-save-status"), payload = collectOptionsFromForm(targetKinId);
		optionsDirty = false; optionsSaveInFlight = true; setStatusBadge(statusEl, "saving", t("debug.saving"), "opt");
		try { kinSettings = await saveKinSettingsSafe(payload); setStatusBadge(statusEl, "saved", t("debug.saved"), "opt"); }
		catch (err) { optionsDirty = true; setStatusBadge(statusEl, "error", t("debug.save_failed"), "opt"); host.showToast(t("kin.save_opts_failed", { err: err.message })); }
		finally {
			optionsSaveInFlight = false;
			if (optionsSavePending) { const nextKinId = optionsPendingKinId || activeKinId; optionsSavePending = false; optionsPendingKinId = null; triggerAutoSaveOptions({ targetKinId: nextKinId, force: true }); }
		}
	}
	const flushPendingOptionsSave = (targetKinId = activeKinId) => (mountedEl && inOptionsView && optionsDirty ? triggerAutoSaveOptions({ targetKinId, force: true }) : Promise.resolve());
	function setOptionsView(open) {
		const next = Boolean(open);
		if (!next && inOptionsView) flushPendingOptionsSave(activeKinId);
		inOptionsView = next;
		if (!mountedEl) return;
		q("#kin-main-tabs").classList.toggle("hidden", inOptionsView);
		q("#kin-body-wrap").classList.toggle("hidden", inOptionsView);
		q("#kin-options-pane").classList.toggle("hidden", !inOptionsView);
		if (inOptionsView) { setStatusBadge(q("#kin-opt-save-status"), "idle", "", "opt"); populateOptionsForm(); }
	}
	/* DOM Mount, Main Chat Area, & Loading State */
	function mountDom() {
		if (mountedEl) return mountedEl;
		const optField = (lblKey, ctrl) => el("label", { class: "kin-opt-field" }, mk("span", "muted-small", t(lblKey)), ctrl);
		const setLbl = (node, key) => { node.querySelector("span")?.setAttribute("data-i18n", key); return node; };
		const optFieldI = (lblKey, ctrl) => setLbl(optField(lblKey, ctrl), lblKey);
		const optNum = (lblKey, id, min, max, step = null) => optFieldI(lblKey, el("input", { id, type: "number", min, max, step, class: "input-dark input-compact" }));
		const mkSel = (id, pairs) => el("select", { id, class: "input-dark input-compact" }, pairs.map(([v, lbl]) => mkOpt(v, lbl)));
		const mkChk = (id, txtKey, checked = false, cls = "toggle", style = null) => el("label", { class: cls, style }, el("input", { id, type: "checkbox", checked }), " ", el("span", { "data-i18n": txtKey, text: t(txtKey) }));
		const b = (id, cls, content, attrs = {}) => mkBtn(cls, content, null, { ...(id ? { id } : {}), ...attrs });
		const expGrp = (lblKey, scope, aKey, cKey, pad = "4px 6px 2px") => [el("div", { class: "muted-small", style: `padding:${pad}`, "data-i18n": lblKey, text: t(lblKey) }), b("", "", t(aKey), { "data-exp": `${scope}:txt`, "data-i18n": aKey }), b("", "", t(cKey), { "data-exp": `${scope}:json`, "data-i18n": cKey })];
		const panel = el("aside", { id: "kin-panel", class: "kin-sheet anim-panel", "aria-hidden": "true", inert: true },
			el("div", { id: "kin-drag-handle", class: "kin-head", title: t("ui.drag_to_move"), "data-i18n-title": "ui.drag_to_move" },
				el("div", { class: "kin-head-left" }, el("span", { class: "drag-grip", "aria-hidden": "true", text: "⋮⋮" }), el("div", { id: "kin-avatar-box", class: "kin-avatar", text: "K" }), el("select", { id: "kin-select", class: "input-dark input-compact", style: "max-width:170px" })),
				el("div", { class: "btn-row", style: "flex-wrap:nowrap" }, b("btn-kin-options", "icon-btn", "⚙", { title: t("kin.options"), "data-i18n-title": "kin.options", "aria-label": t("kin.options"), "data-i18n-aria": "kin.options" }), b("close-kin-panel", "icon-btn", "✕", { title: t("hud.close"), "data-i18n-title": "hud.close", "aria-label": t("kin.close_companion"), "data-i18n-aria": "kin.close_companion" }))
			),
			el("div", { class: "kin-content-shell" },
				el("div", { id: "kin-loading-overlay", class: "kin-loading-overlay hidden" }, mk("span", "vis-spinner"), el("span", { id: "kin-loading-text", class: "muted-small", "data-i18n": "kin.loading", text: t("kin.loading") })),
				el("div", { id: "kin-error-banner", class: "kin-err-banner hidden" }, el("span", { id: "kin-error-text" }), b("btn-kin-retry-load", "mini-btn accent", t("kin.retry"), { "data-i18n": "kin.retry" })),
				el("div", { id: "kin-main-tabs", class: "tab-bar" }, b("tab-kin-messages", "tab-btn active", t("kin.tab_messages"), { "data-i18n": "kin.tab_messages" }), b("tab-kin-reminders", "tab-btn", t("kin.tab_reminders"), { "data-i18n": "kin.tab_reminders" })),
				el("div", { id: "kin-body-wrap", class: "kin-body" },
					el("div", { id: "kin-messages-pane", class: "kin-pane kin-pane-rel" },
						el("div", { class: "kin-toolbar" },
							b("btn-kin-switcher", "mini-btn kin-switcher-btn", [mk("span", null, "☰"), el("span", { id: "kin-switcher-label", class: "kin-switcher-label", text: t("kin.main_chat") }), mk("span", null, "▾")], { title: t("kin.open_sidebar"), "data-i18n-title": "kin.open_sidebar" }),
							b("btn-kin-detach", "mini-btn", t("kin.detach"), { "data-i18n": "kin.detach", "data-i18n-title": "kin.detach", title: t("kin.detach") }),
							el("div", { class: "kin-export-wrap" }, b("btn-kin-export", "mini-btn", t("kin.export"), { "data-i18n": "kin.export", "data-i18n-title": "kin.export", title: t("kin.export") }), el("div", { id: "kin-export-menu", class: "kin-export-menu hidden" }, ...expGrp("kin.this_chat", "single", "kin.txt_transcript", "kin.json_data", "2px 6px"), ...expGrp("kin.all_active_kin", "kin", "kin.kin_chats_txt", "kin.kin_chats_json"), ...expGrp("kin.all_kins", "all", "kin.all_kins_txt", "kin.all_kins_json")))
						),
						el("div", { id: "kin-detached-placeholder", class: "kin-detached-placeholder hidden" }, el("div", { class: "muted-small", "data-i18n": "kin.detached_notice", text: t("kin.detached_notice") }), el("div", { class: "btn-row", style: "justify-content:center" }, b("btn-kin-reattach-cur", "mini-btn accent", t("kin.reattach"), { "data-i18n": "kin.reattach" }), b("btn-kin-focus-cur", "mini-btn", t("kin.focus_window"), { "data-i18n": "kin.focus_window" }))),
						el("div", { id: "kin-msg-wrap", class: "kin-msgs-wrap" }, el("div", { class: "kin-float-date", "aria-hidden": "true" }), el("div", { id: "kin-msg-list", class: "kin-msgs" })),
						el("div", { id: "kin-compose-row", class: "kin-compose" }, el("input", { id: "kin-chat-input", type: "text", class: "input-dark", placeholder: t("kin.input_placeholder") }), b("btn-kin-send", "mini-btn accent", t("kin.send"), { "data-i18n": "kin.send" })),
						el("div", { id: "kin-sidebar-backdrop", class: "kin-sidebar-backdrop hidden" }),
						el("div", { id: "kin-sidebar", class: "kin-sidebar" },
							el("div", { class: "kin-sb-head" }, el("strong", { "data-i18n": "kin.chats", text: t("kin.chats") }), el("span", { id: "kin-sb-status", class: "kin-opt-status", "aria-live": "polite" }), b("btn-kin-bulk-mode", "mini-btn", t("kin.select_delete")), b("btn-kin-sb-close", "mini-btn", "✕")),
							el("input", { id: "kin-sidebar-search", type: "text", class: "input-dark input-compact", placeholder: t("kin.search_chats"), "data-i18n-placeholder": "kin.search_chats" }),
							el("div", { id: "kin-bulk-bar", class: "kin-bulk-bar hidden" }, el("label", { class: "toggle" }, el("input", { id: "chk-kin-check-all", type: "checkbox" }), el("span", { "data-i18n": "kin.check_all", text: t("kin.check_all") })), b("btn-kin-bulk-delete", "mini-btn danger", t("kin.delete_count", { count: 0 }))),
							el("div", { id: "kin-sidebar-list", class: "list-stack kin-sb-list" })
						)
					),
					el("div", { id: "kin-reminders-pane", class: "kin-pane hidden" })
				),
				el("div", { id: "kin-options-pane", class: "kin-pane kin-options-pane hidden" },
					el("div", { class: "kin-opt-head" }, b("btn-kin-opt-back", "mini-btn", t("kin.back"), { "data-i18n": "kin.back" }), el("strong", { id: "kin-opt-title", style: "font-size:13px", text: t("kin.integration_opts") }), el("span", { id: "kin-opt-save-status", class: "kin-opt-status", "aria-live": "polite" })),
					el("div", { id: "kin-options-body", class: "kin-opt-body" },
						el("section", { id: "opt-sec-ai", class: "card hidden" },
							el("h3", { "data-i18n": "kin.personality_title", text: t("kin.personality_title") }),
							el("details", { id: "opt-ai-about-details", class: "kin-ai-info mb-8" }, el("summary", { id: "opt-ai-about-summary", text: t("kin.about_assistant", { name: "AI" }) }), el("p", { id: "opt-ai-about-text", class: "muted-small", style: "margin:6px 0 0;line-height:1.45" })),
							el("label", { class: "muted-small", for: "opt-ai-personality", style: "display:block;margin-bottom:4px", "data-i18n": "kin.personality", text: t("kin.personality") }),
							el("textarea", { id: "opt-ai-personality", rows: 3, maxlength: 800, class: "input-dark mb-8", style: "width:100%;resize:vertical;font-family:inherit" }),
							el("div", { class: "coord-row row-between mb-8" }, el("label", { class: "muted-small", for: "opt-ai-temp" }, el("span", { "data-i18n": "kin.temperature", text: t("kin.temperature") }), " ", el("strong", { id: "opt-ai-temp-val", text: "0.65" })), b("btn-opt-ai-reset", "mini-btn", t("kin.reset_default"), { "data-i18n": "kin.reset_default" })),
							el("input", { id: "opt-ai-temp", type: "range", min: 0, max: 1.2, step: 0.05, value: 0.65, class: "slider mb-8" }),
							el("div", { class: "coord-row mb-8" }, optNum("kin.opt_max_tokens", "opt-ai-max-tokens", 500, 16000, 250)),
							el("div", { id: "opt-ai-noreason-wrap", class: "hidden" }, mkChk("opt-ai-noreason", "kin.opt_disable_reason"))
						),
						el("section", { class: "card" }, el("h3", { "data-i18n": "kin.behavior", text: t("kin.behavior") }), mkChk("opt-auto-actions", "kin.auto_actions", true)),
						el("section", { id: "opt-sec-summaries", class: "card" },
							el("h3", { "data-i18n": "kin.summaries_title", text: t("kin.summaries_title") }),
							el("div", { class: "mb-8", style: "padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--card-tint)" }, mkChk("opt-sum-enabled", "kin.enable_summaries", true, "toggle", "font-weight:600;margin-bottom:6px"), el("div", { id: "opt-sum-credit-warn", class: "kin-warn", style: "margin:0", "data-i18n": "kin.summaries_warn", text: t("kin.summaries_warn") })),
							el("div", { class: "coord-row mb-8" }, optFieldI("kin.opt_sum_model", mkSel("opt-sum-model", [["kin/flash", t("kin.opt_flash_fast")], ["kin/mid", t("kin.opt_mid_qual")]]))),
							mkChk("opt-sum-flash-noreason", "kin.opt_flash_noreason", true, "toggle mb-8"),
							el("div", { class: "coord-row mb-8" }, optNum("kin.opt_flash_tokens", "opt-sum-flash-tokens", 500, 16000, 250), optNum("kin.opt_mid_tokens", "opt-sum-mid-tokens", 500, 16000, 250)),
							el("div", { class: "coord-row mb-8" }, optNum("kin.opt_inactivity", "opt-sum-idle", 1, 240), optNum("kin.opt_ckpt_msgs", "opt-sum-msgs", 2, 200)),
							el("div", { class: "coord-row mb-8" }, optNum("kin.opt_ckpt_chars", "opt-sum-chars", 500, 40000, 250), optNum("kin.opt_ttl_hours", "opt-sum-ttl", 1, 168)),
							optNum("kin.opt_max_slots", "opt-sum-slots", 1, 10)
						),
						el("section", { class: "card" },
							el("h3", { "data-i18n": "kin.retention_title", text: t("kin.retention_title") }),
							el("div", { class: "coord-row mb-8" }, mkSel("opt-ret-age", [["30", t("kin.max_age_30")], ["90", t("kin.max_age_90")], ["180", t("kin.max_age_180")], ["365", t("kin.max_age_365")], ["custom", t("kin.custom_days")], ["unlimited", t("kin.unlimited")]]), el("input", { id: "opt-ret-age-custom", type: "number", min: 1, max: 3650, placeholder: t("ui.days"), "data-i18n-placeholder": "ui.days", class: "input-dark input-compact hidden w-sm" })),
							el("div", { class: "coord-row mb-8" }, mkSel("opt-ret-bytes", [["1048576", t("kin.max_storage_1")], ["2097152", t("kin.max_storage_2")], ["5242880", t("kin.max_storage_5")], ["10485760", t("kin.max_storage_10")], ["custom", t("kin.custom_mb")], ["unlimited", t("kin.unlimited")]]), el("input", { id: "opt-ret-bytes-custom", type: "number", min: 1, max: 100, placeholder: "MB", class: "input-dark input-compact hidden w-sm" })),
							el("div", { id: "opt-ret-unlimited-warn", class: "kin-warn hidden", "data-i18n": "kin.unlimited_warn", text: t("kin.unlimited_warn") })
						),
						el("section", { id: "opt-sec-rem-defaults", class: "card" }, el("h3", { "data-i18n": "kin.rem_defaults", text: t("kin.rem_defaults") }), el("div", { class: "coord-row mb-8" }, mkSel("opt-rem-delivery", [["soon", t("kin.deliv_soon")], ["now", t("kin.deliv_now")], ["memory", t("kin.deliv_memory")]]), mkChk("opt-rem-light", "kin.filter_light_wx", true))),
						el("section", { class: "card" }, el("h3", { "data-i18n": "kin.chat_data_export", text: t("kin.chat_data_export") }), el("div", { class: "btn-row" }, b("btn-opt-export-txt", "mini-btn", t("kin.export_all_txt"), { "data-i18n": "kin.export_all_txt" }), b("btn-opt-export-json", "mini-btn", t("kin.export_all_json"), { "data-i18n": "kin.export_all_json" }), b("btn-kin-clear-one", "mini-btn danger", t("kin.clear_kin_history"), { "data-i18n": "kin.clear_kin_history" }), b("btn-kin-clear-all", "mini-btn danger", t("kin.clear_all_history"), { "data-i18n": "kin.clear_all_history" })))
					)
				)
			),
			el("div", { id: "kin-resize-handle", class: "resize-grip", title: t("ui.drag_to_resize"), "data-i18n-title": "ui.drag_to_resize", "aria-label": t("kin.resize_aria"), "data-i18n-aria": "kin.resize_aria" })
		);
		document.getElementById("app").appendChild(panel);
		mountedEl = panel;
		host.makeDraggableResizable(panel, q("#kin-drag-handle"), q("#kin-resize-handle"));
		host.windowManager?.registerWindow(panel);
		remindersUi = createRemindersUi({ container: q("#kin-reminders-pane"), host, getActiveKin, getKins: () => kins.slice(), getAvatarUrl: (id) => avatarsByKin.get(id) || null, ensureAvatar, isActiveAiAssistant: () => isAiAssistantId(activeKinId), getKinSettings: () => kinSettings, onRemindersUpdated: (list) => { cachedReminders = Array.isArray(list) ? list.slice() : []; } });
		bindPanelEvents();
		onI18nChange(() => {
			if (!mountedEl) return;
			tDom(mountedEl);
			const setOpts = (selId, pairs) => { const sEl = q(selId); if (!sEl) return; const c = sEl.value; for (let i = 0; i < pairs.length && i < sEl.options.length; i++) sEl.options[i].textContent = pairs[i][1]; sEl.value = c; };
			setOpts("#opt-sum-model", [["kin/flash", t("kin.opt_flash_fast")], ["kin/mid", t("kin.opt_mid_qual")]]);
			setOpts("#opt-ret-age", [["30", t("kin.max_age_30")], ["90", t("kin.max_age_90")], ["180", t("kin.max_age_180")], ["365", t("kin.max_age_365")], ["custom", t("kin.custom_days")], ["unlimited", t("kin.unlimited")]]);
			setOpts("#opt-ret-bytes", [["1048576", t("kin.max_storage_1")], ["2097152", t("kin.max_storage_2")], ["5242880", t("kin.max_storage_5")], ["10485760", t("kin.max_storage_10")], ["custom", t("kin.custom_mb")], ["unlimited", t("kin.unlimited")]]);
			setOpts("#opt-rem-delivery", [["soon", t("kin.deliv_soon")], ["now", t("kin.deliv_now")], ["memory", t("kin.deliv_memory")]]);
			populateKinSelect();
			syncVisibility();
			renderSidebarList();
			if (inOptionsView) populateOptionsForm();
			renderMainChatArea();
			const inp = q("#kin-chat-input"); if (inp && activeKinId) inp.placeholder = t("kin.ask_name_ph", { name: getKinName(activeKinId) });
			for (const d of detachedChats.values()) {
				const kn = getKinName(d.kinId), dtTitle = d.chatId === "main" ? t("kin.main_chat") : (d.title || "Chat");
				if (d.titleEl) { d.titleEl.replaceChildren(); appendTextWithNvEmojis(d.titleEl, `${subjectBadgeIcon(d.subjectKind)} ${dtTitle}`); }
				if (d.inputEl) d.inputEl.placeholder = t("kin.msg_placeholder", { name: kn });
				if (d.sendBtn && !sendingKeys.has(d.key)) d.sendBtn.textContent = t("kin.send");
				if (d.minBtn) d.minBtn.title = t("kin.minimize_bubble");
				if (d.reBtn) d.reBtn.title = t("kin.reattach_win");
				if (d.bubbleEl) d.bubbleEl.title = `${kn}: ${dtTitle} (${t("ui.drag_to_move")})`;
				if (d.msgsEl) chatStore.loadChatDoc(d.kinId, d.chatId, { createIfMissing: false }).then((doc) => { if (doc) renderMessagesInto(d.msgsEl, doc, d.kinId, d.chatId, { preserveScroll: true, scrollToBottom: false }); }).catch(() => {});
			}
		});
		return panel;
	}
 function setLoading(on, text = t("kin.loading_panel")) { if (!mountedEl) return; q("#kin-loading-overlay").classList.toggle("hidden", !on); q("#kin-loading-text").textContent = text; }
 function switchTab(tab) {
	activeTab = tab; if (!mountedEl) return; setOptionsView(false);
	q("#tab-kin-messages").classList.toggle("active", tab === "messages"); q("#tab-kin-reminders").classList.toggle("active", tab === "reminders");
	q("#kin-messages-pane").classList.toggle("hidden", tab !== "messages"); q("#kin-reminders-pane").classList.toggle("hidden", tab !== "reminders");
	if (tab === "reminders") { host.ensureCitiesLoaded?.(); remindersUi?.syncDestinations(); remindersUi?.loadAndRender(); } else renderMainChatArea();
 }
 async function renderMainChatArea() {
	if (!mountedEl || !activeKinId) return;
	q("#kin-error-banner").classList.toggle("hidden", !globalError);
	if (globalError) q("#kin-error-text").textContent = globalError;
	const key = chatIndexKey(activeKinId, activeThreadId), meta = chatStore.getIndexMeta(activeKinId, activeThreadId);
	let doc = null;
	try { doc = await chatStore.loadChatDoc(activeKinId, activeThreadId); globalError = null; q("#kin-error-banner").classList.add("hidden"); }
	catch (err) { globalError = err instanceof StorageReadError ? t("kin.not_overwritten", { err: err.message }) : err.message; q("#kin-error-text").textContent = globalError; q("#kin-error-banner").classList.remove("hidden"); return; }
	q("#kin-switcher-label").textContent = activeThreadId === "main" ? t("kin.main_chat") : (doc?.title || meta?.title || activeThreadId);
	const isDetached = detachedChats.has(key);
	q("#kin-detached-placeholder").classList.toggle("hidden", !isDetached); q("#kin-msg-wrap")?.classList.toggle("hidden", isDetached);
	q("#kin-compose-row").classList.toggle("hidden", isDetached); q("#btn-kin-detach").disabled = isDetached;
	if (!isDetached) renderMessagesInto(q("#kin-msg-list"), doc, activeKinId, activeThreadId);
 }
 async function hydrateAndRenderPanel() {
	mountDom(); globalError = null;
	const setReadErr = (err) => { globalError = t("kin.retry_no_loss", { err: err.message }); };
	try { kinSettings = await loadKinSettingsSafe(); await chatStore.ensureIndexLoaded(); } catch (err) { setReadErr(err); }
	activeKinId = resolvePreferredSelectionId(activeKinId);
	populateKinSelect();
	renderAvatarInto(q("#kin-avatar-box"), activeKinId);
	const inp = q("#kin-chat-input"); if (inp) inp.placeholder = t("kin.ask_name_ph", { name: getKinName(activeKinId) });
	try { if (activeKinId) await chatStore.loadChatDoc(activeKinId, activeThreadId); } catch (err) { setReadErr(err); }
	remindersUi?.syncDestinations();
	if (activeTab === "reminders") await remindersUi?.loadAndRender(); else await renderMainChatArea();
	if (inOptionsView) populateOptionsForm();
 }
 function bindPanelEvents() {
	const on = (sel, ev, fn) => q(sel)?.addEventListener(ev, fn);
	const sendActive = () => sendChatMessage(activeKinId, activeThreadId, q("#kin-chat-input"), q("#btn-kin-send"));
	on("#close-kin-panel", "click", () => { flushPendingOptionsSave(activeKinId); host.setPanelOpen(mountedEl, false); });
	on("#btn-kin-options", "click", () => setOptionsView(!inOptionsView)); on("#btn-kin-opt-back", "click", () => setOptionsView(false));
	on("#btn-kin-retry-load", "click", async () => { setLoading(true, t("kin.retrying_read")); try { await hydrateAndRenderPanel(); } finally { setLoading(false); } });
	on("#tab-kin-messages", "click", () => switchTab("messages")); on("#tab-kin-reminders", "click", () => switchTab("reminders"));
	on("#kin-select", "change", async (e) => {
		if (inOptionsView && optionsDirty) await flushPendingOptionsSave(activeKinId);
		activeKinId = e.target.value; activeThreadId = "main"; selectedDeleteKeys.clear(); setSidebarOpen(false);
		kinSettings = { ...kinSettings, lastSelectedId: activeKinId }; saveKinSettingsSafe(kinSettings).catch(() => {});
		await ensureAvatar(activeKinId); await hydrateAndRenderPanel();
	});
	on("#opt-ai-temp", "input", (e) => { q("#opt-ai-temp-val").textContent = Number(e.target.value).toFixed(2); optionsDirty = true; });
	on("#opt-ai-temp", "change", () => { optionsDirty = true; triggerAutoSaveOptions(); });
	on("#btn-opt-ai-reset", "click", async () => {
		const ai = getAiAssistant(activeKinId);
		if (!ai || !(await host.showConfirmDialog({ title: t("kin.reset_ai_title"), message: t("kin.reset_ai_body", { name: getKinName(activeKinId) }), confirmLabel: t("hud.confirm"), danger: false }))) return;
		q("#opt-ai-personality").value = ai.defaultPersonality; q("#opt-ai-temp").value = String(ai.defaultTemperature);
		q("#opt-ai-temp-val").textContent = Number(ai.defaultTemperature).toFixed(2); q("#opt-ai-max-tokens").value = String(ai.defaultMaxTokens);
		q("#opt-ai-noreason").checked = false; optionsDirty = true; triggerAutoSaveOptions(); host.showToast(t("kin.ai_reset_done", { name: getKinName(activeKinId) }));
	});
	on("#btn-kin-switcher", "click", () => setSidebarOpen(!sidebarOpen)); on("#btn-kin-sb-close", "click", () => setSidebarOpen(false)); on("#kin-sidebar-backdrop", "click", () => setSidebarOpen(false));
	on("#kin-sidebar-search", "input", () => { sidebarLimit = SIDEBAR_PAGE_SIZE; renderSidebarList(); });
	const sbList = q("#kin-sidebar-list");
	sbList.addEventListener("scroll", () => { if (sbList.scrollTop + sbList.clientHeight >= sbList.scrollHeight - 24 && chatStore.listChatsForKin(activeKinId, { search: q("#kin-sidebar-search").value, limit: sidebarLimit }).hasMore) { sidebarLimit += SIDEBAR_PAGE_SIZE; renderSidebarList(); } });
	on("#btn-kin-bulk-mode", "click", () => { bulkDeleteMode = !bulkDeleteMode; selectedDeleteKeys.clear(); renderSidebarList(); });
	const allSbKeys = () => chatStore.listChatsForKin(activeKinId, { search: q("#kin-sidebar-search").value, offset: 0, limit: 9999 }).allFilteredKeys;
	on("#chk-kin-check-all", "change", (e) => { for (const k of allSbKeys()) { if (e.target.checked) selectedDeleteKeys.add(k); else selectedDeleteKeys.delete(k); } renderSidebarList(); });
	on("#btn-kin-bulk-delete", "click", async () => {
		if (sidebarDeleting) return;
		const targets = allSbKeys().filter((k) => selectedDeleteKeys.has(k));
		if (!targets.length || !(await host.showConfirmDialog({ title: t("kin.del_chats_title"), message: t("kin.del_chats_body", { count: targets.length }), confirmLabel: t("kin.delete_count", { count: targets.length }), danger: true }))) return;
		sidebarDeleting = true; setStatusBadge(q("#kin-sb-status"), "saving", t("debug.deleting"), "sb"); host.showToast(t("kin.deleting_chats", { count: targets.length })); renderSidebarList();
		try {
			for (const k of targets) reattachChat(k, { silent: true });
			await chatStore.deleteChats(targets); selectedDeleteKeys.clear(); bulkDeleteMode = false;
			if (activeThreadId !== "main" && targets.includes(chatIndexKey(activeKinId, activeThreadId))) activeThreadId = "main";
			setStatusBadge(q("#kin-sb-status"), "saved", t("debug.deleted"), "sb"); host.showToast(t("kin.deleted_chats", { count: targets.length })); await renderMainChatArea();
		} catch (err) { setStatusBadge(q("#kin-sb-status"), "error", t("debug.delete_failed"), "sb"); host.showToast(t("toast.delete_failed", { err: err.message })); }
		finally { sidebarDeleting = false; renderSidebarList(); }
	});
	on("#btn-kin-detach", "click", () => { if (activeKinId) detachChat(activeKinId, activeThreadId); });
	on("#btn-kin-reattach-cur", "click", () => { if (activeKinId) reattachChat(chatIndexKey(activeKinId, activeThreadId)); });
	on("#btn-kin-focus-cur", "click", () => { if (activeKinId) expandDetached(chatIndexKey(activeKinId, activeThreadId)); });
	on("#btn-kin-export", "click", (ev) => { ev.stopPropagation(); q("#kin-export-menu").classList.toggle("hidden"); });
	on("#kin-export-menu", "click", (ev) => { const btn = ev.target.closest("button[data-exp]"); if (!btn) return; const [scope, fmt] = btn.dataset.exp.split(":"); runExport(scope, fmt); });
	mountedEl.addEventListener("click", (ev) => { if (!ev.target.closest(".kin-export-wrap")) q("#kin-export-menu")?.classList.add("hidden"); });
	on("#btn-kin-send", "click", sendActive); on("#kin-chat-input", "keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); sendActive(); } });
	// Integration Options controls (auto-save on change / blur / Enter)
	for (const id of ["#opt-ret-age", "#opt-ret-bytes"]) on(id, "change", () => {
		q("#opt-ret-age-custom").classList.toggle("hidden", q("#opt-ret-age").value !== "custom"); q("#opt-ret-bytes-custom").classList.toggle("hidden", q("#opt-ret-bytes").value !== "custom");
		q("#opt-ret-unlimited-warn").classList.toggle("hidden", q("#opt-ret-age").value !== "unlimited" && q("#opt-ret-bytes").value !== "unlimited");
		optionsDirty = true; triggerAutoSaveOptions();
	});
	for (const id of ["#opt-auto-actions", "#opt-ai-noreason", "#opt-sum-enabled", "#opt-sum-model", "#opt-sum-flash-noreason", "#opt-rem-delivery", "#opt-rem-light"]) on(id, "change", () => { optionsDirty = true; triggerAutoSaveOptions(); });
	for (const id of ["#opt-ai-personality", "#opt-ai-max-tokens", "#opt-sum-flash-tokens", "#opt-sum-mid-tokens", "#opt-sum-idle", "#opt-sum-msgs", "#opt-sum-chars", "#opt-sum-ttl", "#opt-sum-slots", "#opt-ret-age-custom", "#opt-ret-bytes-custom"]) {
		const node = q(id); if (!node) continue;
		node.addEventListener("input", () => { optionsDirty = true; }); node.addEventListener("blur", () => flushPendingOptionsSave(activeKinId));
		if (node.tagName === "INPUT") node.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); node.blur(); } });
	}
	if (typeof window !== "undefined") window.addEventListener("pagehide", () => flushPendingOptionsSave(activeKinId));
	if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushPendingOptionsSave(activeKinId); });
	on("#btn-opt-export-txt", "click", () => runExport("all", "txt")); on("#btn-opt-export-json", "click", () => runExport("all", "json"));
	const clearHistoryScope = async (clearAll) => {
		if (!clearAll && !activeKinId) return;
		const kinName = getKinName(activeKinId);
		if (!(await host.showConfirmDialog(clearAll ? { title: t("kin.clear_all_title"), message: t("kin.clear_all_body"), confirmLabel: t("kin.clear_all_history"), danger: true } : { title: t("kin.clear_one_title", { name: kinName }), message: t("kin.clear_one_body", { name: kinName }), confirmLabel: t("kin.clear_kin_history"), danger: true }))) return;
		const btnOne = q("#btn-kin-clear-one"), btnAll = q("#btn-kin-clear-all"), activeBtn = clearAll ? btnAll : btnOne, prevTxt = activeBtn.textContent;
		btnOne.disabled = btnAll.disabled = true; activeBtn.textContent = t("kin.clearing");
		setStatusBadge(q("#kin-opt-save-status"), "saving", t("debug.deleting"), "opt"); host.showToast(clearAll ? t("kin.clearing_all_hist") : t("kin.clearing_kin_hist", { name: kinName }));
		try {
			for (const k of [...detachedChats.keys()]) if (clearAll || k.startsWith(`${activeKinId}::`)) reattachChat(k, { silent: true });
			if (clearAll) await chatStore.clearAllChats([...kins, ...AI_ASSISTANTS.map((a) => ({ id: a.id, name: a.name }))]); else await chatStore.clearKinChats(activeKinId);
			activeThreadId = "main"; await renderMainChatArea();
			setStatusBadge(q("#kin-opt-save-status"), "saved", t("debug.deleted"), "opt"); host.showToast(clearAll ? t("kin.cleared_all_hist") : t("kin.cleared_kin_hist", { name: kinName }));
		} catch (err) { setStatusBadge(q("#kin-opt-save-status"), "error", t("debug.delete_failed"), "opt"); host.showToast(t("kin.clear_failed", { err: err.message })); }
		finally { activeBtn.textContent = prevTxt; btnOne.disabled = btnAll.disabled = false; }
	};
	on("#btn-kin-clear-one", "click", () => clearHistoryScope(false)); on("#btn-kin-clear-all", "click", () => clearHistoryScope(true));
 }
 async function refreshRemindersCache() { if (!isEmbeddedInKindroid()) return; try { const res = await readKinJson(REMINDERS_PATH); if (res.ok) cachedReminders = Array.isArray(res.data?.reminders) ? res.data.reminders : []; } catch {} }
 /** Ret up to 5 active reminders in compact form for `buildCondensedSkyContext()` @returns {Array<{id:str,title:str,nextEventIso:str|null}>} Compact active reminders list */
 function getActiveRemindersSummary() {
	const nowMs = Date.now();
	return (remindersUi?.getReminders?.() || cachedReminders).filter((r) => r && r.enabled !== false && !isReminderExpired(r, nowMs)).slice(0, 5).map((r) => ({ id: r.id, title: r.title || r.targetQuery || r.eventQuery || r.triggerType, nextEventIso: r.nextEventIso || null }));
 }
 async function persistReminderList(list, errMsg) {
	if (isEmbeddedInKindroid()) {
		if (!(await writeKinFile(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders: list }))) { if (errMsg) host.showToast(errMsg); return false; }
		cachedReminders = list; await submitMailboxJob("kin_reminders_sync", {});
	} else cachedReminders = list;
	await remindersUi?.refreshIfMounted?.(); return true;
 }
 /** Execute an in-screen Kin `manage_reminder` action (`create` or `cancel`), sync backend schedules and refresh UI @param {obj} act Sanitized `manage_reminder` action payload @returns {Promise<void>} */
 async function applyReminderAction(act) {
	if (!act || (act.mode !== "create" && act.mode !== "cancel")) return;
	const res = isEmbeddedInKindroid() ? await readKinJson(REMINDERS_PATH) : { ok: true, data: { reminders: cachedReminders } };
	if (!res.ok) { host.showToast(t("kin.rem_load_err", { err: res.error || t("bridge.unknown_err") })); return; }
	const list = Array.isArray(res.data?.reminders) ? res.data.reminders.slice() : [], effKinId = activeKinId && !isAiAssistantId(activeKinId) ? activeKinId : null;
	if (act.mode === "cancel") {
		const idRaw = String(act.id || "").trim(), qNorm = normalizeSearchText(act.query || act.title || ""), inKinScope = (r) => !effKinId || !r.kinId || r.kinId === effKinId;
		let idx = idRaw ? list.findIndex((r) => r.id === idRaw && inKinScope(r)) : -1;
		if (idx < 0 && qNorm) idx = list.findIndex((r) => inKinScope(r) && [r.title, r.targetQuery, r.eventQuery, ...(r.targets || []).map((t) => t.name || t.query)].filter(Boolean).map(normalizeSearchText).some((h) => h.includes(qNorm)));
		if (idx < 0) { host.showToast(t("kin.rem_cancel_none")); return; }
		const [removed] = list.splice(idx, 1);
		if (!(await persistReminderList(list, t("kin.rem_cancel_save_err")))) return;
		host.showToast(t("kin.rem_cancelled", { title: removed.title || removed.targetQuery || removed.eventQuery || removed.id }));
		return { reminderUndo: { mode: "restore", reminder: removed } };
	}
	if (list.length >= 100) { host.showToast(t("kin.rem_limit")); return; }
	const st = host.getState(), remDefs = kinSettings.reminderDefaults || {};
	const locSnap = { name: st.location.name, lat: st.location.lat, lon: st.location.lon, tz: st.location.tz || null, bortle: st.bortle, equipmentMode: st.equipmentMode || "naked_eye" };
	const trig = act.triggerType || (act.category || act.minCount ? "visible_count" : "object_best_vis"), targets = [];
	if (trig === "object_best_vis" && act.query) {
		for (const part of String(act.query).split(",").map((s) => s.trim()).filter(Boolean).slice(0, 6)) {
			const hit = searchObjectsWithFuzzy(part, host.getCatalogs(), host.getSnapshotDate(), { lat: locSnap.lat, lon: locSnap.lon, showHidden: true, limit: 1 })[0]?.obj;
			targets.push(hit ? { query: part, name: hit.name || hit.messier || hit.id || part, kind: hit.kind || null, id: hit.id || hit.messier || hit.hip || null, ra: Number.isFinite(hit.ra) ? hit.ra : null, dec: Number.isFinite(hit.dec) ? hit.dec : null, mag: Number.isFinite(hit.mag) ? hit.mag : null, eventType: hit.eventType || null, orbit: hit.orbit || null } : { query: part, name: part });
		}
	}
	const eventQ = trig.startsWith("event_") ? String(act.query || act.title || "").trim() : "", minC = Math.max(1, Math.min(50, Number(act.minCount) || 3)), cat = act.category || "any";
	const rem = {
		id: uid(), enabled: true, status: "active", expiredAtMs: null, createdAtMs: Date.now(), kinId: effKinId,
		title: String(act.title || (trig === "visible_count" ? `${minC}+ ${cat}` : trig === "object_best_vis" ? targets.map((t) => t.name).join(", ") : eventQ)).slice(0, 80),
		triggerType: trig, targets: trig === "object_best_vis" ? targets : [], matchMode: "all", matchMinCount: Math.max(1, targets.length),
		targetQuery: targets[0]?.query || eventQ, eventQuery: eventQ, minCount: minC, category: cat, leadMinutes: Number(act.leadMinutes) || 30,
		useLightSettings: remDefs.useLightSettings !== false, equipmentMode: locSnap.equipmentMode, locationSpec: { mode: "current", snapshot: locSnap },
		location: { ...locSnap }, bortle: locSnap.bortle, skyRegion: { enabled: false, mode: "custom", minAz: 0, maxAz: 360, minAlt: 0, maxAlt: 90 },
		timeWindow: act.timeWindowStart && act.timeWindowEnd ? normalizeTimeWindow({ enabled: true, start: act.timeWindowStart, end: act.timeWindowEnd }) : normalizeTimeWindow(act.timeWindow),
		recurrence: act.recurrence === "always" || act.recurrence === "forever" ? "forever" : "once", remainingCount: null, untilIso: null,
		delivery: !effKinId ? "memory" : (act.delivery || remDefs.delivery || "soon"), destination: { type: "main" }, nextWakeIso: null
	};
	const feas = checkReminderFeasibility(rem, { loc: locSnap, bortle: locSnap.bortle, equipmentMode: rem.equipmentMode, cats: host.getCatalogs(), dynamicEvents: st.dynamicEvents, nowMs: Date.now() });
	if (!feas.ok) { host.showToast(t("kin.rem_blocked", { reason: feas.hardErrors[0] || t("kin.rem_not_obs") })); return; }
	list.unshift(rem); if (!(await persistReminderList(list, t("kin.rem_new_save_err")))) return;
	host.showToast(feas.softWarnings.length ? t("kin.rem_scheduled_note", { title: rem.title, note: feas.softWarnings[0] }) : t("kin.rem_scheduled", { title: rem.title }));
	return { reminderUndo: { mode: "delete", id: rem.id } };
 }
 /** Revert one or more reminder mutations recorded by `applyReminderAction()` @param {Array<{mode:str,id?:str,reminder?:obj}>} receipts Undo receipts @returns {Promise<void>} */
 async function undoReminderActions(receipts = []) {
	if (!Array.isArray(receipts) || !receipts.length) return;
	const res = isEmbeddedInKindroid() ? await readKinJson(REMINDERS_PATH) : { ok: true, data: { reminders: cachedReminders } };
	if (!res.ok) return;
	let list = Array.isArray(res.data?.reminders) ? res.data.reminders.slice() : [], changed = false;
	for (const r of [...receipts].reverse()) {
		if (r.mode === "delete" && r.id) { const next = list.filter((x) => x.id !== r.id); if (next.length !== list.length) { list = next; changed = true; } }
		else if (r.mode === "restore" && r.reminder?.id && !list.some((x) => x.id === r.reminder.id)) { list.unshift(r.reminder); changed = true; }
	}
	if (changed) await persistReminderList(list, null);
 }
 return {
	async init() {
		onAttachedKinsChanged((d) => { if (d?.ok) applyKinsData(d.kins, d.current, false); });
		try { kinSettings = await loadKinSettingsSafe(); } catch {}
		const cachedRes = await readKinJson("cache/kins.json");
		if (cachedRes.ok && cachedRes.data?.kins?.length) applyKinsData(cachedRes.data.kins, null, true);
		const hostRes = await getAttachedKins({ fresh: false });
		if (hostRes.ok) applyKinsData(hostRes.kins, hostRes.current, false);
		if (!activeKinId) activeKinId = resolvePreferredSelectionId(null);
		syncVisibility(); refreshRemindersCache();
		if (!hostRes.ok && isEmbeddedInKindroid() && !kins.length) refreshKins({ withGroups: false, fallbackBackend: true }).catch(() => {});
	},
	isEnabled, syncVisibility, getActiveRemindersSummary, applyReminderAction, undoReminderActions,
	async reloadFromStorage() {
		chatStore.resetCache();
		try { kinSettings = await loadKinSettingsSafe(); } catch {}
		await refreshRemindersCache();
		if (mountedEl && host.isPanelOpen?.(mountedEl)) await hydrateAndRenderPanel();
		await remindersUi?.refreshIfMounted?.();
	},
	onViewportResize() { for (const d of detachedChats.values()) if (!d.minimized) clampFloatingBox(d.boxEl); repositionBubbles(); },
	async open(tab = "messages") {
		if (!isEnabled()) return;
		if (typeof window !== "undefined" && window.innerWidth < 600) { host?.closeAllDrawers?.(); host?.closeFloatingSheets?.("kin-panel"); }
		mountDom(); host.setPanelOpen(mountedEl, true); host.windowManager?.bringToFront(mountedEl);
		setOptionsView(false); activeTab = tab; setLoading(true, t("kin.loading_all"));
		let hostRes = { ok: false };
		try {
			hostRes = await getAttachedKins({ fresh: true });
			if (hostRes.ok) applyKinsData(hostRes.kins, hostRes.current, false);
			await hydrateAndRenderPanel();
			switchTab(tab);
		} finally { setLoading(false); }
		ensureAvatar(activeKinId).catch(() => {});
		refreshRemindersCache().catch(() => {});
		if ((kins.length > 0 && !groupsLoaded) || (!hostRes.ok && !kins.length)) {
			refreshKins({ withGroups: true, fallbackBackend: !hostRes.ok }).catch(() => {});
		}
	},
	async openForSubject(item) {
		if (!isEnabled() || !item) return;
		await this.open("messages"); bulkDeleteMode = false; selectedDeleteKeys.clear(); setSidebarOpen(false);
		try { const doc = await chatStore.ensureSubjectChat(activeKinId, item); activeThreadId = doc.chatId; await renderMainChatArea(); q("#kin-chat-input")?.focus(); }
		catch (err) { host.showToast(err.message); }
	},
	async openReminderForSubject(item) { if (!isEnabled() || !item) return; await this.open("reminders"); remindersUi?.openCreateForSubject(item); },
	close() { flushPendingOptionsSave(activeKinId); if (mountedEl) host.setPanelOpen(mountedEl, false); },
	isOpen() { return Boolean(mountedEl && host.isPanelOpen(mountedEl)); }
 };
}
