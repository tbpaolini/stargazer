import { isEmbeddedInKindroid, getAttachedKins, onAttachedKinsChanged, fetchKinAvatarBlob, readKinFile, writeKinFile, submitMailboxJob } from "./kin_bridge.js";
const AVATAR_TTL_MS = 7 * 86400000, REMINDERS_PATH = "state/kin_reminders.json", MAX_MSGS = 60, MAX_THREADS = 20;
const uid = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
const safeKey = (id) => String(id || "default").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "default";
const isSafeAvatarDataUrl = (u) => typeof u === "string" && u.length <= 120000 && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(u);
const mk = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; };
const mkOpt = (val, txt) => { const o = document.createElement("option"); o.value = val; o.textContent = txt; return o; };
const subjectIdFor = (item) => !item ? "main" : `subj_${String(item.kind || "obj")}_${String(item.id || item.hip || item.hr || item.messier || item.name || "obj").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48)}`;
async function blobToSmallDataUrl(blob) {
  let url = null;
  try {
    url = URL.createObjectURL(blob);
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const c = document.createElement("canvas"); c.width = 96; c.height = 96;
    const min = Math.min(img.width, img.height);
    c.getContext("2d").drawImage(img, (img.width - min) / 2, (img.height - min) / 2, min, min, 0, 0, 96, 96);
    const out = c.toDataURL("image/jpeg", 0.82);
    return isSafeAvatarDataUrl(out) ? out : null;
  } catch { return null; }
  finally { if (url) URL.revokeObjectURL(url); }
}
export function createKinCompanion(host) {
  let mountedEl = null, kins = [], activeKinId = null, activeTab = "messages", activeThreadId = "main";
  let chatByKin = new Map(), avatarsByKin = new Map(), reminders = [], sendingChat = false, editingReminderId = null, groupsLoaded = false;
  const q = (s) => mountedEl?.querySelector(s);
  const isEnabled = () => Boolean(isEmbeddedInKindroid() && kins.length && host.getState().toggles.kinIntegration !== false);
  const getActiveKin = () => kins.find((k) => k.id === activeKinId) || kins[0] || null;
  async function ensureKinChatLoaded(kinId) {
    if (!kinId) return { kinId, threads: { main: { id: "main", kind: "main", title: "Main Chat", messages: [] } } };
    if (chatByKin.has(kinId)) return chatByKin.get(kinId);
    const saved = await readKinFile(`kin_chat/${safeKey(kinId)}.json`);
    const doc = saved?.threads && typeof saved.threads === "object" ? saved : { version: 1, kinId, threads: { main: { id: "main", kind: "main", title: "Main Chat", messages: [] } } };
    if (!Object.hasOwn(doc.threads, "main")) doc.threads.main = { id: "main", kind: "main", title: "Main Chat", messages: [] };
    chatByKin.set(kinId, doc);
    return doc;
  }
  function pruneThreads(doc) {
    const keys = Object.keys(doc.threads).filter((k) => k !== "main");
    if (keys.length < MAX_THREADS) return;
    keys.sort((a, b) => {
      const am = doc.threads[a]?.messages, bm = doc.threads[b]?.messages;
      return (am?.[am.length - 1]?.ts || 0) - (bm?.[bm.length - 1]?.ts || 0);
    });
    while (keys.length >= MAX_THREADS) delete doc.threads[keys.shift()];
  }
  async function saveKinChat(kinId) {
    const doc = chatByKin.get(kinId);
    if (!doc) return;
    doc.updatedAtMs = Date.now();
    await writeKinFile(`kin_chat/${safeKey(kinId)}.json`, doc);
  }
  async function loadAvatarForKin(kinId) {
    if (!kinId || avatarsByKin.has(kinId)) return avatarsByKin.get(kinId) || null;
    const avatarPath = `cache/avatars/${safeKey(kinId)}.json`;
    const cached = await readKinFile(avatarPath);
    if (cached && isSafeAvatarDataUrl(cached.dataUrl) && Date.now() - (cached.updatedAtMs || 0) < AVATAR_TTL_MS) { avatarsByKin.set(kinId, cached.dataUrl); renderAvatar(); return cached.dataUrl; }
    const blob = await fetchKinAvatarBlob(kinId);
    if (!blob) return null;
    const dataUrl = await blobToSmallDataUrl(blob);
    if (dataUrl) { avatarsByKin.set(kinId, dataUrl); writeKinFile(avatarPath, { updatedAtMs: Date.now(), dataUrl }); renderAvatar(); }
    return dataUrl;
  }
  function applyKinsData(list, current = null, replaceGroups = false) {
    if (!Array.isArray(list)) return;
    const prevGroups = new Map(kins.map((k) => [k.id, k.groups || []]));
    kins = list.filter((k) => k && k.id).map((k) => ({ id: String(k.id), name: String(k.name || "Kin"), groups: replaceGroups || (Array.isArray(k.groups) && k.groups.length) ? (k.groups || []) : (prevGroups.get(String(k.id)) || []) }));
    const curId = typeof current === "string" ? current : null;
    if (!activeKinId || !kins.some((k) => k.id === activeKinId)) activeKinId = (curId && kins.some((k) => k.id === curId) ? curId : kins[0]?.id) || null;
    syncVisibility();
    if (activeKinId && isEnabled()) loadAvatarForKin(activeKinId);
  }
  async function refreshKins({ withGroups = false, fallbackBackend = false } = {}) {
    const hostRes = await getAttachedKins({ fresh: withGroups });
    if (hostRes.ok) applyKinsData(hostRes.kins, hostRes.current, false);
    if ((withGroups && isEnabled() && !groupsLoaded) || (fallbackBackend && isEmbeddedInKindroid() && !kins.length)) {
      try {
        const res = await submitMailboxJob("kin_list_kins", {});
        if (Array.isArray(res?.kins) && res.kins.length) { groupsLoaded = true; applyKinsData(res.kins, null, true); }
      } catch {}
    }
  }
  function mountDom() {
    if (mountedEl) return mountedEl;
    const el = document.createElement("aside");
    el.id = "kin-panel"; el.className = "kin-sheet anim-panel"; el.setAttribute("aria-hidden", "true"); el.inert = true;
    el.innerHTML = `<div id="kin-drag-handle" class="kin-head" title="Drag to move"><div class="kin-head-left"><span class="drag-grip" aria-hidden="true">⋮⋮</span><div id="kin-avatar-box" class="kin-avatar">K</div><select id="kin-select" class="input-dark input-compact" style="max-width:160px;"></select></div><button id="close-kin-panel" class="icon-btn" title="Close" aria-label="Close Kin Companion">✕</button></div><div class="tab-bar"><button id="tab-kin-messages" class="tab-btn active">Messages</button><button id="tab-kin-reminders" class="tab-btn">Reminders</button></div><div class="kin-body"><div id="kin-messages-pane" class="kin-pane"><div class="kin-toolbar"><select id="kin-thread-select" class="input-dark input-compact" style="flex:1;min-width:120px;"></select><button id="btn-kin-del-thread" class="mini-btn danger" title="Delete current thread">Del Thread</button><button id="btn-kin-clear-menu" class="mini-btn" title="Clear history options">Clear…</button></div><div id="kin-clear-confirm" class="confirm-bar hidden"><div class="muted-small mb-8">Clear chat history? Choose scope:</div><div class="btn-row"><button id="btn-kin-clear-one" class="mini-btn danger">Clear This Kin</button><button id="btn-kin-clear-all" class="mini-btn danger">Clear All Kins</button><button id="btn-kin-clear-cancel" class="mini-btn">Cancel</button></div></div><div id="kin-msg-list" class="kin-msgs"></div><div class="kin-compose"><input id="kin-chat-input" type="text" class="input-dark" placeholder="Ask your Kin about tonight's sky..." /><button id="btn-kin-send" class="mini-btn accent">Send</button></div></div><div id="kin-reminders-pane" class="kin-pane hidden"><div class="kin-form" id="kin-rem-form"><div class="coord-row" style="justify-content:space-between;align-items:center;"><strong style="font-size:12px;" id="kin-rem-form-title">New Sky Reminder</strong><button id="btn-kin-rem-cancel" class="mini-btn hidden">Cancel Edit</button></div><div class="coord-row"><select id="rem-trigger-type" class="input-dark input-compact"><option value="object_best_vis">Object Best Visibility</option><option value="visible_count">Visible Objects / Events Count</option><option value="event_before">Before Event Starts</option><option value="event_best_vis">Event Peak Visibility</option></select><select id="rem-dest" class="input-dark input-compact"></select></div><div id="rem-row-target" class="coord-row"><input id="rem-target-query" type="text" class="input-dark input-compact" placeholder="Object or Event (e.g. Saturn, M31, Perseids)" /></div><div id="rem-row-count" class="coord-row hidden"><input id="rem-min-count" type="number" min="1" max="50" value="3" class="input-dark input-compact" style="max-width:74px;" /><select id="rem-count-cat" class="input-dark input-compact"><option value="any">Objects or Events</option><option value="planets">Planets</option><option value="dsos">Deep-Sky Objects</option><option value="events">Celestial Events</option></select></div><div id="rem-row-lead" class="coord-row hidden"><label for="rem-lead-min" class="muted-small" style="align-self:center;">Lead (min):</label><input id="rem-lead-min" type="number" min="5" max="720" value="30" class="input-dark input-compact" style="max-width:84px;" /></div><div class="coord-row"><select id="rem-delivery" class="input-dark input-compact"><option value="soon">Reach out soon (within ~1h of set time)</option><option value="now">Exact time (--reach-out now, 1-on-1 only)</option><option value="memory">Memory only (no proactive message)</option></select><select id="rem-recurrence" class="input-dark input-compact"><option value="once">Once</option><option value="count">Fixed count (N times)</option><option value="until_date">Until date</option><option value="forever">Until disabled</option></select></div><div id="rem-rec-extra" class="coord-row hidden"><input id="rem-rec-count" type="number" min="1" max="100" value="5" class="input-dark input-compact hidden" style="max-width:90px;" /><input id="rem-rec-until" type="date" class="input-dark input-compact hidden" /></div><div id="rem-delivery-warn" class="kin-warn hidden"></div><div class="coord-row" style="align-items:center;justify-content:space-between;"><label class="toggle"><input id="rem-use-light" type="checkbox" checked /><span>Use Light &amp; Weather Filters</span></label><select id="rem-region-mode" class="input-dark input-compact" style="max-width:145px;"><option value="none">Any Sky Direction</option><option value="cardinal">Cardinal Sector</option><option value="custom">Custom Az/Alt</option></select></div><div id="rem-region-box" class="coord-row hidden"><select id="rem-region-cardinal" class="input-dark input-compact hidden"><option>N</option><option>NE</option><option>E</option><option>SE</option><option>S</option><option>SW</option><option>W</option><option>NW</option></select><input id="rem-az-min" type="number" min="0" max="360" placeholder="Az min" class="input-dark input-compact hidden" style="max-width:72px;" /><input id="rem-az-max" type="number" min="0" max="360" placeholder="Az max" class="input-dark input-compact hidden" style="max-width:72px;" /><input id="rem-alt-min" type="number" min="0" max="90" value="10" placeholder="Min Alt" class="input-dark input-compact" style="max-width:76px;" /><button id="btn-rem-use-view" type="button" class="mini-btn" title="Capture current map view">🎯 Current View</button></div><button id="btn-rem-save" class="mini-btn accent">Save Reminder &amp; Schedule</button></div><div id="kin-rem-list" class="list-stack"></div></div></div><div id="kin-resize-handle" class="resize-grip" title="Drag corner to resize" aria-label="Resize Kin Companion"></div>`;
    document.getElementById("app").appendChild(el);
    mountedEl = el;
    host.makeDraggableResizable(el, q("#kin-drag-handle"), q("#kin-resize-handle"));
    bindPanelEvents(el);
    return el;
  }
  function renderAvatar() {
    if (!mountedEl) return;
    const box = q("#kin-avatar-box"), kin = getActiveKin(), url = kin ? avatarsByKin.get(kin.id) : null;
    box.replaceChildren();
    if (url) {
      const img = document.createElement("img");
      img.src = url; img.alt = kin.name || "Kin";
      img.style.cssText = "width:100%;height:100%;border-radius:50%;object-fit:cover;";
      box.appendChild(img);
    } else box.textContent = (kin?.name || "K").slice(0, 1).toUpperCase();
  }
  function syncVisibility() {
    const on = isEnabled(), $id = (id) => document.getElementById(id);
    for (const id of ["btn-kin-companion", "btn-info-ask-kin", "btn-info-remind-kin"]) $id(id)?.classList.toggle("hidden", !on);
    $id("app")?.classList.toggle("has-kin-btn", on);
    if (!on && mountedEl && host.isPanelOpen(mountedEl)) host.setPanelOpen(mountedEl, false);
    const togInt = $id("tog-kin-integration"), togAuto = $id("tog-kin-auto-actions"), stat = $id("kin-integration-status");
    if (togInt) { togInt.disabled = !isEmbeddedInKindroid() || !kins.length; togInt.checked = on; }
    if (togAuto) togAuto.checked = host.getState().toggles.kinAutoActions !== false;
    if (stat) stat.textContent = !isEmbeddedInKindroid() ? "Standalone mode: Kin Companion disabled outside Kindroid." : !kins.length ? "No Kins attached yet. Disabled until connected in Apps settings." : on ? `Connected to ${kins.length} Kin${kins.length > 1 ? "s" : ""} (${kins.map((k) => k.name).join(", ")}).` : "Opted out by user.";
  }
  function switchTab(tab) {
    activeTab = tab;
    if (!mountedEl) return;
    q("#tab-kin-messages").classList.toggle("active", tab === "messages");
    q("#tab-kin-reminders").classList.toggle("active", tab === "reminders");
    q("#kin-messages-pane").classList.toggle("hidden", tab !== "messages");
    q("#kin-reminders-pane").classList.toggle("hidden", tab !== "reminders");
    if (tab === "reminders") { loadRemindersAndRender(); syncReminderFormUi(); } else renderMessages();
  }
  async function renderPanel() {
    mountDom();
    const sel = q("#kin-select");
    sel.replaceChildren(...kins.map((k) => mkOpt(k.id, k.name)));
    if (activeKinId) sel.value = activeKinId;
    renderAvatar();
    await ensureKinChatLoaded(activeKinId);
    renderMessages();
    syncReminderDestinations();
    syncReminderFormUi();
  }
  async function renderMessages() {
    if (!mountedEl || !activeKinId) return;
    const doc = await ensureKinChatLoaded(activeKinId), tSel = q("#kin-thread-select");
    if (!Object.hasOwn(doc.threads, activeThreadId)) activeThreadId = "main";
    tSel.replaceChildren(...Object.values(doc.threads).map((t) => mkOpt(t.id, t.title)));
    tSel.value = activeThreadId;
    q("#btn-kin-del-thread").disabled = activeThreadId === "main";
    const list = q("#kin-msg-list"); list.replaceChildren();
    const thread = doc.threads[activeThreadId];
    if (!thread.messages.length) {
      const e = mk("div", "muted-small", thread.kind === "subject" ? `Start discussing ${thread.title} with ${getActiveKin()?.name || "your Kin"}.` : `Ask ${getActiveKin()?.name || "your Kin"} what's visible tonight or to slew/search the sky.`);
      e.style.padding = "10px"; list.appendChild(e); return;
    }
    const autoApply = host.getState().toggles.kinAutoActions !== false;
    for (const m of thread.messages) {
      const card = mk("div", `kin-msg ${m.role === "user" ? "kin-msg-user" : "kin-msg-kin"}`), meta = mk("div", "kin-msg-meta");
      const del = mk("button", "kin-msg-del", "✕"); del.title = "Delete message";
      del.addEventListener("click", async () => { thread.messages = thread.messages.filter((x) => x.id !== m.id); await saveKinChat(activeKinId); renderMessages(); });
      meta.append(mk("span", null, `${m.role === "user" ? "You" : getActiveKin()?.name || "Kin"} • ${new Date(m.ts || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`), del);
      card.append(meta, mk("div", null, m.text));
      if (m.searchUsed?.query || m.actions?.length) {
        const chips = mk("div", "kin-chips");
        if (m.searchUsed?.query) chips.appendChild(mk("span", "kin-chip", `🔍 ${m.searchUsed.scope}: "${m.searchUsed.query}" (${m.searchUsed.count})`));
        for (const act of m.actions || []) {
          const b = mk("button", "kin-chip", autoApply ? `✓ ${act.type}` : `▶ Apply ${act.type}`);
          b.addEventListener("click", () => host.executeUiAction(act)); chips.appendChild(b);
        }
        if (m.undoSnap) {
          const u = mk("button", "kin-chip", "↩ Undo");
          u.addEventListener("click", () => { host.restoreViewSnapshot(m.undoSnap); host.showToast("Reverted Kin action."); });
          chips.appendChild(u);
        }
        card.appendChild(chips);
      }
      list.appendChild(card);
    }
    list.scrollTop = list.scrollHeight;
  }
  async function sendChatMessage() {
    if (!mountedEl || sendingChat || !activeKinId) return;
    const inp = q("#kin-chat-input"), sendBtn = q("#btn-kin-send"), text = inp.value.trim();
    if (!text) return;
    const targetKinId = activeKinId, targetKinName = getActiveKin()?.name || "Kin", targetThreadId = activeThreadId;
    const doc = await ensureKinChatLoaded(targetKinId);
    const thread = Object.hasOwn(doc.threads, targetThreadId) ? doc.threads[targetThreadId] : doc.threads.main;
    thread.messages.push({ id: uid(), role: "user", text, ts: Date.now() });
    if (thread.messages.length > MAX_MSGS) thread.messages = thread.messages.slice(-MAX_MSGS);
    inp.value = ""; renderMessages(); await saveKinChat(targetKinId);
    sendingChat = true; sendBtn.disabled = true; sendBtn.textContent = "Thinking…";
    try {
      const res = await submitMailboxJob("kin_chat_ask", {
        kinId: targetKinId, kinName: targetKinName, userMessage: text,
        threadKind: thread.kind || "main", threadMeta: thread.subject || null,
        history: thread.messages.slice(-8), skyContext: host.getSkyContext()
      });
      const actions = Array.isArray(res?.actions) ? res.actions : [];
      let undoSnap = null;
      if (actions.length && host.getState().toggles.kinAutoActions !== false) {
        undoSnap = host.captureViewSnapshot();
        for (const a of actions) await host.executeUiAction(a);
      }
      const searchUsed = res?.searchUsed?.query ? { scope: res.searchUsed.scope, query: res.searchUsed.query, count: res.searchUsed.count || 0 } : null;
      thread.messages.push({ id: uid(), role: "kin", text: res?.reply || "I couldn't respond just now.", actions, searchUsed, undoSnap, ts: Date.now() });
      if (thread.messages.length > MAX_MSGS) thread.messages = thread.messages.slice(-MAX_MSGS);
      await saveKinChat(targetKinId);
      if (activeKinId === targetKinId) renderMessages();
    } catch (err) { host.showToast(`Kin reply failed: ${err.message}`); }
    finally { sendingChat = false; sendBtn.disabled = false; sendBtn.textContent = "Send"; }
  }
  function syncReminderDestinations() {
    if (!mountedEl) return;
    const kin = getActiveKin(), opts = [mkOpt("main", `1-on-1 Main Chat (${kin?.name || "Kin"})`)];
    for (const g of kin?.groups || []) opts.push(mkOpt(`group:${g.id}`, `Group: ${g.name}`));
    q("#rem-dest").replaceChildren(...opts);
  }
  function syncReminderFormUi() {
    if (!mountedEl) return;
    const type = q("#rem-trigger-type").value, deliv = q("#rem-delivery").value, rec = q("#rem-recurrence").value;
    const reg = q("#rem-region-mode").value, isGroup = q("#rem-dest").value.startsWith("group:");
    q("#rem-row-target").classList.toggle("hidden", type === "visible_count");
    q("#rem-row-count").classList.toggle("hidden", type !== "visible_count");
    q("#rem-row-lead").classList.toggle("hidden", type !== "event_before");
    q("#rem-rec-extra").classList.toggle("hidden", rec === "once" || rec === "forever");
    q("#rem-rec-count").classList.toggle("hidden", rec !== "count");
    q("#rem-rec-until").classList.toggle("hidden", rec !== "until_date");
    q("#rem-region-box").classList.toggle("hidden", reg === "none");
    q("#rem-region-cardinal").classList.toggle("hidden", reg !== "cardinal");
    q("#rem-az-min").classList.toggle("hidden", reg !== "custom");
    q("#rem-az-max").classList.toggle("hidden", reg !== "custom");
    const nowOpt = q('#rem-delivery option[value="now"]');
    if (nowOpt) nowOpt.disabled = isGroup;
    if (isGroup && deliv === "now") q("#rem-delivery").value = "soon";
    const warnEl = q("#rem-delivery-warn"), curDeliv = q("#rem-delivery").value;
    if (isGroup && deliv === "now") { warnEl.textContent = "Group chats only support 'Reach out soon' or 'Memory only'."; warnEl.classList.remove("hidden"); }
    else if (curDeliv === "now") { warnEl.textContent = "Kindroid limits '--reach-out now' to 12/day per account and honors quiet hours."; warnEl.classList.remove("hidden"); }
    else warnEl.classList.add("hidden");
  }
  async function loadRemindersAndRender() {
    const store = await readKinFile(REMINDERS_PATH);
    reminders = Array.isArray(store?.reminders) ? store.reminders : [];
    renderRemindersList();
  }
  function renderRemindersList() {
    if (!mountedEl) return;
    const box = q("#kin-rem-list"); box.replaceChildren();
    if (!reminders.length) { box.appendChild(mk("div", "muted-small", "No sky reminders yet. Create one above to schedule via the orchestrator.")); return; }
    for (const r of reminders) {
      const card = mk("div", "kin-rem-card"), head = mk("div");
      head.style.cssText = "display:flex;justify-content:space-between;gap:6px;align-items:center;";
      head.append(mk("strong", null, r.title || r.targetQuery || r.eventQuery || r.triggerType), mk("span", "muted-small", r.enabled ? "Active" : "Paused"));
      const nextStr = r.nextEventIso ? new Date(r.nextEventIso).toLocaleString() : "Scanning";
      const sub1 = mk("div", "muted-small", `${r.detail || r.triggerType} • Next: ${nextStr}`);
      const sub2 = mk("div", "muted-small", `Delivery: ${r.delivery} • ${r.recurrence}${r.lastStatus ? ` • ${r.lastStatus}` : ""}`);
      const row = mk("div", "btn-row");
      const tog = mk("button", "mini-btn", r.enabled ? "Pause" : "Enable");
      tog.addEventListener("click", async () => {
        tog.disabled = true;
        try {
          r.enabled = !r.enabled;
          await writeKinFile(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders });
          await submitMailboxJob("kin_reminders_sync", {});
          await loadRemindersAndRender();
        } catch (err) { host.showToast(`Reminder update failed: ${err.message}`); tog.disabled = false; }
      });
      const editBtn = mk("button", "mini-btn", "Edit");
      editBtn.addEventListener("click", () => populateReminderForm(r));
      const del = mk("button", "mini-btn danger", "Delete");
      del.addEventListener("click", async () => {
        del.disabled = true;
        try {
          reminders = reminders.filter((x) => x.id !== r.id);
          await writeKinFile(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders });
          await submitMailboxJob("kin_reminders_sync", {});
          renderRemindersList();
        } catch (err) { host.showToast(`Delete failed: ${err.message}`); del.disabled = false; }
      });
      row.append(tog, editBtn, del);
      card.append(head, sub1, sub2, row);
      box.appendChild(card);
    }
  }
  function populateReminderForm(r) {
    if (!mountedEl) return;
    editingReminderId = r.id; q("#kin-rem-form-title").textContent = "Edit Sky Reminder"; q("#btn-kin-rem-cancel").classList.remove("hidden");
    q("#rem-trigger-type").value = r.triggerType || "object_best_vis";
    q("#rem-dest").value = r.destination?.type === "group" && r.destination.groupId ? `group:${r.destination.groupId}` : "main";
    q("#rem-target-query").value = r.targetQuery || r.eventQuery || "";
    q("#rem-min-count").value = String(r.minCount || 3); q("#rem-count-cat").value = r.category || "any";
    q("#rem-lead-min").value = String(r.leadMinutes || 30); q("#rem-delivery").value = r.delivery || "soon";
    q("#rem-recurrence").value = r.recurrence || "once";
    q("#rem-rec-count").value = String(r.remainingCount || 5);
    q("#rem-rec-until").value = r.untilIso || "";
    q("#rem-use-light").checked = r.useLightSettings !== false;
    q("#rem-region-mode").value = r.skyRegion?.enabled ? (r.skyRegion.mode || "custom") : "none";
    if (r.skyRegion?.cardinal) q("#rem-region-cardinal").value = r.skyRegion.cardinal;
    if (Number.isFinite(r.skyRegion?.minAz)) q("#rem-az-min").value = String(Math.round(r.skyRegion.minAz));
    if (Number.isFinite(r.skyRegion?.maxAz)) q("#rem-az-max").value = String(Math.round(r.skyRegion.maxAz));
    if (Number.isFinite(r.skyRegion?.minAlt)) q("#rem-alt-min").value = String(Math.round(r.skyRegion.minAlt));
    syncReminderFormUi();
  }
  async function saveReminderFromForm() {
    if (!mountedEl) return;
    const type = q("#rem-trigger-type").value, rawQ = q("#rem-target-query").value.trim();
    if (type !== "visible_count" && !rawQ) { host.showToast("Enter an object or event name."); return; }
    const destVal = q("#rem-dest").value, isGroup = destVal.startsWith("group:"), regMode = q("#rem-region-mode").value, rec = q("#rem-recurrence").value, st = host.getState();
    const rem = {
      id: editingReminderId || uid(), enabled: true, kinId: activeKinId,
      title: type === "visible_count" ? `${q("#rem-min-count").value}+ ${q("#rem-count-cat").value}` : rawQ,
      triggerType: type, targetQuery: rawQ, eventQuery: rawQ, minCount: Number(q("#rem-min-count").value) || 3,
      category: q("#rem-count-cat").value, leadMinutes: Number(q("#rem-lead-min").value) || 30,
      useLightSettings: q("#rem-use-light").checked,
      location: { name: st.location.name, lat: st.location.lat, lon: st.location.lon, tz: st.location.tz || null, equipmentMode: st.equipmentMode },
      bortle: st.bortle,
      skyRegion: { enabled: regMode !== "none", mode: regMode === "none" ? "custom" : regMode, cardinal: q("#rem-region-cardinal").value, minAz: Number(q("#rem-az-min").value) || 0, maxAz: Number(q("#rem-az-max").value) || 360, minAlt: Number(q("#rem-alt-min").value) || 0, maxAlt: 90 },
      recurrence: rec, remainingCount: rec === "count" ? Math.max(1, Number(q("#rem-rec-count").value) || 5) : null,
      untilIso: rec === "until_date" ? q("#rem-rec-until").value : null,
      delivery: isGroup && q("#rem-delivery").value === "now" ? "soon" : q("#rem-delivery").value,
      destination: isGroup ? { type: "group", groupId: destVal.slice(6) } : { type: "main" }, nextWakeIso: null
    };
    const idx = reminders.findIndex((x) => x.id === rem.id);
    if (idx >= 0) reminders[idx] = rem; else reminders.unshift(rem);
    editingReminderId = null; q("#kin-rem-form-title").textContent = "New Sky Reminder"; q("#btn-kin-rem-cancel").classList.add("hidden");
    await writeKinFile(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders });
    host.showToast("Scheduling reminder…");
    try { await submitMailboxJob("kin_reminders_sync", {}); await loadRemindersAndRender(); host.showToast("Reminder scheduled!"); }
    catch (err) { host.showToast(`Schedule sync failed: ${err.message}`); }
  }
  function bindPanelEvents() {
    q("#close-kin-panel").addEventListener("click", () => host.setPanelOpen(mountedEl, false));
    q("#tab-kin-messages").addEventListener("click", () => switchTab("messages"));
    q("#tab-kin-reminders").addEventListener("click", () => switchTab("reminders"));
    q("#kin-select").addEventListener("change", async (e) => { activeKinId = e.target.value; activeThreadId = "main"; await loadAvatarForKin(activeKinId); renderPanel(); });
    q("#kin-thread-select").addEventListener("change", (e) => { activeThreadId = e.target.value; renderMessages(); });
    q("#btn-kin-del-thread").addEventListener("click", async () => {
      if (activeThreadId === "main" || !activeKinId) return;
      const doc = await ensureKinChatLoaded(activeKinId); delete doc.threads[activeThreadId]; activeThreadId = "main"; await saveKinChat(activeKinId); renderMessages();
    });
    q("#btn-kin-clear-menu").addEventListener("click", () => q("#kin-clear-confirm").classList.toggle("hidden"));
    q("#btn-kin-clear-cancel").addEventListener("click", () => q("#kin-clear-confirm").classList.add("hidden"));
    q("#btn-kin-clear-one").addEventListener("click", async () => {
      q("#kin-clear-confirm").classList.add("hidden");
      if (!activeKinId) return;
      chatByKin.set(activeKinId, { version: 1, kinId: activeKinId, threads: { main: { id: "main", kind: "main", title: "Main Chat", messages: [] } } });
      activeThreadId = "main"; await saveKinChat(activeKinId); renderMessages(); host.showToast("Cleared active Kin's chat history.");
    });
    q("#btn-kin-clear-all").addEventListener("click", async () => {
      q("#kin-clear-confirm").classList.add("hidden");
      for (const k of kins) { chatByKin.set(k.id, { version: 1, kinId: k.id, threads: { main: { id: "main", kind: "main", title: "Main Chat", messages: [] } } }); await saveKinChat(k.id); }
      activeThreadId = "main"; renderMessages(); host.showToast("Cleared chat history for all Kins.");
    });
    q("#btn-kin-send").addEventListener("click", sendChatMessage);
    q("#kin-chat-input").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); sendChatMessage(); } });
    for (const sel of ["#rem-trigger-type", "#rem-dest", "#rem-delivery", "#rem-recurrence", "#rem-region-mode"]) q(sel).addEventListener("change", syncReminderFormUi);
    q("#btn-rem-use-view").addEventListener("click", () => {
      const cam = host.getState().camera, half = Math.min(85, Math.max(8, cam.fov * 0.5));
      q("#rem-region-mode").value = "custom";
      q("#rem-az-min").value = String(Math.round((cam.az - half + 360) % 360));
      q("#rem-az-max").value = String(Math.round((cam.az + half) % 360));
      q("#rem-alt-min").value = String(Math.max(0, Math.round(cam.alt - half * 0.7)));
      syncReminderFormUi(); host.showToast("Captured current sky view bounds.");
    });
    q("#btn-kin-rem-cancel").addEventListener("click", () => { editingReminderId = null; q("#kin-rem-form-title").textContent = "New Sky Reminder"; q("#btn-kin-rem-cancel").classList.add("hidden"); });
    q("#btn-rem-save").addEventListener("click", saveReminderFromForm);
  }
  return {
    async init() {
      onAttachedKinsChanged((d) => { if (d?.ok) applyKinsData(d.kins, d.current, false); });
      const cached = await readKinFile("cache/kins.json");
      if (cached?.kins?.length) applyKinsData(cached.kins, null, true);
      await refreshKins({ withGroups: false, fallbackBackend: true });
    },
    isEnabled, syncVisibility,
    async open(tab = "messages") { if (!isEnabled()) return; mountDom(); await refreshKins({ withGroups: true }); await renderPanel(); switchTab(tab); host.setPanelOpen(mountedEl, true); },
    async openForSubject(item) {
      if (!isEnabled() || !item) return;
      await this.open("messages");
      const doc = await ensureKinChatLoaded(activeKinId), tid = subjectIdFor(item);
      if (!Object.hasOwn(doc.threads, tid)) {
        pruneThreads(doc);
        doc.threads[tid] = { id: tid, kind: "subject", title: item.name || item.id || item.hip || "Object", subject: { kind: item.kind, name: item.name || item.id, mag: item.mag ?? null, ra: item.ra ?? null, dec: item.dec ?? null, summary: item.summary || null }, messages: [] };
        await saveKinChat(activeKinId);
      }
      activeThreadId = tid; renderMessages(); q("#kin-chat-input")?.focus();
    },
    async openReminderForSubject(item) {
      if (!isEnabled() || !item) return;
      await this.open("reminders");
      q("#rem-trigger-type").value = item.kind === "event" ? "event_before" : "object_best_vis";
      q("#rem-target-query").value = item.name || item.id || "";
      syncReminderFormUi();
    },
    close() { if (mountedEl) host.setPanelOpen(mountedEl, false); },
    isOpen() { return Boolean(mountedEl && host.isPanelOpen(mountedEl)); }
  };
}
