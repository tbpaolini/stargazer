/**
 * @file Runtime catalog pack downloader, 4-point SHA-256/byte/decompression verifier, USTAR unpacker, and 4.5 MB `.partN` chunk splitter.
 */
import zlib from "node:zlib";
import crypto from "node:crypto";
import { filesGet, filesGetSafe, filesGetJson, filesGetJsonSafe, filesPut, filesRm, debugLog } from "./kin_cli.js";
import { writeDebugLog } from "./debug_logger.js";
import { PACK_CONFIG } from "../screen/pack_config.js";
import { validateCustomBaseUrl } from "../screen/shared_utils.js";
export { validateCustomBaseUrl };
export const MAX_SINGLE_FILE_BYTES = 4500000;
export const CUSTOM_MANIFEST_PATH = "packs/custom_manifest.json";
export const VERIFIED_STAMP_PATH = "packs/verified_stamp.json";
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_MANIFEST_FILES = 16;
const MAX_FILE_GZ_BYTES = 20 * 1024 * 1024;
const MAX_FILE_RAW_BYTES = 50 * 1024 * 1024;
const MAX_BUNDLE_GZ_BYTES = 50 * 1024 * 1024;
const MAX_BUNDLE_RAW_BYTES = 120 * 1024 * 1024;
const MAX_CHUNK_PARTS = 32;
const MAX_TAR_ENTRIES = 64;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SAFE_KEY_RX = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_NAME_RX = /^[a-zA-Z0-9._-]{1,128}$/;
function isSafeFileName(s) {
 return typeof s === "string" && SAFE_NAME_RX.test(s) && s !== "." && s !== ".." && !s.includes("..");
}
const LOCAL_MANIFEST = {
 version: PACK_CONFIG.version,
 bundle: PACK_CONFIG.bundle,
 files: PACK_CONFIG.files
};
/**
 * Compute lowercase hex SHA-256 digest for a Buffer or UTF-8 string.
 * @param {Buffer|string} bufOrStr Payload to hash.
 * @returns {string} 64-character hex SHA-256 digest.
 */
export function sha256Hex(bufOrStr) {
 const buf = Buffer.isBuffer(bufOrStr) ? bufOrStr : Buffer.from(String(bufOrStr), "utf8");
 return crypto.createHash("sha256").update(buf).digest("hex");
}
function isHex64(val) {
 return typeof val === "string" && /^[0-9a-f]{64}$/i.test(val);
}
function validatePackPartPaths(targetPath, parts) {
 if (!Array.isArray(parts) || parts.length === 0 || parts.length > MAX_CHUNK_PARTS) return null;
 const prefix = `${targetPath}.part`;
 for (const p of parts) {
  if (typeof p !== "string" || !p.startsWith(prefix) || !/^\d+$/.test(p.slice(prefix.length))) {
   return null;
  }
 }
 return parts;
}
function fetchWithTimeout(fetchFn, url, opts = {}, timeoutMs = 30000) {
 const merged = { redirect: "error", ...opts };
 if (!merged.signal && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
  merged.signal = AbortSignal.timeout(timeoutMs);
 }
 return fetchFn(url, merged);
}
/**
 * Stream/read an HTTP response body into a Buffer while enforcing a hard `maxBytes` ceiling against zip/payload bombs.
 * @param {Response} res Fetch response object.
 * @param {number} maxBytes Hard byte limit.
 * @param {string} [label] Diagnostic label for error messages.
 * @returns {Promise<Buffer>} Bounded response bytes.
 */
export async function readResponseBytesBounded(res, maxBytes, label = "response") {
 const clHeader = res?.headers && typeof res.headers.get === "function" ? res.headers.get("content-length") : null;
 if (clHeader !== null && clHeader !== undefined) {
  const cl = Number(clHeader);
  if (Number.isFinite(cl) && cl > maxBytes) {
   throw new Error(`${label} exceeds size limit (${cl} > ${maxBytes} bytes)`);
  }
 }
 if (res?.body && typeof res.body.getReader === "function") {
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
   while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
    total += buf.byteLength;
    if (total > maxBytes) {
     try { await reader.cancel(); } catch {}
     throw new Error(`${label} exceeds size limit (> ${maxBytes} bytes)`);
    }
    chunks.push(buf);
   }
  } finally {
   try { reader.releaseLock(); } catch {}
  }
  return Buffer.concat(chunks, total);
 }
 const ab = await res.arrayBuffer();
 const buf = Buffer.from(ab);
 if (buf.byteLength > maxBytes) {
  throw new Error(`${label} exceeds size limit (${buf.byteLength} > ${maxBytes} bytes)`);
 }
 return buf;
}
async function readResponseJsonBounded(res, maxBytes, label = "JSON") {
 if (typeof res?.arrayBuffer === "function" || (res?.body && typeof res.body.getReader === "function")) {
  const buf = await readResponseBytesBounded(res, maxBytes, label);
  return JSON.parse(buf.toString("utf8"));
 }
 const parsed = await res.json();
 if (Buffer.byteLength(JSON.stringify(parsed), "utf8") > maxBytes) {
  throw new Error(`${label} exceeds size limit`);
 }
 return parsed;
}
function splitUtf8Chunks(text, maxChunkBytes) {
 if (!Number.isFinite(maxChunkBytes) || maxChunkBytes < 64) {
  throw new Error(`Invalid maxChunkBytes: ${maxChunkBytes}`);
 }
 const fullBuf = Buffer.from(text, "utf8");
 if (fullBuf.byteLength <= maxChunkBytes) {
  return [text];
 }
 const chunks = [];
 let curParts = [];
 let curBytes = 0;
 const lines = text.split(/(?<=\n)/);
 for (const line of lines) {
  const lineBytes = Buffer.byteLength(line, "utf8");
  if (lineBytes > maxChunkBytes) {
   if (curParts.length > 0) {
    chunks.push(curParts.join(""));
    curParts = [];
    curBytes = 0;
   }
   // Fallback: slice long single line by characters respecting UTF-8 byte ceiling
   let sub = "";
   let subBytes = 0;
   for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (subBytes + chBytes > maxChunkBytes && sub.length > 0) {
     chunks.push(sub);
     sub = ch;
     subBytes = chBytes;
    } else {
     sub += ch;
     subBytes += chBytes;
    }
   }
   if (sub.length > 0) {
    chunks.push(sub);
   }
   continue;
  }
  if (curBytes + lineBytes > maxChunkBytes && curParts.length > 0) {
   chunks.push(curParts.join(""));
   curParts = [line];
   curBytes = lineBytes;
  } else {
   curParts.push(line);
   curBytes += lineBytes;
  }
 }
 if (curParts.length > 0) {
  chunks.push(curParts.join(""));
 }
 return chunks;
}
/**
 * Persist a catalog TSV to `kin files`, transparently splitting files exceeding `maxChunkBytes` (4.5 MB) into `.partN` + `.chunks.json`.
 * @param {string} targetPath Logical target path (e.g. `packs/stars_amateur.tsv`).
 * @param {string} text UTF-8 file contents.
 * @param {object} [opts] Chunking options (`maxChunkBytes`).
 * @returns {Promise<{chunked: boolean, parts: number, bytes: number}>} Write metadata.
 */
export async function writePackFile(targetPath, text, { maxChunkBytes = MAX_SINGLE_FILE_BYTES } = {}) {
 const buf = Buffer.from(text, "utf8");
 const metaPath = `${targetPath}.chunks.json`;
 const prevMeta = await filesGetJson(metaPath);
 const prevParts = validatePackPartPaths(targetPath, prevMeta?.parts) || [];
 if (buf.byteLength <= maxChunkBytes) {
  await filesPut(targetPath, text);
  for (const p of prevParts) await filesRm(p);
  if (prevMeta) await filesRm(metaPath);
  return { chunked: false, parts: [targetPath], totalBytes: buf.byteLength };
 }
 const partsText = splitUtf8Chunks(text, maxChunkBytes);
 const partPaths = partsText.map((_, idx) => `${targetPath}.part${idx}`);
 for (let i = 0; i < partsText.length; i++) {
  await filesPut(partPaths[i], partsText[i]);
 }
 for (const oldPart of prevParts) {
  if (!partPaths.includes(oldPart)) await filesRm(oldPart);
 }
 await filesPut(metaPath, {
  version: 1,
  chunked: true,
  parts: partPaths,
  totalBytes: buf.byteLength,
  sha256: sha256Hex(buf)
 });
 await filesRm(targetPath);
 return { chunked: true, parts: partPaths, totalBytes: buf.byteLength };
}
/**
 * Read a catalog pack file safely, distinguishing missing files from transient CLI/storage read errors.
 * @param {string} targetPath Logical pack path.
 * @returns {Promise<{ok: boolean, missing: boolean, text: string|null, error?: string}>} Structured read result.
 */
export async function readPackFileSafe(targetPath) {
 const metaRes = await filesGetJsonSafe(`${targetPath}.chunks.json`);
 if (!metaRes.ok && !metaRes.parseError) {
  return { ok: false, missing: false, text: null, error: metaRes.stderr || `code ${metaRes.code}` };
 }
 const meta = metaRes.data;
 if (meta && meta.chunked === true) {
  const safeParts = validatePackPartPaths(targetPath, meta.parts);
  if (!safeParts) return { ok: true, missing: true, text: null };
  const pieces = [];
  for (const partPath of safeParts) {
   const partRes = await filesGetSafe(partPath);
   if (!partRes.ok) return { ok: false, missing: false, text: null, error: partRes.stderr || `code ${partRes.code}` };
   if (partRes.missing || typeof partRes.data !== "string") return { ok: true, missing: true, text: null };
   pieces.push(partRes.data);
  }
  return { ok: true, missing: false, text: pieces.join("") };
 }
 const rawRes = await filesGetSafe(targetPath);
 if (!rawRes.ok) return { ok: false, missing: false, text: null, error: rawRes.stderr || `code ${rawRes.code}` };
 return { ok: true, missing: rawRes.missing, text: rawRes.data };
}
/**
 * Read a catalog pack file from `kin files`, transparently reassembling `.chunks.json` `.partN` shards when split.
 * @param {string} targetPath Logical pack path.
 * @returns {Promise<string|null>} Reassembled UTF-8 text or null if missing/incomplete.
 */
export async function readPackFile(targetPath) {
 const res = await readPackFileSafe(targetPath);
 return res.ok ? res.text : null;
}
/**
 * Remove a pack file and any associated `.chunks.json` / `.partN` shard files from `kin files`.
 * @param {string} targetPath Logical pack path.
 * @returns {Promise<void>}
 */
export async function removePackFile(targetPath) {
 const metaPath = `${targetPath}.chunks.json`;
 const meta = await filesGetJson(metaPath);
 const safeParts = validatePackPartPaths(targetPath, meta?.parts) || [];
 for (const partPath of safeParts) {
  await filesRm(partPath);
 }
 await filesRm(metaPath);
 await filesRm(targetPath);
}
/**
 * Schema-validate a remote or bundled pack manifest (hashes, bounded sizes, path-traversal checks).
 * @param {object} manifest Candidate manifest object.
 * @returns {object} Validated manifest object.
 */
export function validateManifestSchema(manifest) {
 if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
  throw new Error("Invalid manifest: expected JSON object");
 }
 if (!manifest.files || typeof manifest.files !== "object" || Array.isArray(manifest.files)) {
  throw new Error("Invalid manifest: missing files map");
 }
 const fileEntries = Object.entries(manifest.files);
 if (fileEntries.length === 0 || fileEntries.length > MAX_MANIFEST_FILES) {
  throw new Error("Invalid manifest: files map must contain 1..16 entries");
 }
 const cleanFiles = {};
 for (const [key, spec] of fileEntries) {
  if (FORBIDDEN_KEYS.has(key) || !SAFE_KEY_RX.test(key)) {
   throw new Error(`Unsafe manifest key "${key}"`);
  }
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
   throw new Error(`Invalid manifest entry for "${key}"`);
  }
  if (!isSafeFileName(spec.name)) {
   throw new Error(`Invalid manifest entry "${key}": invalid name`);
  }
  if (!isSafeFileName(spec.gzName)) {
   throw new Error(`Invalid manifest entry "${key}": invalid gzName`);
  }
  if (typeof spec.targetPath !== "string" || !/^packs\/[a-zA-Z0-9._-]+\.tsv$/.test(spec.targetPath) || spec.targetPath.includes("..")) {
   throw new Error(`Unsafe or invalid targetPath for "${key}": ${spec.targetPath}`);
  }
  if (!Number.isSafeInteger(spec.gzBytes) || spec.gzBytes <= 0 || spec.gzBytes > MAX_FILE_GZ_BYTES) {
   throw new Error(`Invalid gzBytes for "${key}"`);
  }
  if (!isHex64(spec.gzSha256)) {
   throw new Error(`Invalid gzSha256 for "${key}"`);
  }
  if (!Number.isSafeInteger(spec.rawBytes) || spec.rawBytes <= 0 || spec.rawBytes > MAX_FILE_RAW_BYTES) {
   throw new Error(`Invalid rawBytes for "${key}"`);
  }
  if (!isHex64(spec.rawSha256)) {
   throw new Error(`Invalid rawSha256 for "${key}"`);
  }
  cleanFiles[key] = {
   name: spec.name,
   gzName: spec.gzName,
   targetPath: spec.targetPath,
   gzBytes: spec.gzBytes,
   gzSha256: spec.gzSha256.toLowerCase(),
   rawBytes: spec.rawBytes,
   rawSha256: spec.rawSha256.toLowerCase()
  };
 }
 let cleanBundle = null;
 if (manifest.bundle !== undefined && manifest.bundle !== null) {
  const b = manifest.bundle;
  if (typeof b !== "object" || Array.isArray(b)) {
   throw new Error("Invalid manifest bundle spec");
  }
  if (!isSafeFileName(b.gzName)) {
   throw new Error("Invalid manifest bundle: invalid gzName");
  }
  if (
   !Number.isSafeInteger(b.gzBytes) || b.gzBytes <= 0 || b.gzBytes > MAX_BUNDLE_GZ_BYTES ||
   !Number.isSafeInteger(b.rawBytes) || b.rawBytes <= 0 || b.rawBytes > MAX_BUNDLE_RAW_BYTES
  ) {
   throw new Error("Invalid manifest bundle byte sizes");
  }
  if (!isHex64(b.gzSha256) || !isHex64(b.rawSha256)) {
   throw new Error("Invalid manifest bundle SHA-256 hashes");
  }
  cleanBundle = {
   gzName: b.gzName,
   gzBytes: b.gzBytes,
   gzSha256: b.gzSha256.toLowerCase(),
   rawBytes: b.rawBytes,
   rawSha256: b.rawSha256.toLowerCase()
  };
 }
 return {
  version: typeof manifest.version === "string" ? manifest.version.slice(0, 32) : PACK_CONFIG.version,
  bundle: cleanBundle,
  files: cleanFiles
 };
}
/**
 * Resolve the active pack source (bundled tamper-hardened default vs optional custom base URL manifest).
 * @param {object} [opts] Resolution options (`settings`, `useCustomBaseUrl`, `baseUrl`, `refreshRemoteManifest`, `fetchFn`).
 * @returns {Promise<{mode: string, baseUrl: string, manifest: object}>} Active pack source configuration.
 */
export async function resolveActivePackSource({
 settings = null,
 useCustomBaseUrl = null,
 baseUrl = null,
 fetchFn = fetch,
 refreshRemoteManifest = false
} = {}) {
 let effectiveSettings = settings;
 if (!effectiveSettings && (useCustomBaseUrl === null || useCustomBaseUrl === undefined)) {
  effectiveSettings = await filesGetJson("state/settings.json");
 }
 const savedPackSource = effectiveSettings?.packSource;
 const legacyOverride =
  typeof effectiveSettings?.packBaseUrlOverride === "string"
   ? effectiveSettings.packBaseUrlOverride.trim()
   : "";
 const effectiveUseCustom =
  useCustomBaseUrl !== null && useCustomBaseUrl !== undefined
   ? Boolean(useCustomBaseUrl)
   : savedPackSource && typeof savedPackSource === "object"
    ? Boolean(savedPackSource.useCustomBaseUrl)
    : Boolean(legacyOverride);
 const rawCustomUrl =
  baseUrl !== null && baseUrl !== undefined
   ? String(baseUrl)
   : savedPackSource && typeof savedPackSource === "object"
    ? String(savedPackSource.customBaseUrl || "")
    : legacyOverride;
 const trimmedRaw = rawCustomUrl.trim().replace(/\/+$/, "");
 if (!effectiveUseCustom || !trimmedRaw) {
  return {
   mode: "local",
   baseUrl: PACK_CONFIG.baseUrl.replace(/\/+$/, ""),
   manifest: LOCAL_MANIFEST
  };
 }
 const cleanCustomUrl = validateCustomBaseUrl(trimmedRaw);
 if (!refreshRemoteManifest) {
  const cached = await filesGetJson(CUSTOM_MANIFEST_PATH);
  if (cached && cached.baseUrl === cleanCustomUrl && cached.manifest) {
   try {
    const cleanCached = validateManifestSchema(cached.manifest);
    return {
     mode: "remote",
     baseUrl: cleanCustomUrl,
     manifest: cleanCached,
     fromCache: true
    };
   } catch (err) {
    debugLog("pack_cached_manifest_invalid", { error: err.message });
   }
  }
 }
 const manifestUrl = `${cleanCustomUrl}/pack_manifest.json`;
 debugLog("pack_fetch_remote_manifest", { manifestUrl });
 const res = await fetchWithTimeout(fetchFn, manifestUrl, { headers: { "User-Agent": "Stargazer-Pack-Downloader/1.2" } }, 20000);
 if (!res.ok) {
  throw new Error(`Failed fetching remote pack_manifest.json: HTTP ${res.status}`);
 }
 const remoteManifest = validateManifestSchema(await readResponseJsonBounded(res, MAX_MANIFEST_BYTES, "pack_manifest.json"));
 await filesPut(CUSTOM_MANIFEST_PATH, {
  baseUrl: cleanCustomUrl,
  fetchedAtIso: new Date().toISOString(),
  manifest: remoteManifest
 });
 return {
  mode: "remote",
  baseUrl: cleanCustomUrl,
  manifest: remoteManifest,
  fromCache: false
 };
}
/**
 * Verify local UTF-8 pack text against its expected byte length and SHA-256 digest.
 * @param {string} text Local file text.
 * @param {{rawBytes: number, rawSha256: string}} spec Expected file integrity spec.
 * @returns {boolean} True when both size and SHA-256 match.
 */
export function verifyLocalFile(text, spec) {
 if (typeof text !== "string" || !spec || !spec.rawBytes || !spec.rawSha256) {
  return false;
 }
 const buf = Buffer.from(text, "utf8");
 if (buf.byteLength !== spec.rawBytes) return false;
 return sha256Hex(buf) === spec.rawSha256;
}
/**
 * Enforce 4-point validation (`gzBytes`, `gzSha256`, bounded `gunzipSync`, `rawBytes`, `rawSha256`) on a `.tsv.gz` payload.
 * @param {Buffer} gzBuffer Compressed gzip bytes.
 * @param {object} spec File manifest spec.
 * @returns {string} Verified uncompressed UTF-8 TSV text.
 */
export function verifyAndUnpackGz(gzBuffer, spec) {
 if (!Buffer.isBuffer(gzBuffer)) {
  throw new Error("Expected Buffer for compressed pack");
 }
 if (!spec || !spec.gzBytes || !spec.gzSha256 || !spec.rawBytes || !spec.rawSha256) {
  throw new Error("Incomplete 4-point integrity spec");
 }
 if (gzBuffer.byteLength !== spec.gzBytes) {
  throw new Error(`Compressed size mismatch for ${spec.gzName}: got ${gzBuffer.byteLength}, expected ${spec.gzBytes}`);
 }
 const actualGzHash = sha256Hex(gzBuffer);
 if (actualGzHash !== spec.gzSha256) {
  throw new Error(`Compressed SHA-256 mismatch for ${spec.gzName}: got ${actualGzHash}`);
 }
 const rawBuffer = zlib.gunzipSync(gzBuffer, { maxOutputLength: spec.rawBytes + 1 });
 if (rawBuffer.byteLength !== spec.rawBytes) {
  throw new Error(`Uncompressed size mismatch for ${spec.gzName}: got ${rawBuffer.byteLength}, expected ${spec.rawBytes}`);
 }
 const actualRawHash = sha256Hex(rawBuffer);
 if (actualRawHash !== spec.rawSha256) {
  throw new Error(`Uncompressed SHA-256 mismatch for ${spec.gzName}: got ${actualRawHash}`);
 }
 return rawBuffer.toString("utf8");
}
/**
 * Parse a USTAR tar buffer into a filename -> UTF-8 text map while rejecting path traversal and oversized entries.
 * @param {Buffer} tarBuffer Uncompressed tar archive bytes.
 * @returns {Record<string, string>} Extracted file map.
 */
export function extractUstarTar(tarBuffer) {
 if (!Buffer.isBuffer(tarBuffer)) {
  throw new Error("Expected Buffer for tar archive");
 }
 const entries = new Map();
 let offset = 0;
 while (offset + 512 <= tarBuffer.byteLength) {
  const header = tarBuffer.subarray(offset, offset + 512);
  let allZero = true;
  for (let i = 0; i < 512; i++) {
   if (header[i] !== 0) {
    allZero = false;
    break;
   }
  }
  if (allZero) break;
  if (entries.size >= MAX_TAR_ENTRIES) {
   throw new Error(`Tar archive exceeds maximum entry limit (${MAX_TAR_ENTRIES})`);
  }
  const chkStr = header.subarray(148, 156).toString("ascii").replace(/\0.*$/, "").trim();
  if (!/^[0-7]+$/.test(chkStr)) throw new Error("Invalid tar header checksum field");
  const expectedChk = parseInt(chkStr, 8);
  let unsignedSum = 0;
  for (let i = 0; i < 512; i++) {
   unsignedSum += i >= 148 && i < 156 ? 32 : header[i];
  }
  if (unsignedSum !== expectedChk) {
   throw new Error("Tar header checksum mismatch");
  }
  const nameRaw = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
  const sizeStr = header.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim();
  if (sizeStr && !/^[0-7]+$/.test(sizeStr)) {
   throw new Error(`Invalid tar entry size for "${nameRaw}"`);
  }
  const size = sizeStr ? parseInt(sizeStr, 8) : 0;
  if (!Number.isSafeInteger(size) || size < 0) {
   throw new Error(`Invalid tar entry size for "${nameRaw}"`);
  }
  const dataStart = offset + 512;
  const dataEnd = dataStart + size;
  if (dataEnd > tarBuffer.byteLength) {
   throw new Error(`Truncated tar entry "${nameRaw}"`);
  }
  const typeFlag = header[156];
  if (typeFlag === 0 || typeFlag === 48 /* '0' regular file */) {
   const cleanName = nameRaw.replace(/^\.?\//, "");
   if (!cleanName || cleanName.includes("..") || cleanName.includes("\\") || cleanName.startsWith("/")) {
    throw new Error(`Unsafe tar entry name "${nameRaw}"`);
   }
   if (entries.has(cleanName)) {
    throw new Error(`Duplicate tar entry "${cleanName}"`);
   }
   entries.set(cleanName, tarBuffer.subarray(dataStart, dataEnd));
  }
  const paddedSize = Math.ceil(size / 512) * 512;
  offset = dataStart + paddedSize;
 }
 return entries;
}
/**
 * Enforce 4-point validation on the full `stargazer_pack.tar.gz` bundle and every extracted catalog TSV.
 * @param {Buffer} tarGzBuffer Compressed `.tar.gz` bundle bytes.
 * @param {object} [bundleSpec] Bundle integrity spec.
 * @param {object} [fileSpecs] Per-file integrity specs.
 * @returns {Record<string, string>} Verified TSV texts keyed by catalog key.
 */
export function verifyAndUnpackTarGz(tarGzBuffer, bundleSpec = PACK_CONFIG.bundle, fileSpecs = PACK_CONFIG.files) {
 if (!Buffer.isBuffer(tarGzBuffer)) {
  throw new Error("Expected Buffer for .tar.gz bundle");
 }
 if (!bundleSpec || !bundleSpec.gzBytes || !bundleSpec.gzSha256 || !bundleSpec.rawBytes || !bundleSpec.rawSha256) {
  throw new Error("Incomplete bundle 4-point integrity spec");
 }
 if (tarGzBuffer.byteLength !== bundleSpec.gzBytes) {
  throw new Error(`Bundle compressed size mismatch: got ${tarGzBuffer.byteLength}, expected ${bundleSpec.gzBytes}`);
 }
 const actualGzHash = sha256Hex(tarGzBuffer);
 if (actualGzHash !== bundleSpec.gzSha256) {
  throw new Error(`Bundle compressed SHA-256 mismatch: got ${actualGzHash}`);
 }
 const tarBuffer = zlib.gunzipSync(tarGzBuffer, { maxOutputLength: bundleSpec.rawBytes + 1 });
 if (tarBuffer.byteLength !== bundleSpec.rawBytes) {
  throw new Error(`Bundle uncompressed tar size mismatch: got ${tarBuffer.byteLength}, expected ${bundleSpec.rawBytes}`);
 }
 const actualTarHash = sha256Hex(tarBuffer);
 if (actualTarHash !== bundleSpec.rawSha256) {
  throw new Error(`Bundle uncompressed tar SHA-256 mismatch: got ${actualTarHash}`);
 }
 const extracted = extractUstarTar(tarBuffer);
 const verifiedTexts = {};
 for (const [key, spec] of Object.entries(fileSpecs)) {
  const entryBuf = extracted.get(spec.name);
  if (!entryBuf) {
   throw new Error(`Missing expected entry "${spec.name}" inside ${bundleSpec.gzName}`);
  }
  if (entryBuf.byteLength !== spec.rawBytes) {
   throw new Error(`Tar entry size mismatch for ${spec.name}: got ${entryBuf.byteLength}, expected ${spec.rawBytes}`);
  }
  const entryHash = sha256Hex(entryBuf);
  if (entryHash !== spec.rawSha256) {
   throw new Error(`Tar entry SHA-256 mismatch for ${spec.name}: got ${entryHash}`);
  }
  verifiedTexts[key] = entryBuf.toString("utf8");
 }
 return verifiedTexts;
}
/**
 * Inspect local pack files in `kin files` and partition them into verified `valid` texts vs `missingOrCorrupt` keys.
 * @param {string[]} [keys] Catalog keys to inspect.
 * @param {object} [manifest] Active manifest for integrity comparison.
 * @returns {Promise<{valid: Record<string, string>, missingOrCorrupt: string[]}>} Inspection result.
 */
export async function inspectLocalPackFiles(
 keys = Object.keys(PACK_CONFIG.files),
 manifest = LOCAL_MANIFEST
) {
 const valid = {};
 const invalidKeys = [];
 const readErrors = [];
 const fileMap = manifest?.files || PACK_CONFIG.files;
 await Promise.all(
  keys.map(async (key) => {
   if (!Object.hasOwn(fileMap, key)) return;
   const spec = fileMap[key];
   if (!spec) return;
   const rd = await readPackFileSafe(spec.targetPath);
   if (!rd.ok) {
    readErrors.push(key);
    return;
   }
   if (verifyLocalFile(rd.text, spec)) {
    valid[key] = rd.text;
   } else {
    invalidKeys.push(key);
   }
  })
 );
 return { valid, invalidKeys, readErrors };
}
/**
 * Verify local pack files and fetch either the full `.tar.gz` bundle (when all missing) or targeted `.tsv.gz` repairs.
 * @param {object} [opts] Sync options (`keys`, `settings`, `useCustomBaseUrl`, `baseUrl`, `forceRedownload`, `refreshRemoteManifest`, `fetchFn`, `onProgress`).
 * @returns {Promise<{installed: boolean, downloaded: string[], mode: string, texts: Record<string, string>}>} Sync outcome.
 */
export async function ensurePackFiles({
 keys = null,
 settings = null,
 useCustomBaseUrl = null,
 baseUrl = null,
 fetchFn = fetch,
 onProgress = null,
 forceRedownload = false,
 refreshRemoteManifest = false,
 maxChunkBytes = MAX_SINGLE_FILE_BYTES
} = {}) {
 const report = async (stage, detail) => {
  if (onProgress) await onProgress(stage, detail);
 };
 const source = await resolveActivePackSource({
  settings,
  useCustomBaseUrl,
  baseUrl,
  fetchFn,
  refreshRemoteManifest
 });
 const manifest = source.manifest;
 const resolvedBaseUrl = source.baseUrl;
 const fileMap = manifest.files;
 const allKeys = Object.keys(fileMap);
 const targetKeys = (Array.isArray(keys) && keys.length > 0 ? keys : allKeys).filter((k) => Object.hasOwn(fileMap, k));
 const { valid, invalidKeys, readErrors } = await inspectLocalPackFiles(targetKeys, manifest);
 if (readErrors.length > 0 && invalidKeys.length === 0 && !forceRedownload) {
  await writeDebugLog(["packs", "errors"], "pack_inspect_read_error", { readErrors });
  throw new Error(`Temporary storage read error while verifying pack files (${readErrors.join(", ")})`);
 }
 if (invalidKeys.length === 0 && !forceRedownload) {
  return {
   installed: true,
   version: manifest.version || PACK_CONFIG.version,
   manifestSource: source.mode,
   baseUrl: resolvedBaseUrl,
   downloaded: [],
   method: "cached",
   texts: valid
  };
 }
 if (!resolvedBaseUrl || resolvedBaseUrl.includes("PLACEHOLDER_")) {
  throw new Error("Pack baseUrl is not configured.");
 }
 const allMissingOrInvalid =
  targetKeys.length === allKeys.length &&
  (forceRedownload || invalidKeys.length === allKeys.length);
 const useBundle = Boolean(manifest.bundle) && allMissingOrInvalid;
 const downloaded = [];
 if (useBundle) {
  const bSpec = manifest.bundle;
  await report("downloading", `Downloading combined pack (${(bSpec.gzBytes / 1024 / 1024).toFixed(2)} MB)...`);
  const url = `${resolvedBaseUrl}/${bSpec.gzName}`;
  debugLog("pack_download_bundle", { url, manifestSource: source.mode });
  const res = await fetchWithTimeout(fetchFn, url, { headers: { "User-Agent": "Stargazer-Pack-Downloader/1.2" } }, 45000);
  if (!res.ok) {
   throw new Error(`Failed downloading ${bSpec.gzName}: HTTP ${res.status}`);
  }
  const tarGzBuf = await readResponseBytesBounded(res, bSpec.gzBytes, bSpec.gzName);
  await report("verifying", `Verifying 4-point integrity of ${bSpec.gzName}...`);
  const verifiedTexts = verifyAndUnpackTarGz(tarGzBuf, bSpec, fileMap);
  const entries = Object.entries(fileMap);
  for (let i = 0; i < entries.length; i++) {
   const [key, spec] = entries[i];
   await report("saving", `Saving ${spec.name} (${i + 1}/${entries.length})...`);
   await writePackFile(spec.targetPath, verifiedTexts[key], { maxChunkBytes });
   valid[key] = verifiedTexts[key];
   downloaded.push(key);
  }
 } else {
  const keysToFetch = forceRedownload ? targetKeys : invalidKeys;
  for (let i = 0; i < keysToFetch.length; i++) {
   const key = keysToFetch[i];
   const spec = fileMap[key];
   await report("downloading", `Downloading ${spec.gzName} (${i + 1}/${keysToFetch.length})...`);
   const url = `${resolvedBaseUrl}/${spec.gzName}`;
   debugLog("pack_download_file", { key, url, manifestSource: source.mode });
   const res = await fetchWithTimeout(fetchFn, url, { headers: { "User-Agent": "Stargazer-Pack-Downloader/1.2" } }, 45000);
   if (!res.ok) {
    throw new Error(`Failed downloading ${spec.gzName}: HTTP ${res.status}`);
   }
   const gzBuf = await readResponseBytesBounded(res, spec.gzBytes, spec.gzName);
   await report("verifying", `Verifying 4-point SHA-256 & sizes for ${spec.gzName}...`);
   const text = verifyAndUnpackGz(gzBuf, spec);
   await report("saving", `Saving ${spec.name}...`);
   await writePackFile(spec.targetPath, text, { maxChunkBytes });
   valid[key] = text;
   downloaded.push(key);
  }
 }
 const statusFiles = {};
 for (const [key, spec] of Object.entries(fileMap)) {
  if (!Object.hasOwn(valid, key)) continue;
  statusFiles[key] = {
   targetPath: spec.targetPath,
   gzBytes: spec.gzBytes,
   rawBytes: spec.rawBytes,
   rawSha256: spec.rawSha256
  };
 }
 const statusObj = {
  installed: allKeys.every((k) => Object.hasOwn(valid, k)),
  version: manifest.version || PACK_CONFIG.version,
  manifestSource: source.mode,
  baseUrl: resolvedBaseUrl,
  installedAtIso: new Date().toISOString(),
  files: statusFiles
 };
 await filesPut("packs/status.json", statusObj);
 await writeDebugLog("packs", "pack_synced", {
  mode: source.mode, method: useBundle ? "bundle" : "individual", downloaded, version: statusObj.version
 });
 return {
  ...statusObj,
  downloaded,
  method: useBundle ? "bundle" : "individual",
  texts: valid
 };
}
/**
 * Delete all installed runtime pack TSVs, chunk parts, and `packs/status.json` from `kin files`.
 * @returns {Promise<{removed: boolean}>} Removal confirmation.
 */
export async function removeAllPackFiles() {
 const pathsToRemove = new Set(Object.values(PACK_CONFIG.files).map((s) => s.targetPath));
 const cachedCustom = await filesGetJson(CUSTOM_MANIFEST_PATH);
 if (cachedCustom?.manifest?.files) {
  for (const spec of Object.values(cachedCustom.manifest.files)) {
   if (spec?.targetPath && /^packs\/[a-zA-Z0-9._-]+\.tsv$/.test(spec.targetPath) && !spec.targetPath.includes("..")) {
    pathsToRemove.add(spec.targetPath);
   }
  }
 }
 for (const targetPath of pathsToRemove) {
  await removePackFile(targetPath);
 }
 await filesRm(CUSTOM_MANIFEST_PATH);
 await filesRm(VERIFIED_STAMP_PATH);
 const statusObj = {
  installed: false,
  removedAtIso: new Date().toISOString()
 };
 await filesPut("packs/status.json", statusObj);
 return statusObj;
}
