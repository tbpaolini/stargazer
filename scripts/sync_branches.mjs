#!/usr/bin/env node
/** @file Utility script for syncing built release artifacts across repository branches */
/**
 * Safe git worktree branch sync utility for Stargazer target branches.
 * Usage:
 *   node scripts/sync_branches.mjs --target kindroid|gh-pages|offline [--orphan] [--base <ref>] [--push] [--force]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

/** Parse Args @param {*} argv @returns {*} */
function parseArgs(argv) {
  const out = { target: null, orphan: false, base: null, push: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--target" && argv[i + 1]) out.target = argv[++i];
    else if (argv[i] === "--base" && argv[i + 1]) out.base = argv[++i];
    else if (argv[i] === "--orphan") out.orphan = true;
    else if (argv[i] === "--push") out.push = true;
    else if (argv[i] === "--force") out.force = true;
  }
  return out;
}

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** Copy Tree @param {*} src @param {*} dst */
function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const sp = path.join(src, ent.name);
    const dp = path.join(dst, ent.name);
    if (ent.isDirectory()) copyTree(sp, dp);
    else fs.copyFileSync(sp, dp);
  }
}

/** Empty Worktree @param {*} dir */
function emptyWorktree(dir) {
  for (const ent of fs.readdirSync(dir)) {
    if (ent === ".git") continue;
    fs.rmSync(path.join(dir, ent), { recursive: true, force: true });
  }
}

const args = parseArgs(process.argv.slice(2));
const map = { kindroid: "kindroid", "gh-pages": "web", offline: "offline" };
const distName = map[args.target];
if (!distName) {
  console.error("Usage: node scripts/sync_branches.mjs --target kindroid|gh-pages|offline [--orphan] [--base <ref>] [--push] [--force]");
  process.exit(1);
}
const srcDir = path.join(ROOT, "dist", distName);
if (!fs.existsSync(srcDir)) {
  console.error(`Missing ${srcDir}. Run scripts/build_targets.mjs --target ${distName} first.`);
  process.exit(1);
}

const devSha = git(ROOT, "rev-parse", "--short", "HEAD");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `sg-sync-${args.target}-`));
const branch = args.target;

/** Ref Exists @param {*} ref @returns {*} */
function refExists(ref) {
  try { git(ROOT, "show-ref", "--verify", "--quiet", ref); return true; } catch { return false; }
}

try {
  // Detach worktree first, then checkout/create branch cleanly
  git(ROOT, "worktree", "add", "--detach", tmpDir);

  if (args.orphan) {
    git(tmpDir, "checkout", "--orphan", branch);
  } else if (refExists(`refs/heads/${branch}`)) {
    git(tmpDir, "checkout", "-B", branch, `refs/heads/${branch}`);
  } else if (args.base && refExists(args.base)) {
    git(tmpDir, "checkout", "-B", branch, args.base);
  } else if (refExists(`refs/remotes/origin/${branch}`)) {
    git(tmpDir, "checkout", "-B", branch, `refs/remotes/origin/${branch}`);
  } else {
    git(tmpDir, "checkout", "--orphan", branch);
  }

  emptyWorktree(tmpDir);
  copyTree(srcDir, tmpDir);
  git(tmpDir, "add", "-A");

  const status = git(tmpDir, "status", "--porcelain");
  if (!status && !args.orphan) {
    console.log(`[sync] Branch ${branch} already up to date with dev (${devSha}).`);
  } else {
    const msg = branch === "kindroid"
      ? `Release sync from dev (${devSha})`
      : `Deploy ${branch} build from dev (${devSha})`;
    git(tmpDir, "commit", "-m", msg);
    const newSha = git(tmpDir, "rev-parse", "--short", "HEAD");
    console.log(`[sync] Updated ${branch} -> ${newSha} (${msg})`);
  }

  if (args.push) {
    const pushArgs = ["push", "origin", branch];
    if (args.force) pushArgs.push("--force");
    git(tmpDir, ...pushArgs);
    console.log(`[sync] Pushed ${branch} to origin.`);
  }
} finally {
  try { git(ROOT, "worktree", "remove", "--force", tmpDir); } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
