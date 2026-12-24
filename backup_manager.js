/** @file Cross-version JSON Backup & Restore manager (Kindroid, web & offline builds) */
import { isEmbeddedInKindroid, readKinJson, writeKinFile, saveKinFile, submitMailboxJob } from "./platform_bridge.js";
import { CHAT_INDEX_PATH, KIN_SETTINGS_PATH, REMINDERS_PATH, normalizeKinSettings, chatStoragePath, chatIndexKey, buildChatMetaRow } from "./shared_utils.js";
const SETTINGS_PATH = "state/settings.json", LOG_PATH = "state/observing_log.json", WATCHLISTS_PATH = "state/planner_watchlists.json";
const isObj = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v));
const isSafeChat = (p) => { const s = String(p || ""); return s.startsWith("kin_chat/") && !s.includes("..") && !s.includes("\\") && !s.includes("\0"); };
const LABELS = { settings: "Settings & Presets", observingLog: "Observing Log, Favs & Pins", watchlists: "Watchlists", kinSettings: "Kin Options", kinReminders: "Sky Reminders", kinChats: "Kin Chat Logs" };
const remList = (v) => (Array.isArray(v) ? v : Array.isArray(v?.reminders) ? v.reminders : null);
const readOpt = async (p) => { const r = await readKinJson(p); return r?.ok && !r.missing ? r.data : null; };
/** Build a portable backup JSON object for selected categories (shared only on standalone) @param {obj} [opts] Category flags @returns {Promise<obj>} Backup payload */
export async function exportBackupPayload(opts = {}) {
 const sa = Boolean(opts.isStandalone), out = { app: "stargazer", schema: 1, exportedAtIso: new Date().toISOString() };
 if (opts.includeSettings !== false) out.settings = (await readOpt(SETTINGS_PATH)) || null;
 if (opts.includeLog !== false) { const l = await readOpt(LOG_PATH); out.observingLog = isObj(l) ? l : { favorites: [], observed: [], pinned: [] }; }
 if (opts.includeWatchlists !== false) { const w = await readOpt(WATCHLISTS_PATH); out.watchlists = isObj(w) ? w : { version: 1, items: [] }; }
 if (!sa && opts.includeKinSettings !== false) { const k = await readOpt(KIN_SETTINGS_PATH); if (isObj(k)) out.kinSettings = k; }
 if (!sa && opts.includeKinReminders !== false) { const r = await readOpt(REMINDERS_PATH); out.kinReminders = { version: 1, reminders: remList(r) || [] }; }
 if (!sa && opts.includeKinChats) {
  const idx = await readOpt(CHAT_INDEX_PATH), chats = [];
  if (isObj(idx?.chats)) for (const m of Object.values(idx.chats)) {
   if (!m?.kinId || !m?.chatId) continue;
   const p = m.filePath || chatStoragePath(m.kinId, m.chatId);
   if (!isSafeChat(p)) continue;
   const d = await readOpt(p);
   if (isObj(d)) chats.push({ ...d, kinId: String(d.kinId || m.kinId), chatId: String(d.chatId || m.chatId) });
  }
  out.kinChats = { version: 2, chats };
 }
 return out;
}
/** Validate a backup object and list supported vs. ignored categories for this edition @param {any} raw Parsed JSON @param {{isStandalone?:bool}} [opts] Mode opts @returns {obj} Summary */
export function summarizeBackupPayload(raw, { isStandalone = false } = {}) {
 if (!isObj(raw)) return { ok: false, error: "Backup must be a JSON object." };
 if (raw.app && String(raw.app).toLowerCase() !== "stargazer") return { ok: false, error: "Not a Stargazer backup file." };
 const supported = [], ignored = [], counts = {};
 const add = (k, kinOnly, n = null) => { (kinOnly && isStandalone ? ignored : supported).push(LABELS[k]); if (!(kinOnly && isStandalone) && n != null) counts[k] = n; };
 if (isObj(raw.settings)) add("settings", false);
 if (isObj(raw.observingLog)) add("observingLog", false, ["favorites", "observed", "pinned"].reduce((a, f) => a + (Array.isArray(raw.observingLog[f]) ? raw.observingLog[f].length : 0), 0));
 if (isObj(raw.watchlists) && Array.isArray(raw.watchlists.items)) add("watchlists", false, raw.watchlists.items.length);
 if (isObj(raw.kinSettings)) add("kinSettings", true);
 const rems = remList(raw.kinReminders);
 if (rems) add("kinReminders", true, rems.length);
 if (Array.isArray(raw.kinChats?.chats)) add("kinChats", true, raw.kinChats.chats.length);
 if (!supported.length) return { ok: false, error: ignored.length ? "This backup only contains categories unsupported in this edition." : "Backup contains no recognized Stargazer data." };
 return { ok: true, supported, ignored, counts };
}
/** Restore a backup JSON object; replaces present categories, preserves build-only settings keys, merges Kin chats by thread key, and ignores unsupported categories @param {any} raw Parsed JSON @param {{isStandalone?:bool}} [opts] Mode opts @returns {Promise<obj>} Restore outcome */
export async function importBackupPayload(raw, { isStandalone = false } = {}) {
 const info = summarizeBackupPayload(raw, { isStandalone });
 if (!info.ok) return { ok: false, error: info.error };
 const restored = []; let kinChanged = false;
 if (isObj(raw.settings)) {
  const prev = (await readOpt(SETTINGS_PATH)) || {}, next = { ...raw.settings };
  if (isObj(raw.settings.toggles)) next.toggles = { ...raw.settings.toggles };
  if (isStandalone) { if (typeof next.eventsAutoRefresh !== "boolean" && typeof prev.eventsAutoRefresh === "boolean") next.eventsAutoRefresh = prev.eventsAutoRefresh; }
  else {
   if (!isObj(next.packSource) && isObj(prev.packSource)) next.packSource = { ...prev.packSource };
   if (typeof next.toggles?.kinIntegration !== "boolean" && typeof prev.toggles?.kinIntegration === "boolean") next.toggles = { ...(isObj(next.toggles) ? next.toggles : {}), kinIntegration: prev.toggles.kinIntegration };
  }
  await writeKinFile(SETTINGS_PATH, next); restored.push(LABELS.settings);
 }
 if (isObj(raw.observingLog)) {
  await writeKinFile(LOG_PATH, { favorites: Array.isArray(raw.observingLog.favorites) ? raw.observingLog.favorites : [], observed: Array.isArray(raw.observingLog.observed) ? raw.observingLog.observed : [], pinned: Array.isArray(raw.observingLog.pinned) ? raw.observingLog.pinned : [] });
  restored.push(LABELS.observingLog);
 }
 if (isObj(raw.watchlists) && Array.isArray(raw.watchlists.items)) {
  await writeKinFile(WATCHLISTS_PATH, { version: 1, updatedAtMs: Date.now(), items: raw.watchlists.items.slice(0, 50) });
  restored.push(LABELS.watchlists);
 }
 if (!isStandalone && isObj(raw.kinSettings)) { await writeKinFile(KIN_SETTINGS_PATH, normalizeKinSettings(raw.kinSettings)); restored.push(LABELS.kinSettings); kinChanged = true; }
 const rems = !isStandalone ? remList(raw.kinReminders) : null;
 if (rems) {
  await writeKinFile(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders: rems.filter(isObj).slice(0, 100) });
  if (isEmbeddedInKindroid()) submitMailboxJob("kin_reminders_sync", {}).catch(() => {});
  restored.push(LABELS.kinReminders); kinChanged = true;
 }
 if (!isStandalone && Array.isArray(raw.kinChats?.chats)) {
  const prevIdx = await readOpt(CHAT_INDEX_PATH);
  const idx = isObj(prevIdx?.chats) ? { version: 2, updatedAtMs: Date.now(), migratedKins: Array.isArray(prevIdx.migratedKins) ? prevIdx.migratedKins : [], chats: { ...prevIdx.chats } } : { version: 2, updatedAtMs: Date.now(), migratedKins: [], chats: {} };
  let merged = 0;
  for (const rDoc of raw.kinChats.chats) {
   if (!isObj(rDoc) || !rDoc.kinId || !rDoc.chatId) continue;
   const kinId = String(rDoc.kinId), chatId = String(rDoc.chatId), fp = chatStoragePath(kinId, chatId);
   if (!isSafeChat(fp)) continue;
   const doc = { ...rDoc, version: 2, kinId, chatId, filePath: fp, messages: Array.isArray(rDoc.messages) ? rDoc.messages : [] }, key = chatIndexKey(kinId, chatId);
   await writeKinFile(fp, doc); idx.chats[key] = buildChatMetaRow(doc, Object.hasOwn(idx.chats, key) ? idx.chats[key] : null); merged++;
  }
  if (merged > 0 || !prevIdx) { idx.updatedAtMs = Date.now(); await writeKinFile(CHAT_INDEX_PATH, idx); }
  restored.push(LABELS.kinChats); kinChanged = true;
 }
 const [settings, log] = await Promise.all([readOpt(SETTINGS_PATH), readOpt(LOG_PATH)]);
 return { ok: true, settings, log, restored, ignored: info.ignored, kinChanged };
}
/** Bind Backup & Restore toggles, Export button, and File/Paste Import modal inside Settings @param {obj} host Host UI hooks @returns {void} */
export function bindBackupControls({ $, applyLoadedSettingsDoc, applyLoadedLogDoc, backfillLocationTimezones, syncUiControls, showConfirmDialog, showExportFallbackModal, showToast, getPlanner, getCompanion, isStandalone = false }) {
 const byId = $, modal = byId("app-import-modal"), fileInp = byId("backup-import-file"), ta = byId("import-modal-text");
 const chk = (id, d = true) => (byId(id) ? Boolean(byId(id).checked) : d);
 const close = () => { modal?.classList.add("hidden"); modal?.setAttribute("aria-hidden", "true"); };
 let exportInFlight = false;
 const exportBtn = byId("btn-backup-export");
 exportBtn?.addEventListener("click", async () => {
  if (exportInFlight) return;
  const opts = { isStandalone, includeSettings: chk("bak-settings"), includeLog: chk("bak-log"), includeWatchlists: chk("bak-watchlists"), includeKinSettings: chk("bak-kin-settings"), includeKinReminders: chk("bak-kin-reminders"), includeKinChats: chk("bak-kin-chats", false) };
  if (!(opts.includeSettings || opts.includeLog || opts.includeWatchlists || (!isStandalone && (opts.includeKinSettings || opts.includeKinReminders || opts.includeKinChats)))) { showToast("Select at least one category to export."); return; }
  const origLabel = exportBtn.textContent;
  exportInFlight = true; exportBtn.disabled = true; exportBtn.textContent = "Exporting...";
  showToast("Data export in progress, please wait...");
  await new Promise((r) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => setTimeout(r, 0)) : setTimeout(r, 0)));
  try {
   const content = JSON.stringify(await exportBackupPayload(opts), null, 2), filename = `stargazer_backup_${new Date().toISOString().slice(0, 10)}.json`;
   const res = await saveKinFile(filename, content);
   if (res.ok) showToast("Data export finished!");
   else if (res.canceled) showToast("Export canceled.");
   else { showExportFallbackModal?.({ filename, content }); showToast("Export ready — copy from the preview dialog."); }
  } catch (err) { showToast(`Export failed: ${err.message}`); }
  finally { exportInFlight = false; exportBtn.disabled = false; exportBtn.textContent = origLabel; }
 });
 byId("btn-backup-import")?.addEventListener("click", () => { if (!modal) return; if (ta) ta.value = ""; modal.classList.remove("hidden"); modal.setAttribute("aria-hidden", "false"); ta?.focus(); });
 byId("btn-import-cancel")?.addEventListener("click", close);
 byId("btn-import-choose-file")?.addEventListener("click", () => fileInp?.click());
 fileInp?.addEventListener("change", async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f && ta) try { ta.value = await f.text(); } catch (err) { showToast(`File read failed: ${err.message}`); } });
 byId("btn-import-apply")?.addEventListener("click", async () => {
  const txt = String(ta?.value || "").trim();
  if (!txt) { showToast("Choose a JSON file or paste backup JSON first."); return; }
  try {
   const parsed = JSON.parse(txt), info = summarizeBackupPayload(parsed, { isStandalone });
   if (!info.ok) throw new Error(info.error);
   const msg = [`Restore: ${info.supported.join(", ")}.`, ...(info.ignored.length ? [`Ignored in this edition: ${info.ignored.join(", ")}.`] : []), isStandalone ? "Present categories replace local data. Omitted categories stay untouched." : "Present categories replace local data (Kin chats merge by thread). Omitted categories stay untouched."].join("\n");
   if (!(await showConfirmDialog({ title: "Restore Backup", message: msg, confirmLabel: "Restore" }))) return;
   const res = await importBackupPayload(parsed, { isStandalone });
   if (!res.ok) throw new Error(res.error || "Restore failed");
   close();
   if (res.settings) applyLoadedSettingsDoc(res.settings);
   if (res.log) applyLoadedLogDoc(res.log);
   await getPlanner?.()?.reloadWatchlists?.();
   if (res.kinChanged) await getCompanion?.()?.reloadFromStorage?.();
   backfillLocationTimezones(); syncUiControls();
   showToast(res.ignored.length ? `Restored (${res.ignored.length} unsupported skipped).` : "Backup restored!");
  } catch (err) { showToast(`Restore failed: ${err.message}`); }
 });
}
