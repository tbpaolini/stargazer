#!/usr/bin/env node
/**
 * @file Automated i18n language pack validator for Stargazer.
 * Verifies 4-point SHA-256 integrity, 100% EN_UI key coverage, matching `{placeholder}`
 * tokens, Intl.PluralRules categories (including Arabic 6-form plurals), all 88 IAU
 * constellations, all 9 localized Help page bodies, localized locations (countries,
 * states, cities), and Western-digit enforcement in ar/hi packs.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { PACK_CONFIG } from "../screen/pack_config.js";
import { EN_UI } from "../screen/i18n.js";
import { CONSTELLATIONS } from "../screen/data_constellations.js";
import { HELP_PAGES, HELP_GLOSSARY } from "../screen/help_content.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST_PACK = fs.existsSync(path.join(ROOT, "dist_pack")) ? path.join(ROOT, "dist_pack") : path.resolve(ROOT, "..", "stargazer_dist_pack");

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const extractPlaceholders = (str) => [...new Set(String(str || "").match(/\{[a-zA-Z0-9_]+\}/g) || [])].sort();
const NON_WESTERN_DIGITS = /[\u0660-\u0669\u06F0-\u06F9\u0966-\u096F]/;
const BARE_SINGLE_NEWLINE_RE = /(?:^|[^\n])\n(?!\n)/;

/**
 * Validate that a trivia string uses plain-text `\n\n` paragraph spacing exclusively
 * (no CR characters, bare single `\n` breaks, triple+ newlines, or leading/trailing whitespace).
 * @param {string} text Decoded trivia string
 * @param {string} label Diagnostic label for error reporting
 * @param {(msg: string) => void} failFn Error collector callback
 */
function checkTriviaParagraphSpacing(text, label, failFn) {
  if (typeof text !== "string") return;
  if (/\r/.test(text)) failFn(`${label} contains raw carriage return (\\r)`);
  if (BARE_SINGLE_NEWLINE_RE.test(text)) failFn(`${label} contains bare single newline (\\n) instead of \\n\\n`);
  if (/\n{3,}/.test(text)) failFn(`${label} contains 3+ consecutive newlines`);
  if (text !== text.trim()) failFn(`${label} contains leading or trailing whitespace`);
}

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

  const rawText = rawBuf.toString("utf8");
  const pack = JSON.parse(rawText);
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
      if ((code === "ar" || code === "hi") && NON_WESTERN_DIGITS.test(ui[k])) {
        fail(`${code}: non-Western digits in UI key "${k}"`);
      }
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

  // Check all 9 Help pages & blocks
  const helpPages = pack.help?.pages || {};
  for (const hp of HELP_PAGES) {
    const locPage = helpPages[hp.id];
    if (!locPage || !locPage.title) {
      fail(`${code}: missing Help page "${hp.id}"`);
      continue;
    }
    if (!Array.isArray(locPage.blocks) || locPage.blocks.length !== hp.blocks.length) {
      fail(`${code}: Help page "${hp.id}" blocks count mismatch (${locPage.blocks?.length ?? 0} !== ${hp.blocks.length})`);
    }
  }

  // Check zero extra/orphaned UI keys not in EN_UI
  for (const k of Object.keys(ui)) {
    if (!(k in EN_UI)) fail(`${code}: orphaned UI key "${k}" not in EN_UI`);
  }

  // Check standalone visibility_planner 10 blocks + welcome/realism/credits standalone overrides
  const vpLoc = helpPages.visibility_planner;
  if (!Array.isArray(vpLoc?.standaloneBlocks) || vpLoc.standaloneBlocks.length !== 10 || !vpLoc?.standaloneSummary || !vpLoc?.standaloneTitle || !vpLoc?.standaloneShortTitle) {
    fail(`${code}: help.pages.visibility_planner missing standaloneTitle/standaloneShortTitle/standaloneSummary/10 standaloneBlocks`);
  }
  if (!Array.isArray(helpPages.welcome?.standaloneBlocks) || helpPages.welcome.standaloneBlocks.length !== 9) {
    fail(`${code}: help.pages.welcome.standaloneBlocks must have 9 blocks`);
  }
  if (!Array.isArray(helpPages.realism?.standaloneBlocks) || helpPages.realism.standaloneBlocks.length !== 15 || !helpPages.realism?.standaloneSummary) {
    fail(`${code}: help.pages.realism missing standaloneSummary or 15 standaloneBlocks`);
  }
  if (!Array.isArray(pack.help?.credits?.standaloneTeam) || pack.help.credits.standaloneTeam.length !== 2 || !Array.isArray(pack.help?.credits?.standaloneSources) || pack.help.credits.standaloneSources.length !== 17) {
    fail(`${code}: help.credits missing standaloneTeam(2) or standaloneSources(17)`);
  }
  // Check objects.names (124) & objects.aliases (15) parity and trivia markup/citations ban
  const objNamesCnt = Object.keys(pack.objects?.names || {}).length;
  const objAliasesCnt = Object.keys(pack.objects?.aliases || {}).length;
  if (objNamesCnt !== 124) fail(`${code}: expected 124 objects.names entries, got ${objNamesCnt}`);
  if (objAliasesCnt !== 15) fail(`${code}: expected 15 objects.aliases entries, got ${objAliasesCnt}`);
  const triviaEntries = pack.trivia?.entries || [];
  if (triviaEntries.length < 1062) fail(`${code}: expected at least 1062 trivia entries (locale-only extras allowed), got ${triviaEntries.length}`);
  const TRIVIA_BAD_RE = /\[\d+\]|<\/?ref|\{\{|\[\[|\]\]|\[(?:carece de fontes|citation needed|cita requerida|réf\.?\s*nécessaire|beleg fehlt|senza fonte|источник не указан|来源请求|要出典|출처 필요|butuh rujukan|स्रोत आवश्यक|بحاجة لمصدر|\*|\s*؟\s*)\]|लेख देखिये|وبالجدول أدناه|\(\s*\)/i;
  const TRIVIA_IPA_RE = /\/[^/\n]{1,45}[ˈˌɪʊəɛɔɑæθðʃʒŋɲʎʁɾ][^/\n]{0,45}\//;
  triviaEntries.forEach((ent, ti) => {
    if (TRIVIA_BAD_RE.test(ent)) fail(`${code}: trivia[${ti}] contains raw markup, hatnote, empty parens, or citation tag`);
    if (TRIVIA_IPA_RE.test(ent)) fail(`${code}: trivia[${ti}] contains stray IPA transcription`);
    checkTriviaParagraphSpacing(ent, `${code}: trivia[${ti}]`, fail);
  });

  // Check exact 1:1 Help Glossary parity (45 entries, zero missing, zero stale keys)
  const gloss = pack.help?.glossary || {};
  const validGlossTerms = new Set(HELP_GLOSSARY.map((g) => g.term));
  for (const g of HELP_GLOSSARY) {
    const lg = gloss[g.term];
    if (!lg || !lg.term || !lg.def) fail(`${code}: missing glossary entry "${g.term}"`);
    else if (lg.def === g.def) fail(`${code}: untranslated glossary def for "${g.term}"`);
  }
  for (const k of Object.keys(gloss)) {
    if (!validGlossTerms.has(k)) fail(`${code}: orphaned glossary key "${k}"`);
  }

  // Check Help Credits (2 team entries + 17 reference sources with origin & usage)
  const credits = pack.help?.credits;
  if (!credits || !Array.isArray(credits.team) || credits.team.length !== 2) {
    fail(`${code}: help.credits.team must have 2 entries`);
  } else {
    for (let i = 0; i < 2; i++) {
      const tm = credits.team[i] || {};
      if (!tm.role || !tm.name || !tm.detail) fail(`${code}: help.credits.team[${i}] missing role/name/detail`);
    }
    if (credits.team[0]?.name !== "Tiago Becerra Paolini") fail(`${code}: help.credits.team[0].name must stay verbatim`);
    for (const proper of ["Gemini", "Neon", "Carbon"]) {
      if (!String(credits.team[1]?.name || "").includes(proper)) fail(`${code}: help.credits.team[1].name missing "${proper}"`);
    }
  }
  if (!credits || !Array.isArray(credits.sources) || credits.sources.length !== 17) {
    fail(`${code}: help.credits.sources must have 17 entries`);
  } else {
    for (let i = 0; i < 17; i++) {
      const s = credits.sources[i] || {};
      if (!s.origin || !s.usage) fail(`${code}: help.credits.sources[${i}] missing origin or usage`);
    }
  }

  // Check localized locations (countries, states, cities)
  const locs = pack.locations || {};
  const countryCount = Object.keys(locs.countries || {}).length;
  const stateCount = Object.keys(locs.states || {}).length;
  const cityCount = Object.keys(locs.cities || {}).length;
  if (countryCount < 200) fail(`${code}: expected >= 200 localized countries, got ${countryCount}`);
  if (cityCount < 20) fail(`${code}: expected >= 20 localized cities, got ${cityCount}`);

  // Check zero non-Western digits across entire pack for ar/hi
  if ((code === "ar" || code === "hi") && NON_WESTERN_DIGITS.test(rawText)) {
    fail(`${code}: found Eastern Arabic or Devanagari digits in pack`);
  }
  if (rawText.includes("\u200b")) {
    fail(`${code}: found zero-width space artifact in pack`);
  }

  console.log(`PASS: ${code} (${spec.nativeName}, ${spec.dir}) — ${Object.keys(ui).length} UI, ${Object.keys(cons).length} con, ${countryCount}/${stateCount}/${cityCount} loc, ${Object.keys(helpPages).length} help, ${Object.keys(pack.trivia?.entries || {}).length} trivia, ${(gzBuf.byteLength / 1024).toFixed(1)} KB gz`);
}

// Validate English expanded trivia pack (trivia.tsv.gz) paragraph spacing after unescaping `\\n`
const triviaTsvGzPath = path.join(DIST_PACK, "trivia.tsv.gz");
if (!fs.existsSync(triviaTsvGzPath)) {
  fail(`missing ${triviaTsvGzPath}`);
} else {
  const tsvText = zlib.gunzipSync(fs.readFileSync(triviaTsvGzPath)).toString("utf8");
  const rows = tsvText.split(/\r?\n/);
  let checkedRows = 0;
  for (let i = 1; i < rows.length; i++) {
    if (!rows[i]) continue;
    const cols = rows[i].split("\t");
    const rowKey = cols[0] || `row#${i}`;
    if (cols[1] !== undefined) {
      checkTriviaParagraphSpacing(cols[1].replace(/\\n/g, "\n"), `trivia.tsv[${rowKey}].trivia`, fail);
      checkedRows++;
    }
    if (cols[4]) {
      checkTriviaParagraphSpacing(cols[4].replace(/\\n/g, "\n"), `trivia.tsv[${rowKey}].kin_trivia`, fail);
    }
  }
  console.log(`PASS: trivia.tsv.gz paragraph spacing checked (${checkedRows} entries)`);
}

if (errors > 0) {
  console.error(`\ni18n validation failed with ${errors} error(s).`);
  process.exit(1);
}
console.log(`\nALL ${codes.length} LANGUAGE PACK(S) VALIDATED CLEANLY!`);
