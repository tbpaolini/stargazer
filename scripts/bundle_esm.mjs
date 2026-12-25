#!/usr/bin/env node
/** @file Pure-Node ESM module graph bundler for standalone offline HTML packaging */
/**
 * Zero-dependency pure Node 22 ESM-to-IIFE bundler for Stargazer offline builds.
 * Uses a state-machine JS lexer that respects strings, nested template literals
 * (including `${ ... }` expressions), single/multi-line comments, and regex literals.
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

/** Is Ident Start @param {*} ch @returns {*} */
function isIdentStart(ch) {
  return /[A-Za-z_$]/.test(ch);
}

/** Is Ident Char @param {*} ch @returns {*} */
function isIdentChar(ch) {
  return /[A-Za-z0-9_$]/.test(ch);
}

const REGEX_PREV_KEYWORDS = new Set([
  "return", "throw", "case", "delete", "void", "typeof", "yield", "await",
  "in", "instanceof", "of", "new", "else", "do"
]);

/** Tokenize JS source into top-level-aware tokens preserving exact offsets. */
function tokenizeJs(src) {
  const tokens = [];
  const n = src.length;
  let i = 0;
  let braceDepth = 0;
  const tplStack = []; // stack of braceDepth values where `${` opened inside template literal
  let lastSig = null; // last significant token: { type, value }

  const canStartRegex = () => {
    if (!lastSig) return true;
    if (lastSig.type === "punct") {
      return /[({[,;:?=!&|^~+\-*%<>]/.test(lastSig.value) && lastSig.value !== "++" && lastSig.value !== "--";
    }
    if (lastSig.type === "ident") return REGEX_PREV_KEYWORDS.has(lastSig.value);
    return false;
  };

  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];

    // Whitespace
    if (/\s/.test(ch)) {
      let s = i++;
      while (i < n && /\s/.test(src[i])) i++;
      tokens.push({ type: "ws", value: src.slice(s, i), start: s, end: i, depth: braceDepth });
      continue;
    }

    // Line comment
    if (ch === "/" && next === "/") {
      const s = i;
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      tokens.push({ type: "comment", value: src.slice(s, i), start: s, end: i, depth: braceDepth });
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      const s = i;
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i = Math.min(n, i + 2);
      tokens.push({ type: "comment", value: src.slice(s, i), start: s, end: i, depth: braceDepth });
      continue;
    }

    // Single or double quoted string
    if (ch === "'" || ch === '"') {
      const q = ch;
      const s = i++;
      while (i < n) {
        if (src[i] === "\\") { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      const tok = { type: "string", value: src.slice(s, i), start: s, end: i, depth: braceDepth };
      tokens.push(tok);
      lastSig = tok;
      continue;
    }

    // Template literal start or continuation after `}`
    if (ch === "`" || (ch === "}" && tplStack.length > 0 && tplStack[tplStack.length - 1] === braceDepth)) {
      const isCont = ch === "}";
      const s = i++;
      if (isCont) {
        tplStack.pop();
        braceDepth = Math.max(0, braceDepth - 1);
      }
      let openedExpr = false;
      while (i < n) {
        if (src[i] === "\\") { i += 2; continue; }
        if (src[i] === "`") { i++; break; }
        if (src[i] === "$" && src[i + 1] === "{") {
          i += 2;
          braceDepth++;
          tplStack.push(braceDepth);
          openedExpr = true;
          break;
        }
        i++;
      }
      const tok = { type: openedExpr ? "tpl_head" : "tpl_end", value: src.slice(s, i), start: s, end: i, depth: openedExpr ? braceDepth - 1 : braceDepth };
      tokens.push(tok);
      lastSig = openedExpr ? { type: "punct", value: "{" } : tok;
      continue;
    }

    // Regex literal
    if (ch === "/" && canStartRegex()) {
      const s = i++;
      let inClass = false;
      while (i < n) {
        const c = src[i];
        if (c === "\\") { i += 2; continue; }
        if (c === "[") { inClass = true; i++; continue; }
        if (c === "]") { inClass = false; i++; continue; }
        if (c === "/" && !inClass) { i++; break; }
        if (c === "\n") break;
        i++;
      }
      while (i < n && /[gimsuyvd]/.test(src[i])) i++;
      const tok = { type: "regex", value: src.slice(s, i), start: s, end: i, depth: braceDepth };
      tokens.push(tok);
      lastSig = tok;
      continue;
    }

    // Identifiers / keywords
    if (isIdentStart(ch)) {
      const s = i++;
      while (i < n && isIdentChar(src[i])) i++;
      const tok = { type: "ident", value: src.slice(s, i), start: s, end: i, depth: braceDepth };
      tokens.push(tok);
      lastSig = tok;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      const s = i++;
      while (i < n && /[0-9a-fA-FxXoObBeE._n]/.test(src[i])) i++;
      const tok = { type: "number", value: src.slice(s, i), start: s, end: i, depth: braceDepth };
      tokens.push(tok);
      lastSig = tok;
      continue;
    }

    // Punctuation (handle multi-char ops we care about)
    const two = src.slice(i, i + 2);
    const val = (two === "++" || two === "--" || two === "=>" || two === "==" || two === "!=" || two === "<=" || two === ">=" || two === "&&" || two === "||" || two === "??" || two === "*=") ? two : ch;
    const s = i;
    i += val.length;
    const tokDepth = ch === "}" ? Math.max(0, braceDepth - 1) : braceDepth;
    if (ch === "{") braceDepth++;
    else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    const tok = { type: "punct", value: val, start: s, end: i, depth: tokDepth };
    tokens.push(tok);
    lastSig = tok;
  }
  return tokens;
}

/** Unquote @param {*} strTokVal @returns {*} */
function unquote(strTokVal) {
  return strTokVal.slice(1, -1).replace(/\\(['"\\])/g, "$1");
}

/** Parse Import Specifiers @param {*} sigTokens @returns {*} */
function parseImportSpecifiers(sigTokens) {
  // sigTokens: slice between `import` and `from`
  const specs = [];
  if (!sigTokens.length) return { ns: null, defaultName: null, named: [] };
  if (sigTokens[0].value === "*" && sigTokens[1]?.value === "as") {
    return { ns: sigTokens[2].value, defaultName: null, named: [] };
  }
  let idx = 0;
  let defaultName = null;
  if (sigTokens[idx]?.type === "ident") {
    defaultName = sigTokens[idx].value;
    idx++;
    if (sigTokens[idx]?.value === ",") idx++;
  }
  const named = [];
  if (sigTokens[idx]?.value === "{") {
    idx++;
    while (idx < sigTokens.length && sigTokens[idx].value !== "}") {
      const imp = sigTokens[idx].value;
      idx++;
      let local = imp;
      if (sigTokens[idx]?.value === "as") {
        local = sigTokens[idx + 1].value;
        idx += 2;
      }
      named.push({ imported: imp, local });
      if (sigTokens[idx]?.value === ",") idx++;
    }
  }
  return { ns: null, defaultName, named };
}

/** Parse Named List @param {*} innerTokens @returns {*} */
function parseNamedList(innerTokens) {
  const list = [];
  let idx = 0;
  while (idx < innerTokens.length) {
    if (innerTokens[idx].value === ",") { idx++; continue; }
    const local = innerTokens[idx].value;
    idx++;
    let exported = local;
    if (innerTokens[idx]?.value === "as") {
      exported = innerTokens[idx + 1].value;
      idx += 2;
    }
    list.push({ local, exported });
  }
  return list;
}

/** Transform one ES module file into CommonJS-style body using __require / __exports and collect deps. */
function transformModule(src, filePath) {
  const tokens = tokenizeJs(src);
  const sig = [];
  for (let idx = 0; idx < tokens.length; idx++) {
    if (tokens[idx].type !== "ws" && tokens[idx].type !== "comment") sig.push({ ...tokens[idx], rawIdx: idx });
  }

  const edits = []; // { start, end, text }
  const deps = [];
  const deferredExports = []; // { local, exported }
  let reqCounter = 0;

  let k = 0;
  while (k < sig.length) {
    const tk = sig[k];
    if (tk.depth !== 0 || tk.type !== "ident") { k++; continue; }

    // Top-level import
    if (tk.value === "import" && sig[k + 1]?.value !== "(" && sig[k + 1]?.value !== ".") {
      const stmtStart = tk.start;
      // Side-effect import: import "./foo.js";
      if (sig[k + 1]?.type === "string") {
        const spec = unquote(sig[k + 1].value);
        deps.push(spec);
        let endIdx = k + 2;
        const stmtEnd = sig[endIdx]?.value === ";" ? sig[endIdx++].end : sig[k + 1].end;
        edits.push({ start: stmtStart, end: stmtEnd, text: `__require(${JSON.stringify(spec)});` });
        k = endIdx;
        continue;
      }
      // Find `from`
      let fromIdx = k + 1;
      while (fromIdx < sig.length && !(sig[fromIdx].type === "ident" && sig[fromIdx].value === "from")) fromIdx++;
      if (fromIdx + 1 >= sig.length || sig[fromIdx + 1].type !== "string") {
        throw new Error(`Unsupported import syntax in ${filePath} near offset ${stmtStart}`);
      }
      const spec = unquote(sig[fromIdx + 1].value);
      deps.push(spec);
      const parsed = parseImportSpecifiers(sig.slice(k + 1, fromIdx));
      let endIdx = fromIdx + 2;
      const stmtEnd = sig[endIdx]?.value === ";" ? sig[endIdx++].end : sig[fromIdx + 1].end;
      const lines = [];
      const modVar = parsed.ns || `__m${++reqCounter}`;
      lines.push(`const ${modVar} = __require(${JSON.stringify(spec)});`);
      if (parsed.defaultName) lines.push(`const ${parsed.defaultName} = ${modVar}.default ?? ${modVar};`);
      if (parsed.named.length) {
        const binds = parsed.named.map((p) => p.imported === p.local ? p.imported : `${p.imported}: ${p.local}`).join(", ");
        lines.push(`const { ${binds} } = ${modVar};`);
      }
      edits.push({ start: stmtStart, end: stmtEnd, text: lines.join(" ") });
      k = endIdx;
      continue;
    }

    // Top-level export
    if (tk.value === "export") {
      const next = sig[k + 1];
      if (!next) { k++; continue; }

      // export { a, b as c } [from "./x.js"];
      if (next.value === "{") {
        let closeIdx = k + 2;
        while (closeIdx < sig.length && sig[closeIdx].value !== "}") closeIdx++;
        const list = parseNamedList(sig.slice(k + 2, closeIdx));
        let endIdx = closeIdx + 1;
        if (sig[endIdx]?.type === "ident" && sig[endIdx].value === "from" && sig[endIdx + 1]?.type === "string") {
          const spec = unquote(sig[endIdx + 1].value);
          deps.push(spec);
          endIdx += 2;
          const stmtEnd = sig[endIdx]?.value === ";" ? sig[endIdx++].end : sig[endIdx - 1].end;
          const mv = `__m${++reqCounter}`;
          const assigns = list.map((p) => `__exports[${JSON.stringify(p.exported)}] = ${mv}[${JSON.stringify(p.local)}];`).join(" ");
          edits.push({ start: tk.start, end: stmtEnd, text: `const ${mv} = __require(${JSON.stringify(spec)}); ${assigns}` });
        } else {
          const stmtEnd = sig[endIdx]?.value === ";" ? sig[endIdx++].end : sig[closeIdx].end;
          const assigns = list.map((p) => `__exports[${JSON.stringify(p.exported)}] = ${p.local};`).join(" ");
          edits.push({ start: tk.start, end: stmtEnd, text: assigns });
        }
        k = endIdx;
        continue;
      }

      // export * from "./x.js";
      if (next.value === "*" && sig[k + 2]?.value === "from" && sig[k + 3]?.type === "string") {
        const spec = unquote(sig[k + 3].value);
        deps.push(spec);
        let endIdx = k + 4;
        const stmtEnd = sig[endIdx]?.value === ";" ? sig[endIdx++].end : sig[k + 3].end;
        edits.push({ start: tk.start, end: stmtEnd, text: `Object.assign(__exports, __require(${JSON.stringify(spec)}));` });
        k = endIdx;
        continue;
      }

      // export [async] function NAME(...)
      if (next.value === "function" || (next.value === "async" && sig[k + 2]?.value === "function")) {
        const fnIdx = next.value === "async" ? k + 2 : k + 1;
        const nameTok = sig[fnIdx + 1];
        if (!nameTok || nameTok.type !== "ident") {
          throw new Error(`Unsupported anonymous export function in ${filePath}`);
        }
        edits.push({ start: tk.start, end: next.start, text: "" });
        deferredExports.push({ local: nameTok.value, exported: nameTok.value });
        k = fnIdx + 2;
        continue;
      }

      // export class NAME
      if (next.value === "class") {
        const nameTok = sig[k + 2];
        if (!nameTok || nameTok.type !== "ident") {
          throw new Error(`Unsupported anonymous export class in ${filePath}`);
        }
        edits.push({ start: tk.start, end: next.start, text: "" });
        deferredExports.push({ local: nameTok.value, exported: nameTok.value });
        k += 3;
        continue;
      }

      // export const/let/var NAME = ... (supports single declarator cleanly)
      if (next.value === "const" || next.value === "let" || next.value === "var") {
        edits.push({ start: tk.start, end: next.start, text: "" });
        let idx = k + 2;
        if (sig[idx]?.type === "ident") {
          deferredExports.push({ local: sig[idx].value, exported: sig[idx].value });
          // Also scan any comma-separated declarators at depth 0 before `;`
          let parenD = 0, brackD = 0, braceD = 0;
          idx++;
          while (idx < sig.length) {
            const c = sig[idx];
            if (c.value === "(") parenD++;
            else if (c.value === ")") parenD = Math.max(0, parenD - 1);
            else if (c.value === "[") brackD++;
            else if (c.value === "]") brackD = Math.max(0, brackD - 1);
            else if (c.value === "{") braceD++;
            else if (c.value === "}") {
              if (braceD === 0 && c.depth === 0) break;
              braceD = Math.max(0, braceD - 1);
            } else if (parenD === 0 && brackD === 0 && braceD === 0) {
              if (c.value === ";") break;
              if (c.value === "," && sig[idx + 1]?.type === "ident") {
                deferredExports.push({ local: sig[idx + 1].value, exported: sig[idx + 1].value });
              }
            }
            idx++;
          }
        }
        k += 2;
        continue;
      }

      throw new Error(`Unsupported export syntax "${next.value}" in ${filePath} near offset ${tk.start}`);
    }

    k++;
  }

  // Apply edits in reverse offset order
  edits.sort((a, b) => b.start - a.start);
  let out = src;
  for (const ed of edits) {
    out = out.slice(0, ed.start) + ed.text + out.slice(ed.end);
  }
  if (deferredExports.length) {
    const tail = deferredExports.map((e) => `Object.defineProperty(__exports, ${JSON.stringify(e.exported)}, { enumerable: true, get: () => ${e.local} });`).join("\n");
    out += `\n${tail}\n`;
  }
  return { code: out, deps };
}

/**
 * Bundle an ES module dependency graph into a single classic-script IIFE.
 * @param {{ entryPath: string, aliases?: Record<string,string>, rootDir?: string, transformSource?: ((absFile: string, src: string) => string) | null }} opts
 * @returns {{ code: string, modules: string[] }}
 */
export function bundleEsm({ entryPath, aliases = {}, rootDir = process.cwd(), transformSource = null }) {
  const absEntry = path.resolve(entryPath);
  const absAliases = new Map();
  for (const [k, v] of Object.entries(aliases)) {
    absAliases.set(path.resolve(k), path.resolve(v));
  }

  const visited = new Map(); // absPath -> { id, code, map }
  let nextId = 0;

  function resolveDep(fromFile, spec) {
    const raw = path.resolve(path.dirname(fromFile), spec);
    if (absAliases.has(raw) && absAliases.get(raw) !== path.resolve(fromFile)) return absAliases.get(raw);
    if (fs.existsSync(raw)) return raw;
    if (fs.existsSync(raw + ".js")) return raw + ".js";
    throw new Error(`Cannot resolve import "${spec}" from ${fromFile}`);
  }

  function visit(absFile) {
    const canonical = path.resolve(absFile);
    if (visited.has(canonical)) return visited.get(canonical).id;
    const id = nextId++;
    const rec = { id, file: canonical, code: "", depMap: {} };
    visited.set(canonical, rec);
    let src = fs.readFileSync(canonical, "utf8");
    if (typeof transformSource === "function") src = transformSource(canonical, src);
    const { code, deps } = transformModule(src, path.relative(rootDir, canonical));
    for (const spec of deps) {
      const target = resolveDep(canonical, spec);
      rec.depMap[spec] = visit(target);
    }
    rec.code = code;
    return id;
  }

  const entryId = visit(absEntry);
  const defs = [...visited.values()].map((rec) => {
    const rel = path.relative(rootDir, rec.file).replace(/\\/g, "/");
    return `__def(${rec.id}, ${JSON.stringify(rec.depMap)}, function(__require, __exports) { // ${rel}\n${rec.code}\n});`;
  });

  const bundled = [
    "(function(){",
    "\"use strict\";",
    "const __mods = Object.create(null);",
    "const __cache = Object.create(null);",
    "function __def(id, map, fn){ __mods[id] = { map, fn }; }",
    "function __load(id){",
    "  if (__cache[id]) return __cache[id].exports;",
    "  const mod = { exports: {} };",
    "  __cache[id] = mod;",
    "  const entry = __mods[id];",
    "  if (!entry) throw new Error('Missing bundled module ' + id);",
    "  entry.fn((spec) => __load(entry.map[spec]), mod.exports);",
    "  return mod.exports;",
    "}",
    ...defs,
    `__load(${entryId});`,
    "})();"
  ].join("\n");

  // Validate syntax strictly before returning
  new vm.Script(bundled, { filename: "stargazer.bundle.js" });
  return { code: bundled, modules: [...visited.values()].map((r) => path.relative(rootDir, r.file)) };
}

/** Escape closing script tags safely before inlining JS inside an HTML <script> element. */
export function escapeScriptForHtml(jsCode) {
  return String(jsCode).replace(/<\/script/gi, "<\\/script");
}
