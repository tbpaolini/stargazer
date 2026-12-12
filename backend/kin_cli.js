/**
 * Kindroid CLI & KIN_MOCK wrapper with coalesced per-path write queue,
 * rate-limit (exit 75) retry/backoff, and opt-in debug_config.json logging.
 */

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, "..");

let debugConfig = { enabled: false, level: "info" };
try {
  debugConfig = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "debug_config.json"), "utf8"));
} catch {
  // default disabled
}

export function debugLog(msg, data = null) {
  if (!debugConfig?.enabled) return;
  const line = data ? `[stargazer] ${msg} ${JSON.stringify(data)}` : `[stargazer] ${msg}`;
  console.error(line);
}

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

function execKinRaw(args, stdinData = null) {
  const { cmd, prefixArgs } = resolveKinExec();
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(cmd, [...prefixArgs, ...args], {
      cwd: ROOT_DIR,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d) => (stderr += d.toString("utf8")));
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      resolve({ code: err.code === "ENOENT" ? 127 : 1, stdout, stderr: err.message, enoent: err.code === "ENOENT" });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      resolve({ code: code ?? 1, stdout, stderr, enoent: false });
    });
    if (stdinData !== null) {
      child.stdin.write(stdinData);
    }
    child.stdin.end();
  });
}

async function runKinWithMockFallback(args, stdinData = null) {
  const res = await execKinRaw(args, stdinData);
  // If KIN_MOCK is set and `kin` binary is absent locally, handle mock protocol cleanly
  if (res.enoent && process.env.KIN_MOCK) {
    return handleLocalMock(args, stdinData);
  }
  return res;
}

function safeMockPath(relPath) {
  const base = path.resolve(mockFilesDir());
  const target = path.resolve(base, relPath);
  if (!target.startsWith(base + path.sep) && target !== base) {
    throw new Error(`Invalid mock path: ${relPath}`);
  }
  return target;
}

function handleLocalMock(args, stdinData) {
  const sub = args[0];
  appendMockLog({ cmd: "kin", args });
  if (sub === "files") {
    const op = args[1];
    const rel = args[2] || "";
    const baseDir = mockFilesDir();
    fs.mkdirSync(baseDir, { recursive: true });
    if (op === "get") {
      const target = safeMockPath(rel);
      if (!fs.existsSync(target)) {
        return { code: 1, stdout: "", stderr: "Not found" };
      }
      return { code: 0, stdout: fs.readFileSync(target, "utf8"), stderr: "" };
    }
    if (op === "put") {
      const target = safeMockPath(rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const data = stdinData ?? (args[3] ? fs.readFileSync(args[3], "utf8") : "");
      fs.writeFileSync(target, data, "utf8");
      return { code: 0, stdout: "ok", stderr: "" };
    }
    if (op === "ls") {
      const target = rel ? safeMockPath(rel) : baseDir;
      if (!fs.existsSync(target)) {
        return { code: 0, stdout: "", stderr: "" };
      }
      const out = [];
      function walk(dir, prefix) {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, ent.name);
          const p = prefix ? `${prefix}/${ent.name}` : ent.name;
          if (ent.isDirectory()) walk(full, p);
          else {
            const sz = fs.statSync(full).size;
            out.push(`${sz}\t${p}`);
          }
        }
      }
      const stat = fs.statSync(target);
      if (stat.isDirectory()) walk(target, rel.replace(/\/+$/, ""));
      else out.push(`${stat.size}\t${rel}`);
      return { code: 0, stdout: out.join("\n"), stderr: "" };
    }
    if (op === "rm") {
      const target = safeMockPath(rel);
      if (fs.existsSync(target)) fs.unlinkSync(target);
      return { code: 0, stdout: "ok", stderr: "" };
    }
  }
  if (sub === "kins") {
    return {
      code: 0,
      stdout: process.env.KIN_MOCK_KINS || JSON.stringify([{ id: "kin_mock_1", name: "Nova", groups: [{ id: "grp_mock_1", name: "Stargazers Club" }] }]),
      stderr: ""
    };
  }
  if (sub === "ask") {
    return {
      code: 0,
      stdout: process.env.KIN_MOCK_ASK || JSON.stringify({ reply: "Clear skies!", search: null, actions: [] }),
      stderr: ""
    };
  }
  if (sub === "tell") {
    return { code: 0, stdout: "ok", stderr: "" };
  }
  if (sub === "end") {
    return { code: 0, stdout: args.join(" "), stderr: "" };
  }
  return { code: 0, stdout: "", stderr: "" };
}

export async function filesGet(relPath) {
  const res = await runKinWithMockFallback(["files", "get", relPath]);
  if (res.code !== 0) return null;
  return res.stdout;
}

export async function filesGetJson(relPath) {
  const text = await filesGet(relPath);
  if (text === null || text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function enqueueWrite(relPath, dataOrMutator) {
  const prev = writeQueues.get(relPath) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      let body;
      if (typeof dataOrMutator === "function") {
        const current = await filesGetJson(relPath);
        const updated = await dataOrMutator(current);
        if (updated === undefined) return true;
        body = typeof updated === "string" ? updated : JSON.stringify(updated);
      } else {
        body = typeof dataOrMutator === "string" ? dataOrMutator : JSON.stringify(dataOrMutator);
      }

      // Write via temporary file in /tmp (or repo tmp/) so large files don't overflow stdin pipes
      const tmpDir = process.env.KIN_MOCK ? path.join(ROOT_DIR, "tmp", "put") : "/tmp/stargazer_put";
      fs.mkdirSync(tmpDir, { recursive: true });
      const tmpFile = path.join(tmpDir, `${Date.now()}_${Math.random().toString(36).slice(2)}.tmp`);
      fs.writeFileSync(tmpFile, body, "utf8");

      try {
        for (let attempt = 0; attempt < 4; attempt++) {
          const res = await runKinWithMockFallback(["files", "put", relPath, tmpFile]);
          if (res.code === 0) return true;
          if (res.code === 75) {
            await sleep(1100 * (attempt + 1));
            continue;
          }
          throw new Error(`kin files put ${relPath} failed (${res.code}): ${res.stderr}`);
        }
        throw new Error(`kin files put ${relPath} rate-limited (75)`);
      } finally {
        try {
          fs.unlinkSync(tmpFile);
        } catch {
          // ignore
        }
      }
    });
  writeQueues.set(relPath, next);
  return next;
}

export async function filesPut(relPath, content) {
  return enqueueWrite(relPath, content);
}

export function parseFilesLsLines(stdout) {
  return String(stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      // Real `kin files ls` emits `<bytes>\t<path>` (or `<bytes> <path>`).
      const tabIdx = line.indexOf("\t");
      if (tabIdx !== -1) {
        return line.slice(tabIdx + 1).trim();
      }
      return line.replace(/^\d+\s+/, "").trim();
    })
    .filter(Boolean);
}

export async function filesLs(prefix = "") {
  const args = prefix ? ["files", "ls", prefix] : ["files", "ls"];
  const res = await runKinWithMockFallback(args);
  if (res.code !== 0) return [];
  return parseFilesLsLines(res.stdout);
}

export async function filesRm(relPath) {
  const res = await runKinWithMockFallback(["files", "rm", relPath]);
  return res.code === 0;
}

export async function kinKins() {
  const res = await runKinWithMockFallback(["kins", "--json"]);
  if (res.code !== 0 || !res.stdout.trim()) return [];
  try {
    const parsed = JSON.parse(res.stdout);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.kins) ? parsed.kins : [];
    return list
      .filter((k) => k && k.id)
      .map((k) => ({
        id: String(k.id),
        name: String(k.name || "Kin"),
        groups: Array.isArray(k.groups)
          ? k.groups.filter((g) => g && g.id).map((g) => ({ id: String(g.id), name: String(g.name || "Group Chat") }))
          : []
      }));
  } catch {
    return [];
  }
}

export async function kinAsk(question, { kinId = null, groupId = null } = {}) {
  const q = String(question || "").slice(0, 7900);
  const args = ["ask", q];
  if (kinId) args.push("--kin", String(kinId));
  if (groupId) args.push("--group", String(groupId));
  const res = await runKinWithMockFallback(args);
  if (res.code !== 0) {
    throw new Error(res.stderr?.trim() || `kin ask failed (${res.code})`);
  }
  return res.stdout.trim();
}

export async function kinTell(fact, { kinId = null, groupId = null, key = null, ttlHours = null, reachOut = null } = {}) {
  const text = String(fact || "").trim().slice(0, 980);
  if (!text) return { ok: false, code: 1, stdout: "", stderr: "Empty fact" };
  const args = ["tell", text];
  if (kinId) args.push("--kin", String(kinId));
  if (groupId) args.push("--group", String(groupId));
  if (key) {
    const safeKey = String(key).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 40);
    if (safeKey) args.push("--key", safeKey);
  }
  if (Number.isFinite(ttlHours)) {
    const clampedTtl = Math.max(0, Math.min(168, Number(ttlHours)));
    args.push("--ttl", String(Number(clampedTtl.toFixed(2))));
  }
  if (reachOut === "soon" || reachOut === "today" || reachOut === "now") {
    // Platform rule: --reach-out now is only valid for 1-on-1 chats with one Kin
    const safeReach = groupId && reachOut === "now" ? "soon" : reachOut;
    args.push("--reach-out", safeReach);
  }
  const res = await runKinWithMockFallback(args);
  return { ok: res.code === 0, code: res.code, stdout: res.stdout, stderr: res.stderr };
}

export async function kinEnd(summary, { failed = false, nextIso = null } = {}) {
  const text = String(summary || "Done").slice(0, 3950);
  const args = ["end"];
  if (failed) args.push("--failed");
  if (nextIso && !failed) args.push("--next", nextIso);
  args.push(text);
  debugLog("kinEnd", { failed, nextIso, len: text.length });
  const res = await runKinWithMockFallback(args);
  if (process.env.KIN_MOCK) {
    process.stdout.write(text + "\n");
  }
  return res;
}
