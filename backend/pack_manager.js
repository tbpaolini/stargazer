/**
 * Strict 4-point integrity verifier, POSIX ustar .tar.gz extractor,
 * local-vs-remote manifest resolver, >4.5 MB chunk-splitting storage helper,
 * and smart bundle-vs-individual downloader for Stargazer offline packs.
 *
 * By default, all expected sizes and SHA-256 hashes come from the app-bundled
 * manifest (`screen/pack_config.js` / `screen/pack_manifest.json`) to prevent
 * remote manifest tampering. When `packSource.useCustomBaseUrl` is enabled in
 * `state/settings.json`, the backend fetches, schema-validates, caches, and
 * enforces `<customBaseUrl>/pack_manifest.json`.
 */

import zlib from "node:zlib";
import crypto from "node:crypto";
import { filesGet, filesGetJson, filesPut, filesRm, debugLog } from "./kin_cli.js";
import { PACK_CONFIG } from "../screen/pack_config.js";

export const MAX_SINGLE_FILE_BYTES = 4500000;
export const CUSTOM_MANIFEST_PATH = "packs/custom_manifest.json";

const LOCAL_MANIFEST = {
  version: PACK_CONFIG.version,
  bundle: PACK_CONFIG.bundle,
  files: PACK_CONFIG.files
};

export function sha256Hex(bufOrStr) {
  const buf = Buffer.isBuffer(bufOrStr) ? bufOrStr : Buffer.from(String(bufOrStr), "utf8");
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function isHex64(val) {
  return typeof val === "string" && /^[0-9a-f]{64}$/i.test(val);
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
 * Write a pack file to Kindroid storage, transparently splitting across
 * `${targetPath}.partN` + `${targetPath}.chunks.json` if it exceeds Kindroid's
 * 5 MB per-file write limit (`maxChunkBytes = 4.5 MB`).
 */
export async function writePackFile(targetPath, text, { maxChunkBytes = MAX_SINGLE_FILE_BYTES } = {}) {
  const buf = Buffer.from(text, "utf8");
  const metaPath = `${targetPath}.chunks.json`;
  const prevMeta = await filesGetJson(metaPath);

  if (buf.byteLength <= maxChunkBytes) {
    await filesPut(targetPath, text);
    if (prevMeta && Array.isArray(prevMeta.parts)) {
      for (const p of prevMeta.parts) await filesRm(p);
    }
    if (prevMeta) await filesRm(metaPath);
    return { chunked: false, parts: [targetPath], totalBytes: buf.byteLength };
  }

  const partsText = splitUtf8Chunks(text, maxChunkBytes);
  const partPaths = partsText.map((_, idx) => `${targetPath}.part${idx}`);
  for (let i = 0; i < partsText.length; i++) {
    await filesPut(partPaths[i], partsText[i]);
  }
  if (prevMeta && Array.isArray(prevMeta.parts)) {
    for (const oldPart of prevMeta.parts) {
      if (!partPaths.includes(oldPart)) await filesRm(oldPart);
    }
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
 * Read a pack file from Kindroid storage, transparently reassembling
 * chunked `.partN` files if `${targetPath}.chunks.json` exists.
 */
export async function readPackFile(targetPath) {
  const meta = await filesGetJson(`${targetPath}.chunks.json`);
  if (meta && meta.chunked === true && Array.isArray(meta.parts) && meta.parts.length > 0) {
    const pieces = [];
    for (const partPath of meta.parts) {
      const partText = await filesGet(partPath);
      if (typeof partText !== "string") return null;
      pieces.push(partText);
    }
    return pieces.join("");
  }
  return filesGet(targetPath);
}

/**
 * Remove a pack file and any chunk metadata/parts from Kindroid storage.
 */
export async function removePackFile(targetPath) {
  const metaPath = `${targetPath}.chunks.json`;
  const meta = await filesGetJson(metaPath);
  if (meta && Array.isArray(meta.parts)) {
    for (const partPath of meta.parts) {
      await filesRm(partPath);
    }
  }
  await filesRm(metaPath);
  await filesRm(targetPath);
}

/**
 * Validate a remote or cached `pack_manifest.json` schema and enforce safe
 * `packs/*.tsv` target paths to block path traversal.
 */
export function validateManifestSchema(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("Invalid manifest: expected JSON object");
  }
  if (!manifest.files || typeof manifest.files !== "object" || Array.isArray(manifest.files)) {
    throw new Error("Invalid manifest: missing files map");
  }
  const fileEntries = Object.entries(manifest.files);
  if (fileEntries.length === 0) {
    throw new Error("Invalid manifest: files map is empty");
  }

  for (const [key, spec] of fileEntries) {
    if (!spec || typeof spec !== "object") {
      throw new Error(`Invalid manifest entry for "${key}"`);
    }
    if (typeof spec.name !== "string" || !spec.name.trim()) {
      throw new Error(`Invalid manifest entry "${key}": missing name`);
    }
    if (typeof spec.gzName !== "string" || !spec.gzName.trim()) {
      throw new Error(`Invalid manifest entry "${key}": missing gzName`);
    }
    if (typeof spec.targetPath !== "string" || !/^packs\/[a-zA-Z0-9._-]+\.tsv$/.test(spec.targetPath)) {
      throw new Error(`Unsafe or invalid targetPath for "${key}": ${spec.targetPath}`);
    }
    if (!Number.isFinite(spec.gzBytes) || spec.gzBytes <= 0) {
      throw new Error(`Invalid gzBytes for "${key}"`);
    }
    if (!isHex64(spec.gzSha256)) {
      throw new Error(`Invalid gzSha256 for "${key}"`);
    }
    if (!Number.isFinite(spec.rawBytes) || spec.rawBytes <= 0) {
      throw new Error(`Invalid rawBytes for "${key}"`);
    }
    if (!isHex64(spec.rawSha256)) {
      throw new Error(`Invalid rawSha256 for "${key}"`);
    }
  }

  if (manifest.bundle !== undefined && manifest.bundle !== null) {
    const b = manifest.bundle;
    if (typeof b !== "object" || Array.isArray(b)) {
      throw new Error("Invalid manifest bundle spec");
    }
    if (typeof b.gzName !== "string" || !b.gzName.trim()) {
      throw new Error("Invalid manifest bundle: missing gzName");
    }
    if (!Number.isFinite(b.gzBytes) || b.gzBytes <= 0 || !Number.isFinite(b.rawBytes) || b.rawBytes <= 0) {
      throw new Error("Invalid manifest bundle byte sizes");
    }
    if (!isHex64(b.gzSha256) || !isHex64(b.rawSha256)) {
      throw new Error("Invalid manifest bundle SHA-256 hashes");
    }
  }

  return manifest;
}

/**
 * Resolve active pack source (`local` bundled manifest vs `remote` custom URL
 * manifest) based on `state/settings.json` (`packSource`) or explicit arguments.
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
  const cleanCustomUrl = rawCustomUrl.trim().replace(/\/+$/, "");

  if (!effectiveUseCustom || !cleanCustomUrl) {
    return {
      mode: "local",
      baseUrl: PACK_CONFIG.baseUrl.replace(/\/+$/, ""),
      manifest: LOCAL_MANIFEST
    };
  }

  if (!refreshRemoteManifest) {
    const cached = await filesGetJson(CUSTOM_MANIFEST_PATH);
    if (cached && cached.baseUrl === cleanCustomUrl && cached.manifest) {
      validateManifestSchema(cached.manifest);
      return {
        mode: "remote",
        baseUrl: cleanCustomUrl,
        manifest: cached.manifest,
        fromCache: true
      };
    }
  }

  const manifestUrl = `${cleanCustomUrl}/pack_manifest.json`;
  debugLog("pack_fetch_remote_manifest", { manifestUrl });
  const res = await fetchFn(manifestUrl, { headers: { "User-Agent": "Stargazer-Pack-Downloader/1.1" } });
  if (!res.ok) {
    throw new Error(`Failed fetching remote pack_manifest.json: HTTP ${res.status}`);
  }
  const remoteManifest = validateManifestSchema(await res.json());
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
 * Verify a locally cached UTF-8 text file against its manifest spec.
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
 * Dependency-free POSIX ustar TAR extractor.
 * Returns a Map<entryName, Buffer>.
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

    const nameRaw = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const sizeStr = header.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim();
    const size = parseInt(sizeStr, 8);
    if (!Number.isFinite(size) || size < 0) {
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
      entries.set(cleanName, Buffer.from(tarBuffer.subarray(dataStart, dataEnd)));
    }

    const paddedSize = Math.ceil(size / 512) * 512;
    offset = dataStart + paddedSize;
  }

  return entries;
}

/**
 * Strict 4-point integrity verification for the combined .tar.gz bundle,
 * plus per-entry raw byte-size & SHA-256 verification against fileSpecs.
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
 * Inspect local `kin files` for requested pack keys and verify each against
 * the active manifest (supports transparent reassembly of chunked files).
 */
export async function inspectLocalPackFiles(
  keys = Object.keys(PACK_CONFIG.files),
  manifest = LOCAL_MANIFEST
) {
  const valid = {};
  const invalidKeys = [];
  const fileMap = manifest?.files || PACK_CONFIG.files;

  await Promise.all(
    keys.map(async (key) => {
      const spec = fileMap[key];
      if (!spec) return;
      const text = await readPackFile(spec.targetPath);
      if (verifyLocalFile(text, spec)) {
        valid[key] = text;
      } else {
        invalidKeys.push(key);
      }
    })
  );

  return { valid, invalidKeys };
}

/**
 * Ensure all requested pack files exist and pass active manifest SHA-256/size checks.
 * - Checks local files first; if all requested files are valid (and `!forceRedownload`),
 *   returns `{ method: "cached" }` with zero network requests.
 * - If ALL manifest files are missing/invalid (and a bundle exists), downloads the
 *   combined `.tar.gz` bundle in a single HTTP request.
 * - If only a SUBSET is missing/invalid (or no bundle exists), downloads only those
 *   individual `.tsv.gz` files.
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
  const targetKeys = (Array.isArray(keys) && keys.length > 0 ? keys : allKeys).filter((k) => Boolean(fileMap[k]));

  const { valid, invalidKeys } = await inspectLocalPackFiles(targetKeys, manifest);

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
    forceRedownload ||
    (targetKeys.length === allKeys.length && invalidKeys.length === allKeys.length);
  const useBundle = Boolean(manifest.bundle) && allMissingOrInvalid;

  const downloaded = [];

  if (useBundle) {
    const bSpec = manifest.bundle;
    await report("downloading", `Downloading combined pack (${(bSpec.gzBytes / 1024 / 1024).toFixed(2)} MB)...`);
    const url = `${resolvedBaseUrl}/${bSpec.gzName}`;
    debugLog("pack_download_bundle", { url, manifestSource: source.mode });
    const res = await fetchFn(url, { headers: { "User-Agent": "Stargazer-Pack-Downloader/1.1" } });
    if (!res.ok) {
      throw new Error(`Failed downloading ${bSpec.gzName}: HTTP ${res.status}`);
    }
    const tarGzBuf = Buffer.from(await res.arrayBuffer());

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
      const res = await fetchFn(url, { headers: { "User-Agent": "Stargazer-Pack-Downloader/1.1" } });
      if (!res.ok) {
        throw new Error(`Failed downloading ${spec.gzName}: HTTP ${res.status}`);
      }
      const gzBuf = Buffer.from(await res.arrayBuffer());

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
    statusFiles[key] = {
      targetPath: spec.targetPath,
      gzBytes: spec.gzBytes,
      rawBytes: spec.rawBytes,
      rawSha256: spec.rawSha256
    };
  }
  const statusObj = {
    installed: true,
    version: manifest.version || PACK_CONFIG.version,
    manifestSource: source.mode,
    baseUrl: resolvedBaseUrl,
    installedAtIso: new Date().toISOString(),
    files: statusFiles
  };
  await filesPut("packs/status.json", statusObj);

  return {
    ...statusObj,
    downloaded,
    method: useBundle ? "bundle" : "individual",
    texts: valid
  };
}

export async function removeAllPackFiles() {
  const pathsToRemove = new Set(Object.values(PACK_CONFIG.files).map((s) => s.targetPath));
  const cachedCustom = await filesGetJson(CUSTOM_MANIFEST_PATH);
  if (cachedCustom?.manifest?.files) {
    for (const spec of Object.values(cachedCustom.manifest.files)) {
      if (spec?.targetPath && /^packs\/[a-zA-Z0-9._-]+\.tsv$/.test(spec.targetPath)) {
        pathsToRemove.add(spec.targetPath);
      }
    }
  }
  for (const targetPath of pathsToRemove) {
    await removePackFile(targetPath);
  }
  await filesRm(CUSTOM_MANIFEST_PATH);
  const statusObj = {
    installed: false,
    removedAtIso: new Date().toISOString()
  };
  await filesPut("packs/status.json", statusObj);
  return statusObj;
}
