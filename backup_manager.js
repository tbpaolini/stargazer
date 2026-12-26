/** @file Cross-version JSON Backup & Restore manager (Kindroid, web & offline builds) */
import { isEmbeddedInKindroid, readKinJson, writeKinFile, saveKinFile, submitMailboxJob } from "./platform_bridge.js";
import { t } from "./i18n.js";
import { CHAT_INDEX_PATH, KIN_SETTINGS_PATH, REMINDERS_PATH, normalizeKinSettings, chatStoragePath, chatIndexKey, buildChatMetaRow } from "./shared_utils.js";
const SETTINGS_PATH = "state/settings.json", LOG_PATH = "state/observing_log.json", WATCHLISTS_PATH = "state/planner_watchlists.json";
const isObj = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v));
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const stripForbiddenKeys = (obj) => {
 if (!isObj(obj)) return {};
 const clean = {};
 for (const [k, v] of Object.entries(obj)) if (!FORBIDDEN_KEYS.has(k)) clean[k] = v;
 return clean;
};
const isSafeChat = (p) => { const s = String(p || ""); return s.startsWith("kin_chat/") && !s.includes("..") && !s.includes("\\") && !s.includes("\0"); };
const labelFor = (k) => ({ settings: t("backup.settings"), observingLog: t("backup.log"), watchlists: t("backup.watchlists"), kinSettings: t("backup.kin_opts"), kinReminders: t("backup.reminders"), kinChats: t("backup.chats") })[k] || k;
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
 if (!isObj(raw)) return { ok: false, error: t("backup.err_not_object") };
 if (raw.app && String(raw.app).toLowerCase() !== "stargazer") return { ok: false, error: t("backup.err_not_stargazer") };
 const supported = [], ignored = [], counts = {};
 const add = (k, kinOnly, n = null) => { (kinOnly && isStandalone ? ignored : supported).push(labelFor(k)); if (!(kinOnly && isStandalone) && n != null) counts[k] = n; };
 if (isObj(raw.settings)) add("settings", false);
 if (isObj(raw.observingLog)) add("observingLog", false, ["favorites", "observed", "pinned"].reduce((a, f) => a + (Array.isArray(raw.observingLog[f]) ? raw.observingLog[f].length : 0), 0));
 if (isObj(raw.watchlists) && Array.isArray(raw.watchlists.items)) add("watchlists", false, raw.watchlists.items.length);
 if (isObj(raw.kinSettings)) add("kinSettings", true);
 const rems = remList(raw.kinReminders);
 if (rems) add("kinReminders", true, rems.length);
 if (Array.isArray(raw.kinChats?.chats)) add("kinChats", true, raw.kinChats.chats.length);
 if (!supported.length) return { ok: false, error: ignored.length ? t("backup.err_unsupported_only") : t("backup.err_no_data") };
 return { ok: true, supported, ignored, counts };
}
/** Restore a backup JSON object; replaces present categories, preserves build-only settings keys, merges Kin chats by thread key, and ignores unsupported categories @param {any} raw Parsed JSON @param {{isStandalone?:bool}} [opts] Mode opts @returns {Promise<obj>} Restore outcome */
export async function importBackupPayload(raw, { isStandalone = false } = {}) {
 const info = summarizeBackupPayload(raw, { isStandalone });
 if (!info.ok) return { ok: false, error: info.error };
 const restored = []; let kinChanged = false;
 if (isObj(raw.settings)) {
  const prev = (await readOpt(SETTINGS_PATH)) || {}, next = stripForbiddenKeys(raw.settings);
  if (isObj(raw.settings.toggles)) next.toggles = stripForbiddenKeys(raw.settings.toggles);
  if (isStandalone) { if (typeof next.eventsAutoRefresh !== "boolean" && typeof prev.eventsAutoRefresh === "boolean") next.eventsAutoRefresh = prev.eventsAutoRefresh; }
  else {
   if (!isObj(next.packSource) && isObj(prev.packSource)) next.packSource = { ...prev.packSource };
   if (typeof next.toggles?.kinIntegration !== "boolean" && typeof prev.toggles?.kinIntegration === "boolean") next.toggles = { ...(isObj(next.toggles) ? next.toggles : {}), kinIntegration: prev.toggles.kinIntegration };
  }
  await writeKinFile(SETTINGS_PATH, next); restored.push(labelFor("settings"));
 }
 if (isObj(raw.observingLog)) {
  await writeKinFile(LOG_PATH, { favorites: Array.isArray(raw.observingLog.favorites) ? raw.observingLog.favorites : [], observed: Array.isArray(raw.observingLog.observed) ? raw.observingLog.observed : [], pinned: Array.isArray(raw.observingLog.pinned) ? raw.observingLog.pinned : [] });
  restored.push(labelFor("observingLog"));
 }
 if (isObj(raw.watchlists) && Array.isArray(raw.watchlists.items)) {
  await writeKinFile(WATCHLISTS_PATH, { version: 1, updatedAtMs: Date.now(), items: raw.watchlists.items.slice(0, 50) });
  restored.push(labelFor("watchlists"));
 }
 if (!isStandalone && isObj(raw.kinSettings)) { await writeKinFile(KIN_SETTINGS_PATH, normalizeKinSettings(raw.kinSettings)); restored.push(labelFor("kinSettings")); kinChanged = true; }
 const rems = !isStandalone ? remList(raw.kinReminders) : null;
 if (rems) {
  await writeKinFile(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders: rems.filter(isObj).slice(0, 100) });
  if (isEmbeddedInKindroid()) submitMailboxJob("kin_reminders_sync", {}).catch(() => {});
  restored.push(labelFor("kinReminders")); kinChanged = true;
 }
 if (!isStandalone && Array.isArray(raw.kinChats?.chats)) {
  const prevIdxRes = await readKinJson(CHAT_INDEX_PATH);
  if (prevIdxRes && !prevIdxRes.ok && !prevIdxRes.missing) return { ok: false, error: t("backup.chat_idx_err") };
  const prevIdx = prevIdxRes?.ok && !prevIdxRes.missing ? prevIdxRes.data : null;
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
  restored.push(labelFor("kinChats")); kinChanged = true;
 }
 const [settings, log] = await Promise.all([readOpt(SETTINGS_PATH), readOpt(LOG_PATH)]);
 return { ok: true, settings, log, restored, ignored: info.ignored, kinChanged };
}
/** Bind Backup & Restore toggles, Export button, and File/Paste Import modal inside Settings @param {obj} host Host UI hooks @returns {void} */
export function bindBackupControls({ $, applyLoadedSettingsDoc, applyLoadedLogDoc, backfillLocationTimezones, syncUiControls, showConfirmDialog, showExportFallbackModal, showToast, getPlanner, getCompanion, isStandalone = false }) {
 const byId = $, modal = byId("app-import-modal"), fileInp = byId("backup-import-file"), ta = byId("import-modal-text");
 const chk = (id, d = true) => (byId(id) ? Boolean(byId(id).checked) : d);
 const close = () => { modal?.classList.add("hidden"); modal?.setAttribute("aria-hidden", "true"); };
 const exportBtn = byId("btn-backup-export"), importOpenBtn = byId("btn-backup-import"), applyBtn = byId("btn-import-apply"), cancelBtn = byId("btn-import-cancel"), chooseBtn = byId("btn-import-choose-file");
 let exportInFlight = false, importInFlight = false;
 exportBtn?.addEventListener("click", async () => {
  if (exportInFlight || importInFlight) return;
  const opts = { isStandalone, includeSettings: chk("bak-settings"), includeLog: chk("bak-log"), includeWatchlists: chk("bak-watchlists"), includeKinSettings: chk("bak-kin-settings"), includeKinReminders: chk("bak-kin-reminders"), includeKinChats: chk("bak-kin-chats", false) };
  if (!(opts.includeSettings || opts.includeLog || opts.includeWatchlists || (!isStandalone && (opts.includeKinSettings || opts.includeKinReminders || opts.includeKinChats)))) { showToast(t("backup.select_one")); return; }
  exportInFlight = true;
  if (exportBtn) { exportBtn.disabled = true; exportBtn.textContent = t("backup.exporting"); }
  if (importOpenBtn) importOpenBtn.disabled = true;
  showToast(t("backup.export_in_progress"));
  await new Promise((r) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => setTimeout(r, 0)) : setTimeout(r, 0)));
  try {
   const content = JSON.stringify(await exportBackupPayload(opts), null, 2), filename = `stargazer_backup_${new Date().toISOString().slice(0, 10)}.json`;
   const res = await saveKinFile(filename, content);
   if (res.ok) showToast(t("backup.exported"));
   else if (res.canceled) showToast(t("backup.export_canceled"));
   else { showExportFallbackModal?.({ filename, content }); showToast(t("backup.export_ready_copy")); }
  } catch (err) { showToast(t("backup.export_failed", { msg: err.message })); }
  finally {
   exportInFlight = false;
   if (exportBtn) { exportBtn.disabled = false; exportBtn.textContent = t("cfg.backup_export"); }
   if (importOpenBtn) importOpenBtn.disabled = false;
  }
 });
 importOpenBtn?.addEventListener("click", () => { if (exportInFlight || importInFlight || !modal) return; if (ta) ta.value = ""; modal.classList.remove("hidden"); modal.setAttribute("aria-hidden", "false"); ta?.focus(); });
 cancelBtn?.addEventListener("click", () => { if (!importInFlight) close(); });
 chooseBtn?.addEventListener("click", () => { if (!importInFlight) fileInp?.click(); });
 fileInp?.addEventListener("change", async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f && ta) try { ta.value = await f.text(); } catch (err) { showToast(t("backup.file_read_failed", { msg: err.message })); } });
 applyBtn?.addEventListener("click", async () => {
  if (importInFlight || exportInFlight) return;
  const txt = String(ta?.value || "").trim();
  if (!txt) { showToast(t("backup.choose_or_paste")); return; }
  importInFlight = true;
  let restoringUi = false;
  const setImportBusy = (busy) => {
   if (applyBtn) { applyBtn.disabled = busy; applyBtn.textContent = busy ? t("backup.restoring") : t("modal.import_apply"); }
   if (cancelBtn) cancelBtn.disabled = busy;
   if (chooseBtn) chooseBtn.disabled = busy;
   if (exportBtn) exportBtn.disabled = busy;
   if (importOpenBtn) importOpenBtn.disabled = busy;
  };
  try {
   const parsed = JSON.parse(txt), info = summarizeBackupPayload(parsed, { isStandalone });
   if (!info.ok) throw new Error(info.error);
   const msg = [t("backup.restore_line", { items: info.supported.join(", ") }), ...(info.ignored.length ? [t("backup.ignored_line", { items: info.ignored.join(", ") })] : []), isStandalone ? t("backup.replace_standalone") : t("backup.replace_kindroid")].join("\n");
   if (!(await showConfirmDialog({ title: t("backup.restore_title"), message: msg, confirmLabel: t("backup.restore_confirm") }))) return;
   restoringUi = true; setImportBusy(true); showToast(t("backup.restore_in_progress"));
   await new Promise((r) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => setTimeout(r, 0)) : setTimeout(r, 0)));
   const res = await importBackupPayload(parsed, { isStandalone });
   if (!res.ok) throw new Error(res.error || t("backup.restore_err_generic"));
   close();
   if (res.settings) applyLoadedSettingsDoc(res.settings);
   if (res.log) applyLoadedLogDoc(res.log);
   await getPlanner?.()?.reloadWatchlists?.();
   if (res.kinChanged) await getCompanion?.()?.reloadFromStorage?.();
   backfillLocationTimezones(); syncUiControls();
   showToast(res.ignored.length ? t("backup.restored_skipped", { count: res.ignored.length }) : t("backup.restored"));
  } catch (err) { showToast(t("backup.restore_failed", { msg: err.message })); }
  finally { importInFlight = false; if (restoringUi) setImportBusy(false); }
 });
}
