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

/* Constants & Small Helpers                                                  */

const MAX_DETACHED = 5;
const SIDEBAR_PAGE_SIZE = 15;
const DETACHED_CHAT_CAP = 120;

const uid = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
const mk = (tag, cls, txt) => {
 const e = document.createElement(tag);
 if (cls) e.className = cls;
 if (txt !== undefined) e.textContent = txt;
 return e;
};
const mkOpt = (val, txt) => {
 const o = document.createElement("option");
 o.value = val;
 o.textContent = txt;
 return o;
};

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
 const selectedDeleteKeys = new Set();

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

 const q = (s) => mountedEl?.querySelector(s);
 const isEnabled = () => Boolean(isEmbeddedInKindroid() && kins.length && host.getState().toggles.kinIntegration !== false);
 const getActiveKin = () => kins.find((k) => k.id === activeKinId) || kins[0] || null;
 const getKinName = (kid) => kins.find((k) => k.id === kid)?.name || "Kin";

  /* Avatars & Status Synchronization                                         */
 
 async function ensureAvatar(kinId) {
  if (!kinId) return null;
  if (avatarsByKin.has(kinId)) return avatarsByKin.get(kinId);
  const url = await getKinAvatarObjectUrl(kinId);
  if (url) {
   avatarsByKin.set(kinId, url);
   renderAvatarInto(q("#kin-avatar-box"), kinId);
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
  const url = kinId ? avatarsByKin.get(kinId) : null;
  const name = getKinName(kinId);
  box.replaceChildren();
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

 function applyKinsData(list, current = null, replaceGroups = false) {
  if (!Array.isArray(list)) return;
  const prevGroups = new Map(kins.map((k) => [k.id, k.groups || []]));
  kins = list.filter((k) => k && k.id).map((k) => ({
   id: String(k.id),
   name: String(k.name || "Kin"),
   groups: replaceGroups || (Array.isArray(k.groups) && k.groups.length) ? (k.groups || []) : (prevGroups.get(String(k.id)) || [])
  }));
  const curId = typeof current === "string" ? current : null;
  if (!activeKinId || !kins.some((k) => k.id === activeKinId)) {
   activeKinId = (curId && kins.some((k) => k.id === curId) ? curId : kins[0]?.id) || null;
  }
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
   togInt.disabled = !isEmbeddedInKindroid() || !kins.length;
   togInt.checked = on;
  }
  if (stat) {
   stat.textContent = !isEmbeddedInKindroid()
    ? "Standalone mode: Kin Companion disabled outside Kindroid."
    : !kins.length
    ? "No Kins attached yet. Disabled until connected in Apps settings."
    : on
    ? `Connected to ${kins.length} Kin${kins.length > 1 ? "s" : ""} (${kins.map((k) => k.name).join(", ")}). Open Kins window ⚙ for Integration Options.`
    : "Opted out by user.";
  }
 }

  /* Message Card Rendering & Sending                                         */
 
 function renderMessagesInto(listEl, doc, kinId, chatId) {
  if (!listEl) return;
  listEl.replaceChildren();
  const msgs = doc?.messages || [];
  const kinName = getKinName(kinId);
  if (!msgs.length) {
   const e = mk(
    "div",
    "muted-small",
    doc?.kind === "subject"
     ? `Start discussing ${doc.title} with ${kinName}.`
     : `Ask ${kinName} what's visible tonight or to slew/search the sky.`
   );
   e.style.padding = "10px";
   listEl.appendChild(e);
   return;
  }

  const autoApply = kinSettings.autoApplyActions !== false;
  for (const m of msgs) {
   const card = mk("div", `kin-msg ${m.role === "user" ? "kin-msg-user" : "kin-msg-kin"}`);
   const meta = mk("div", "kin-msg-meta");
   const del = mk("button", "kin-msg-del", "✕");
   del.type = "button";
   del.title = "Delete message";
   del.addEventListener("click", async () => {
    doc.messages = doc.messages.filter((x) => x.id !== m.id);
    await chatStore.saveChatDoc(doc);
    refreshChatViews(kinId, chatId);
   });
   meta.append(
    mk("span", null, `${m.role === "user" ? "You" : kinName} • ${new Date(m.ts || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`),
    del
   );
   card.append(meta, mk("div", null, m.text));
   if (m.searchUsed?.query || m.actions?.length) {
    const chips = mk("div", "kin-chips");
    if (m.searchUsed?.query) {
     chips.appendChild(mk("span", "kin-chip", `🔍 ${m.searchUsed.scope}: "${m.searchUsed.query}" (${m.searchUsed.count})`));
    }
    for (const act of m.actions || []) {
     const b = mk("button", "kin-chip", autoApply ? `✓ ${act.type}` : `▶ Apply ${act.type}`);
     b.type = "button";
     b.addEventListener("click", () => host.executeUiAction(act));
     chips.appendChild(b);
    }
    if (m.undoSnap) {
     const u = mk("button", "kin-chip", "↩ Undo");
     u.type = "button";
     u.addEventListener("click", () => {
      host.restoreViewSnapshot(m.undoSnap);
      host.showToast("Reverted Kin action.");
     });
     chips.appendChild(u);
    }
    card.appendChild(chips);
   }
   listEl.appendChild(card);
  }
  listEl.scrollTop = listEl.scrollHeight;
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

  doc.messages.push({ id: uid(), role: "user", text, ts: Date.now() });
  doc.unsummarizedCount = Number(doc.unsummarizedCount || 0) + 1;
  doc.unsummarizedChars = Number(doc.unsummarizedChars || 0) + text.length;
  if (doc.messages.length > DETACHED_CHAT_CAP) doc.messages = doc.messages.slice(-DETACHED_CHAT_CAP);

  inpEl.value = "";
  refreshChatViews(kinId, chatId);
  await chatStore.saveChatDoc(doc);

  sendingKeys.add(key);
  if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = "Thinking…"; }
  try {
   const res = await submitMailboxJob("kin_chat_ask", {
    kinId,
    kinName,
    userMessage: text,
    threadKind: doc.kind || "main",
    threadMeta: doc.subject || null,
    history: doc.messages.slice(-8),
    skyContext: host.getSkyContext()
   });
   const actions = Array.isArray(res?.actions) ? res.actions : [];
   let undoSnap = null;
   if (actions.length && kinSettings.autoApplyActions !== false) {
    undoSnap = host.captureViewSnapshot();
    for (const a of actions) await host.executeUiAction(a);
   }
   const replyText = res?.reply || "I couldn't respond just now.";
   const searchUsed = res?.searchUsed?.query ? { scope: res.searchUsed.scope, query: res.searchUsed.query, count: res.searchUsed.count || 0 } : null;

   doc.messages.push({ id: uid(), role: "kin", text: replyText, actions, searchUsed, undoSnap, ts: Date.now() });
   doc.unsummarizedCount = Number(doc.unsummarizedCount || 0) + 1;
   doc.unsummarizedChars = Number(doc.unsummarizedChars || 0) + replyText.length;
   if (doc.messages.length > DETACHED_CHAT_CAP) doc.messages = doc.messages.slice(-DETACHED_CHAT_CAP);
   await chatStore.saveChatDoc(doc);

   const det = detachedChats.get(key);
   if (det && det.minimized) {
    det.unread = true;
    syncBubbleAppearance(det);
   }
   chatStore.notifyChatActivity(kinId, chatId, kinName, kinSettings);
   refreshChatViews(kinId, chatId);
  } catch (err) {
   host.showToast(`Kin reply failed: ${err.message}`);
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
  q("#btn-kin-bulk-mode").textContent = bulkDeleteMode ? "Done" : "Select / Delete";

  const chkAll = q("#chk-kin-check-all");
  const deletableKeys = allFilteredKeys;
  const allChecked = deletableKeys.length > 0 && deletableKeys.every((k) => selectedDeleteKeys.has(k));
  chkAll.checked = allChecked;
  chkAll.disabled = deletableKeys.length === 0;

  let selectedInScope = 0;
  for (const k of selectedDeleteKeys) if (deletableKeys.includes(k)) selectedInScope++;
  const delBtn = q("#btn-kin-bulk-delete");
  delBtn.textContent = `Delete (${selectedInScope})`;
  delBtn.disabled = selectedInScope === 0;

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
 
 function repositionBubbles() {
  const app = document.getElementById("app");
  const vw = app?.clientWidth || window.innerWidth || 390;
  const vh = app?.clientHeight || window.innerHeight || 640;
  const leftSlots = [];
  const rightSlots = [];
  for (const d of detachedChats.values()) {
   if (!d.minimized || !d.bubbleEl) continue;
   if (d.side === "left") leftSlots.push(d);
   else rightSlots.push(d);
  }
  const placeStack = (arr, isLeft) => {
   const size = 48, gap = 10;
   const startY = Math.max(66, Math.round((vh - arr.length * (size + gap)) * 0.5));
   arr.forEach((d, idx) => {
    const top = Math.max(58, Math.min(vh - 76 - size, startY + idx * (size + gap)));
    d.bubbleEl.style.top = `${top}px`;
    d.bubbleEl.style.left = isLeft ? "8px" : `${Math.max(8, vw - size - 8)}px`;
    d.bubbleEl.style.right = "auto";
   });
  };
  placeStack(leftSlots, true);
  placeStack(rightSlots, false);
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

  const msgsEl = mk("div", "kin-msgs kin-detached-msgs");
  const compose = mk("div", "kin-compose");
  const inp = mk("input", "input-dark input-compact");
  inp.type = "text"; inp.placeholder = `Message ${kinName}...`;
  const sendBtn = mk("button", "mini-btn accent", "Send");
  sendBtn.type = "button";
  compose.append(inp, sendBtn);

  const resizer = mk("div", "resize-grip");
  box.append(head, msgsEl, compose, resizer);
  app.appendChild(box);

  // Minimized circular edge bubble
  const bubble = mk("button", "kin-bubble hidden");
  bubble.type = "button";
  bubble.title = `${kinName}: ${doc.title}`;
  const bAvatar = mk("div", "kin-bubble-avatar");
  const bBadge = mk("span", "kin-bubble-badge", subjectBadgeIcon(subjectKind));
  const bUnread = mk("span", "kin-bubble-unread hidden");
  bubble.append(bAvatar, bBadge, bUnread);
  app.appendChild(bubble);

  const detEntry = {
   key, kinId, chatId, title: doc.title, subjectKind,
   minimized: false, unread: false, side: "right",
   boxEl: box, boxAvatarEl: avatarBox, msgsEl, inputEl: inp, sendBtn,
   bubbleEl: bubble, bubbleAvatarEl: bAvatar, unreadEl: bUnread
  };
  detachedChats.set(key, detEntry);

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
  bubble.addEventListener("click", (ev) => { ev.stopPropagation(); expandDetached(key); });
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
  q("#opt-auto-actions").checked = s.autoApplyActions !== false;
  q("#opt-sum-enabled").checked = s.summarization.enabled !== false;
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
 }

 async function saveOptionsFromForm() {
  const ageSel = q("#opt-ret-age").value;
  const maxChatAgeDays = ageSel === "unlimited" ? null : ageSel === "custom" ? Number(q("#opt-ret-age-custom").value) || 90 : Number(ageSel);
  const bytesSel = q("#opt-ret-bytes").value;
  const maxStorageBytes = bytesSel === "unlimited" ? null : bytesSel === "custom" ? (Number(q("#opt-ret-bytes-custom").value) || 2) * 1048576 : Number(bytesSel);

  kinSettings = await saveKinSettingsSafe({
   version: 1,
   autoApplyActions: q("#opt-auto-actions").checked,
   summarization: {
    enabled: q("#opt-sum-enabled").checked,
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
  });
  host.showToast("Integration options saved.");
 }

 function setOptionsView(open) {
  inOptionsView = Boolean(open);
  if (!mountedEl) return;
  q("#kin-main-tabs").classList.toggle("hidden", inOptionsView);
  q("#kin-body-wrap").classList.toggle("hidden", inOptionsView);
  q("#kin-options-pane").classList.toggle("hidden", !inOptionsView);
  if (inOptionsView) populateOptionsForm();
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
     <select id="kin-select" class="input-dark input-compact" style="max-width:160px;"></select>
    </div>
    <div class="btn-row" style="flex-wrap:nowrap;">
     <button id="btn-kin-options" type="button" class="icon-btn" title="Integration Options" aria-label="Integration Options">⚙</button>
     <button id="close-kin-panel" type="button" class="icon-btn" title="Close" aria-label="Close Kin Companion">✕</button>
    </div>
   </div>
   <div id="kin-loading-overlay" class="kin-loading-overlay hidden">
    <span class="vis-spinner"></span>
    <span id="kin-loading-text" class="muted-small">Loading Kin Companion...</span>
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
     <div id="kin-msg-list" class="kin-msgs"></div>
     <div id="kin-compose-row" class="kin-compose">
      <input id="kin-chat-input" type="text" class="input-dark" placeholder="Ask your Kin about tonight's sky..." />
      <button id="btn-kin-send" type="button" class="mini-btn accent">Send</button>
     </div>
     <div id="kin-sidebar-backdrop" class="kin-sidebar-backdrop hidden"></div>
     <div id="kin-sidebar" class="kin-sidebar">
      <div class="kin-sb-head">
       <strong>Chats</strong>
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
   <div id="kin-options-pane" class="kin-pane hidden">
    <div class="coord-row" style="align-items:center;justify-content:space-between;">
     <button id="btn-kin-opt-back" type="button" class="mini-btn">← Back</button>
     <strong style="font-size:13px;">Integration Options</strong>
     <button id="btn-kin-opt-save" type="button" class="mini-btn accent">Save</button>
    </div>
    <section class="card">
     <h3>Behavior</h3>
     <label class="toggle"><input id="opt-auto-actions" type="checkbox" checked /> Auto-apply Kin map actions (slew, select, time, filters)</label>
    </section>
    <section class="card">
     <h3>AI Chat Memory Summaries (kin tell)</h3>
     <label class="toggle mb-8"><input id="opt-sum-enabled" type="checkbox" checked /> Enable automatic chat summaries</label>
     <div class="coord-row mb-8">
      <label class="muted-small" style="flex:1;">Inactivity (min)<input id="opt-sum-idle" type="number" min="1" max="240" class="input-dark input-compact" /></label>
      <label class="muted-small" style="flex:1;">Checkpoint msgs<input id="opt-sum-msgs" type="number" min="2" max="200" class="input-dark input-compact" /></label>
     </div>
     <div class="coord-row mb-8">
      <label class="muted-small" style="flex:1;">Checkpoint chars<input id="opt-sum-chars" type="number" min="500" max="40000" step="250" class="input-dark input-compact" /></label>
      <label class="muted-small" style="flex:1;">TTL hours (1-168)<input id="opt-sum-ttl" type="number" min="1" max="168" class="input-dark input-compact" /></label>
     </div>
     <label class="muted-small">Max summary slots per Kin (1-10)<input id="opt-sum-slots" type="number" min="1" max="10" class="input-dark input-compact" /></label>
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
    <section class="card">
     <h3>Reminder Defaults &amp; History</h3>
     <div class="coord-row mb-8">
      <select id="opt-rem-delivery" class="input-dark input-compact">
       <option value="soon">Default: Within ~1h</option>
       <option value="now">Default: Exact time (1-on-1)</option>
       <option value="memory">Default: Memory only</option>
      </select>
      <label class="toggle"><input id="opt-rem-light" type="checkbox" checked /> Filter by lights/weather</label>
     </div>
     <div class="btn-row">
      <button id="btn-opt-export-txt" type="button" class="mini-btn">Export All (TXT)</button>
      <button id="btn-opt-export-json" type="button" class="mini-btn">Export All (JSON)</button>
      <button id="btn-kin-clear-one" type="button" class="mini-btn danger">Clear This Kin</button>
      <button id="btn-kin-clear-all" type="button" class="mini-btn danger">Clear All Kins</button>
     </div>
    </section>
   </div>
   <div id="kin-resize-handle" class="resize-grip" title="Drag corner to resize" aria-label="Resize Kin Companion"></div>
  `;
  document.getElementById("app").appendChild(el);
  mountedEl = el;
  host.makeDraggableResizable(el, q("#kin-drag-handle"), q("#kin-resize-handle"));
  host.windowManager?.registerWindow(el);

  remindersUi = createRemindersUi({
   container: q("#kin-reminders-pane"),
   host,
   getActiveKin,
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
  q("#kin-msg-list").classList.toggle("hidden", isDetached);
  q("#kin-compose-row").classList.toggle("hidden", isDetached);
  q("#btn-kin-detach").disabled = isDetached;

  if (!isDetached) {
   renderMessagesInto(q("#kin-msg-list"), doc, activeKinId, activeThreadId);
  }
 }

 async function hydrateAndRenderPanel() {
  mountDom();
  globalError = null;
  const sel = q("#kin-select");
  sel.replaceChildren(...kins.map((k) => mkOpt(k.id, k.name)));
  if (activeKinId) sel.value = activeKinId;
  renderAvatarInto(q("#kin-avatar-box"), activeKinId);
  try {
   kinSettings = await loadKinSettingsSafe();
   await chatStore.ensureIndexLoaded();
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
  q("#close-kin-panel").addEventListener("click", () => host.setPanelOpen(mountedEl, false));
  q("#btn-kin-options").addEventListener("click", () => setOptionsView(!inOptionsView));
  q("#btn-kin-opt-back").addEventListener("click", () => setOptionsView(false));
  q("#btn-kin-opt-save").addEventListener("click", saveOptionsFromForm);
  q("#btn-kin-retry-load").addEventListener("click", async () => {
   setLoading(true, "Retrying storage read...");
   try { await hydrateAndRenderPanel(); } finally { setLoading(false); }
  });

  q("#tab-kin-messages").addEventListener("click", () => switchTab("messages"));
  q("#tab-kin-reminders").addEventListener("click", () => switchTab("reminders"));
  q("#kin-select").addEventListener("change", async (e) => {
   activeKinId = e.target.value;
   activeThreadId = "main";
   selectedDeleteKeys.clear();
   setSidebarOpen(false);
   await ensureAvatar(activeKinId);
   await hydrateAndRenderPanel();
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
   for (const k of targets) reattachChat(k, { silent: true });
   await chatStore.deleteChats(targets);
   selectedDeleteKeys.clear();
   bulkDeleteMode = false;
   if (activeThreadId !== "main" && targets.includes(chatIndexKey(activeKinId, activeThreadId))) {
    activeThreadId = "main";
   }
   renderSidebarList();
   await renderMainChatArea();
   host.showToast(`Deleted ${targets.length} chat${targets.length === 1 ? "" : "s"}.`);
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

  // Integration Options controls
  for (const id of ["#opt-ret-age", "#opt-ret-bytes"]) {
   q(id).addEventListener("change", () => {
    q("#opt-ret-age-custom").classList.toggle("hidden", q("#opt-ret-age").value !== "custom");
    q("#opt-ret-bytes-custom").classList.toggle("hidden", q("#opt-ret-bytes").value !== "custom");
    q("#opt-ret-unlimited-warn").classList.toggle("hidden", q("#opt-ret-age").value !== "unlimited" && q("#opt-ret-bytes").value !== "unlimited");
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
   for (const k of [...detachedChats.keys()]) if (k.startsWith(`${activeKinId}::`)) reattachChat(k, { silent: true });
   await chatStore.clearKinChats(activeKinId);
   activeThreadId = "main";
   await renderMainChatArea();
   host.showToast(`Cleared ${kinName}'s chat history.`);
  });

  q("#btn-kin-clear-all").addEventListener("click", async () => {
   const ok = await host.showConfirmDialog({
    title: "Clear All Kins History",
    message: "Permanently delete all Stargazer chats across every connected Kin?",
    confirmLabel: "Clear All Kins",
    danger: true
   });
   if (!ok) return;
   for (const k of [...detachedChats.keys()]) reattachChat(k, { silent: true });
   await chatStore.clearAllChats(kins);
   activeThreadId = "main";
   await renderMainChatArea();
   host.showToast("Cleared chat history for all Kins.");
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
   return;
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
 }

 return {
  async init() {
   onAttachedKinsChanged((d) => { if (d?.ok) applyKinsData(d.kins, d.current, false); });
   const cachedRes = await readKinJson("cache/kins.json");
   if (cachedRes.ok && cachedRes.data?.kins?.length) applyKinsData(cachedRes.data.kins, null, true);
   await refreshKins({ withGroups: false, fallbackBackend: true });
   refreshRemindersCache();
  },
  isEnabled,
  syncVisibility,
  getActiveRemindersSummary,
  applyReminderAction,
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
  close() { if (mountedEl) host.setPanelOpen(mountedEl, false); },
  isOpen() { return Boolean(mountedEl && host.isPanelOpen(mountedEl)); }
 };
}
