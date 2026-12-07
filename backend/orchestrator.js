/**
 * Single-runner orchestrator loop & 4-point .gz Amateur Pack verifier.
 * Implements the file-based mailbox (jobs/req_* -> jobs/res_*),
 * presence/orchestrator.json heartbeat, graceful drain, and late-request re-check.
 */

import zlib from "node:zlib";
import crypto from "node:crypto";
import { filesGetJson, filesPut, filesLs, filesRm, kinEnd, debugLog } from "./kin_cli.js";
import { TaskScheduler } from "./scheduler.js";
import { PACK_CONFIG } from "../screen/pack_config.js";
import { getWeather } from "./weather.js";

const PRESENCE_PATH = "presence/orchestrator.json";

export function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/**
 * Strict 4-point integrity verification for downloaded .tsv.gz packs:
 * 1. Compressed byte size matches spec.gzBytes
 * 2. Compressed SHA-256 matches spec.gzSha256
 * 3. Bounded gunzip (maxOutputLength = spec.rawBytes + 1) prevents zip bombs
 * 4. Uncompressed byte size === spec.rawBytes AND SHA-256 === spec.rawSha256
 */
export function verifyAndUnpackGz(gzBuffer, spec) {
  if (!Buffer.isBuffer(gzBuffer)) {
    throw new Error("Expected Buffer for compressed pack");
  }
  if (!spec || !spec.gzBytes || !spec.gzSha256 || !spec.rawBytes || !spec.rawSha256) {
    throw new Error("Incomplete 4-point integrity spec");
  }

  // Point 1: Compressed byte size
  if (gzBuffer.byteLength !== spec.gzBytes) {
    throw new Error(`Compressed size mismatch for ${spec.gzName}: got ${gzBuffer.byteLength}, expected ${spec.gzBytes}`);
  }

  // Point 2: Compressed SHA-256
  const actualGzHash = sha256Hex(gzBuffer);
  if (actualGzHash !== spec.gzSha256) {
    throw new Error(`Compressed SHA-256 mismatch for ${spec.gzName}: got ${actualGzHash}`);
  }

  // Point 3: Bounded decompression (blocks gzip bombs)
  const rawBuffer = zlib.gunzipSync(gzBuffer, { maxOutputLength: spec.rawBytes + 1 });

  // Point 4: Uncompressed byte size & SHA-256
  if (rawBuffer.byteLength !== spec.rawBytes) {
    throw new Error(`Uncompressed size mismatch for ${spec.gzName}: got ${rawBuffer.byteLength}, expected ${spec.rawBytes}`);
  }
  const actualRawHash = sha256Hex(rawBuffer);
  if (actualRawHash !== spec.rawSha256) {
    throw new Error(`Uncompressed SHA-256 mismatch for ${spec.gzName}: got ${actualRawHash}`);
  }

  return rawBuffer.toString("utf8");
}

async function writeProgress(jobId, stage, detail = "") {
  await filesPut(`jobs/prog_${jobId}.json`, {
    jobId,
    stage,
    detail,
    updatedAtMs: Date.now()
  });
}

async function handleDownloadAmateurPack(job, { fetchFn = fetch } = {}) {
  const baseUrl = (job.payload?.baseUrl || PACK_CONFIG.baseUrl || "").replace(/\/+$/, "");
  if (!baseUrl || baseUrl.includes("PLACEHOLDER_")) {
    throw new Error(
      "Amateur Pack GitHub baseUrl is not configured yet. Push dist_pack/ to GitHub and update PACK_CONFIG.baseUrl in screen/pack_config.js."
    );
  }

  const installed = {};
  const entries = Object.entries(PACK_CONFIG.files);

  for (let i = 0; i < entries.length; i++) {
    const [key, spec] = entries[i];
    await writeProgress(job.jobId, "downloading", `Fetching ${spec.gzName} (${i + 1}/${entries.length})...`);
    const url = `${baseUrl}/${spec.gzName}`;
    const res = await fetchFn(url, { headers: { "User-Agent": "Stargazer-Pack-Downloader/1.0" } });
    if (!res.ok) {
      throw new Error(`Failed downloading ${spec.gzName}: HTTP ${res.status}`);
    }
    const gzBuffer = Buffer.from(await res.arrayBuffer());

    await writeProgress(job.jobId, "verifying", `Verifying 4-point SHA-256 & sizes for ${spec.gzName}...`);
    const tsvText = verifyAndUnpackGz(gzBuffer, spec);

    await writeProgress(job.jobId, "saving", `Saving ${spec.targetPath} to offline storage...`);
    await filesPut(spec.targetPath, tsvText);
    installed[key] = {
      targetPath: spec.targetPath,
      gzBytes: spec.gzBytes,
      rawBytes: spec.rawBytes,
      rawSha256: spec.rawSha256
    };
  }

  const statusObj = {
    installed: true,
    version: PACK_CONFIG.version,
    installedAtIso: new Date().toISOString(),
    files: installed
  };
  await filesPut("packs/status.json", statusObj);
  return statusObj;
}

async function handleRemoveAmateurPack() {
  for (const spec of Object.values(PACK_CONFIG.files)) {
    await filesRm(spec.targetPath);
  }
  await filesPut("packs/status.json", {
    installed: false,
    removedAtIso: new Date().toISOString()
  });
  return { installed: false };
}

async function processJobRequest(reqPath, deps = {}) {
  const req = await filesGetJson(reqPath);
  if (!req) {
    await filesRm(reqPath);
    return;
  }
  const jobId = req.jobId || reqPath.replace(/^jobs\/req_\d+_/, "").replace(/\.json$/, "");
  let resultPayload;
  try {
    let data;
    if (req.type === "download_amateur_pack") {
      data = await handleDownloadAmateurPack({ ...req, jobId }, deps);
    } else if (req.type === "remove_amateur_pack") {
      data = await handleRemoveAmateurPack();
    } else if (req.type === "refresh_weather") {
      const { lat, lon } = req.payload || {};
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        throw new Error("Missing lat/lon for weather refresh");
      }
      data = await getWeather(lat, lon, { forceRefresh: true, fetchFn: deps.fetchFn || fetch });
    } else if (req.type === "ping") {
      data = { pong: true, ts: Date.now() };
    } else {
      throw new Error(`Unknown job type: ${req.type}`);
    }
    resultPayload = { jobId, ok: true, data, finishedAtMs: Date.now() };
  } catch (err) {
    resultPayload = { jobId, ok: false, error: err.message, finishedAtMs: Date.now() };
  }

  // Crash-safe commit: write res_* BEFORE removing req_*, then clean up prog_*
  await filesPut(`jobs/res_${jobId}.json`, resultPayload);
  await filesRm(reqPath);
  await filesRm(`jobs/prog_${jobId}.json`);
}

function parseReqPaths(allFiles) {
  return allFiles.filter((p) => /^jobs\/req_.*\.json$/.test(p)).sort();
}

export async function runOrchestrator(
  triggerEvent = { trigger: "action", action: "process_queue" },
  {
    sliceBudgetMs = 220000,
    idleGraceMs = 4500,
    pollIntervalMs = 1000,
    drainTimeoutMs = 30000,
    fetchFn = fetch,
    skipKinEnd = false
  } = {}
) {
  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const startedAtMs = Date.now();
  const scheduler = new TaskScheduler({ maxConcurrent: 2 });
  const dispatchedReqs = new Set();

  let sigRequested = false;
  const onSig = () => {
    sigRequested = true;
    scheduler.shuttingDown = true;
  };
  process.on("SIGTERM", onSig);
  process.on("SIGINT", onSig);

  async function publishPresence(status) {
    await filesPut(PRESENCE_PATH, {
      run_id: runId,
      trigger: triggerEvent.trigger || "action",
      status,
      started_at_ms: startedAtMs,
      updated_at_ms: Date.now()
    });
  }

  async function scanAndEnqueue() {
    const jobFiles = await filesLs("jobs");
    const reqs = parseReqPaths(jobFiles);
    for (const reqPath of reqs) {
      if (dispatchedReqs.has(reqPath)) continue;
      dispatchedReqs.add(reqPath);
      const isControl = reqPath.includes("ping") || reqPath.includes("remove");
      scheduler.enqueue({
        id: reqPath,
        lane: isControl ? "control" : "default",
        basePriority: isControl ? 100 : 60,
        keys: ["mailbox_job"],
        run: () => processJobRequest(reqPath, { fetchFn })
      });
    }
    return reqs.length;
  }

  let processedCount = 0;
  try {
    await publishPresence("running");
    let lastActiveMs = Date.now();

    while (!sigRequested && Date.now() - startedAtMs < sliceBudgetMs) {
      const pendingCount = await scanAndEnqueue();
      const launched = scheduler.step();
      if (launched > 0) processedCount += launched;

      if (pendingCount > 0 || scheduler.hasPendingOrActive()) {
        lastActiveMs = Date.now();
      } else if (Date.now() - lastActiveMs >= idleGraceMs) {
        break;
      }

      await publishPresence("running");
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }

    await publishPresence("draining");
    await scheduler.drain(drainTimeoutMs);

    // Late-request re-check after draining
    const lateFiles = await filesLs("jobs");
    const lateReqs = parseReqPaths(lateFiles).filter((p) => !dispatchedReqs.has(p));
    for (const reqPath of lateReqs) {
      await processJobRequest(reqPath, { fetchFn });
      processedCount++;
    }

    // Check if unfinished work remains
    const remaining = parseReqPaths(await filesLs("jobs"));
    const nextIso = remaining.length > 0 ? new Date(Date.now() + 60000).toISOString() : null;

    await publishPresence("exited");
    const summary = `Queue processed (${processedCount} job${processedCount === 1 ? "" : "s"}).`;
    debugLog("orchestrator exit", { processedCount, remaining: remaining.length, nextIso });

    if (!skipKinEnd) {
      await kinEnd(summary, { nextIso });
    }
    return { ok: true, processedCount, remaining: remaining.length, nextIso };
  } finally {
    process.off("SIGTERM", onSig);
    process.off("SIGINT", onSig);
  }
}
