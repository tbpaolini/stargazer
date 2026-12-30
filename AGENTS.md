# Stargazer — Project Onboarding & Rules

**Stargazer** (`package.json` `1.9.0`, pack `1.15.0`) is an offline-first 3D interactive star map and astronomy companion for Kindroid, Web PWA (`gh-pages`), and single-file Offline HTML (`offline`). It prioritizes **observational realism** (`effectiveLimitingMag()` in `screen/astro.js` models Bortle, optics, twilight, lunar glare, and Open-Meteo clouds) using **keyless public endpoints only** (`api.open-meteo.com`, `archive-api.open-meteo.com`, `raw.githubusercontent.com`, `aa.usno.navy.mil`, `cobs.si`, `*.wikipedia.org`, `simbad.cfa.harvard.edu`, `github.com`) and platform grants `kin:read`, `kin:picture`, `kin:message`, `ai:kin/flash`, `ai:kin/mid`.

> **Before editing Screen UI, localization packs, trivia, standalone/offline builds, `stargazer_dist_pack`, or tests**, read `.agents/skills/stargazer-qa/SKILL.md` (and its linked `references/subsystems.md` when working on pack, search, weather/events, or UI internals). Universal Kindroid rules live in global `~/.gemini/config/AGENTS.md`.

## 1. Branching, Commits & Automated CI/CD
- **Work strictly on `dev`**: never develop directly on `kindroid`, `gh-pages`, or `offline` (all three are generated outputs synced by `scripts/sync_branches.mjs`). Keep `AGENTS.md`, `.agents/`, `tests/`, `scripts/`, `standalone/`, and `.github/` on `dev` only.
- **Commit author**: `Tiago Becerra Paolini <tpaolini@gmail.com>`.
- **Automated release on push to `dev`**:
  - `.github/workflows/sync-kindroid.yml`: checks out `tbpaolini/stargazer_dist_pack` into `dist_pack/`, runs `validate_i18n.mjs`, `run_tests.mjs`, `build_targets.mjs --target all`, and `run_standalone_tests.mjs`, syncs & pushes `kindroid`, and auto-deploys via `kin.mjs send .` using the `KIN_TOKEN` secret.
  - `.github/workflows/deploy-standalone.yml`: preserves `data/events.json`, builds `web` (`gh-pages`) and `offline` (`stargazer.html` + `version.json`), and pushes both branches.
  - `.github/workflows/update-events.yml`: refreshes `data/events.json` on `gh-pages` every 3 days (`0 6 */3 * *`).
  - Manual `sync_branches.mjs` or `kin send .` is not needed for routine pushes to `dev`.

## 2. Build Targets & Hard Budgets
- **`kindroid` (`dist/kindroid/`)**: Allowlist build (`.gitattributes`, `.gitignore`, `kin.json`, `package.json`, `debug_config.json`, `backend/`, `screen/`, `sample/`). Enforces a **`1,450,000`-character soft budget** (currently **~1,379k** trimmed chars). `scripts/build_targets.mjs` strips JSDoc/comments/leading indentation **only in `dist/kindroid/`** and runs `node --check` on every `.js` file.
- **`gh-pages` (`dist/web/`)**: Standalone PWA hosted at `https://tbpaolini.github.io/stargazer/` using `standalone/platform_bridge.js` (`localStorage` + IndexedDB), `standalone/help_standalone.js` (chapters 1–8), `standalone/debug_stub.js`, local `packs/`, and `sw.js`. No character budget.
- **`offline` (`dist/offline/`)**: Single-file `stargazer.html` (~4.5 MB) via `scripts/bundle_esm.mjs` with embedded `.tsv.gz` packs and events snapshot; downloads non-English language packs on demand from `packsBaseUrl`. No character budget.
- **Standalone transforms (`scripts/standalone_transforms.mjs`)**: Applies exact-anchor patches (`replaceExact` / `replaceAllExact`) to `shared_utils.js`, `help_ui.js`, `renderer.js`, and `app.js` at build time only. If you edit a transformed region, update `standalone_transforms.mjs` and run `run_standalone_tests.mjs`.

## 3. Stargazer-Specific Invariants
1. **Keep `dev` documented**: Never delete JSDoc or inline comments on `dev` to save characters (comment stripping happens automatically in `dist/kindroid/`). Document all new/modified code to match existing style.
2. **Strict English Kin isolation**: Localization (`screen/i18n.js`) applies **only to the user-facing Screen UI**. Never import `screen/i18n.js` in `backend/`. All Kin outputs (`kin end`, `kin tell`, `kin ask`, `DEFAULT_AI_PERSONALITY`, canonical `kinName`) remain strictly English.
3. **Mandatory 12-language localization lifecycle**: Whenever user-facing Screen UI, Help, Glossary, Credits, tooltips, or `aria-label`s are added, changed, or removed, update `EN_UI` / `screen/help_content.js` **and** all 12 language packs (`pt-BR`, `es`, `fr`, `de`, `it`, `ru`, `zh-Hans`, `ja`, `ko`, `id`, `hi`, `ar`) in `stargazer_dist_pack/` (enforced by `scripts/validate_i18n.mjs`).
4. **Companion pack repo (`stargazer_dist_pack`)**: You are allowed to manage, commit, and push `https://github.com/tbpaolini/stargazer_dist_pack.git` (`main`). Whenever downloadable data or language packs change: regenerate packs + 4-point SHA-256 checksums + `pack_manifest.json` + `README.md`, sync local `./dist_pack/` mirror, commit & push `stargazer_dist_pack` first, then pin `PACK_CONFIG.baseUrl` to the immutable commit SHA and match checksums in `screen/pack_config.js` before committing `dev`.
5. **Single-runner & opt-in debug config**: Route Screen/background jobs through `jobs/req_*` → `runOrchestrator` (`backend/orchestrator.js`) + `backend/scheduler.js` (`kin end --next` only when unfinished work remains). Keep `sample/` pure JSON and opt-in logging in committed `debug_config.json` (default `"enabled": false`).
6. **Unified location resolution**: `resolveLocation()` (`backend/catalog_loader.js`) handles explicit `lat`/`lon` (top-level or `{ name, lat, lon }`), `"default"`, `"current"` (never fuzzy-matched), saved presets, and comma-separated city queries. Omitted/unresolved locations default to `defaultLocation → location` in Kindroid main-chat actions (`defaultTo: "default"`) and `skyContext.location → defaultLocation` in in-app chat (`defaultTo: "current"`), attaching a fallback note when a named query is not found.

## 4. Key Codebase Map & `kin.json` Actions
- **Core Screen (`screen/`)**: `index.html`, `styles.css`, `app.js`, `renderer.js`, `astro.js`, `i18n.js`, `search_utils.js`, `visibility_engine.js`, `planner_engine.js`, `reminder_feasibility.js`, `visibility_planner_ui.js`, `query_form_ui.js`, `kin_bridge.js`, `kin_companion.js`, `kin_reminders_ui.js`, `help_content.js`, `help_base.js`, `help_ui.js`, `pack_config.js`, `data_*.js` (static ES modules for core stars, DSOs, 88 constellations, 45 cities, trivia, aliases).
- **Backend (`backend/`)**: `main.js`, `orchestrator.js`, `scheduler.js`, `actions.js`, `kin_companion.js`, `catalog_loader.js`, `pack_manager.js`, `weather.js`, `events_updater.js`, `reminders.js`.
- **`kin.json` actions**: `sky_report`, `lookup_object`, `sky_events`, `find_visibility_windows`, `manage_reminders`, `observing_log`, `app_chat_history` (`by: ["kin"]`), and `process_queue` (`by: ["user"]`). Daily housekeeping cron: `0 4 * * *`.

## 5. Required Verification Pipeline (on `dev`)
Run before committing/pushing `dev`:
```bash
node scripts/validate_i18n.mjs               # 12 language packs + trivia.tsv.gz (4-point SHA-256, keys, plurals, digits, \n\n)
node tests/run_tests.mjs                     # 67 Kindroid backend, catalog, manifest, UI & i18n/RTL suites
node scripts/build_targets.mjs --target all  # Builds kindroid, web, offline & checks 1,450,000-char budget
node tests/run_standalone_tests.mjs          # 10 standalone web & offline transform/PWA/regression suites
node tests/e2e_browser.mjs                   # 13 headless Chrome E2E suites (run for any UI/CSS/DOM/render change)
```
