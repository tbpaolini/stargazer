/**
 * @file Kindroid CLI wrapper, local KIN_MOCK filesystem emulator, and rate-limited file helpers.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkAndConsumeAiBudget, recordAiOutcome, AiGuardError } from "./ai_guard.js";
import { writeDebugLog } from "./debug_logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, "..");

let debugConfig = { enabled: false };
try {
 debugConfig = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "debug_config.json"), "utf8"));
} catch {
 // Default disabled
}

/**
 * Classify an HTTP status code or Kindroid CLI exit code + stderr snippet into a structured error category.
 * Distinguishes `credits_exhausted` (HTTP 402), `rate_limited` (429 / exit 75), `timeout` (exit 124),
 * `not_found` (404), `auth` (401/403), `bad_request` (400), and `server_error` (5xx).
 * @param {number|null|undefined} codeOrStatus HTTP status or CLI exit code.
 * @param {string} [text] Error body or stderr text.
 * @returns {{kind: string, statusCode: number|null, retryable: boolean, message: string}} Structured classification.
 */
export function classifyError(codeOrStatus, text = "") {
 const msg = String(text || "").trim();
 const statusMatch = msg.match(/\b(400|401|402|403|404|408|429|5\d\d)\b/);
 const statusCode = (Number.isFinite(Number(codeOrStatus)) && Number(codeOrStatus) >= 100)
  ? Number(codeOrStatus)
  : (statusMatch ? Number(statusMatch[1]) : null);
 const exitCode = (Number.isFinite(Number(codeOrStatus)) && Number(codeOrStatus) < 100) ? Number(codeOrStatus) : null;

 if (statusCode === 402 || /credit|insufficient|allowance|payment required/i.test(msg)) {
  return { kind: "credits_exhausted", statusCode: statusCode || 402, retryable: false, message: msg || "Kindroid credits or allowance exhausted (HTTP 402)" };
 }
 if (statusCode === 429 || exitCode === 75 || /rate.?limit|too many requests/i.test(msg)) {
  return { kind: "rate_limited", statusCode: statusCode || 429, retryable: true, message: msg || "Rate limited (429)" };
 }
 if (exitCode === 124 || statusCode === 408 || /timed?\s*out|abort/i.test(msg)) {
  return { kind: "timeout", statusCode: statusCode || 408, retryable: true, message: msg || "Request timed out" };
 }
 if (statusCode === 404 || (/not found|no such file|does not exist/i.test(msg) && !/\b5\d\d\b|timeout|econn|enotfound/i.test(msg))) {
  return { kind: "not_found", statusCode: 404, retryable: false, message: msg || "Not found (404)" };
 }
 if (statusCode === 401 || statusCode === 403) {
  return { kind: "auth", statusCode, retryable: false, message: msg || `Unauthorized (${statusCode})` };
 }
 if (statusCode === 400 || statusCode === 422) {
  return { kind: "bad_request", statusCode, retryable: false, message: msg || `Bad request (${statusCode})` };
 }
 if ((statusCode && statusCode >= 500) || /econn|enotfound|fetch failed|network/i.test(msg)) {
  return { kind: "server_error", statusCode, retryable: true, message: msg || `Server error (${statusCode || exitCode || "?"})` };
 }
 return { kind: "unknown", statusCode, retryable: false, message: msg || `Failed (${codeOrStatus ?? "?"})` };
}

/**
 * Emit an opt-in diagnostic log line to stderr when enabled in debug_config.json.
 * @param {string} msg Log event tag.
 * @param {object|null} [data] Optional JSON-serializable payload.
 * @returns {void}
 */
export function debugLog(msg, data = null) {
 if (!debugConfig?.enabled) return;
 const line = data ? `[stargazer] ${msg} ${JSON.stringify(data)}` : `[stargazer] ${msg}`;
 console.error(line);
}

/* -------------------------------------------------------------------------- */
/* Execution & Validation Helpers                                             */
/* -------------------------------------------------------------------------- */

const writeQueues = new Map();

function sleep(ms) {
 return new Promise((r) => setTimeout(r, ms));
}

function resolveKinExec() {
 const localMjs = path.join(ROOT_DIR, "kin.mjs");
 if (fs.existsSync(localMjs)) {
  return { cmd: process.execPath, prefixArgs: [localMjs] };
 }
 return { cmd: "kin", prefixArgs: [] };
}

function mockFilesDir() {
 const mockPath = process.env.KIN_MOCK;
 return mockPath ? `${mockPath}.files` : null;
}

function appendMockLog(entry) {
 const mockPath = process.env.KIN_MOCK;
 if (!mockPath) return;
 fs.mkdirSync(path.dirname(mockPath), { recursive: true });
 fs.appendFileSync(mockPath, JSON.stringify({ ts: Date.now(), ...entry }) + "\n", "utf8");
}

function validateRelPath(relPath, allowEmpty = false) {
 const s = String(relPath ?? "");
 if (!s) {
  if (allowEmpty) return "";
  throw new Error("Empty kin file path");
 }
 if (s.includes("\0") || s.startsWith("-") || s.startsWith("/") || s.includes("\\") || /(?:^|\/)\.\.(?:\/|$)/.test(s)) {
  throw new Error(`Invalid kin file path: ${s}`);
 }
 return s;
}

function validateId(id, label) {
 const s = String(id ?? "");
 if (!/^[A-Za-z0-9_-]{1,128}$/.test(s)) throw new Error(`Invalid ${label}: ${s}`);
 return s;
}

function guardPositional(str) {
 return str.startsWith("-") ? ` ${str}` : str;
}

function execKinRaw(args, stdinData = null, timeoutMs = 45000) {
 for (const a of args) {
  if (typeof a !== "string" || a.includes("\0")) {
   return Promise.resolve({ code: 1, stdout: "", stderr: "Invalid CLI argument", enoent: false });
  }
 }
 const { cmd, prefixArgs } = resolveKinExec();
 return new Promise((resolve) => {
  let settled = false, stdout = "", stderr = "";
  const child = spawn(cmd, [...prefixArgs, ...args], { cwd: ROOT_DIR, env: process.env, stdio: ["pipe", "pipe", "pipe"] });
  const done = (res) => {
   if (settled) return;
   settled = true;
   clearTimeout(timer);
   resolve(res);
  };
  const timer = setTimeout(() => {
   try { child.kill("SIGKILL"); } catch {}
   done({ code: 124, stdout, stderr: stderr || "kin CLI timed out", enoent: false });
  }, timeoutMs);
  child.stdin.on("error", () => {});
  child.stdout.on("data", (d) => (stdout += d.toString("utf8")));
  child.stderr.on("data", (d) => (stderr += d.toString("utf8")));
  child.on("error", (err) => done({ code: err.code === "ENOENT" ? 127 : 1, stdout, stderr: err.message, enoent: err.code === "ENOENT" }));
  child.on("close", (code) => done({ code: code ?? 1, stdout, stderr, enoent: false }));
  if (stdinData !== null) child.stdin.write(stdinData);
  child.stdin.end();
 });
}

async function runKinWithMockFallback(args, stdinData = null, timeoutMs = 45000) {
 if (process.env.KIN_MOCK && !process.env.KIN_MOCK_USE_CLI) {
  return handleLocalMock(args, stdinData);
 }
 const res = await execKinRaw(args, stdinData, timeoutMs);
 return res.enoent && process.env.KIN_MOCK ? handleLocalMock(args, stdinData) : res;
}

function safeMockPath(relPath) {
 const base = path.resolve(mockFilesDir()), target = path.resolve(base, relPath);
 if (!target.startsWith(base + path.sep) && target !== base) throw new Error(`Invalid mock path: ${relPath}`);
 return target;
}

function handleLocalMock(args, stdinData) {
 const sub = args[0];
 appendMockLog({ cmd: "kin", args });
 if (sub === "files") {
  const op = args[1], rel = args[2] || "", baseDir = mockFilesDir();
  fs.mkdirSync(baseDir, { recursive: true });
  if (op === "get") {
   if (process.env.KIN_MOCK_FAIL_GET && rel === process.env.KIN_MOCK_FAIL_GET) {
    return { code: 124, stdout: "", stderr: "kin CLI timed out" };
   }
   const t = safeMockPath(rel);
   return fs.existsSync(t) ? { code: 0, stdout: fs.readFileSync(t, "utf8"), stderr: "" } : { code: 1, stdout: "", stderr: "404 Not found", notFound: true };
  }
  if (op === "put") {
   const t = safeMockPath(rel);
   fs.mkdirSync(path.dirname(t), { recursive: true });
   fs.writeFileSync(t, stdinData ?? (args[3] ? fs.readFileSync(args[3], "utf8") : ""), "utf8");
   return { code: 0, stdout: "ok", stderr: "" };
  }
  if (op === "ls") {
   const target = rel ? safeMockPath(rel) : baseDir;
   if (!fs.existsSync(target)) return { code: 0, stdout: "", stderr: "" };
   const out = [];
   const walk = (dir, prefix) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
     const full = path.join(dir, e.name), p = prefix ? `${prefix}/${e.name}` : e.name;
     if (e.isDirectory()) walk(full, p);
     else out.push(`${fs.statSync(full).size}\t${p}`);
    }
   };
   if (fs.statSync(target).isDirectory()) walk(target, rel.replace(/\/+$/, ""));
   else out.push(`${fs.statSync(target).size}\t${rel}`);
   return { code: 0, stdout: out.join("\n"), stderr: "" };
  }
  if (op === "rm") {
   const t = safeMockPath(rel);
   if (fs.existsSync(t)) fs.unlinkSync(t);
   return { code: 0, stdout: "ok", stderr: "" };
  }
 }
 if (sub === "kins") return { code: 0, stdout: process.env.KIN_MOCK_KINS || JSON.stringify([{ id: "kin_mock_1", name: "Nova", groups: [{ id: "grp_mock_1", name: "Stargazers Club" }] }]), stderr: "" };
 if (sub === "ask") return { code: 0, stdout: process.env.KIN_MOCK_ASK || JSON.stringify({ reply: "Clear skies!", search: null, actions: [] }), stderr: "" };
 if (sub === "tell") return { code: 0, stdout: "ok", stderr: "" };
 if (sub === "end") return { code: 0, stdout: args.join(" "), stderr: "" };
 return { code: 0, stdout: "", stderr: "" };
}

/* -------------------------------------------------------------------------- */
/* Kindroid Storage (`kin files`)                                             */
/* -------------------------------------------------------------------------- */

function isNotFoundResult(res) {
 if (!res || res.code === 0 || res.code === 75 || res.code === 124) return false;
 if (res.notFound) return true;
 const err = String(res.stderr || "");
 return /\b404\b|not found|no such file|does not exist/i.test(err) && !/\b5\d\d\b|timeout|timed out|could not reach|econn|enotfound|rate/i.test(err);
}

/**
 * Safely read raw UTF-8 text from `kin files`, distinguishing missing (`404`) from transient CLI/timeout errors.
 * Retries exit code `75` (rate limit) with linear backoff.
 * @param {string} relPath Relative path inside program storage.
 * @returns {Promise<{ok: boolean, missing: boolean, code: number, data: string|null, stderr: string}>} Structured read result.
 */
export async function filesGetSafe(relPath) {
 const p = validateRelPath(relPath);
 let res = { code: 1, stdout: "", stderr: "read failed" };
 for (let attempt = 0; attempt < 4; attempt++) {
  res = await runKinWithMockFallback(["files", "get", p]);
  if (res.code === 0) return { ok: true, missing: false, code: 0, statusCode: 200, errorKind: null, data: res.stdout, stderr: "" };
  const cls = classifyError(res.code, res.stderr);
  if (cls.kind === "credits_exhausted") {
   return { ok: false, missing: false, code: res.code, statusCode: cls.statusCode, errorKind: cls.kind, data: null, stderr: cls.message };
  }
  if (res.code === 75) { await sleep(1100 * (attempt + 1)); continue; }
  if (isNotFoundResult(res)) return { ok: true, missing: true, code: res.code, statusCode: 404, errorKind: "not_found", data: null, stderr: res.stderr || "" };
  return { ok: false, missing: false, code: res.code, statusCode: cls.statusCode, errorKind: cls.kind, data: null, stderr: res.stderr || `kin files get ${p} failed (${res.code})` };
 }
 return { ok: false, missing: false, code: res.code, statusCode: 429, errorKind: "rate_limited", data: null, stderr: res.stderr || `kin files get ${p} rate-limited (75)` };
}

/**
 * Safely read and parse a JSON file from `kin files`, distinguishing missing (`404`) from transient errors and corrupt JSON.
 * @param {string} relPath Relative path inside program storage.
 * @returns {Promise<{ok: boolean, missing: boolean, code: number, data: any|null, stderr: string, parseError?: boolean}>} Safe JSON read result.
 */
export async function filesGetJsonSafe(relPath) {
 const rd = await filesGetSafe(relPath);
 if (!rd.ok || rd.missing) return { ...rd, data: null };
 if (!rd.data || !rd.data.trim()) return { ok: true, missing: true, code: 0, data: null, stderr: "" };
 try {
  return { ok: true, missing: false, code: 0, data: JSON.parse(rd.data), stderr: "" };
 } catch {
  return { ok: false, missing: false, code: 0, data: null, stderr: `Invalid JSON in ${relPath}`, parseError: true };
 }
}

/**
 * Read raw UTF-8 text from `kin files`.
 * @param {string} relPath Relative path inside program storage.
 * @returns {Promise<string|null>} File contents or null if missing/unreadable.
 */
export async function filesGet(relPath) {
 const rd = await filesGetSafe(relPath);
 return rd.ok && !rd.missing ? rd.data : null;
}

/**
 * Read and parse a JSON file from `kin files`.
 * @param {string} relPath Relative path inside program storage.
 * @returns {Promise<any|null>} Parsed JSON value or null if missing/invalid.
 */
export async function filesGetJson(relPath) {
 const rd = await filesGetJsonSafe(relPath);
 return rd.ok && !rd.missing ? rd.data : null;
}

function enqueuePathOp(relPath, fn) {
 const p = validateRelPath(relPath);
 const prev = writeQueues.get(p) || Promise.resolve();
 const next = prev.catch(() => {}).then(() => fn(p));
 const tracked = next.catch(() => {}).finally(() => {
  if (writeQueues.get(p) === tracked) writeQueues.delete(p);
 });
 writeQueues.set(p, tracked);
 return next;
}

/**
 * Enqueue a serialized write or atomic read-modify-write mutator for a path, retrying HTTP 429 / exit 75.
 * @param {string} relPath Target storage path.
 * @param {string|object|Function} dataOrMutator Content or `(prevJson) => nextData` mutator.
 * @returns {Promise<boolean>} True on success.
 */
export function enqueueWrite(relPath, dataOrMutator) {
 return enqueuePathOp(relPath, async (p) => {
  let body;
  if (typeof dataOrMutator === "function") {
   const rd = await filesGetJsonSafe(p);
   if (!rd.ok) {
    throw new Error(`enqueueWrite aborted on read error for ${p}: ${rd.stderr || rd.code}`);
   }
   const updated = await dataOrMutator(rd.missing ? null : rd.data);
   if (updated === undefined) return true;
   body = typeof updated === "string" ? updated : JSON.stringify(updated);
  } else {
   body = typeof dataOrMutator === "string" ? dataOrMutator : JSON.stringify(dataOrMutator);
  }
  const tmpDir = process.env.KIN_MOCK
   ? path.join(path.dirname(path.resolve(process.env.KIN_MOCK)), "stargazer_put")
   : path.join(os.tmpdir(), "stargazer_put");
  fs.mkdirSync(tmpDir, { recursive: true });
  const tmpFile = path.join(tmpDir, `${Date.now()}_${Math.random().toString(36).slice(2)}.tmp`);
  fs.writeFileSync(tmpFile, body, "utf8");
  try {
   for (let attempt = 0; attempt < 4; attempt++) {
    const res = await runKinWithMockFallback(["files", "put", p, tmpFile]);
    if (res.code === 0) return true;
    const cls = classifyError(res.code, res.stderr);
    if (cls.kind === "credits_exhausted") {
     const e = new Error(cls.message);
     e.statusCode = cls.statusCode;
     e.errorKind = cls.kind;
     throw e;
    }
    if (res.code === 75) { await sleep(1100 * (attempt + 1)); continue; }
    const e = new Error(`kin files put ${p} failed (${res.code}): ${res.stderr}`);
    e.statusCode = cls.statusCode;
    e.errorKind = cls.kind;
    throw e;
   }
   throw new Error(`kin files put ${p} rate-limited (75)`);
  } finally {
   try { fs.unlinkSync(tmpFile); } catch {}
  }
 });
}

/**
 * Write a string or JSON-serializable object to `kin files`.
 * @param {string} relPath Target storage path.
 * @param {string|object} content Data to write.
 * @returns {Promise<boolean>} True on success.
 */
export async function filesPut(relPath, content) {
 return enqueueWrite(relPath, content);
}

/**
 * Parse `kin files ls` stdout into `{ path, bytes }` entries.
 * @param {string} stdout Raw CLI output.
 * @returns {Array<{path: string, bytes: number}>} Parsed file entries.
 */
export function parseFilesLsEntries(stdout) {
 return String(stdout || "")
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter(Boolean)
  .map((line) => {
   const tabIdx = line.indexOf("\t");
   if (tabIdx !== -1) {
    const bytes = Number.parseInt(line.slice(0, tabIdx).trim(), 10);
    const rel = line.slice(tabIdx + 1).trim();
    return rel ? { path: rel, bytes: Number.isFinite(bytes) && bytes >= 0 ? bytes : 0 } : null;
   }
   const m = line.match(/^(\d+)\s+(.+)$/);
   if (m) return { path: m[2].trim(), bytes: Number.parseInt(m[1], 10) || 0 };
   return { path: line, bytes: 0 };
  })
  .filter((e) => e && e.path && e.path !== ".build" && !e.path.startsWith(".build/"));
}

/**
 * Parse `kin files ls` stdout into relative path strings.
 * @param {string} stdout Raw CLI output.
 * @returns {string[]} File paths.
 */
export function parseFilesLsLines(stdout) {
 return parseFilesLsEntries(stdout).map((e) => e.path);
}

async function runFilesLsRaw(prefix = "") {
 const p = validateRelPath(prefix, true);
 const args = p ? ["files", "ls", p] : ["files", "ls"];
 for (let attempt = 0; attempt < 4; attempt++) {
  const res = await runKinWithMockFallback(args);
  if (res.code === 0) return res;
  if (res.code === 75) { await sleep(1100 * (attempt + 1)); continue; }
  return res;
 }
 return { code: 75, stdout: "", stderr: "rate-limited" };
}

/**
 * List files under an optional prefix in `kin files` (excluding platform `.build/` artifacts).
 * @param {string} [prefix] Optional folder prefix.
 * @returns {Promise<string[]>} Matching file paths.
 */
export async function filesLs(prefix = "") {
 const res = await runFilesLsRaw(prefix);
 return res.code === 0 ? parseFilesLsLines(res.stdout) : [];
}

/**
 * List files with byte sizes under an optional prefix in `kin files` (excluding platform `.build/` artifacts).
 * @param {string} [prefix] Optional folder prefix.
 * @returns {Promise<Array<{path: string, bytes: number}>>} Matching file entries with sizes.
 */
export async function filesLsWithSizes(prefix = "") {
 const res = await runFilesLsRaw(prefix);
 return res.code === 0 ? parseFilesLsEntries(res.stdout) : [];
}

/**
 * Delete a file from `kin files` serialized through the per-path queue.
 * @param {string} relPath Relative path to remove.
 * @returns {Promise<boolean>} True if removed or absent without error.
 */
export async function filesRm(relPath) {
 return enqueuePathOp(relPath, async (p) => {
  for (let attempt = 0; attempt < 4; attempt++) {
   const res = await runKinWithMockFallback(["files", "rm", p]);
   if (res.code === 0) return true;
   if (res.code === 75) { await sleep(1100 * (attempt + 1)); continue; }
   return false;
  }
  return false;
 });
}

/* -------------------------------------------------------------------------- */
/* Kindroid Kin Communication (`kins`, `ask`, `tell`, `end`)                  */
/* -------------------------------------------------------------------------- */

/**
 * Parse `kin kins --json` stdout even when surrounded by noisy lines.
 * @param {string} raw Raw stdout string.
 * @returns {Array<{id: string, name: string, groups: Array<{id: string, name: string}>}>} Attached Kins.
 */
export function parseKinKinsJson(raw) {
 const txt = String(raw || "").trim();
 if (!txt) return [];
 let parsed = null;
 try { parsed = JSON.parse(txt); } catch {
  const a0 = txt.indexOf("["), a1 = txt.lastIndexOf("]"), o0 = txt.indexOf("{"), o1 = txt.lastIndexOf("}");
  for (const slice of [a0 >= 0 && a1 > a0 ? txt.slice(a0, a1 + 1) : "", o0 >= 0 && o1 > o0 ? txt.slice(o0, o1 + 1) : ""]) {
   if (!slice) continue;
   try { parsed = JSON.parse(slice); break; } catch {}
  }
 }
 const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.kins) ? parsed.kins : [];
 return list.filter((k) => k && k.id).map((k) => ({
  id: String(k.id),
  name: String(k.name || "Kin"),
  groups: Array.isArray(k.groups) ? k.groups.filter((g) => g && g.id).map((g) => ({ id: String(g.id), name: String(g.name || "Group Chat") })) : []
 }));
}

/**
 * List attached Kins and their group chats via `kin kins --json`.
 * @returns {Promise<Array<{id: string, name: string, groups: Array<{id: string, name: string}>}>>} Attached Kins.
 */
export async function kinKins() {
 const res = await runKinWithMockFallback(["kins", "--json"]);
 return res.code === 0 ? parseKinKinsJson(res.stdout) : [];
}

/**
 * Ask a Kin a question via `kin ask` without adding to chat history, protected by `ai_guard` and opt-in disk logging.
 * @param {string} question Prompt text (clamped <= 7900 chars).
 * @param {object} [opts] Target Kin, group, and guard mode options.
 * @param {string|null} [opts.kinId] Target Kin ID.
 * @param {string|null} [opts.groupId] Target group ID.
 * @param {"interactive"|"auto"} [opts.mode] Rate-limiter trigger class (default `"interactive"`).
 * @returns {Promise<string>} Kin reply text.
 */
export async function kinAsk(question, { kinId = null, groupId = null, mode = "interactive" } = {}) {
 const gate = await checkAndConsumeAiBudget({ callType: "kin_ask", mode });
 if (!gate.allowed) throw new AiGuardError(gate.code, gate.userMessage, { callType: "kin_ask", mode, retryAfterMs: gate.retryAfterMs, reason: gate.reason });

 const q = guardPositional(String(question || "").replace(/\0/g, "").slice(0, 7900));
 const args = ["ask", q];
 if (kinId) args.push("--kin", validateId(kinId, "kinId"));
 if (groupId) args.push("--group", validateId(groupId, "groupId"));
 const t0 = Date.now();
 const res = await runKinWithMockFallback(args, null, 60000);
 const duration_ms = Date.now() - t0;
 if (res.code !== 0) {
  const cls = classifyError(res.code, res.stderr);
  await recordAiOutcome({ callType: "kin_ask", mode, ok: false, errorKind: cls.kind, statusCode: cls.statusCode, message: cls.message });
  await writeDebugLog(["kin_ask", "errors"], "kin_ask_failed", { status: "error", duration_ms, kin_id: kinId, params: { mode, groupId, code: res.code, errorKind: cls.kind }, prompt: q, error: cls.message });
  const err = new Error(res.stderr?.trim() || `kin ask failed (${res.code})`);
  err.statusCode = cls.statusCode;
  err.errorKind = cls.kind;
  throw err;
 }
 const reply = res.stdout.trim();
 await recordAiOutcome({ callType: "kin_ask", mode, ok: true });
 await writeDebugLog("kin_ask", "kin_ask_ok", { status: "ok", duration_ms, kin_id: kinId, params: { mode, groupId }, prompt: q, response: reply });
 return reply;
}

/**
 * Push or retract a temporary fact in Kin memory via `kin tell`, protected by `ai_guard` (retractions exempt) and opt-in disk logging.
 * Passing empty `fact` with `key` and `ttlHours === 0` retracts the fact immediately.
 * @param {string|null} fact Fact text (<= 980 chars) or empty when retracting.
 * @param {object} [opts] Target, key, TTL, reach-out, and guard mode options.
 * @param {string|null} [opts.kinId] Target Kin ID.
 * @param {string|null} [opts.groupId] Target group ID.
 * @param {string|null} [opts.key] Deterministic slot key (<= 40 chars).
 * @param {number|null} [opts.ttlHours] Time-to-live in hours (0..168).
 * @param {"soon"|"today"|"now"|null} [opts.reachOut] Proactive message hint.
 * @param {"interactive"|"auto"} [opts.mode] Rate-limiter trigger class (default `"auto"`).
 * @returns {Promise<{ok: boolean, code: number, statusCode?: number|null, errorKind?: string|null, stdout: string, stderr: string, blocked?: boolean}>} CLI execution result.
 */
export async function kinTell(fact, { kinId = null, groupId = null, key = null, ttlHours = null, reachOut = null, mode = "auto" } = {}) {
 const rawText = String(fact || "").replace(/\0/g, "").trim().slice(0, 980);
 const safeKey = key ? String(key).replace(/[^A-Za-z0-9._-]/g, "_").replace(/^-+/, "").slice(0, 40) : "";
 const isRetract = !rawText && Boolean(safeKey) && Number.isFinite(ttlHours) && Number(ttlHours) === 0;
 if (!rawText && !isRetract) return { ok: false, code: 1, statusCode: 400, errorKind: "bad_request", stdout: "", stderr: "Empty fact" };

 const gate = await checkAndConsumeAiBudget({ callType: "kin_tell", mode, isRetraction: isRetract });
 if (!gate.allowed) {
  return { ok: false, code: 429, statusCode: 429, errorKind: gate.code, stdout: "", stderr: gate.userMessage, blocked: true, retryAfterMs: gate.retryAfterMs };
 }

 const args = isRetract ? ["tell"] : ["tell", guardPositional(rawText)];
 if (kinId) args.push("--kin", validateId(kinId, "kinId"));
 if (groupId) args.push("--group", validateId(groupId, "groupId"));
 if (safeKey) args.push("--key", safeKey);
 if (Number.isFinite(ttlHours)) {
  const clampedTtl = Math.max(0, Math.min(168, Number(ttlHours)));
  args.push("--ttl", String(Number(clampedTtl.toFixed(2))));
 }
 if (!isRetract && (reachOut === "soon" || reachOut === "today" || reachOut === "now")) {
  const safeReach = (groupId || !kinId) && reachOut === "now" ? "soon" : reachOut;
  args.push("--reach-out", safeReach);
 }
 const t0 = Date.now();
 const res = await runKinWithMockFallback(args);
 const duration_ms = Date.now() - t0;
 if (res.code !== 0) {
  const cls = classifyError(res.code, res.stderr);
  if (!isRetract) await recordAiOutcome({ callType: "kin_tell", mode, ok: false, errorKind: cls.kind, statusCode: cls.statusCode, message: cls.message });
  await writeDebugLog(["kin_tell", "errors"], isRetract ? "kin_tell_retract_failed" : "kin_tell_failed", {
   status: "error", duration_ms, kin_id: kinId,
   params: { mode, groupId, key: safeKey, ttlHours, reachOut, code: res.code, errorKind: cls.kind },
   payload: rawText, error: cls.message
  });
  return { ok: false, code: res.code, statusCode: cls.statusCode, errorKind: cls.kind, stdout: res.stdout, stderr: res.stderr };
 }
 if (!isRetract) await recordAiOutcome({ callType: "kin_tell", mode, ok: true });
 await writeDebugLog("kin_tell", isRetract ? "kin_tell_retract_ok" : "kin_tell_ok", {
  status: "ok", duration_ms, kin_id: kinId,
  params: { mode, groupId, key: safeKey, ttlHours, reachOut },
  payload: rawText, response: res.stdout
 });
 return { ok: true, code: 0, statusCode: 200, errorKind: null, stdout: res.stdout, stderr: res.stderr };
}

/**
 * Call Kindroid's OpenAI-compatible `/ai/chat/completions` endpoint with bounded response reading,
 * optional `no_reasoning` (strictly for `kin/flash`), completion metadata logging (`finish_reason`, `usage`),
 * structured error classification, and `ai_guard` rate limiting/circuit breaking.
 * @param {object} opts Completion parameters (`model`, `messages`, `temperature`, `maxTokens`, `noReasoning`, `returnMeta`, `mode`, `scope`, `kinId`, `timeoutMs`, `fetchFn`).
 * @returns {Promise<string|{text: string, finishReason: string|null, usage: object|null}>} Content string, or metadata envelope when `returnMeta` is true.
 */
export async function kinAiChatCompletion({
 model = "kin/flash",
 messages = [],
 temperature = 0.65,
 maxTokens = 4000,
 noReasoning = false,
 returnMeta = false,
 mode = "auto",
 scope = "ai_completion",
 kinId = null,
 timeoutMs = 45000,
 fetchFn = fetch
} = {}) {
 const callType = model === "kin/mid" ? "kin_mid" : "kin_flash";
 const applyNoReasoning = model === "kin/flash" && noReasoning === true;
 const gate = await checkAndConsumeAiBudget({ callType, mode });
 if (!gate.allowed) throw new AiGuardError(gate.code, gate.userMessage, { callType, mode, retryAfterMs: gate.retryAfterMs, reason: gate.reason });

 const t0 = Date.now();
 if (process.env.KIN_MOCK && fetchFn === fetch && !process.env.KIN_API) {
  const mockReply = scope === "chat_summary"
   ? (process.env.KIN_MOCK_AI || "Discussed tonight's celestial targets, visibility conditions, and observing plans in Stargazer.")
   : (process.env.KIN_MOCK_AI_CHAT || JSON.stringify({ reply: `Mock reply from ${model}.`, search: null, actions: [] }));
  await recordAiOutcome({ callType, mode, ok: true });
  await writeDebugLog(scope === "chat_summary" ? [callType, "chat_summary"] : callType, `${scope}_mock_ok`, {
   status: "ok", duration_ms: Date.now() - t0, kin_id: kinId,
   params: { model, mode, temperature, maxTokens, noReasoning: applyNoReasoning, finishReason: "stop", usage: null },
   response: mockReply
  });
  return returnMeta ? { text: mockReply, finishReason: "stop", usage: null } : mockReply;
 }

 const baseUrl = String(process.env.KIN_API || "https://api.kinusercontent.com").replace(/\/+$/, "");
 const token = process.env.KIN_TOKEN || "";
 const temp = Number.isFinite(Number(temperature)) ? Math.max(0, Math.min(1.2, Number(temperature))) : 0.65;
 const bodyObj = {
  model,
  messages,
  temperature: temp,
  ...(Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0 ? { max_tokens: Math.round(Number(maxTokens)) } : {}),
  ...(applyNoReasoning ? { no_reasoning: true } : {})
 };
 const cats = scope === "chat_summary" ? [callType, "chat_summary"] : [callType];

 try {
  const res = await fetchFn(`${baseUrl}/ai/chat/completions`, {
   method: "POST",
   headers: {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {})
   },
   body: JSON.stringify(bodyObj),
   signal: AbortSignal.timeout(Math.max(5000, Number(timeoutMs) || 45000))
  });
  const duration_ms = Date.now() - t0;
  if (!res.ok) {
   let errSnippet = "";
   try { errSnippet = typeof res.text === "function" ? (await res.text()).slice(0, 200) : ""; } catch {}
   const cls = classifyError(res.status, errSnippet || `AI HTTP ${res.status}`);
   await recordAiOutcome({ callType, mode, ok: false, errorKind: cls.kind, statusCode: cls.statusCode, message: cls.message });
   await writeDebugLog([...cats, "errors"], `${scope}_http_${res.status}`, {
    status: "error", duration_ms, kin_id: kinId,
    params: { model, mode, temperature: temp, maxTokens, noReasoning: applyNoReasoning, statusCode: res.status, errorKind: cls.kind },
    prompt: messages, error: cls.message
   });
   const err = new Error(`AI ${model} HTTP ${res.status}${errSnippet ? `: ${errSnippet}` : ""}`);
   err.statusCode = cls.statusCode;
   err.errorKind = cls.kind;
   throw err;
  }

  // Bounded response read (256 KB cap)
  let data;
  if (typeof res.text === "function") {
   const raw = await res.text();
   if (raw.length > 262144) throw new Error(`AI ${model} response exceeded 256 KB cap`);
   data = JSON.parse(raw);
  } else {
   data = await res.json();
  }
  const choice = data?.choices?.[0] || null;
  const finishReason = typeof choice?.finish_reason === "string" ? choice.finish_reason : null;
  const usage = data?.usage && typeof data.usage === "object" ? data.usage : null;
  const messageKeys = choice?.message && typeof choice.message === "object" ? Object.keys(choice.message) : [];
  const content = choice?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
   const err = new Error(`Empty response from ${model}${finishReason ? ` (finish_reason=${finishReason})` : ""}`);
   err.statusCode = 200;
   err.errorKind = "empty_response";
   err.finishReason = finishReason;
   err.usage = usage;
   await recordAiOutcome({ callType, mode, ok: false, errorKind: "empty_response", statusCode: 200, message: err.message });
   await writeDebugLog([...cats, "errors"], `${scope}_empty`, {
    status: "error", duration_ms, kin_id: kinId,
    params: { model, mode, temperature: temp, maxTokens, noReasoning: applyNoReasoning, finishReason, usage, messageKeys },
    prompt: messages, error: err.message
   });
   throw err;
  }
  const text = content.trim();
  const isTruncated = finishReason === "length";
  await recordAiOutcome({ callType, mode, ok: true });
  await writeDebugLog(isTruncated ? [...cats, "errors"] : cats, isTruncated ? `${scope}_truncated` : `${scope}_ok`, {
   status: isTruncated ? "truncated" : "ok", duration_ms, kin_id: kinId,
   params: { model, mode, temperature: temp, maxTokens, noReasoning: applyNoReasoning, finishReason, usage, messageKeys },
   prompt: messages, response: text
  });
  return returnMeta ? { text, finishReason, usage } : text;
 } catch (err) {
  if (err instanceof AiGuardError || err.errorKind) throw err;
  const cls = classifyError(null, err?.message || "network error");
  await recordAiOutcome({ callType, mode, ok: false, errorKind: cls.kind, statusCode: cls.statusCode, message: cls.message });
  await writeDebugLog([...cats, "errors"], `${scope}_network_err`, {
   status: "error", duration_ms: Date.now() - t0, kin_id: kinId,
   params: { model, mode, noReasoning: applyNoReasoning, errorKind: cls.kind }, prompt: messages, error: cls.message
  });
  err.statusCode = cls.statusCode;
  err.errorKind = cls.kind;
  throw err;
 }
}

/**
 * Conclude a backend run via `kin end` with an optional `--next` dynamic wake timestamp.
 * @param {string} summary One-line summary (<= 3950 chars).
 * @param {object} [opts] Completion options.
 * @param {boolean} [opts.failed] Marks run as failed.
 * @param {string|null} [opts.nextIso] Optional ISO 8601 next wake time.
 * @returns {Promise<{code: number, stdout: string, stderr: string}>} CLI result.
 */
export async function kinEnd(summary, { failed = false, nextIso = null } = {}) {
 const text = guardPositional(String(summary || "Done").replace(/\0/g, "").slice(0, 3950));
 const args = ["end"];
 if (failed) args.push("--failed");
 if (nextIso && !failed) {
  const tMs = Date.parse(String(nextIso));
  if (Number.isFinite(tMs)) {
   const safeMs = Math.max(Date.now() + 15000, tMs);
   args.push("--next", new Date(safeMs).toISOString());
  }
 }
 args.push(text);
 debugLog("kinEnd", { failed, nextIso, len: text.length });
 const res = await runKinWithMockFallback(args);
 if (process.env.KIN_MOCK) {
  process.stdout.write(text + "\n");
 }
 return res;
}
