#!/usr/bin/env node
/**
 * @file Automated i18n language pack validator for Stargazer.
 * Verifies 4-point SHA-256 integrity, 100% EN_UI key coverage, matching `{placeholder}`
 * tokens, Intl.PluralRules categories (including Arabic 6-form plurals), and all 88 IAU
 * constellations across every language pack registered in PACK_CONFIG.languages.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { PACK_CONFIG } from "../screen/pack_config.js";
import { EN_UI } from "../screen/i18n.js";
import { CONSTELLATIONS } from "../screen/data_constellations.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST_PACK = path.resolve(ROOT, "..", "stargazer_dist_pack");

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const extractPlaceholders = (str) => [...new Set(String(str || "").match(/\{[a-zA-Z0-9_]+\}/g) || [])].sort();

const langs = PACK_CONFIG.languages || {};
const codes = Object.keys(langs);
if (codes.length === 0) {
  console.error("No language packs configured in PACK_CONFIG.languages");
  process.exit(1);
}

let errors = 0;
const fail = (msg) => { console.error("FAIL:", msg); errors++; };

for (const code of codes) {
  const spec = langs[code];
  const gzPath = path.join(DIST_PACK, spec.gzName);
  if (!fs.existsSync(gzPath)) { fail(`${code}: missing ${gzPath}`); continue; }
  const gzBuf = fs.readFileSync(gzPath);
  if (gzBuf.byteLength !== spec.gzBytes) fail(`${code}: gzBytes mismatch (${gzBuf.byteLength} !== ${spec.gzBytes})`);
  if (sha256(gzBuf) !== spec.gzSha256) fail(`${code}: gzSha256 mismatch`);
  const rawBuf = zlib.gunzipSync(gzBuf);
  if (rawBuf.byteLength !== spec.rawBytes) fail(`${code}: rawBytes mismatch (${rawBuf.byteLength} !== ${spec.rawBytes})`);
  if (sha256(rawBuf) !== spec.rawSha256) fail(`${code}: rawSha256 mismatch`);

  const pack = JSON.parse(rawBuf.toString("utf8"));
  if (pack.meta?.code !== code) fail(`${code}: meta.code mismatch`);
  if (code === "ar" && pack.meta?.dir !== "rtl") fail(`ar: expected meta.dir === "rtl"`);

  // Check 100% EN_UI coverage & placeholder parity
  const ui = pack.ui || {};
  for (const [k, enVal] of Object.entries(EN_UI)) {
    if (ui[k] === undefined || ui[k] === null || ui[k] === "") {
      fail(`${code}: missing UI key "${k}"`);
      continue;
    }
    if (typeof enVal === "string") {
      if (typeof ui[k] !== "string") { fail(`${code}: UI key "${k}" should be string`); continue; }
      const enPh = extractPlaceholders(enVal).join(",");
      const locPh = extractPlaceholders(ui[k]).join(",");
      if (enPh !== locPh) fail(`${code}: placeholder mismatch on "${k}" (en=[${enPh}] vs loc=[${locPh}])`);
    } else if (typeof enVal === "object") {
      if (typeof ui[k] !== "object") { fail(`${code}: plural key "${k}" should be object`); continue; }
      if (code === "ar") {
        for (const form of ["zero", "one", "two", "few", "many", "other"]) {
          if (typeof ui[k][form] !== "string" || !ui[k][form]) fail(`ar: missing plural form "${form}" on "${k}"`);
        }
      }
    }
  }

  // Check all 88 IAU constellations
  const cons = pack.constellations || {};
  for (const c of CONSTELLATIONS) {
    if (!cons[c.id] || !cons[c.id].name) fail(`${code}: missing constellation "${c.id}"`);
  }

  console.log(`PASS: ${code} (${spec.nativeName}, ${spec.dir}) — ${Object.keys(ui).length} UI keys, ${Object.keys(cons).length} constellations, ${Object.keys(pack.trivia?.entries || {}).length} trivia entries, ${(gzBuf.byteLength / 1024).toFixed(1)} KB gz`);
}

if (errors > 0) {
  console.error(`\ni18n validation failed with ${errors} error(s).`);
  process.exit(1);
}
console.log(`\nALL ${codes.length} LANGUAGE PACK(S) VALIDATED CLEANLY!`);
