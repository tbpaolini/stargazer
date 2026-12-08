/**
 * Strict 4-point integrity verifier, POSIX ustar .tar.gz extractor, and
 * smart bundle-vs-individual downloader for Stargazer offline packs.
 *
 * All expected sizes and SHA-256 hashes come from the app-bundled manifest
 * (`screen/pack_config.js` / `screen/pack_manifest.json`) to prevent remote
 * manifest tampering.
 */

import zlib from "node:zlib";
import crypto from "node:crypto";
import { filesGet, filesPut, filesRm, debugLog } from "./kin_cli.js";
import { PACK_CONFIG } from "../screen/pack_config.js";

export function sha256Hex(bufOrStr) {
  const buf = Buffer.isBuffer(bufOrStr) ? bufOrStr : Buffer.from(String(bufOrStr), "utf8");
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/**
 * Verify a locally cached UTF-8 text file against its bundled manifest spec.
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
    // Check for zeroed EOF block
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
 * plus per-entry raw byte-size & SHA-256 verification against PACK_CONFIG.files.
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
 * the bundled manifest.
 */
export async function inspectLocalPackFiles(keys = Object.keys(PACK_CONFIG.files)) {
  const valid = {};
  const invalidKeys = [];

  await Promise.all(
    keys.map(async (key) => {
      const spec = PACK_CONFIG.files[key];
      if (!spec) return;
      const text = await filesGet(spec.targetPath);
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
 * Ensure all requested pack files exist and pass bundled-manifest SHA-256/size checks.
 * - If ALL pack files are missing/invalid (or `forceBundle` is true), downloads the
 *   combined `stargazer_pack.tar.gz` bundle in a single HTTP request.
 * - If only a SUBSET is missing/invalid, downloads only those individual `.tsv.gz` files.
 */
export async function ensurePackFiles({
  keys = Object.keys(PACK_CONFIG.files),
  baseUrl = null,
  fetchFn = fetch,
  onProgress = null,
  forceBundle = false
} = {}) {
  const allKeys = Object.keys(PACK_CONFIG.files);
  const targetKeys = keys.filter((k) => Boolean(PACK_CONFIG.files[k]));
  const resolvedBaseUrl = (baseUrl || PACK_CONFIG.baseUrl || "").replace(/\/+$/, "");

  const { valid, invalidKeys } = await inspectLocalPackFiles(targetKeys);
  const report = async (stage, detail) => {
    if (onProgress) await onProgress(stage, detail);
  };

  if (invalidKeys.length === 0 && !forceBundle) {
    return {
      installed: true,
      version: PACK_CONFIG.version,
      downloaded: [],
      method: "cached",
      texts: valid
    };
  }

  if (!resolvedBaseUrl || resolvedBaseUrl.includes("PLACEHOLDER_")) {
    throw new Error("Pack baseUrl is not configured in screen/pack_config.js.");
  }

  const allMissingOrInvalid =
    forceBundle ||
    (targetKeys.length === allKeys.length && invalidKeys.length === allKeys.length);

  const downloaded = [];

  if (allMissingOrInvalid && PACK_CONFIG.bundle) {
    const bSpec = PACK_CONFIG.bundle;
    await report("downloading", `Downloading combined pack (${(bSpec.gzBytes / 1024 / 1024).toFixed(2)} MB)...`);
    const url = `${resolvedBaseUrl}/${bSpec.gzName}`;
    debugLog("pack_download_bundle", { url });
    const res = await fetchFn(url, { headers: { "User-Agent": "Stargazer-Pack-Downloader/1.1" } });
    if (!res.ok) {
      throw new Error(`Failed downloading ${bSpec.gzName}: HTTP ${res.status}`);
    }
    const tarGzBuf = Buffer.from(await res.arrayBuffer());

    await report("verifying", `Verifying 4-point integrity of ${bSpec.gzName}...`);
    const verifiedTexts = verifyAndUnpackTarGz(tarGzBuf, bSpec, PACK_CONFIG.files);

    const entries = Object.entries(PACK_CONFIG.files);
    for (let i = 0; i < entries.length; i++) {
      const [key, spec] = entries[i];
      await report("saving", `Saving ${spec.name} (${i + 1}/${entries.length})...`);
      await filesPut(spec.targetPath, verifiedTexts[key]);
      valid[key] = verifiedTexts[key];
      downloaded.push(key);
    }
  } else {
    for (let i = 0; i < invalidKeys.length; i++) {
      const key = invalidKeys[i];
      const spec = PACK_CONFIG.files[key];
      await report("downloading", `Downloading ${spec.gzName} (${i + 1}/${invalidKeys.length})...`);
      const url = `${resolvedBaseUrl}/${spec.gzName}`;
      debugLog("pack_download_file", { key, url });
      const res = await fetchFn(url, { headers: { "User-Agent": "Stargazer-Pack-Downloader/1.1" } });
      if (!res.ok) {
        throw new Error(`Failed downloading ${spec.gzName}: HTTP ${res.status}`);
      }
      const gzBuf = Buffer.from(await res.arrayBuffer());

      await report("verifying", `Verifying 4-point SHA-256 & sizes for ${spec.gzName}...`);
      const text = verifyAndUnpackGz(gzBuf, spec);

      await report("saving", `Saving ${spec.name}...`);
      await filesPut(spec.targetPath, text);
      valid[key] = text;
      downloaded.push(key);
    }
  }

  const statusFiles = {};
  for (const [key, spec] of Object.entries(PACK_CONFIG.files)) {
    statusFiles[key] = {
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
    files: statusFiles
  };
  await filesPut("packs/status.json", statusObj);

  return {
    ...statusObj,
    downloaded,
    method: allMissingOrInvalid ? "bundle" : "individual",
    texts: valid
  };
}

export async function removeAllPackFiles() {
  for (const spec of Object.values(PACK_CONFIG.files)) {
    await filesRm(spec.targetPath);
  }
  const statusObj = {
    installed: false,
    removedAtIso: new Date().toISOString()
  };
  await filesPut("packs/status.json", statusObj);
  return statusObj;
}
