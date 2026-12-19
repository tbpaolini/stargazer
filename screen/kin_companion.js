/**
 * @file Modular Kin Companion UI controller: instant loading shell, unified chat sidebar & bulk delete, detached floating boxes & edge-snapping avatar bubbles, AI summarization triggers, Integration Options, and TXT/JSON export.
 */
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
 subjectChatIdFor,
 subjectBadgeIcon,
 createChatStore
} from "./kin_chat_store.js";
import { createRemindersUi, REMINDERS_PATH } from "./kin_reminders_ui.js";
import { searchObjectsWithFuzzy, normalizeSearchText } from "./search_utils.js";
import { checkReminderFeasibility } from "./reminder_feasibility.js";
import { AI_ASSISTANTS, AI_ASSISTANT_IDS, isAiAssistantId, getAiAssistant, buildAiAvatarSvg } from "./ai_assistants.js";
import { uid, mk, mkOpt, MAX_CHAT_MSGS, appendTextWithNvEmojis } from "./shared_utils.js";
export { appendTextWithNvEmojis };

/* Constants & Small Helpers                                                  */

const MAX_DETACHED = 5;
const SIDEBAR_PAGE_SIZE = 15;
const CHAT_RENDER_BATCH = 25;

const FILTER_LABELS = {
 lightPollution: "Light Pollution",
 daylight: "Daylight",
 weather: "Weather",
 constellations: "Constellations",
 constellationLabels: "Constellation Labels",
 starLabels: "Star Labels",
 dsos: "Deep-Sky Objects",
 planets: "Planets",
 events: "Events",
 milkyWay: "Milky Way",
 horizon: "Horizon",
 altAzGrid: "Alt/Az Grid",
 eqGrid: "Equatorial Grid",
 ecliptic: "Ecliptic",
 nightVision: "Night Vision"
};

/**
 * Format a sanitized Kin/assistant UI action into a concise, human-readable label.
 * @param {object} act Sanitized action object.
 * @returns {string} Human-readable action description.
 */
export function formatActionLabel(act) {
 if (!act || !act.type) return "Action";
 const t = String(act.type).toLowerCase();
 if (t === "slew") return "Slew sky";
 if (t === "select_object") return act.query ? `Select ${act.query}` : "Select object";
 if (t === "jump_event") return act.query ? `Jump to ${act.query}` : "Jump to event";
 if (t === "set_location") return (act.name || act.query) ? `Set location: ${act.name || act.query}` : "Set location";
 if (t === "set_time") return act.live ? "Return to live time" : "Set time";
 if (t === "playback") return Number(act.speed) === 0 ? "Pause playback" : "Set playback speed";
 if (t === "pin") {
  if (act.clearAll) return "Clear all pins";
  if (act.remove) return act.query ? `Unpin ${act.query}` : "Unpin object";
  return act.query ? `Pin ${act.query}` : "Pin object";
 }
 if (t === "follow") return act.stop ? "Stop following" : (act.query ? `Follow ${act.query}` : "Follow object");
 if (t === "toggle_filter") {
  const keys = Object.keys(act).filter((k) => k !== "type" && typeof act[k] === "boolean");
  if (keys.length === 1) return `Toggle ${FILTER_LABELS[keys[0]] || keys[0]}`;
  return "Toggle filters";
 }
 if (t === "set_optics") return "Set optics";
 if (t === "log_object") {
  if (act.favorite === true && act.observed === undefined) return act.query ? `Favorite ${act.query}` : "Favorite object";
  if (act.favorite === false && act.observed === undefined) return act.query ? `Unfavorite ${act.query}` : "Unfavorite object";
  if (act.observed === true && act.favorite === undefined) return act.query ? `Mark ${act.query} observed` : "Mark observed";
  if (act.observed === false && act.favorite === undefined) return act.query ? `Unmark ${act.query} observed` : "Unmark observed";
  return act.query ? `Log ${act.query}` : "Log object";
 }
 if (t === "manage_reminder") return act.mode === "cancel" ? "Cancel reminder" : "Create reminder";
 return t.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

const INLINE_MD_RE = /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*(?!\s)[^*\n]+?(?<!\s)\*)/g;

function appendInlineMarkdown(el, text) {
 const str = String(text ?? "");
 if (!str) return;
 INLINE_MD_RE.lastIndex = 0;
 let last = 0, m;
 while ((m = INLINE_MD_RE.exec(str)) !== null) {
  if (m.index > last) appendTextWithNvEmojis(el, str.slice(last, m.index));
  const tok = m[0];
  if (tok.startsWith("`")) {
   const c = document.createElement("code");
   c.className = "kin-md-code";
   c.textContent = tok.slice(1, -1);
   el.appendChild(c);
  } else if (tok.startsWith("**")) {
   const s = document.createElement("strong");
   appendTextWithNvEmojis(s, tok.slice(2, -2));
   el.appendChild(s);
  } else {
   const em = document.createElement("em");
   appendTextWithNvEmojis(em, tok.slice(1, -1));
   el.appendChild(em);
  }
  last = m.index + tok.length;
 }
 if (last < str.length) appendTextWithNvEmojis(el, str.slice(last));
}

/**
 * Safely render basic Markdown (`**bold**`, `*italic*`, inline code, fenced code blocks,
 * `#`/`##`/`###` headings, bullet/numbered lists, and line breaks) using DOM nodes & `textContent` only (zero `innerHTML`).
 * @param {HTMLElement} container Target DOM container.
 * @param {string} rawText Raw message text.
 */
export function renderMarkdownInto(container, rawText) {
 container.replaceChildren();
 const norm = String(rawText ?? "").replace(/\r\n/g, "\n");
 if (!norm) return;
 const lines = norm.split("\n");
 let i = 0;
 while (i < lines.length) {
  const line = lines[i];
  if (/^```/.test(line.trim())) {
   const codeLines = [];
   i++;
   while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
    codeLines.push(lines[i]);
    i++;
   }
   if (i < lines.length) i++;
   const pre = document.createElement("pre");
   pre.className = "kin-md-pre";
   const code = document.createElement("code");
   code.textContent = codeLines.join("\n");
   pre.appendChild(code);
   container.appendChild(pre);
   continue;
  }
  const hMatch = line.match(/^(#{1,3})\s+(.+)$/);
  if (hMatch) {
   const h = document.createElement("div");
   h.className = `kin-md-h${hMatch[1].length}`;
   appendInlineMarkdown(h, hMatch[2].trim());
   container.appendChild(h);
   i++;
   continue;
  }
  if (/^\s*[-*•]\s+/.test(line)) {
   const ul = document.createElement("ul");
   ul.className = "kin-md-list";
   while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
    const li = document.createElement("li");
    appendInlineMarkdown(li, lines[i].replace(/^\s*[-*•]\s+/, ""));
    ul.appendChild(li);
    i++;
   }
   container.appendChild(ul);
   continue;
  }
  if (/^\s*\d+\.\s+/.test(line)) {
   const ol = document.createElement("ol");
   ol.className = "kin-md-list";
   while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
    const li = document.createElement("li");
    appendInlineMarkdown(li, lines[i].replace(/^\s*\d+\.\s+/, ""));
    ol.appendChild(li);
    i++;
   }
   container.appendChild(ol);
   continue;
  }
  if (!line.trim()) {
   i++;
   continue;
  }
  const p = document.createElement("p");
  p.className = "kin-md-p";
  let first = true;
  while (
   i < lines.length &&
   lines[i].trim() &&
   !/^```/.test(lines[i].trim()) &&
   !/^(#{1,3})\s+/.test(lines[i]) &&
   !/^\s*[-*•]\s+/.test(lines[i]) &&
   !/^\s*\d+\.\s+/.test(lines[i])
  ) {
   if (!first) p.appendChild(document.createElement("br"));
   appendInlineMarkdown(p, lines[i]);
   first = false;
   i++;
  }
  container.appendChild(p);
 }
}

function buildCopyIconSvg() {
 const ns = "http://www.w3.org/2000/svg";
 const svg = document.createElementNS(ns, "svg");
 svg.setAttribute("viewBox", "0 0 16 16");
 svg.setAttribute("width", "12");
 svg.setAttribute("height", "12");
 svg.setAttribute("fill", "none");
 svg.setAttribute("stroke", "currentColor");
 svg.setAttribute("stroke-width", "1.5");
 svg.setAttribute("aria-hidden", "true");
 const r = document.createElementNS(ns, "rect");
 r.setAttribute("x", "5"); r.setAttribute("y", "5"); r.setAttribute("width", "8"); r.setAttribute("height", "9"); r.setAttribute("rx", "1.5");
 const p = document.createElementNS(ns, "path");
 p.setAttribute("d", "M3 11V3.5A1.5 1.5 0 0 1 4.5 2H11");
 svg.append(r, p);
 return svg;
}

async function copyTextSafe(text) {
 const s = String(text ?? "");
 try {
  if (navigator.clipboard?.writeText) {
   await navigator.clipboard.writeText(s);
   return true;
  }
 } catch {}
 try {
  const ta = document.createElement("textarea");
  ta.value = s;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  return Boolean(ok);
 } catch {
  return false;
 }
}

/**
 * Return a local calendar date key (`YYYY-MM-DD`) for a timestamp.
 * @param {number} tsMs Timestamp in milliseconds.
 * @returns {string} Local calendar key.
 */
export function getLocalDateKey(tsMs) {
 const d = new Date(Number.isFinite(Number(tsMs)) ? Number(tsMs) : Date.now());
 const y = d.getFullYear();
 const m = String(d.getMonth() + 1).padStart(2, "0");
 const day = String(d.getDate()).padStart(2, "0");
 return `${y}-${m}-${day}`;
}

/**
 * Format a timestamp into a WhatsApp-style chat date divider label ("Today", "Yesterday", or localized date).
 * @param {number} tsMs Message timestamp in milliseconds.
 * @param {number} [nowMs=Date.now()] Reference "now" timestamp in milliseconds.
 * @returns {string} Human-readable date pill text.
 */
export function formatChatDateLabel(tsMs, nowMs = Date.now()) {
 const d = new Date(Number.isFinite(Number(tsMs)) ? Number(tsMs) : nowMs);
 const now = new Date(nowMs);
 const startMsg = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
 const startNow = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
 const diffDays = Math.round((startNow - startMsg) / 86400000);
 if (diffDays === 0) return "Today";
 if (diffDays === 1) return "Yesterday";
 return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/* Kin Companion Controller                                                   */

/**
 * Create the modular Kin Companion UI and background controller.
 * @param {object} host Host application adapter providing state, windowManager, modals, catalogs, and actions.
 * @returns {object} Public Kin Companion lifecycle & navigation API.
 */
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
 let loadingInitial = false;
 let suppressOutsideMinUntil = 0;

 /** @type {Map<string, object>} */
 const detachedChats = new Map();
 let remindersUi = null;
 let cachedReminders = [];

 const chatStore = createChatStore({
  submitMailboxJob,
  onSummaryEvent: ({ ok, error }) => {
   if (!ok && error) host.showToast(`Summary sync paused: ${error}`);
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
 const getKinName = (kid) => getAiAssistant(kid)?.name || kins.find((k) => k.id === kid)?.name || "Kin";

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

 async function refreshKins({ withGroups = false, fallbackBackend = false } = {}) {
  const hostRes = await getAttachedKins({ fresh: withGroups });
  if (hostRes.ok) applyKinsData(hostRes.kins, hostRes.current, false);
  if ((withGroups && isEnabled() && !groupsLoaded) || (fallbackBackend && isEmbeddedInKindroid() && !kins.length)) {
   try {
    const res = await submitMailboxJob("kin_list_kins", {});
    if (Array.isArray(res?.kins) && res.kins.length) {
     groupsLoaded = true;
     applyKinsData(res.kins, null, true);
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
    ? "Standalone mode: Companion disabled outside Kindroid."
    : !on
    ? "Opted out by user."
    : !kins.length
    ? "Sky Assistant & Sky Expert ready (no Kins attached yet — connect a Kin in Apps settings for Kin chat & reminders)."
    : `Connected to ${kins.length} Kin${kins.length > 1 ? "s" : ""} (${kins.map((k) => k.name).join(", ")}) + Sky Assistant & Sky Expert.`;
  }
 }

  /* Message Card Rendering & Sending                                         */
 
 function updateFloatingDatePill(listEl, showNow = true) {
  const pill = listEl?.parentElement?.querySelector?.(".kin-float-date");
  if (!pill) return;
  const listRect = listEl.getBoundingClientRect();
  let topLabel = "";
  let inlineAtTop = false;
  for (const child of listEl.children) {
   const lbl = child.dataset?.dateLabel;
   if (!lbl) continue;
   const r = child.getBoundingClientRect();
   if (r.bottom > listRect.top + 8) {
    topLabel = lbl;
    if (child.classList.contains("kin-date-divider") && r.top >= listRect.top - 4 && r.top <= listRect.top + 28) {
     inlineAtTop = true;
    }
    break;
   }
  }
  if (!topLabel || inlineAtTop || !showNow) {
   pill.classList.remove("is-visible");
   return;
  }
  pill.textContent = topLabel;
  pill.classList.add("is-visible");
  const prevT = listFloatTimers.get(listEl);
  if (prevT) clearTimeout(prevT);
  listFloatTimers.set(listEl, setTimeout(() => {
   pill.classList.remove("is-visible");
   listFloatTimers.delete(listEl);
  }, 1200));
 }

 function renderMessagesInto(listEl, doc, kinId, chatId, { preserveScroll = false, scrollToBottom = true } = {}) {
  if (!listEl) return;
  const threadKey = chatIndexKey(kinId, chatId);
  const prevThread = listThreadKeys.get(listEl);
  if (prevThread !== threadKey) {
   listThreadKeys.set(listEl, threadKey);
   listRenderLimits.set(listEl, CHAT_RENDER_BATCH);
  }
  const prevHeight = listEl.scrollHeight;
  const prevTop = listEl.scrollTop;

  const assistant = getAiAssistant(kinId);
  const storedMsgs = doc?.messages || [];
  const introMsg = assistant && chatId === "main"
   ? [{ id: `__intro_${assistant.key}`, role: "kin", text: assistant.introText, synthetic: true, ts: doc?.createdAtMs || Date.now() }]
   : [];
  const allMsgs = [...introMsg, ...storedMsgs];

  if (!listScrollBound.has(listEl)) {
   listScrollBound.add(listEl);
   listEl.addEventListener("scroll", () => {
    updateFloatingDatePill(listEl, true);
    if (listEl.scrollTop > 48) return;
    const curLim = listRenderLimits.get(listEl) || CHAT_RENDER_BATCH;
    const curTotal = Number(listEl.dataset.totalMsgs || 0);
    if (curLim >= curTotal) return;
    listRenderLimits.set(listEl, curLim + CHAT_RENDER_BATCH);
    const k = listEl.dataset.kinId, c = listEl.dataset.chatId;
    if (k && c) {
     chatStore.loadChatDoc(k, c, { createIfMissing: false }).then((freshDoc) => {
      if (freshDoc) renderMessagesInto(listEl, freshDoc, k, c, { preserveScroll: true, scrollToBottom: false });
     }).catch(() => {});
    }
   });
  }

  listEl.dataset.kinId = kinId;
  listEl.dataset.chatId = chatId;
  listEl.dataset.totalMsgs = String(allMsgs.length);

  listEl.replaceChildren();
  const kinName = getKinName(kinId);
  if (!allMsgs.length) {
   const e = mk(
    "div",
    "muted-small",
    doc?.kind === "subject"
     ? `Start discussing ${doc.title} with ${kinName}.`
     : `Ask ${kinName} what's visible tonight or to slew/search the sky.`
   );
   e.style.padding = "10px";
   listEl.appendChild(e);
   updateFloatingDatePill(listEl, false);
   return;
  }

  const limit = listRenderLimits.get(listEl) || CHAT_RENDER_BATCH;
  const hiddenCount = Math.max(0, allMsgs.length - limit);
  const visibleMsgs = hiddenCount > 0 ? allMsgs.slice(allMsgs.length - limit) : allMsgs;

  if (hiddenCount > 0) {
   const loadBtn = mk("button", "mini-btn kin-load-older-btn", `↑ Load earlier messages (${hiddenCount} more)`);
   loadBtn.type = "button";
   loadBtn.addEventListener("click", () => {
    listRenderLimits.set(listEl, limit + CHAT_RENDER_BATCH);
    renderMessagesInto(listEl, doc, kinId, chatId, { preserveScroll: true, scrollToBottom: false });
   });
   listEl.appendChild(loadBtn);
  }

  const autoApply = kinSettings.autoApplyActions !== false;
  const nowMs = Date.now();
  let lastDateKey = null;
  for (const m of visibleMsgs) {
   let dateLabel = null;
   if (!m.synthetic) {
    const dk = getLocalDateKey(m.ts || nowMs);
    dateLabel = formatChatDateLabel(m.ts || nowMs, nowMs);
    if (dk !== lastDateKey) {
     lastDateKey = dk;
     const divEl = mk("div", "kin-date-divider", dateLabel);
     divEl.dataset.dateKey = dk;
     divEl.dataset.dateLabel = dateLabel;
     listEl.appendChild(divEl);
    }
   }
   const card = mk("div", `kin-msg ${m.role === "user" ? "kin-msg-user" : "kin-msg-kin"}${m.synthetic ? " kin-msg-intro" : ""}${m.failed ? " kin-msg-failed" : ""}`);
   if (dateLabel) card.dataset.dateLabel = dateLabel;
   const meta = mk("div", "kin-msg-meta");
   const tsLabel = m.synthetic ? kinName : `${m.role === "user" ? "You" : kinName} • ${new Date(m.ts || nowMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}${m.failed ? " • Failed" : ""}`;
   meta.appendChild(mk("span", null, tsLabel));
   const metaActs = mk("span", "kin-msg-meta-actions");
   const copyBtn = mk("button", "kin-msg-copy");
   copyBtn.type = "button";
   copyBtn.title = "Copy message";
   copyBtn.setAttribute("aria-label", "Copy message");
   copyBtn.appendChild(buildCopyIconSvg());
   copyBtn.addEventListener("click", async () => {
    const ok = await copyTextSafe(m.text);
    if (ok) {
     copyBtn.classList.add("is-copied");
     copyBtn.replaceChildren(document.createTextNode("✓"));
     setTimeout(() => {
      copyBtn.classList.remove("is-copied");
      copyBtn.replaceChildren(buildCopyIconSvg());
     }, 1500);
    } else {
     host.showToast("Copy unavailable in this browser.");
    }
   });
   metaActs.appendChild(copyBtn);
   if (!m.synthetic) {
    const del = mk("button", "kin-msg-del", "✕");
    del.type = "button";
    del.title = "Delete message";
    del.addEventListener("click", async () => {
     doc.messages = doc.messages.filter((x) => x.id !== m.id);
     await chatStore.saveChatDoc(doc);
     refreshChatViews(kinId, chatId);
    });
    metaActs.appendChild(del);
   }
   meta.appendChild(metaActs);
   const bodyEl = mk("div", "kin-msg-body");
   renderMarkdownInto(bodyEl, m.text);
   card.append(meta, bodyEl);
   if (m.searchUsed?.query || m.actions?.length || m.undoSnap) {
    const chips = mk("div", "kin-chips");
    if (m.searchUsed?.query) {
     const sc = mk("span", "kin-chip");
     appendTextWithNvEmojis(sc, `🔍 ${m.searchUsed.scope}: "${m.searchUsed.query}" (${m.searchUsed.count})`);
     chips.appendChild(sc);
    }
    for (const act of m.actions || []) {
     const lbl = formatActionLabel(act);
     const applied = autoApply || Boolean(m.appliedManual);
     const b = mk("button", "kin-chip", applied ? `✓ ${lbl}` : `▶ Apply ${lbl}`);
     b.type = "button";
     b.addEventListener("click", async () => {
      const snap = host.captureViewSnapshot();
      const receipt = await host.executeUiAction(act);
      if (receipt?.reminderUndo) snap.reminderUndos = [receipt.reminderUndo];
      m.undoSnap = snap;
      m.appliedManual = true;
      await chatStore.saveChatDoc(doc);
      renderMessagesInto(listEl, doc, kinId, chatId, { preserveScroll: false, scrollToBottom: false });
     });
     chips.appendChild(b);
    }
    if (m.undoSnap) {
     const u = mk("button", "kin-chip", "↩ Undo");
     u.type = "button";
     u.addEventListener("click", async () => {
      await host.restoreViewSnapshot(m.undoSnap);
      host.showToast("Reverted action.");
     });
     chips.appendChild(u);
    }
    card.appendChild(chips);
   }
   listEl.appendChild(card);
  }
  if (preserveScroll) {
   listEl.scrollTop = Math.max(0, listEl.scrollHeight - prevHeight + prevTop);
  } else if (scrollToBottom) {
   listEl.scrollTop = listEl.scrollHeight;
  }
  updateFloatingDatePill(listEl, false);
 }

 async function sendChatMessage(kinId, chatId, inpEl, sendBtn) {
  const key = chatIndexKey(kinId, chatId);
  if (!kinId || sendingKeys.has(key)) return;
  const text = inpEl.value.trim();
  if (!text) return;

  const kinName = getKinName(kinId);
  let doc;
  try {
   doc = await chatStore.loadChatDoc(kinId, chatId);
  } catch (err) {
   host.showToast(err.message);
   return;
  }

  const priorHistory = doc.messages.filter((m) => m && !m.failed).slice(-10);
  const userMsg = { id: uid(), role: "user", text, ts: Date.now() };
  doc.messages.push(userMsg);
  const assistant = getAiAssistant(kinId);
  if (!assistant) {
   doc.unsummarizedCount = Number(doc.unsummarizedCount || 0) + 1;
   doc.unsummarizedChars = Number(doc.unsummarizedChars || 0) + text.length;
  }
  if (doc.messages.length > MAX_CHAT_MSGS) doc.messages = doc.messages.slice(-MAX_CHAT_MSGS);

  inpEl.value = "";
  refreshChatViews(kinId, chatId);
  await chatStore.saveChatDoc(doc);

  sendingKeys.add(key);
  if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = "Thinking…"; }
  try {
   const aiConfig = assistant ? (kinSettings.assistants?.[assistant.key] || { personality: assistant.defaultPersonality, temperature: assistant.defaultTemperature, maxTokens: assistant.defaultMaxTokens, ...(assistant.model === "kin/flash" ? { noReasoning: false } : {}) }) : null;
   const res = await submitMailboxJob("kin_chat_ask", {
    kinId,
    kinName,
    userMessage: text,
    threadKind: doc.kind || "main",
    threadMeta: doc.subject || null,
    history: priorHistory,
    skyContext: host.getSkyContext(),
    ...(aiConfig ? { aiConfig } : {})
   });
   const actions = Array.isArray(res?.actions) ? res.actions : [];
   let undoSnap = null;
   if (actions.length && kinSettings.autoApplyActions !== false) {
    undoSnap = host.captureViewSnapshot();
    const reminderUndos = [];
    for (const a of actions) {
     const receipt = await host.executeUiAction(a);
     if (receipt?.reminderUndo) reminderUndos.push(receipt.reminderUndo);
    }
    if (reminderUndos.length) undoSnap.reminderUndos = reminderUndos;
   }
   const replyText = res?.reply || "I couldn't respond just now.";
   const searchUsed = res?.searchUsed?.query ? { scope: res.searchUsed.scope, query: res.searchUsed.query, count: res.searchUsed.count || 0 } : null;

   doc.messages.push({ id: uid(), role: "kin", text: replyText, actions, searchUsed, undoSnap, ts: Date.now() });
   if (!assistant) {
    doc.unsummarizedCount = Number(doc.unsummarizedCount || 0) + 1;
    doc.unsummarizedChars = Number(doc.unsummarizedChars || 0) + replyText.length;
   }
   if (doc.messages.length > MAX_CHAT_MSGS) doc.messages = doc.messages.slice(-MAX_CHAT_MSGS);
   await chatStore.saveChatDoc(doc);

   const det = detachedChats.get(key);
   if (det && det.minimized) {
    det.unread = true;
    syncBubbleAppearance(det);
   }
   if (!assistant) chatStore.notifyChatActivity(kinId, chatId, kinName, kinSettings);
   refreshChatViews(kinId, chatId);
  } catch (err) {
   userMsg.failed = true;
   if (!assistant && doc.unsummarizedCount > 0) {
    doc.unsummarizedCount = Math.max(0, Number(doc.unsummarizedCount || 0) - 1);
    doc.unsummarizedChars = Math.max(0, Number(doc.unsummarizedChars || 0) - text.length);
   }
   await chatStore.saveChatDoc(doc).catch(() => {});
   refreshChatViews(kinId, chatId);
   host.showToast(`${kinName} reply failed: ${err.message}`);
  } finally {
   sendingKeys.delete(key);
   if (sendBtn) { sendBtn.disabled = false; sendBtn.textContent = "Send"; }
  }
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
  bulkModeBtn.textContent = bulkDeleteMode ? "Done" : "Select / Delete";
  bulkModeBtn.disabled = sidebarDeleting;

  const chkAll = q("#chk-kin-check-all");
  const deletableKeys = allFilteredKeys;
  const allChecked = deletableKeys.length > 0 && deletableKeys.every((k) => selectedDeleteKeys.has(k));
  chkAll.checked = allChecked;
  chkAll.disabled = sidebarDeleting || deletableKeys.length === 0;

  let selectedInScope = 0;
  for (const k of selectedDeleteKeys) if (deletableKeys.includes(k)) selectedInScope++;
  const delBtn = q("#btn-kin-bulk-delete");
  delBtn.textContent = sidebarDeleting ? "Deleting..." : `Delete (${selectedInScope})`;
  delBtn.disabled = sidebarDeleting || selectedInScope === 0;

  const list = q("#kin-sidebar-list");
  list.replaceChildren();
  if (!items.length) {
   const e = mk("div", "muted-small", searchVal ? `No chats matching "${searchVal}".` : "No chats yet.");
   e.style.padding = "10px";
   list.appendChild(e);
   return;
  }

  for (const meta of items) {
   const k = chatIndexKey(meta.kinId, meta.chatId);
   const isMain = meta.chatId === "main";
   const isDetached = detachedChats.has(k);
   const row = mk("div", `kin-sb-item${activeThreadId === meta.chatId ? " active" : ""}`);

   if (bulkDeleteMode && !isMain) {
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = selectedDeleteKeys.has(k);
    cb.disabled = sidebarDeleting;
    cb.addEventListener("click", (ev) => ev.stopPropagation());
    cb.addEventListener("change", () => {
     if (cb.checked) selectedDeleteKeys.add(k);
     else selectedDeleteKeys.delete(k);
     renderSidebarList();
    });
    row.appendChild(cb);
   }

   const icon = mk("span", "kin-sb-icon", subjectBadgeIcon(meta.subjectKind));
   const info = mk("div", "kin-sb-info");
   const title = mk("strong", null, meta.title || meta.chatId);
   const timeTxt = meta.lastMessageAtMs ? new Date(meta.lastMessageAtMs).toLocaleDateString() : "Empty";
   const sub = mk("div", "muted-small", `${meta.messageCount || 0} msg${meta.messageCount === 1 ? "" : "s"} • ${timeTxt}${isDetached ? " • Detached" : ""}`);
   info.append(title, sub);
   row.append(icon, info);

   row.addEventListener("click", async () => {
    if (bulkDeleteMode && !isMain) {
     if (selectedDeleteKeys.has(k)) selectedDeleteKeys.delete(k);
     else selectedDeleteKeys.add(k);
     renderSidebarList();
     return;
    }
    activeThreadId = meta.chatId;
    setSidebarOpen(false);
    await renderMainChatArea();
   });
   list.appendChild(row);
  }

  if (hasMore) {
   const moreBtn = mk("button", "mini-btn accent", `Load more (${total - items.length} left)…`);
   moreBtn.type = "button";
   moreBtn.style.alignSelf = "center";
   moreBtn.addEventListener("click", () => {
    sidebarLimit += SIDEBAR_PAGE_SIZE;
    renderSidebarList();
   });
   list.appendChild(moreBtn);
  }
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
  const app = document.getElementById("app");
  const vw = app?.clientWidth || window.innerWidth || 390;
  const vh = app?.clientHeight || window.innerHeight || 640;
  const size = 48, gap = 10, minY = 58, maxY = Math.max(minY, vh - 76 - size);
  const zoomRect = getVisibleZoomRailRect(app);
  const leftSlots = [];
  const rightSlots = [];
  for (const d of detachedChats.values()) {
   if (!d.minimized || !d.bubbleEl) continue;
   if (d.side === "left") leftSlots.push(d);
   else rightSlots.push(d);
  }
  const placeSide = (arr, isLeft) => {
   if (!arr.length) return;
   const defaultStart = Math.max(minY, Math.round((vh - arr.length * (size + gap)) * 0.5));
   const items = arr.map((d, idx) => ({
    d,
    y: Number.isFinite(d.y) ? Math.max(minY, Math.min(maxY, d.y)) : Math.max(minY, Math.min(maxY, defaultStart + idx * (size + gap)))
   }));
   items.sort((a, b) => a.y - b.y);
   // Resolve vertical overlap between bubbles on the same edge
   for (let i = 1; i < items.length; i++) {
    if (items[i].y < items[i - 1].y + size + gap) {
     items[i].y = items[i - 1].y + size + gap;
    }
   }
   if (items[items.length - 1].y > maxY) {
    let cur = maxY;
    for (let i = items.length - 1; i >= 0; i--) {
     items[i].y = Math.max(minY, Math.min(items[i].y, cur));
     cur = items[i].y - size - gap;
    }
   }
   for (const it of items) {
    let top = Math.round(Math.max(minY, Math.min(maxY, it.y)));
    let left = isLeft ? 8 : Math.max(8, vw - size - 8);
    // Avoid overlapping visible .zoom-rail on the right edge
    if (!isLeft && zoomRect) {
     const zTop = zoomRect.top - 8, zBot = zoomRect.bottom + 8;
     const overlapsZoom = top + size > zTop && top < zBot;
     if (overlapsZoom) {
      const aboveY = Math.round(zTop - size);
      const belowY = Math.round(zBot);
      const canAbove = aboveY >= minY && !items.some((o) => o !== it && Math.abs(o.y - aboveY) < size + gap - 2);
      const canBelow = belowY <= maxY && !items.some((o) => o !== it && Math.abs(o.y - belowY) < size + gap - 2);
      if (canAbove && (!canBelow || Math.abs(top - aboveY) <= Math.abs(top - belowY))) {
       top = aboveY;
       it.y = top;
      } else if (canBelow) {
       top = belowY;
       it.y = top;
      } else {
       left = Math.max(8, Math.round(zoomRect.left - size - 8));
      }
     }
    }
    it.d.bubbleEl.style.top = `${top}px`;
    it.d.bubbleEl.style.left = `${left}px`;
    it.d.bubbleEl.style.right = "auto";
   }
  };
  placeSide(leftSlots, true);
  placeSide(rightSlots, false);
 }

 function attachBubbleDrag(det) {
  const el = det.bubbleEl;
  if (!el) return;
  let dragging = false, moved = false, startX = 0, startY = 0, origL = 0, origT = 0;
  el.addEventListener("pointerdown", (ev) => {
   if (ev.button !== 0 && ev.pointerType === "mouse") return;
   dragging = true;
   moved = false;
   startX = ev.clientX;
   startY = ev.clientY;
   origL = parseFloat(el.style.left) || 8;
   origT = parseFloat(el.style.top) || 66;
   try { el.setPointerCapture(ev.pointerId); } catch {}
  });
  el.addEventListener("pointermove", (ev) => {
   if (!dragging) return;
   const dx = ev.clientX - startX, dy = ev.clientY - startY;
   if (!moved && Math.hypot(dx, dy) > 6) {
    moved = true;
    el.classList.add("is-dragging");
   }
   if (!moved) return;
   const app = document.getElementById("app");
   const vw = app?.clientWidth || window.innerWidth || 390;
   const vh = app?.clientHeight || window.innerHeight || 640;
   const nextL = Math.max(4, Math.min(vw - 52, origL + dx));
   const nextT = Math.max(54, Math.min(vh - 72 - 48, origT + dy));
   el.style.left = `${Math.round(nextL)}px`;
   el.style.top = `${Math.round(nextT)}px`;
  });
  const finishDrag = (ev) => {
   if (!dragging) return;
   dragging = false;
   try { el.releasePointerCapture(ev.pointerId); } catch {}
   el.classList.remove("is-dragging");
   if (moved) {
    const app = document.getElementById("app");
    const vw = app?.clientWidth || window.innerWidth || 390;
    const curL = parseFloat(el.style.left) || origL;
    const curT = parseFloat(el.style.top) || origT;
    det.side = curL + 24 < vw * 0.5 ? "left" : "right";
    det.y = curT;
    det.suppressClickUntil = Date.now() + 260;
    repositionBubbles();
   }
  };
  el.addEventListener("pointerup", finishDrag);
  el.addEventListener("pointercancel", finishDrag);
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
   const vw = window.innerWidth || 390;
   det.side = r.left + r.width * 0.5 < vw * 0.5 ? "left" : "right";
   det.boxEl.classList.add("hidden");
  }
  det.minimized = true;
  syncBubbleAppearance(det);
 }

 function expandDetached(key) {
  const det = detachedChats.get(key);
  if (!det) return;
  const isMobile = (window.innerWidth || 390) < 640;
  if (isMobile) {
   for (const [otherKey, other] of detachedChats.entries()) {
    if (otherKey !== key && !other.minimized) minimizeDetached(otherKey);
   }
  }
  suppressOutsideMinUntil = Date.now() + 260;
  det.minimized = false;
  det.unread = false;
  syncBubbleAppearance(det);
  if (det.boxEl) {
   det.boxEl.classList.remove("hidden");
   clampFloatingBox(det.boxEl);
   host.windowManager?.bringToFront(det.boxEl);
   det.inputEl?.focus();
  }
  refreshChatViews(det.kinId, det.chatId);
 }

 function reattachChat(key, { silent = false } = {}) {
  const det = detachedChats.get(key);
  if (!det) return;
  detachedChats.delete(key);
  if (det.boxEl) {
   host.windowManager?.unregisterWindow(det.boxEl);
   det.boxEl.remove();
  }
  if (det.bubbleEl) {
   host.windowManager?.unregisterWindow(det.bubbleEl);
   det.bubbleEl.remove();
  }
  repositionBubbles();
  if (!silent && mountedEl && activeKinId === det.kinId && activeThreadId === det.chatId) {
   renderMainChatArea();
  }
  if (sidebarOpen) renderSidebarList();
 }

 async function detachChat(kinId, chatId) {
  const key = chatIndexKey(kinId, chatId);
  if (detachedChats.has(key)) {
   expandDetached(key);
   return;
  }
  if (detachedChats.size >= MAX_DETACHED) {
   host.showToast(`Maximum of ${MAX_DETACHED} detached chats reached. Reattach one first.`);
   return;
  }
  const isMobile = (window.innerWidth || 390) < 640;
  if (isMobile) {
   for (const [k, other] of detachedChats.entries()) {
    if (!other.minimized) minimizeDetached(k);
   }
  }

  const doc = await chatStore.loadChatDoc(kinId, chatId);
  const kinName = getKinName(kinId);
  const subjectKind = doc.subjectKind || doc.subject?.kind || (chatId === "main" ? "main" : "object");

  // Floating lean detached chat window
  const box = mk("aside", "kin-detached-box");
  const app = document.getElementById("app");
  const vw = app?.clientWidth || 390, vh = app?.clientHeight || 640;
  const bw = Math.min(340, vw - 20), bh = Math.min(380, vh - 110);
  const offset = detachedChats.size * 16;
  box.style.width = `${bw}px`;
  box.style.height = `${bh}px`;
  box.style.left = `${Math.max(8, Math.round((vw - bw) * 0.5 + offset - 16))}px`;
  box.style.top = `${Math.max(54, Math.round((vh - bh) * 0.5 + offset - 16))}px`;

  const head = mk("div", "kin-head kin-detached-head");
  const left = mk("div", "kin-head-left");
  const grip = mk("span", "drag-grip", "⋮⋮");
  const avatarBox = mk("div", "kin-avatar kin-avatar-sm");
  const titleWrap = mk("div", "kin-detached-title-wrap");
  titleWrap.append(mk("strong", null, `${subjectBadgeIcon(subjectKind)} ${doc.title || "Chat"}`), mk("div", "muted-small", kinName));
  left.append(grip, avatarBox, titleWrap);

  const headBtns = mk("div", "btn-row");
  const minBtn = mk("button", "icon-btn kin-sm-icon", "−");
  minBtn.type = "button"; minBtn.title = "Minimize to edge bubble";
  const reBtn = mk("button", "icon-btn kin-sm-icon", "↙");
  reBtn.type = "button"; reBtn.title = "Reattach to Kins window";
  headBtns.append(minBtn, reBtn);
  head.append(left, headBtns);

  const msgsWrap = mk("div", "kin-msgs-wrap");
  const floatDate = mk("div", "kin-float-date");
  floatDate.setAttribute("aria-hidden", "true");
  const msgsEl = mk("div", "kin-msgs kin-detached-msgs");
  msgsWrap.append(floatDate, msgsEl);
  const compose = mk("div", "kin-compose");
  const inp = mk("input", "input-dark input-compact");
  inp.type = "text"; inp.placeholder = `Message ${kinName}...`;
  const sendBtn = mk("button", "mini-btn accent", "Send");
  sendBtn.type = "button";
  compose.append(inp, sendBtn);

  const resizer = mk("div", "resize-grip");
  box.append(head, msgsWrap, compose, resizer);
  app.appendChild(box);

  // Minimized circular edge bubble
  const bubble = mk("button", "kin-bubble hidden");
  bubble.type = "button";
  bubble.title = `${kinName}: ${doc.title} (drag to move)`;
  const bAvatar = mk("div", "kin-bubble-avatar");
  const bBadge = mk("span", "kin-bubble-badge", subjectBadgeIcon(subjectKind));
  const bUnread = mk("span", "kin-bubble-unread hidden");
  bubble.append(bAvatar, bBadge, bUnread);
  app.appendChild(bubble);

  const detEntry = {
   key, kinId, chatId, title: doc.title, subjectKind,
   minimized: false, unread: false, side: "right", y: null, suppressClickUntil: 0,
   boxEl: box, boxAvatarEl: avatarBox, msgsEl, inputEl: inp, sendBtn,
   bubbleEl: bubble, bubbleAvatarEl: bAvatar, unreadEl: bUnread
  };
  detachedChats.set(key, detEntry);
  attachBubbleDrag(detEntry);

  host.makeDraggableResizable(box, head, resizer);
  host.windowManager?.registerWindow(box);
  host.windowManager?.registerWindow(bubble);
  host.windowManager?.bringToFront(box);

  ensureAvatar(kinId);
  renderAvatarInto(avatarBox, kinId);
  renderAvatarInto(bAvatar, kinId);
  renderMessagesInto(msgsEl, doc, kinId, chatId);

  minBtn.addEventListener("click", (ev) => { ev.stopPropagation(); minimizeDetached(key); });
  reBtn.addEventListener("click", (ev) => { ev.stopPropagation(); reattachChat(key); });
  bubble.addEventListener("click", (ev) => {
   ev.stopPropagation();
   if (Date.now() < (detEntry.suppressClickUntil || 0)) return;
   expandDetached(key);
  });
  sendBtn.addEventListener("click", () => sendChatMessage(kinId, chatId, inp, sendBtn));
  inp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); sendChatMessage(kinId, chatId, inp, sendBtn); } });

  suppressOutsideMinUntil = Date.now() + 260;
  await renderMainChatArea();
  if (sidebarOpen) renderSidebarList();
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
   host.showToast("Preparing chat export...");
   const { filename, body, count } = await chatStore.buildChatExport({
    scope,
    format,
    activeKinId,
    activeChatId: activeThreadId,
    kins
   });
   if (!count) { host.showToast("No chats found to export."); return; }
   const saveRes = await saveKinFile(filename, body);
   if (saveRes.ok) {
    host.showToast(`Exported ${filename}`);
   } else {
    host.showExportFallbackModal({ filename, content: body });
   }
  } catch (err) {
   host.showToast(`Export failed: ${err.message}`);
  }
 }

 function populateOptionsForm() {
  if (!mountedEl) return;
  const s = kinSettings;
  const ai = getAiAssistant(activeKinId);
  q("#opt-auto-actions").checked = s.autoApplyActions !== false;

  // Toggle AI Assistant vs. Kin-only Options sections
  q("#opt-sec-ai").classList.toggle("hidden", !ai);
  q("#opt-sec-summaries").classList.toggle("hidden", Boolean(ai));
  q("#opt-sec-rem-defaults").classList.toggle("hidden", Boolean(ai));
  q("#kin-opt-title").textContent = ai ? `${ai.name} Options` : "Integration Options";

  if (ai) {
   const cfg = s.assistants?.[ai.key] || { personality: ai.defaultPersonality, temperature: ai.defaultTemperature, maxTokens: ai.defaultMaxTokens, noReasoning: false };
   q("#opt-ai-about-summary").textContent = `About ${ai.name} & Limitations`;
   q("#opt-ai-about-text").textContent = ai.aboutText;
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
  q("#opt-sum-flash-tokens").value = String(s.summarization.flashMaxTokens ?? 4000);
  q("#opt-sum-mid-tokens").value = String(s.summarization.midMaxTokens ?? 6000);
  q("#opt-sum-flash-noreason").checked = s.summarization.flashNoReasoning !== false;
  q("#opt-sum-idle").value = String(s.summarization.inactivityMinutes);
  q("#opt-sum-msgs").value = String(s.summarization.checkpointMessages);
  q("#opt-sum-chars").value = String(s.summarization.checkpointChars);
  q("#opt-sum-ttl").value = String(s.summarization.ttlHours);
  q("#opt-sum-slots").value = String(s.summarization.maxSlotsPerKin);

  const ageSel = q("#opt-ret-age");
  if (s.retention.maxChatAgeDays === null) {
   ageSel.value = "unlimited";
  } else if (["30", "90", "180", "365"].includes(String(s.retention.maxChatAgeDays))) {
   ageSel.value = String(s.retention.maxChatAgeDays);
  } else {
   ageSel.value = "custom";
   q("#opt-ret-age-custom").value = String(s.retention.maxChatAgeDays);
  }
  q("#opt-ret-age-custom").classList.toggle("hidden", ageSel.value !== "custom");

  const bytesSel = q("#opt-ret-bytes");
  if (s.retention.maxStorageBytes === null) {
   bytesSel.value = "unlimited";
  } else if (["1048576", "2097152", "5242880", "10485760"].includes(String(s.retention.maxStorageBytes))) {
   bytesSel.value = String(s.retention.maxStorageBytes);
  } else {
   bytesSel.value = "custom";
   q("#opt-ret-bytes-custom").value = String(Math.max(1, Math.round(s.retention.maxStorageBytes / 1048576)));
  }
  q("#opt-ret-bytes-custom").classList.toggle("hidden", bytesSel.value !== "custom");
  q("#opt-ret-unlimited-warn").classList.toggle("hidden", ageSel.value !== "unlimited" && bytesSel.value !== "unlimited");

  q("#opt-rem-delivery").value = s.reminderDefaults?.delivery || "soon";
  q("#opt-rem-light").checked = s.reminderDefaults?.useLightSettings !== false;
  optionsDirty = false;
  const optBody = q("#kin-options-body");
  if (optBody) optBody.scrollTop = 0;
 }

 function setStatusBadge(el, state, text = "", timerKey = "opt") {
  if (!el) return;
  if (statusTimers.has(timerKey)) {
   clearTimeout(statusTimers.get(timerKey));
   statusTimers.delete(timerKey);
  }
  el.textContent = text;
  el.classList.remove("is-saving", "is-saved", "is-error");
  if (state === "saving") el.classList.add("is-saving");
  else if (state === "saved") {
   el.classList.add("is-saved");
   const t = setTimeout(() => {
    statusTimers.delete(timerKey);
    if (el.classList.contains("is-saved")) {
     el.textContent = "";
     el.classList.remove("is-saved");
    }
   }, 2500);
   statusTimers.set(timerKey, t);
  } else if (state === "error") el.classList.add("is-error");
 }

 function collectOptionsFromForm(targetKinId = activeKinId) {
  const ageSel = q("#opt-ret-age").value;
  const maxChatAgeDays = ageSel === "unlimited" ? null : ageSel === "custom" ? Number(q("#opt-ret-age-custom").value) || 90 : Number(ageSel);
  const bytesSel = q("#opt-ret-bytes").value;
  const maxStorageBytes = bytesSel === "unlimited" ? null : bytesSel === "custom" ? (Number(q("#opt-ret-bytes-custom").value) || 2) * 1048576 : Number(bytesSel);
  const ai = getAiAssistant(targetKinId);
  const nextAssistants = {
   sky_assistant: { ...(kinSettings.assistants?.sky_assistant || {}) },
   sky_expert: { ...(kinSettings.assistants?.sky_expert || {}) }
  };
  if (ai) {
   nextAssistants[ai.key] = {
    personality: q("#opt-ai-personality").value.trim() || ai.defaultPersonality,
    temperature: Number(q("#opt-ai-temp").value),
    maxTokens: Number(q("#opt-ai-max-tokens").value),
    ...(ai.model === "kin/flash" ? { noReasoning: q("#opt-ai-noreason").checked } : {})
   };
  }
  return {
   version: 1,
   autoApplyActions: q("#opt-auto-actions").checked,
   lastSelectedId: activeKinId || kinSettings.lastSelectedId || null,
   assistants: nextAssistants,
   summarization: {
    enabled: q("#opt-sum-enabled").checked,
    model: q("#opt-sum-model").value === "kin/mid" ? "kin/mid" : "kin/flash",
    flashMaxTokens: Number(q("#opt-sum-flash-tokens").value),
    midMaxTokens: Number(q("#opt-sum-mid-tokens").value),
    flashNoReasoning: q("#opt-sum-flash-noreason").checked,
    inactivityMinutes: Number(q("#opt-sum-idle").value),
    checkpointMessages: Number(q("#opt-sum-msgs").value),
    checkpointChars: Number(q("#opt-sum-chars").value),
    ttlHours: Number(q("#opt-sum-ttl").value),
    maxSlotsPerKin: Number(q("#opt-sum-slots").value)
   },
   retention: { maxChatAgeDays, maxStorageBytes },
   reminderDefaults: {
    delivery: q("#opt-rem-delivery").value,
    useLightSettings: q("#opt-rem-light").checked
   }
  };
 }

 async function triggerAutoSaveOptions({ targetKinId = activeKinId, force = false } = {}) {
  if (!mountedEl) return;
  if (!force && !optionsDirty) return;
  if (optionsSaveInFlight) {
   optionsSavePending = true;
   optionsPendingKinId = targetKinId;
   return;
  }
  const statusEl = q("#kin-opt-save-status");
  const payload = collectOptionsFromForm(targetKinId);
  optionsDirty = false;
  optionsSaveInFlight = true;
  setStatusBadge(statusEl, "saving", "Saving...", "opt");
  try {
   kinSettings = await saveKinSettingsSafe(payload);
   setStatusBadge(statusEl, "saved", "Saved!", "opt");
  } catch (err) {
   optionsDirty = true;
   setStatusBadge(statusEl, "error", "Save failed", "opt");
   host.showToast(`Could not save options: ${err.message}`);
  } finally {
   optionsSaveInFlight = false;
   if (optionsSavePending) {
    const nextKinId = optionsPendingKinId || activeKinId;
    optionsSavePending = false;
    optionsPendingKinId = null;
    triggerAutoSaveOptions({ targetKinId: nextKinId, force: true });
   }
  }
 }

 function flushPendingOptionsSave(targetKinId = activeKinId) {
  if (mountedEl && inOptionsView && optionsDirty) {
   return triggerAutoSaveOptions({ targetKinId, force: true });
  }
  return Promise.resolve();
 }

 function setOptionsView(open) {
  const next = Boolean(open);
  if (!next && inOptionsView) flushPendingOptionsSave(activeKinId);
  inOptionsView = next;
  if (!mountedEl) return;
  q("#kin-main-tabs").classList.toggle("hidden", inOptionsView);
  q("#kin-body-wrap").classList.toggle("hidden", inOptionsView);
  q("#kin-options-pane").classList.toggle("hidden", !inOptionsView);
  if (inOptionsView) {
   setStatusBadge(q("#kin-opt-save-status"), "idle", "", "opt");
   populateOptionsForm();
  }
 }

  /* DOM Mount, Main Chat Area, & Loading State                               */
 
 function mountDom() {
  if (mountedEl) return mountedEl;
  const el = document.createElement("aside");
  el.id = "kin-panel";
  el.className = "kin-sheet anim-panel";
  el.setAttribute("aria-hidden", "true");
  el.inert = true;
  el.innerHTML = `
   <div id="kin-drag-handle" class="kin-head" title="Drag to move">
    <div class="kin-head-left">
     <span class="drag-grip" aria-hidden="true">⋮⋮</span>
     <div id="kin-avatar-box" class="kin-avatar">K</div>
     <select id="kin-select" class="input-dark input-compact" style="max-width:170px;"></select>
    </div>
    <div class="btn-row" style="flex-wrap:nowrap;">
     <button id="btn-kin-options" type="button" class="icon-btn" title="Options" aria-label="Options">⚙</button>
     <button id="close-kin-panel" type="button" class="icon-btn" title="Close" aria-label="Close Companion">✕</button>
    </div>
   </div>
   <div class="kin-content-shell">
    <div id="kin-loading-overlay" class="kin-loading-overlay hidden">
     <span class="vis-spinner"></span>
     <span id="kin-loading-text" class="muted-small">Loading Companion...</span>
    </div>
    <div id="kin-error-banner" class="kin-err-banner hidden">
     <span id="kin-error-text"></span>
     <button id="btn-kin-retry-load" type="button" class="mini-btn accent">Retry</button>
    </div>
    <div id="kin-main-tabs" class="tab-bar">
     <button id="tab-kin-messages" type="button" class="tab-btn active">Messages</button>
     <button id="tab-kin-reminders" type="button" class="tab-btn">Reminders</button>
    </div>
   <div id="kin-body-wrap" class="kin-body">
    <div id="kin-messages-pane" class="kin-pane kin-pane-rel">
     <div class="kin-toolbar">
      <button id="btn-kin-switcher" type="button" class="mini-btn kin-switcher-btn" title="Open chats sidebar">
       <span>☰</span><span id="kin-switcher-label" class="kin-switcher-label">Main Chat</span><span>▾</span>
      </button>
      <button id="btn-kin-detach" type="button" class="mini-btn" title="Detach chat into floating window">⧉ Detach</button>
      <div class="kin-export-wrap">
       <button id="btn-kin-export" type="button" class="mini-btn" title="Export chats">⬇ Export</button>
       <div id="kin-export-menu" class="kin-export-menu hidden">
        <div class="muted-small" style="padding:2px 6px;">This Chat</div>
        <button type="button" data-exp="single:txt">TXT Transcript</button>
        <button type="button" data-exp="single:json">JSON Data</button>
        <div class="muted-small" style="padding:4px 6px 2px;">All for Active Kin</div>
        <button type="button" data-exp="kin:txt">Kin Chats (TXT)</button>
        <button type="button" data-exp="kin:json">Kin Chats (JSON)</button>
        <div class="muted-small" style="padding:4px 6px 2px;">All Kins</div>
        <button type="button" data-exp="all:txt">All Kins (TXT)</button>
        <button type="button" data-exp="all:json">All Kins (JSON)</button>
       </div>
      </div>
     </div>
     <div id="kin-detached-placeholder" class="kin-detached-placeholder hidden">
      <div class="muted-small">This chat is currently detached in a floating window.</div>
      <div class="btn-row" style="justify-content:center;">
       <button id="btn-kin-reattach-cur" type="button" class="mini-btn accent">↙ Reattach Chat</button>
       <button id="btn-kin-focus-cur" type="button" class="mini-btn">Focus Window</button>
      </div>
     </div>
     <div id="kin-msg-wrap" class="kin-msgs-wrap">
      <div class="kin-float-date" aria-hidden="true"></div>
      <div id="kin-msg-list" class="kin-msgs"></div>
     </div>
     <div id="kin-compose-row" class="kin-compose">
      <input id="kin-chat-input" type="text" class="input-dark" placeholder="Ask your Kin about tonight's sky..." />
      <button id="btn-kin-send" type="button" class="mini-btn accent">Send</button>
     </div>
     <div id="kin-sidebar-backdrop" class="kin-sidebar-backdrop hidden"></div>
     <div id="kin-sidebar" class="kin-sidebar">
      <div class="kin-sb-head">
       <strong>Chats</strong>
       <span id="kin-sb-status" class="kin-opt-status" aria-live="polite"></span>
       <button id="btn-kin-bulk-mode" type="button" class="mini-btn">Select / Delete</button>
       <button id="btn-kin-sb-close" type="button" class="mini-btn">✕</button>
      </div>
      <input id="kin-sidebar-search" type="text" class="input-dark input-compact" placeholder="Search chats..." />
      <div id="kin-bulk-bar" class="kin-bulk-bar hidden">
       <label class="toggle"><input id="chk-kin-check-all" type="checkbox" /><span>Check all</span></label>
       <button id="btn-kin-bulk-delete" type="button" class="mini-btn danger">Delete (0)</button>
      </div>
      <div id="kin-sidebar-list" class="list-stack kin-sb-list"></div>
     </div>
    </div>
    <div id="kin-reminders-pane" class="kin-pane hidden"></div>
   </div>
   <div id="kin-options-pane" class="kin-pane kin-options-pane hidden">
    <div class="kin-opt-head">
     <button id="btn-kin-opt-back" type="button" class="mini-btn">← Back</button>
     <strong id="kin-opt-title" style="font-size:13px;">Integration Options</strong>
     <span id="kin-opt-save-status" class="kin-opt-status" aria-live="polite"></span>
    </div>
    <div id="kin-options-body" class="kin-opt-body">
    <section id="opt-sec-ai" class="card hidden">
     <h3>Assistant Personality &amp; Creativity</h3>
     <details id="opt-ai-about-details" class="kin-ai-info mb-8">
      <summary id="opt-ai-about-summary">About this Assistant &amp; Limitations</summary>
      <p id="opt-ai-about-text" class="muted-small" style="margin:6px 0 0;line-height:1.45;"></p>
     </details>
     <label class="muted-small" for="opt-ai-personality" style="display:block;margin-bottom:4px;">Personality</label>
     <textarea id="opt-ai-personality" rows="3" maxlength="800" class="input-dark mb-8" style="width:100%;resize:vertical;font-family:inherit;"></textarea>
     <div class="coord-row mb-8" style="align-items:center;justify-content:space-between;">
      <label class="muted-small" for="opt-ai-temp">Temperature: <strong id="opt-ai-temp-val">0.65</strong></label>
      <button id="btn-opt-ai-reset" type="button" class="mini-btn">Reset to default</button>
     </div>
     <input id="opt-ai-temp" type="range" min="0" max="1.2" step="0.05" value="0.65" class="slider mb-8" />
     <div class="coord-row mb-8">
      <label class="kin-opt-field"><span class="muted-small">Max tokens (500–16000)</span><input id="opt-ai-max-tokens" type="number" min="500" max="16000" step="250" class="input-dark input-compact" /></label>
     </div>
     <div id="opt-ai-noreason-wrap" class="hidden">
      <label class="toggle"><input id="opt-ai-noreason" type="checkbox" /> Disable reasoning (faster / cheaper)</label>
     </div>
    </section>
    <section class="card">
     <h3>Behavior</h3>
     <label class="toggle"><input id="opt-auto-actions" type="checkbox" checked /> Auto-apply map actions (slew, select, time, filters)</label>
    </section>
    <section id="opt-sec-summaries" class="card">
     <h3>AI Chat Memory Summaries (kin tell)</h3>
     <div class="mb-8" style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:rgba(255,255,255,0.03);">
      <label class="toggle" style="font-weight:600;margin-bottom:6px;"><input id="opt-sum-enabled" type="checkbox" checked /> Enable automatic chat summaries</label>
      <div id="opt-sum-credit-warn" class="kin-warn" style="margin:0;">Automatic chat summarization runs in the background and uses AI credits. You can turn it off at any time above.</div>
     </div>
     <div class="coord-row mb-8">
      <label class="kin-opt-field"><span class="muted-small">Summary model</span><select id="opt-sum-model" class="input-dark input-compact"><option value="kin/flash">kin/flash (Fast / Default)</option><option value="kin/mid">kin/mid (Higher quality)</option></select></label>
     </div>
     <label class="toggle mb-8"><input id="opt-sum-flash-noreason" type="checkbox" checked /> Disable reasoning on kin/flash (faster / cheaper)</label>
     <div class="coord-row mb-8">
      <label class="kin-opt-field"><span class="muted-small">Flash max tokens</span><input id="opt-sum-flash-tokens" type="number" min="500" max="16000" step="250" class="input-dark input-compact" /></label>
      <label class="kin-opt-field"><span class="muted-small">Mid max tokens</span><input id="opt-sum-mid-tokens" type="number" min="500" max="16000" step="250" class="input-dark input-compact" /></label>
     </div>
     <div class="coord-row mb-8">
      <label class="kin-opt-field"><span class="muted-small">Inactivity (min)</span><input id="opt-sum-idle" type="number" min="1" max="240" class="input-dark input-compact" /></label>
      <label class="kin-opt-field"><span class="muted-small">Checkpoint msgs</span><input id="opt-sum-msgs" type="number" min="2" max="200" class="input-dark input-compact" /></label>
     </div>
     <div class="coord-row mb-8">
      <label class="kin-opt-field"><span class="muted-small">Checkpoint chars</span><input id="opt-sum-chars" type="number" min="500" max="40000" step="250" class="input-dark input-compact" /></label>
      <label class="kin-opt-field"><span class="muted-small">TTL hours (1-168)</span><input id="opt-sum-ttl" type="number" min="1" max="168" class="input-dark input-compact" /></label>
     </div>
     <label class="kin-opt-field"><span class="muted-small">Max summary slots per Kin (1-10)</span><input id="opt-sum-slots" type="number" min="1" max="10" class="input-dark input-compact" /></label>
    </section>
    <section class="card">
     <h3>Chat Retention &amp; Storage</h3>
     <div class="coord-row mb-8">
      <select id="opt-ret-age" class="input-dark input-compact">
       <option value="30">Max Age: 30 days</option>
       <option value="90">Max Age: 90 days</option>
       <option value="180">Max Age: 180 days</option>
       <option value="365">Max Age: 1 year</option>
       <option value="custom">Custom days...</option>
       <option value="unlimited">Unlimited</option>
      </select>
      <input id="opt-ret-age-custom" type="number" min="1" max="3650" placeholder="Days" class="input-dark input-compact hidden" style="max-width:85px;" />
     </div>
     <div class="coord-row mb-8">
      <select id="opt-ret-bytes" class="input-dark input-compact">
       <option value="1048576">Max Storage: 1 MB</option>
       <option value="2097152">Max Storage: 2 MB</option>
       <option value="5242880">Max Storage: 5 MB</option>
       <option value="10485760">Max Storage: 10 MB</option>
       <option value="custom">Custom MB...</option>
       <option value="unlimited">Unlimited</option>
      </select>
      <input id="opt-ret-bytes-custom" type="number" min="1" max="100" placeholder="MB" class="input-dark input-compact hidden" style="max-width:85px;" />
     </div>
     <div id="opt-ret-unlimited-warn" class="kin-warn hidden">Unlimited chat retention/storage keeps all transcripts indefinitely and may increase Kindroid credit usage.</div>
    </section>
    <section id="opt-sec-rem-defaults" class="card">
     <h3>Reminder Defaults &amp; History</h3>
     <div class="coord-row mb-8">
      <select id="opt-rem-delivery" class="input-dark input-compact">
       <option value="soon">Default: Within ~1h</option>
       <option value="now">Default: Exact time (1-on-1)</option>
       <option value="memory">Default: Memory only</option>
      </select>
      <label class="toggle"><input id="opt-rem-light" type="checkbox" checked /> Filter by lights/weather</label>
     </div>
    </section>
    <section class="card">
     <h3>Chat Data &amp; Export</h3>
     <div class="btn-row">
      <button id="btn-opt-export-txt" type="button" class="mini-btn">Export All (TXT)</button>
      <button id="btn-opt-export-json" type="button" class="mini-btn">Export All (JSON)</button>
      <button id="btn-kin-clear-one" type="button" class="mini-btn danger">Clear This Chat</button>
      <button id="btn-kin-clear-all" type="button" class="mini-btn danger">Clear All History</button>
     </div>
    </section>
    </div>
   </div>
   </div>
   <div id="kin-resize-handle" class="resize-grip" title="Drag corner to resize" aria-label="Resize Companion"></div>
  `;
  document.getElementById("app").appendChild(el);
  mountedEl = el;
  host.makeDraggableResizable(el, q("#kin-drag-handle"), q("#kin-resize-handle"));
  host.windowManager?.registerWindow(el);

  remindersUi = createRemindersUi({
   container: q("#kin-reminders-pane"),
   host,
   getActiveKin,
   getKins: () => kins.slice(),
   getAvatarUrl: (id) => avatarsByKin.get(id) || null,
   ensureAvatar,
   isActiveAiAssistant: () => isAiAssistantId(activeKinId),
   getKinSettings: () => kinSettings,
   onRemindersUpdated: (list) => { cachedReminders = Array.isArray(list) ? list.slice() : []; }
  });
  bindPanelEvents();
  return el;
 }

 function setLoading(on, text = "Loading Kin Companion...") {
  loadingInitial = Boolean(on);
  if (!mountedEl) return;
  q("#kin-loading-overlay").classList.toggle("hidden", !on);
  q("#kin-loading-text").textContent = text;
 }

 function switchTab(tab) {
  activeTab = tab;
  if (!mountedEl) return;
  setOptionsView(false);
  q("#tab-kin-messages").classList.toggle("active", tab === "messages");
  q("#tab-kin-reminders").classList.toggle("active", tab === "reminders");
  q("#kin-messages-pane").classList.toggle("hidden", tab !== "messages");
  q("#kin-reminders-pane").classList.toggle("hidden", tab !== "reminders");
  if (tab === "reminders") {
   host.ensureCitiesLoaded?.();
   remindersUi?.syncDestinations();
   remindersUi?.loadAndRender();
  } else {
   renderMainChatArea();
  }
 }

 async function renderMainChatArea() {
  if (!mountedEl || !activeKinId) return;
  q("#kin-error-banner").classList.toggle("hidden", !globalError);
  if (globalError) q("#kin-error-text").textContent = globalError;

  const key = chatIndexKey(activeKinId, activeThreadId);
  const meta = chatStore.getIndexMeta(activeKinId, activeThreadId);
  let doc = null;
  try {
   doc = await chatStore.loadChatDoc(activeKinId, activeThreadId);
   globalError = null;
   q("#kin-error-banner").classList.add("hidden");
  } catch (err) {
   globalError = err instanceof StorageReadError ? `${err.message}. Existing chat was not overwritten.` : err.message;
   q("#kin-error-text").textContent = globalError;
   q("#kin-error-banner").classList.remove("hidden");
   return;
  }

  q("#kin-switcher-label").textContent = doc?.title || meta?.title || (activeThreadId === "main" ? "Main Chat" : activeThreadId);
  const isDetached = detachedChats.has(key);
  q("#kin-detached-placeholder").classList.toggle("hidden", !isDetached);
  q("#kin-msg-wrap")?.classList.toggle("hidden", isDetached);
  q("#kin-compose-row").classList.toggle("hidden", isDetached);
  q("#btn-kin-detach").disabled = isDetached;

  if (!isDetached) {
   renderMessagesInto(q("#kin-msg-list"), doc, activeKinId, activeThreadId);
  }
 }

 async function hydrateAndRenderPanel() {
  mountDom();
  globalError = null;
  try {
   kinSettings = await loadKinSettingsSafe();
   await chatStore.ensureIndexLoaded();
  } catch (err) {
   globalError = `${err.message}. Tap Retry to reload without losing saved data.`;
  }
  activeKinId = resolvePreferredSelectionId(activeKinId);
  const sel = q("#kin-select");
  sel.replaceChildren();
  if (kins.length) {
   const ogKins = document.createElement("optgroup");
   ogKins.label = "Your Kins";
   for (const k of kins) ogKins.appendChild(mkOpt(k.id, k.name));
   sel.appendChild(ogKins);
  }
  const ogAi = document.createElement("optgroup");
  ogAi.label = "AI Assistants";
  for (const a of AI_ASSISTANTS) ogAi.appendChild(mkOpt(a.id, a.name));
  sel.appendChild(ogAi);
  if (activeKinId) sel.value = activeKinId;
  renderAvatarInto(q("#kin-avatar-box"), activeKinId);
  const inp = q("#kin-chat-input");
  if (inp) inp.placeholder = `Ask ${getKinName(activeKinId)} about tonight's sky...`;
  try {
   if (activeKinId) await chatStore.loadChatDoc(activeKinId, activeThreadId);
  } catch (err) {
   globalError = `${err.message}. Tap Retry to reload without losing saved data.`;
  }
  remindersUi?.syncDestinations();
  if (activeTab === "reminders") await remindersUi?.loadAndRender();
  else await renderMainChatArea();
  if (inOptionsView) populateOptionsForm();
 }

 function bindPanelEvents() {
  q("#close-kin-panel").addEventListener("click", () => {
   flushPendingOptionsSave(activeKinId);
   host.setPanelOpen(mountedEl, false);
  });
  q("#btn-kin-options").addEventListener("click", () => setOptionsView(!inOptionsView));
  q("#btn-kin-opt-back").addEventListener("click", () => setOptionsView(false));
  q("#btn-kin-retry-load").addEventListener("click", async () => {
   setLoading(true, "Retrying storage read...");
   try { await hydrateAndRenderPanel(); } finally { setLoading(false); }
  });

  q("#tab-kin-messages").addEventListener("click", () => switchTab("messages"));
  q("#tab-kin-reminders").addEventListener("click", () => switchTab("reminders"));
  q("#kin-select").addEventListener("change", async (e) => {
   const prevKinId = activeKinId;
   if (inOptionsView && optionsDirty) await flushPendingOptionsSave(prevKinId);
   activeKinId = e.target.value;
   activeThreadId = "main";
   selectedDeleteKeys.clear();
   setSidebarOpen(false);
   kinSettings = { ...kinSettings, lastSelectedId: activeKinId };
   saveKinSettingsSafe(kinSettings).catch(() => {});
   await ensureAvatar(activeKinId);
   await hydrateAndRenderPanel();
  });
  q("#opt-ai-temp").addEventListener("input", (e) => {
   q("#opt-ai-temp-val").textContent = Number(e.target.value).toFixed(2);
   optionsDirty = true;
  });
  q("#opt-ai-temp").addEventListener("change", () => {
   optionsDirty = true;
   triggerAutoSaveOptions();
  });
  q("#btn-opt-ai-reset").addEventListener("click", () => {
   const ai = getAiAssistant(activeKinId);
   if (!ai) return;
   q("#opt-ai-personality").value = ai.defaultPersonality;
   q("#opt-ai-temp").value = String(ai.defaultTemperature);
   q("#opt-ai-temp-val").textContent = Number(ai.defaultTemperature).toFixed(2);
   q("#opt-ai-max-tokens").value = String(ai.defaultMaxTokens);
   q("#opt-ai-noreason").checked = false;
   optionsDirty = true;
   triggerAutoSaveOptions();
  });

  q("#btn-kin-switcher").addEventListener("click", () => setSidebarOpen(!sidebarOpen));
  q("#btn-kin-sb-close").addEventListener("click", () => setSidebarOpen(false));
  q("#kin-sidebar-backdrop").addEventListener("click", () => setSidebarOpen(false));
  q("#kin-sidebar-search").addEventListener("input", () => { sidebarLimit = SIDEBAR_PAGE_SIZE; renderSidebarList(); });

  const sbList = q("#kin-sidebar-list");
  sbList.addEventListener("scroll", () => {
   if (sbList.scrollTop + sbList.clientHeight >= sbList.scrollHeight - 24) {
    const { hasMore } = chatStore.listChatsForKin(activeKinId, { search: q("#kin-sidebar-search").value, limit: sidebarLimit });
    if (hasMore) { sidebarLimit += SIDEBAR_PAGE_SIZE; renderSidebarList(); }
   }
  });

  q("#btn-kin-bulk-mode").addEventListener("click", () => {
   bulkDeleteMode = !bulkDeleteMode;
   selectedDeleteKeys.clear();
   renderSidebarList();
  });

  q("#chk-kin-check-all").addEventListener("change", (e) => {
   const searchVal = q("#kin-sidebar-search").value;
   const { allFilteredKeys } = chatStore.listChatsForKin(activeKinId, { search: searchVal, offset: 0, limit: 9999 });
   if (e.target.checked) { for (const k of allFilteredKeys) selectedDeleteKeys.add(k); }
   else { for (const k of allFilteredKeys) selectedDeleteKeys.delete(k); }
   renderSidebarList();
  });

  q("#btn-kin-bulk-delete").addEventListener("click", async () => {
   if (sidebarDeleting) return;
   const searchVal = q("#kin-sidebar-search").value;
   const { allFilteredKeys } = chatStore.listChatsForKin(activeKinId, { search: searchVal, offset: 0, limit: 9999 });
   const targets = allFilteredKeys.filter((k) => selectedDeleteKeys.has(k));
   if (!targets.length) return;
   const ok = await host.showConfirmDialog({
    title: "Delete Selected Chats",
    message: `Permanently delete ${targets.length} selected chat${targets.length === 1 ? "" : "s"} and retract any associated Kin memory summaries?`,
    confirmLabel: `Delete ${targets.length}`,
    danger: true
   });
   if (!ok) return;
   sidebarDeleting = true;
   setStatusBadge(q("#kin-sb-status"), "saving", "Deleting...", "sb");
   renderSidebarList();
   try {
    for (const k of targets) reattachChat(k, { silent: true });
    await chatStore.deleteChats(targets);
    selectedDeleteKeys.clear();
    bulkDeleteMode = false;
    if (activeThreadId !== "main" && targets.includes(chatIndexKey(activeKinId, activeThreadId))) {
     activeThreadId = "main";
    }
    setStatusBadge(q("#kin-sb-status"), "saved", "Deleted!", "sb");
    await renderMainChatArea();
   } catch (err) {
    setStatusBadge(q("#kin-sb-status"), "error", "Delete failed", "sb");
    host.showToast(`Delete failed: ${err.message}`);
   } finally {
    sidebarDeleting = false;
    renderSidebarList();
   }
  });

  q("#btn-kin-detach").addEventListener("click", () => {
   if (activeKinId) detachChat(activeKinId, activeThreadId);
  });
  q("#btn-kin-reattach-cur").addEventListener("click", () => {
   if (activeKinId) reattachChat(chatIndexKey(activeKinId, activeThreadId));
  });
  q("#btn-kin-focus-cur").addEventListener("click", () => {
   if (activeKinId) expandDetached(chatIndexKey(activeKinId, activeThreadId));
  });

  q("#btn-kin-export").addEventListener("click", (ev) => {
   ev.stopPropagation();
   q("#kin-export-menu").classList.toggle("hidden");
  });
  q("#kin-export-menu").addEventListener("click", (ev) => {
   const btn = ev.target.closest("button[data-exp]");
   if (!btn) return;
   const [scope, fmt] = btn.dataset.exp.split(":");
   runExport(scope, fmt);
  });
  mountedEl.addEventListener("click", (ev) => {
   if (!ev.target.closest(".kin-export-wrap")) q("#kin-export-menu")?.classList.add("hidden");
  });

  q("#btn-kin-send").addEventListener("click", () => sendChatMessage(activeKinId, activeThreadId, q("#kin-chat-input"), q("#btn-kin-send")));
  q("#kin-chat-input").addEventListener("keydown", (e) => {
   if (e.key === "Enter") { e.preventDefault(); sendChatMessage(activeKinId, activeThreadId, q("#kin-chat-input"), q("#btn-kin-send")); }
  });

  // Integration Options controls (auto-save on change / blur / Enter)
  for (const id of ["#opt-ret-age", "#opt-ret-bytes"]) {
   q(id).addEventListener("change", () => {
    q("#opt-ret-age-custom").classList.toggle("hidden", q("#opt-ret-age").value !== "custom");
    q("#opt-ret-bytes-custom").classList.toggle("hidden", q("#opt-ret-bytes").value !== "custom");
    q("#opt-ret-unlimited-warn").classList.toggle("hidden", q("#opt-ret-age").value !== "unlimited" && q("#opt-ret-bytes").value !== "unlimited");
    optionsDirty = true;
    triggerAutoSaveOptions();
   });
  }
  for (const id of ["#opt-auto-actions", "#opt-ai-noreason", "#opt-sum-enabled", "#opt-sum-model", "#opt-sum-flash-noreason", "#opt-rem-delivery", "#opt-rem-light"]) {
   q(id).addEventListener("change", () => {
    optionsDirty = true;
    triggerAutoSaveOptions();
   });
  }
  const textNumIds = ["#opt-ai-personality", "#opt-ai-max-tokens", "#opt-sum-flash-tokens", "#opt-sum-mid-tokens", "#opt-sum-idle", "#opt-sum-msgs", "#opt-sum-chars", "#opt-sum-ttl", "#opt-sum-slots", "#opt-ret-age-custom", "#opt-ret-bytes-custom"];
  for (const id of textNumIds) {
   const el = q(id);
   if (!el) continue;
   el.addEventListener("input", () => { optionsDirty = true; });
   el.addEventListener("blur", () => { flushPendingOptionsSave(activeKinId); });
   if (el.tagName === "INPUT") {
    el.addEventListener("keydown", (ev) => {
     if (ev.key === "Enter") { ev.preventDefault(); el.blur(); }
    });
   }
  }
  if (typeof window !== "undefined") {
   window.addEventListener("pagehide", () => flushPendingOptionsSave(activeKinId));
  }
  if (typeof document !== "undefined") {
   document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPendingOptionsSave(activeKinId);
   });
  }
  q("#btn-opt-export-txt").addEventListener("click", () => runExport("all", "txt"));
  q("#btn-opt-export-json").addEventListener("click", () => runExport("all", "json"));

  q("#btn-kin-clear-one").addEventListener("click", async () => {
   if (!activeKinId) return;
   const kinName = getKinName(activeKinId);
   const ok = await host.showConfirmDialog({
    title: `Clear ${kinName} History`,
    message: `Delete all object/event chats and clear Main Chat messages for ${kinName}?`,
    confirmLabel: "Clear Kin History",
    danger: true
   });
   if (!ok) return;
   const btnOne = q("#btn-kin-clear-one"), btnAll = q("#btn-kin-clear-all");
   btnOne.disabled = true; btnAll.disabled = true;
   setStatusBadge(q("#kin-opt-save-status"), "saving", "Deleting...", "opt");
   try {
    for (const k of [...detachedChats.keys()]) if (k.startsWith(`${activeKinId}::`)) reattachChat(k, { silent: true });
    await chatStore.clearKinChats(activeKinId);
    activeThreadId = "main";
    await renderMainChatArea();
    setStatusBadge(q("#kin-opt-save-status"), "saved", "Deleted!", "opt");
   } catch (err) {
    setStatusBadge(q("#kin-opt-save-status"), "error", "Delete failed", "opt");
    host.showToast(`Clear failed: ${err.message}`);
   } finally {
    btnOne.disabled = false; btnAll.disabled = false;
   }
  });

  q("#btn-kin-clear-all").addEventListener("click", async () => {
   const ok = await host.showConfirmDialog({
    title: "Clear All Kins History",
    message: "Permanently delete all Stargazer chats across every connected Kin?",
    confirmLabel: "Clear All Kins",
    danger: true
   });
   if (!ok) return;
   const btnOne = q("#btn-kin-clear-one"), btnAll = q("#btn-kin-clear-all");
   btnOne.disabled = true; btnAll.disabled = true;
   setStatusBadge(q("#kin-opt-save-status"), "saving", "Deleting...", "opt");
   try {
    for (const k of [...detachedChats.keys()]) reattachChat(k, { silent: true });
    const allEntities = [...kins, ...AI_ASSISTANTS.map((a) => ({ id: a.id, name: a.name }))];
    await chatStore.clearAllChats(allEntities);
    activeThreadId = "main";
    await renderMainChatArea();
    setStatusBadge(q("#kin-opt-save-status"), "saved", "Deleted!", "opt");
   } catch (err) {
    setStatusBadge(q("#kin-opt-save-status"), "error", "Delete failed", "opt");
    host.showToast(`Clear failed: ${err.message}`);
   } finally {
    btnOne.disabled = false; btnAll.disabled = false;
   }
  });
 }

 async function refreshRemindersCache() {
  if (!isEmbeddedInKindroid()) return;
  try {
   const res = await readKinJson(REMINDERS_PATH);
   if (res.ok) cachedReminders = Array.isArray(res.data?.reminders) ? res.data.reminders : [];
  } catch {}
 }

 /**
  * Return up to 5 active reminders in compact form for `buildCondensedSkyContext()`.
  * @returns {Array<{id: string, title: string, nextEventIso: string|null}>} Compact active reminders list.
  */
 function getActiveRemindersSummary() {
  const src = remindersUi?.getReminders?.() || cachedReminders;
  const nowMs = Date.now();
  return src
   .filter((r) => {
    if (!r || r.enabled === false || r.status === "expired") return false;
    if (r.recurrence === "once" && Number(r.firedCount || 0) >= 1 && !r.enabled) return false;
    if (r.recurrence === "until_date" && r.untilIso) {
     const u = String(r.untilIso).trim();
     const uMs = /^\d{4}-\d{2}-\d{2}$/.test(u) ? Date.parse(`${u}T23:59:59.999Z`) : Date.parse(u);
     if (Number.isFinite(uMs) && uMs < nowMs) return false;
    }
    return true;
   })
   .slice(0, 5)
   .map((r) => ({ id: r.id, title: r.title || r.targetQuery || r.eventQuery || r.triggerType, nextEventIso: r.nextEventIso || null }));
 }

 /**
  * Execute an in-screen Kin `manage_reminder` action (`create` or `cancel`), sync backend schedules, and refresh UI.
  * @param {object} act Sanitized `manage_reminder` action payload.
  * @returns {Promise<void>}
  */
 async function applyReminderAction(act) {
  if (!act || (act.mode !== "create" && act.mode !== "cancel")) return;
  const res = isEmbeddedInKindroid() ? await readKinJson(REMINDERS_PATH) : { ok: true, data: { reminders: cachedReminders } };
  if (!res.ok) {
   host.showToast(`Could not load reminders: ${res.error || "read error"}`);
   return;
  }
  const list = Array.isArray(res.data?.reminders) ? res.data.reminders.slice() : [];
  if (act.mode === "cancel") {
   const idRaw = String(act.id || "").trim();
   const qNorm = normalizeSearchText(act.query || act.title || "");
   const inKinScope = (r) => !activeKinId || !r.kinId || r.kinId === activeKinId;
   let idx = idRaw ? list.findIndex((r) => r.id === idRaw && inKinScope(r)) : -1;
   if (idx < 0 && qNorm) {
    idx = list.findIndex((r) => inKinScope(r) && [r.title, r.targetQuery, r.eventQuery, ...(r.targets || []).map((t) => t.name || t.query)].filter(Boolean).map(normalizeSearchText).some((h) => h.includes(qNorm)));
   }
   if (idx < 0) { host.showToast("No matching reminder found to cancel."); return; }
   const [removed] = list.splice(idx, 1);
   if (isEmbeddedInKindroid()) {
    const wrote = await writeKinFile(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders: list });
    if (!wrote) { host.showToast("Failed to save reminder cancellation."); return; }
    cachedReminders = list;
    await submitMailboxJob("kin_reminders_sync", {});
   } else {
    cachedReminders = list;
   }
   await remindersUi?.refreshIfMounted?.();
   host.showToast(`Cancelled reminder: ${removed.title || removed.targetQuery || removed.eventQuery || removed.id}`);
   return { reminderUndo: { mode: "restore", reminder: removed } };
  }

  if (list.length >= 100) { host.showToast("Reminder limit (100) reached."); return; }
  const st = host.getState();
  const locSnap = { name: st.location.name, lat: st.location.lat, lon: st.location.lon, tz: st.location.tz || null, bortle: st.bortle, equipmentMode: st.equipmentMode || "naked_eye" };
  const trig = act.triggerType || (act.category || act.minCount ? "visible_count" : "object_best_vis");
  const targets = [];
  if (trig === "object_best_vis" && act.query) {
   for (const part of String(act.query).split(",").map((s) => s.trim()).filter(Boolean).slice(0, 6)) {
    const hit = searchObjectsWithFuzzy(part, host.getCatalogs(), host.getSnapshotDate(), { lat: locSnap.lat, lon: locSnap.lon, showHidden: true, limit: 1 })[0]?.obj;
    targets.push(hit ? { query: part, name: hit.name || hit.messier || hit.id || part, kind: hit.kind || null, id: hit.id || hit.messier || hit.hip || null, ra: Number.isFinite(hit.ra) ? hit.ra : null, dec: Number.isFinite(hit.dec) ? hit.dec : null, mag: Number.isFinite(hit.mag) ? hit.mag : null, eventType: hit.eventType || null, orbit: hit.orbit || null } : { query: part, name: part });
   }
  }
  const eventQ = trig.startsWith("event_") ? String(act.query || act.title || "").trim() : "";
  const rec = act.recurrence === "always" || act.recurrence === "forever" ? "forever" : "once";
  const deliv = !activeKinId && act.delivery === "now" ? "soon" : (act.delivery || "soon");
  const minC = Math.max(1, Math.min(50, Number(act.minCount) || 3));
  const cat = act.category || "any";
  const rem = {
   id: uid(),
   enabled: true,
   status: "active",
   expiredAtMs: null,
   createdAtMs: Date.now(),
   kinId: activeKinId || null,
   title: act.title || (trig === "visible_count" ? `${minC}+ ${cat}` : trig === "object_best_vis" ? targets.map((t) => t.name).join(", ").slice(0, 80) : eventQ),
   triggerType: trig,
   targets: trig === "object_best_vis" ? targets : [],
   matchMode: "all",
   matchMinCount: Math.max(1, targets.length),
   targetQuery: targets[0]?.query || eventQ,
   eventQuery: eventQ,
   minCount: minC,
   category: cat,
   leadMinutes: Number(act.leadMinutes) || 30,
   useLightSettings: true,
   equipmentMode: locSnap.equipmentMode,
   locationSpec: { mode: "current", snapshot: locSnap },
   location: { ...locSnap },
   bortle: locSnap.bortle,
   skyRegion: { enabled: false, mode: "custom", minAz: 0, maxAz: 360, minAlt: 0, maxAlt: 90 },
   recurrence: rec,
   remainingCount: null,
   untilIso: null,
   delivery: deliv,
   destination: { type: "main" },
   nextWakeIso: null
  };
  const feas = checkReminderFeasibility(rem, { loc: locSnap, bortle: locSnap.bortle, equipmentMode: rem.equipmentMode, cats: host.getCatalogs(), dynamicEvents: st.dynamicEvents, nowMs: Date.now() });
  if (!feas.ok) {
   host.showToast(`Reminder blocked: ${feas.hardErrors[0] || "Not observable."}`);
   return;
  }
  list.unshift(rem);
  if (isEmbeddedInKindroid()) {
   const wrote = await writeKinFile(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders: list });
   if (!wrote) { host.showToast("Failed to save new reminder."); return; }
   cachedReminders = list;
   await submitMailboxJob("kin_reminders_sync", {});
  } else {
   cachedReminders = list;
  }
  await remindersUi?.refreshIfMounted?.();
  const warnNote = feas.softWarnings.length ? ` (Note: ${feas.softWarnings[0]})` : "";
  host.showToast(`Scheduled reminder: ${rem.title}${warnNote}`);
  return { reminderUndo: { mode: "delete", id: rem.id } };
 }

 /**
  * Revert one or more reminder mutations recorded by `applyReminderAction()`.
  * @param {Array<{mode: string, id?: string, reminder?: object}>} receipts Undo receipts.
  * @returns {Promise<void>}
  */
 async function undoReminderActions(receipts = []) {
  if (!Array.isArray(receipts) || !receipts.length) return;
  const res = isEmbeddedInKindroid() ? await readKinJson(REMINDERS_PATH) : { ok: true, data: { reminders: cachedReminders } };
  if (!res.ok) return;
  let list = Array.isArray(res.data?.reminders) ? res.data.reminders.slice() : [];
  let changed = false;
  for (const r of [...receipts].reverse()) {
   if (r.mode === "delete" && r.id) {
    const next = list.filter((x) => x.id !== r.id);
    if (next.length !== list.length) { list = next; changed = true; }
   } else if (r.mode === "restore" && r.reminder?.id) {
    if (!list.some((x) => x.id === r.reminder.id)) { list.unshift(r.reminder); changed = true; }
   }
  }
  if (!changed) return;
  if (isEmbeddedInKindroid()) {
   const wrote = await writeKinFile(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders: list });
   if (!wrote) return;
   cachedReminders = list;
   await submitMailboxJob("kin_reminders_sync", {});
  } else {
   cachedReminders = list;
  }
  await remindersUi?.refreshIfMounted?.();
 }

 return {
  async init() {
   onAttachedKinsChanged((d) => { if (d?.ok) applyKinsData(d.kins, d.current, false); });
   try { kinSettings = await loadKinSettingsSafe(); } catch {}
   const cachedRes = await readKinJson("cache/kins.json");
   if (cachedRes.ok && cachedRes.data?.kins?.length) applyKinsData(cachedRes.data.kins, null, true);
   await refreshKins({ withGroups: false, fallbackBackend: true });
   if (!activeKinId) activeKinId = resolvePreferredSelectionId(null);
   syncVisibility();
   refreshRemindersCache();
  },
  isEnabled,
  syncVisibility,
  getActiveRemindersSummary,
  applyReminderAction,
  undoReminderActions,
  onViewportResize() {
   for (const d of detachedChats.values()) {
    if (!d.minimized) clampFloatingBox(d.boxEl);
   }
   repositionBubbles();
  },
  async open(tab = "messages") {
   if (!isEnabled()) return;
   mountDom();
   host.setPanelOpen(mountedEl, true);
   host.windowManager?.bringToFront(mountedEl);
   setOptionsView(false);
   activeTab = tab;
   setLoading(true, "Loading Kins, chats & settings...");
   try {
    await refreshKins({ withGroups: true });
    await ensureAvatar(activeKinId);
    await hydrateAndRenderPanel();
    refreshRemindersCache();
    switchTab(tab);
   } finally {
    setLoading(false);
   }
  },
  async openForSubject(item) {
   if (!isEnabled() || !item) return;
   await this.open("messages");
   bulkDeleteMode = false;
   selectedDeleteKeys.clear();
   setSidebarOpen(false);
   try {
    const doc = await chatStore.ensureSubjectChat(activeKinId, item);
    activeThreadId = doc.chatId;
    await renderMainChatArea();
    q("#kin-chat-input")?.focus();
   } catch (err) {
    host.showToast(err.message);
   }
  },
  async openReminderForSubject(item) {
   if (!isEnabled() || !item) return;
   await this.open("reminders");
   remindersUi?.openCreateForSubject(item);
  },
  close() {
   flushPendingOptionsSave(activeKinId);
   if (mountedEl) host.setPanelOpen(mountedEl, false);
  },
  isOpen() { return Boolean(mountedEl && host.isPanelOpen(mountedEl)); }
 };
}
