/** @file Runtime catalog pack downloader, 4-point SHA-256/byte/decompression verifier, USTAR unpacker and 4.5 MB `.partN` chunk splitter */
import zlib from "node:zlib";
import crypto from "node:crypto";
import { filesGetSafe, filesGetJson, filesGetJsonSafe, filesPut, filesRm, debugLog } from "./kin_cli.js";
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
/** Is Safe File Name @param {*} s @returns {*} */
function isSafeFileName(s) {
 return typeof s === "string" && SAFE_NAME_RX.test(s) && s !== "." && s !== ".." && !s.includes("..");
}
const LOCAL_MANIFEST = {
 version: PACK_CONFIG.version,
 bundle: PACK_CONFIG.bundle,
 files: PACK_CONFIG.files,
 languages: PACK_CONFIG.languages || {}
};
/** Compute lowercase hex SHA-256 digest for a Buffer or UTF-8 str @param {Buffer|str} bufOrStr Payload to hash @returns {str} 64-character hex SHA-256 digest */
export function sha256Hex(bufOrStr) {
 const buf = Buffer.isBuffer(bufOrStr) ? bufOrStr : Buffer.from(String(bufOrStr), "utf8");
 return crypto.createHash("sha256").update(buf).digest("hex");
}
/** Is Hex64 @param {*} val @returns {*} */
function isHex64(val) {
 return typeof val === "string" && /^[0-9a-f]{64}$/i.test(val);
}
/** Validate Pack Part Paths @param {*} targetPath @param {*} parts @returns {*} */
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
/** Fetch With Timeout @param {*} fetchFn @param {*} url @param {*} opts @param {*} timeoutMs @returns {*} */
function fetchWithTimeout(fetchFn, url, opts = {}, timeoutMs = 30000) {
 const merged = { redirect: "error", ...opts };
 if (!merged.signal && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
	merged.signal = AbortSignal.timeout(timeoutMs);
 }
 return fetchFn(url, merged);
}
/** Read HTTP response body up to `maxBytes` @param {Response} res Response @param {num} maxBytes Limit @param {str} [label] Label @returns {Promise<Buffer>} */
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
/** Read Response Json Bounded @param {*} res @param {*} maxBytes @param {*} label @returns {Promise<*>} */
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
/** Split Utf8 Chunks @param {*} text @param {*} maxChunkBytes @returns {*} */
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
/** Write TSV to `kin files`, chunking >4.5 MB into `.partN` + `.chunks.json` @param {str} targetPath Path @param {str} text TSV @param {obj} [opts] Opts @returns {Promise<{chunked:bool,parts:num,bytes:num}>} */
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
/** Read a catalog pack file safely, distinguishing missing files from transient CLI/storage read errors @param {str} targetPath Logical pack path @returns {Promise<{ok:bool,missing:bool,text:str|null,error?:str}>} Structured read result */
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
/** Read a catalog pack file from `kin files`, transparently reassembling `.chunks.json` `.partN` shards when split @param {str} targetPath Logical pack path @returns {Promise<str|null>} Reassembled UTF-8 text or null if missing/incomplete */
export async function readPackFile(targetPath) {
 const res = await readPackFileSafe(targetPath);
 return res.ok ? res.text : null;
}
/** Remove a pack file and any associated `.chunks.json` / `.partN` shard files from `kin files` @param {str} targetPath Logical pack path @returns {Promise<void>} */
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
/** Schema-validate a remote or bundled pack manifest (hashes, bounded sizes, path-traversal checks) @param {obj} manifest Candidate manifest obj @returns {obj} Validated manifest obj */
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
 const cleanLanguages = {};
 if (manifest.languages && typeof manifest.languages === "object" && !Array.isArray(manifest.languages)) {
	const langEntries = Object.entries(manifest.languages);
	if (langEntries.length > 32) throw new Error("Invalid manifest: too many language packs");
	for (const [code, spec] of langEntries) {
	 if (FORBIDDEN_KEYS.has(code) || !SAFE_KEY_RX.test(code)) throw new Error(`Unsafe language key "${code}"`);
	 if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new Error(`Invalid language spec for "${code}"`);
	 if (!isSafeFileName(spec.name) || !isSafeFileName(spec.gzName)) throw new Error(`Invalid language filename for "${code}"`);
	 if (typeof spec.targetPath !== "string" || !/^packs\/lang_[a-zA-Z0-9._-]+\.json$/.test(spec.targetPath) || spec.targetPath.includes("..")) {
		throw new Error(`Unsafe or invalid language targetPath for "${code}": ${spec.targetPath}`);
	 }
	 if (!Number.isSafeInteger(spec.gzBytes) || spec.gzBytes <= 0 || spec.gzBytes > MAX_FILE_GZ_BYTES || !isHex64(spec.gzSha256)) {
		throw new Error(`Invalid language gz integrity for "${code}"`);
	 }
	 if (!Number.isSafeInteger(spec.rawBytes) || spec.rawBytes <= 0 || spec.rawBytes > MAX_FILE_RAW_BYTES || !isHex64(spec.rawSha256)) {
		throw new Error(`Invalid language raw integrity for "${code}"`);
	 }
	 cleanLanguages[code] = {
		name: spec.name,
		gzName: spec.gzName,
		targetPath: spec.targetPath,
		gzBytes: spec.gzBytes,
		gzSha256: spec.gzSha256.toLowerCase(),
		rawBytes: spec.rawBytes,
		rawSha256: spec.rawSha256.toLowerCase(),
		nativeName: typeof spec.nativeName === "string" ? spec.nativeName.slice(0, 64) : code,
		dir: spec.dir === "rtl" ? "rtl" : "ltr"
	 };
	}
 }
 return {
	version: typeof manifest.version === "string" ? manifest.version.slice(0, 32) : PACK_CONFIG.version,
	bundle: cleanBundle,
	files: cleanFiles,
	languages: cleanLanguages
 };
}
/** Resolve active pack source (bundled vs custom URL manifest) @param {obj} [opts] Opts @returns {Promise<{mode:str,baseUrl:str,manifest:obj}>} */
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
/** Verify local UTF-8 pack text against its expected byte length and SHA-256 digest @param {str} text Local file text @param {{rawBytes:num,rawSha256:str}} spec Expected file integrity spec @returns {bool} True when both size and SHA-256 match */
export function verifyLocalFile(text, spec) {
 if (typeof text !== "string" || !spec || !spec.rawBytes || !spec.rawSha256) return false;
 const buf = Buffer.from(text, "utf8");
 return buf.byteLength === spec.rawBytes && sha256Hex(buf) === spec.rawSha256;
}
/** Verify Gz Payload4 Point @param {*} gzBuffer @param {*} spec @param {*} kindLabel @param {*} expectedBufLabel @returns {*} */
function verifyGzPayload4Point(gzBuffer, spec, kindLabel, expectedBufLabel) {
 if (!Buffer.isBuffer(gzBuffer)) throw new Error(`Expected Buffer for ${expectedBufLabel}`);
 if (!spec || !spec.gzBytes || !spec.gzSha256 || !spec.rawBytes || !spec.rawSha256) throw new Error(`Incomplete ${kindLabel} 4-point integrity spec`);
 if (gzBuffer.byteLength !== spec.gzBytes) throw new Error(`Compressed size mismatch (${kindLabel} ${spec.gzName}): got ${gzBuffer.byteLength}, expected ${spec.gzBytes}`);
 const actualGzHash = sha256Hex(gzBuffer);
 if (actualGzHash !== spec.gzSha256) throw new Error(`Compressed SHA-256 mismatch (${kindLabel} ${spec.gzName}): got ${actualGzHash}`);
 const rawBuffer = zlib.gunzipSync(gzBuffer, { maxOutputLength: spec.rawBytes + 1 });
 if (rawBuffer.byteLength !== spec.rawBytes) throw new Error(`Uncompressed size mismatch (${kindLabel} ${spec.gzName}): got ${rawBuffer.byteLength}, expected ${spec.rawBytes}`);
 const actualRawHash = sha256Hex(rawBuffer);
 if (actualRawHash !== spec.rawSha256) throw new Error(`Uncompressed SHA-256 mismatch (${kindLabel} ${spec.gzName}): got ${actualRawHash}`);
 return rawBuffer;
}
/** Enforce 4-point validation (`gzBytes`, `gzSha256`, bounded `gunzipSync`, `rawBytes`, `rawSha256`) on a `.tsv.gz` payload @param {Buffer} gzBuffer Compressed gzip bytes @param {obj} spec File manifest spec @returns {str} Verified uncompressed UTF-8 TSV text */
export function verifyAndUnpackGz(gzBuffer, spec) {
 return verifyGzPayload4Point(gzBuffer, spec, "Pack", "compressed pack").toString("utf8");
}
/** Parse a USTAR tar buffer into a filename -> UTF-8 text map while rejecting path traversal and oversized entries @param {Buffer} tarBuffer Uncompressed tar archive bytes @returns {Map<str,Buffer>} Extracted file map */
export function extractUstarTar(tarBuffer) {
 if (!Buffer.isBuffer(tarBuffer)) throw new Error("Expected Buffer for tar archive");
 const entries = new Map(); let offset = 0;
 while (offset + 512 <= tarBuffer.byteLength) {
	const header = tarBuffer.subarray(offset, offset + 512);
	let allZero = true;
	for (let i = 0; i < 512; i++) if (header[i] !== 0) { allZero = false; break; }
	if (allZero) break;
	if (entries.size >= MAX_TAR_ENTRIES) throw new Error(`Tar archive exceeds maximum entry limit (${MAX_TAR_ENTRIES})`);
	const chkStr = header.subarray(148, 156).toString("ascii").replace(/\0.*$/, "").trim();
	if (!/^[0-7]+$/.test(chkStr)) throw new Error("Invalid tar header checksum field");
	const expectedChk = parseInt(chkStr, 8); let unsignedSum = 0;
	for (let i = 0; i < 512; i++) unsignedSum += i >= 148 && i < 156 ? 32 : header[i];
	if (unsignedSum !== expectedChk) throw new Error("Tar header checksum mismatch");
	const nameRaw = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
	const sizeStr = header.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim();
	if (sizeStr && !/^[0-7]+$/.test(sizeStr)) throw new Error(`Invalid tar entry size for "${nameRaw}"`);
	const size = sizeStr ? parseInt(sizeStr, 8) : 0;
	if (!Number.isSafeInteger(size) || size < 0) throw new Error(`Invalid tar entry size for "${nameRaw}"`);
	const dataStart = offset + 512, dataEnd = dataStart + size;
	if (dataEnd > tarBuffer.byteLength) throw new Error(`Truncated tar entry "${nameRaw}"`);
	const typeFlag = header[156];
	if (typeFlag === 0 || typeFlag === 48 /* '0' regular file */) {
		const cleanName = nameRaw.replace(/^\.?\//, "");
		if (!cleanName || cleanName.includes("..") || cleanName.includes("\\") || cleanName.startsWith("/")) throw new Error(`Unsafe tar entry name "${nameRaw}"`);
		if (entries.has(cleanName)) throw new Error(`Duplicate tar entry "${cleanName}"`);
		entries.set(cleanName, tarBuffer.subarray(dataStart, dataEnd));
	}
	offset = dataStart + Math.ceil(size / 512) * 512;
 }
 return entries;
}
/** 4-point verify `.tar.gz` bundle and each extracted TSV @param {Buffer} tarGzBuffer Bundle @param {obj} [bundleSpec] Spec @param {obj} [fileSpecs] File specs @returns {Record<str,str>} */
export function verifyAndUnpackTarGz(tarGzBuffer, bundleSpec = PACK_CONFIG.bundle, fileSpecs = PACK_CONFIG.files) {
 const tarBuffer = verifyGzPayload4Point(tarGzBuffer, bundleSpec, "Bundle", ".tar.gz bundle");
 const extracted = extractUstarTar(tarBuffer), verifiedTexts = {};
 for (const [key, spec] of Object.entries(fileSpecs)) {
	const entryBuf = extracted.get(spec.name);
	if (!entryBuf) throw new Error(`Missing expected entry "${spec.name}" inside ${bundleSpec.gzName}`);
	if (entryBuf.byteLength !== spec.rawBytes) throw new Error(`Tar entry size mismatch for ${spec.name}: got ${entryBuf.byteLength}, expected ${spec.rawBytes}`);
	const entryHash = sha256Hex(entryBuf);
	if (entryHash !== spec.rawSha256) throw new Error(`Tar entry SHA-256 mismatch for ${spec.name}: got ${entryHash}`);
	verifiedTexts[key] = entryBuf.toString("utf8");
 }
 return verifiedTexts;
}
/** Run async mapper over items with bounded concurrency @param {Array} items @param {num} concurrency @param {Function} fn */
async function runBounded(items, concurrency, fn) {
 let idx = 0;
 const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
	while (idx < items.length) { const cur = idx++; await fn(items[cur], cur); }
 });
 await Promise.all(workers);
}
/** Partition local packs into valid texts vs missing/corrupt keys @param {str[]} [keys] Keys @param {obj} [manifest] Manifest @returns {Promise<obj>} */
export async function inspectLocalPackFiles(keys = Object.keys(PACK_CONFIG.files), manifest = LOCAL_MANIFEST) {
 const valid = {}, invalidKeys = [], readErrors = [], fileMap = manifest?.files || PACK_CONFIG.files;
 await runBounded(keys, 2, async (key) => {
	if (!Object.hasOwn(fileMap, key)) return;
	const spec = fileMap[key]; if (!spec) return;
	const rd = await readPackFileSafe(spec.targetPath);
	if (!rd.ok) { readErrors.push(key); return; }
	if (verifyLocalFile(rd.text, spec)) valid[key] = rd.text; else invalidKeys.push(key);
 });
 return { valid, invalidKeys, readErrors };
}
/** Download Bounded Gz @param {*} fetchFn @param {*} baseUrl @param {*} spec @param {*} debugTag @param {*} meta @returns {Promise<*>} */
async function downloadBoundedGz(fetchFn, baseUrl, spec, debugTag, meta) {
 const url = `${baseUrl}/${spec.gzName}`;
 debugLog(debugTag, { ...meta, url });
 const res = await fetchWithTimeout(fetchFn, url, { headers: { "User-Agent": "Stargazer-Pack-Downloader/1.2" } }, 45000);
 if (!res.ok) throw new Error(`Failed downloading ${spec.gzName}: HTTP ${res.status}`);
 return readResponseBytesBounded(res, spec.gzBytes, spec.gzName);
}
/** Verify local packs; fetch full `.tar.gz` bundle or targeted `.tsv.gz` repairs @param {obj} [opts] Sync opts @returns {Promise<obj>} */
export async function ensurePackFiles({ keys = null, settings = null, useCustomBaseUrl = null, baseUrl = null, fetchFn = fetch, onProgress = null, forceRedownload = false, refreshRemoteManifest = false, maxChunkBytes = MAX_SINGLE_FILE_BYTES } = {}) {
 const report = async (stage, detail) => { if (onProgress) await onProgress(stage, detail); };
 const source = await resolveActivePackSource({ settings, useCustomBaseUrl, baseUrl, fetchFn, refreshRemoteManifest });
 const manifest = source.manifest, resolvedBaseUrl = source.baseUrl, fileMap = manifest.files, allKeys = Object.keys(fileMap);
 const targetKeys = (Array.isArray(keys) && keys.length > 0 ? keys : allKeys).filter((k) => Object.hasOwn(fileMap, k));
 const { valid, invalidKeys, readErrors } = await inspectLocalPackFiles(targetKeys, manifest);
 if (readErrors.length > 0 && invalidKeys.length === 0 && !forceRedownload) {
	await writeDebugLog(["packs", "errors"], "pack_inspect_read_error", { readErrors });
	throw new Error(`Temporary storage read error while verifying pack files (${readErrors.join(", ")})`);
 }
 if (invalidKeys.length === 0 && !forceRedownload) return { installed: true, version: manifest.version || PACK_CONFIG.version, manifestSource: source.mode, baseUrl: resolvedBaseUrl, downloaded: [], method: "cached", texts: valid };
 if (!resolvedBaseUrl || resolvedBaseUrl.includes("PLACEHOLDER_")) throw new Error("Pack baseUrl is not configured.");
 const useBundle = Boolean(manifest.bundle) && targetKeys.length === allKeys.length && (forceRedownload || invalidKeys.length === allKeys.length), downloaded = [];
 if (useBundle) {
	const bSpec = manifest.bundle;
	await report("downloading", `Downloading combined pack (${(bSpec.gzBytes / 1024 / 1024).toFixed(2)} MB)...`);
	const tarGzBuf = await downloadBoundedGz(fetchFn, resolvedBaseUrl, bSpec, "pack_download_bundle", { manifestSource: source.mode });
	await report("verifying", `Verifying 4-point integrity of ${bSpec.gzName}...`);
	const verifiedTexts = verifyAndUnpackTarGz(tarGzBuf, bSpec, fileMap), entries = Object.entries(fileMap);
	for (let i = 0; i < entries.length; i++) {
		const [key, spec] = entries[i];
		await report("saving", `Saving ${spec.name} (${i + 1}/${entries.length})...`);
		await writePackFile(spec.targetPath, verifiedTexts[key], { maxChunkBytes });
		valid[key] = verifiedTexts[key]; downloaded.push(key);
	}
 } else {
	const keysToFetch = forceRedownload ? targetKeys : invalidKeys;
	for (let i = 0; i < keysToFetch.length; i++) {
		const key = keysToFetch[i], spec = fileMap[key];
		await report("downloading", `Downloading ${spec.gzName} (${i + 1}/${keysToFetch.length})...`);
		const gzBuf = await downloadBoundedGz(fetchFn, resolvedBaseUrl, spec, "pack_download_file", { key, manifestSource: source.mode });
		await report("verifying", `Verifying 4-point SHA-256 & sizes for ${spec.gzName}...`);
		const text = verifyAndUnpackGz(gzBuf, spec);
		await report("saving", `Saving ${spec.name}...`);
		await writePackFile(spec.targetPath, text, { maxChunkBytes });
		valid[key] = text; downloaded.push(key);
	}
 }
 const statusFiles = {};
 for (const [key, spec] of Object.entries(fileMap)) if (Object.hasOwn(valid, key)) statusFiles[key] = { targetPath: spec.targetPath, gzBytes: spec.gzBytes, rawBytes: spec.rawBytes, rawSha256: spec.rawSha256 };
 if (targetKeys.length < allKeys.length) {
	const otherKeys = allKeys.filter((k) => !targetKeys.includes(k));
	const otherInspect = await inspectLocalPackFiles(otherKeys, manifest);
	for (const k of Object.keys(otherInspect.valid)) {
		const spec = fileMap[k];
		valid[k] = otherInspect.valid[k];
		statusFiles[k] = { targetPath: spec.targetPath, gzBytes: spec.gzBytes, rawBytes: spec.rawBytes, rawSha256: spec.rawSha256 };
	}
	if (otherInspect.readErrors.length > 0) {
		const prevStatus = await filesGetJson("packs/status.json");
		for (const k of otherInspect.readErrors) {
		 const spec = fileMap[k], prevEntry = prevStatus?.files?.[k];
		 if (prevEntry && prevEntry.rawBytes === spec.rawBytes && prevEntry.rawSha256 === spec.rawSha256) statusFiles[k] = prevEntry;
		}
	}
 }
 const statusObj = { installed: allKeys.every((k) => Object.hasOwn(statusFiles, k)), version: manifest.version || PACK_CONFIG.version, manifestSource: source.mode, baseUrl: resolvedBaseUrl, installedAtIso: new Date().toISOString(), files: statusFiles };
 await filesPut("packs/status.json", statusObj);
 await writeDebugLog("packs", "pack_synced", { mode: source.mode, method: useBundle ? "bundle" : "individual", downloaded, version: statusObj.version });
 return { ...statusObj, downloaded, method: useBundle ? "bundle" : "individual", texts: valid };
}
/** Delete all installed runtime pack TSVs, chunk parts and `packs/status.json` from `kin files` @returns {Promise<obj>} Removal confirmation */
export async function removeAllPackFiles() {
 const pathsToRemove = new Set(Object.values(PACK_CONFIG.files).map((s) => s.targetPath)), cachedCustom = await filesGetJson(CUSTOM_MANIFEST_PATH);
 if (cachedCustom?.manifest?.files) for (const spec of Object.values(cachedCustom.manifest.files)) if (spec?.targetPath && /^packs\/[a-zA-Z0-9._-]+\.tsv$/.test(spec.targetPath) && !spec.targetPath.includes("..")) pathsToRemove.add(spec.targetPath);
 for (const targetPath of pathsToRemove) await removePackFile(targetPath);
 await filesRm(CUSTOM_MANIFEST_PATH); await filesRm(VERIFIED_STAMP_PATH);
 const statusObj = { installed: false, removedAtIso: new Date().toISOString() };
 await filesPut("packs/status.json", statusObj);
 return statusObj;
}

/** Inspect installed language packs in `kin files`, partitioning valid vs missing/corrupt codes @param {str[]|null} [codes] Language codes @param {obj} [manifest] Manifest @returns {Promise<{valid:Record<str,str>,invalidCodes:str[],readErrors:str[]}>} */
export async function inspectLocalLanguagePacks(codes = null, manifest = LOCAL_MANIFEST) {
 const langMap = manifest?.languages || PACK_CONFIG.languages || {};
 const targetCodes = (Array.isArray(codes) && codes.length > 0 ? codes : Object.keys(langMap)).filter((c) => Object.hasOwn(langMap, c));
 const valid = {}, invalidCodes = [], readErrors = [];
 await runBounded(targetCodes, 2, async (code) => {
	const spec = langMap[code];
	if (!spec) return;
	const rd = await readPackFileSafe(spec.targetPath);
	if (!rd.ok) { readErrors.push(code); return; }
	if (verifyLocalFile(rd.text, spec)) valid[code] = rd.text; else invalidCodes.push(code);
 });
 return { valid, invalidCodes, readErrors };
}
/** Download, 4-point verify, and save one or more language packs (`lang_<cc>.json.gz`) into `kin files` @param {obj} [opts] Sync options @returns {Promise<obj>} */
export async function ensureLanguagePacks({ codes = null, settings = null, useCustomBaseUrl = null, baseUrl = null, fetchFn = fetch, onProgress = null, forceRedownload = false, refreshRemoteManifest = false, maxChunkBytes = MAX_SINGLE_FILE_BYTES } = {}) {
 const report = async (stage, detail) => { if (onProgress) await onProgress(stage, detail); };
 const source = await resolveActivePackSource({ settings, useCustomBaseUrl, baseUrl, fetchFn, refreshRemoteManifest });
 const manifest = source.manifest, resolvedBaseUrl = source.baseUrl, langMap = manifest.languages || PACK_CONFIG.languages || {};
 const allCodes = Object.keys(langMap);
 const targetCodes = (Array.isArray(codes) && codes.length > 0 ? codes : allCodes).filter((c) => Object.hasOwn(langMap, c));
 if (targetCodes.length === 0) return { installed: [], downloaded: [], failed: [], failedCount: 0, version: manifest.version || PACK_CONFIG.version, manifestSource: source.mode };
 const { valid, invalidCodes, readErrors } = await inspectLocalLanguagePacks(targetCodes, manifest);
 if (readErrors.length > 0 && invalidCodes.length === 0 && !forceRedownload) {
	throw new Error(`Temporary storage read error while verifying language packs (${readErrors.join(", ")})`);
 }
 const codesToFetch = forceRedownload ? targetCodes : invalidCodes;
 const downloaded = [], failed = [];
 for (let i = 0; i < codesToFetch.length; i++) {
	const code = codesToFetch[i], spec = langMap[code];
	await report("downloading", `Downloading ${spec.nativeName || code} (${i + 1}/${codesToFetch.length})...`);
	try {
		const gzBuf = await downloadBoundedGz(fetchFn, resolvedBaseUrl, spec, "lang_download_file", { code, manifestSource: source.mode });
		await report("verifying", `Verifying ${spec.gzName}...`);
		const text = verifyAndUnpackGz(gzBuf, spec);
		await report("saving", `Saving ${spec.name}...`);
		await writePackFile(spec.targetPath, text, { maxChunkBytes });
		valid[code] = text; downloaded.push(code);
	} catch (err) {
		if (codesToFetch.length === 1) throw err;
		failed.push({ code, error: err?.message || String(err) });
		debugLog("lang_download_err", { code, error: err?.message });
	}
 }
 const installedSet = new Set(Object.keys(valid));
 const otherCodes = allCodes.filter((c) => !targetCodes.includes(c));
 if (otherCodes.length > 0) {
	const otherInspect = await inspectLocalLanguagePacks(otherCodes, manifest);
	for (const c of Object.keys(otherInspect.valid)) installedSet.add(c);
	if (otherInspect.readErrors.length > 0) {
		const prevStatus = await filesGetJson("packs/lang_status.json");
		const ver = manifest.version || PACK_CONFIG.version;
		if (prevStatus?.version === ver && Array.isArray(prevStatus.installed)) {
		 for (const c of otherInspect.readErrors) if (prevStatus.installed.includes(c)) installedSet.add(c);
		}
	}
 }
 const installedCodes = [...installedSet].sort();
 const statusObj = { installed: installedCodes, version: manifest.version || PACK_CONFIG.version, manifestSource: source.mode, updatedAtIso: new Date().toISOString() };
 await filesPut("packs/lang_status.json", statusObj);
 await writeDebugLog("packs", "lang_pack_synced", { downloaded, failed, installed: installedCodes, version: statusObj.version });
 return { ...statusObj, downloaded, failed, failedCount: failed.length };
}
/** Remove specified (or all) downloaded language packs from `kin files` @param {str[]|null} [codes=null] Codes to delete (null = all) @returns {Promise<obj>} */
export async function removeLanguagePacks(codes = null) {
 const langMap = PACK_CONFIG.languages || {};
 const allCodes = Object.keys(langMap);
 const targetCodes = (Array.isArray(codes) && codes.length > 0 ? codes : allCodes).filter((c) => Object.hasOwn(langMap, c));
 for (const code of targetCodes) await removePackFile(langMap[code].targetPath);
 const remaining = await inspectLocalLanguagePacks(allCodes, LOCAL_MANIFEST);
 const statusObj = { installed: Object.keys(remaining.valid).sort(), removed: targetCodes, updatedAtIso: new Date().toISOString() };
 await filesPut("packs/lang_status.json", statusObj);
 return statusObj;
}
