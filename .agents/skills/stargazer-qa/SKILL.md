---
name: stargazer-qa
description: >-
  Stargazer-specific QA, 12-language i18n/RTL caveats, trivia style and hygiene,
  dynamic UI reactivity, standalone/offline transforms, stargazer_dist_pack release
  workflow, and testing guardrails. Use whenever editing Screen UI, localization
  packs, trivia, Visibility Planner, Kin companion UI, offline/PWA builds,
  stargazer_dist_pack, or tests in Stargazer.
---

# Stargazer QA & Regression Guardrails

> Scope: Lives on `dev` only under `.agents/skills/stargazer-qa/`. Excluded from `kindroid`, `gh-pages`, and `offline` builds by the explicit allowlist in `scripts/build_targets.mjs`.

## 1. Localization (i18n), RTL & Multi-Target Caveats
Common pitfalls across all 13 languages (`en` + `pt-BR`, `es`, `fr`, `de`, `it`, `ru`, `zh-Hans`, `ja`, `ko`, `id`, `hi`, `ar`):
1. **Boot-time DOM creation vs. async language pack loading**: Components mounted once at boot (`help_ui.js`, `visibility_planner_ui.js`, `query_form_ui.js`, `kin_companion.js`, `kin_reminders_ui.js`, `debug_ui.js`) are built while `activeLang` is still `"en"`. Tag static nodes with `data-i18n*` + `tDom(root)` and/or subscribe to `onI18nChange(...)` to refresh titles, placeholders, buttons, and dynamic counters once the pack loads.
2. **Dynamic headings & modal bodies**:
   - **Never put static `data-i18n` on headings containing live dynamic counts** (e.g., `#loc-search-heading`): calling `tDom()` on language switch silently overwrites the count. Update such headings explicitly in render functions and `onI18nChange`.
   - **Re-render dynamic modal bodies on `onI18nChange`**: e.g., `#update-modal-body` in Offline builds must rebuild its localized content when the language changes.
3. **Verified keys, pack schemas & display-time localization**:
   - Every `t(...)` / `i18nT(...)` / `data-i18n` key must exist in `EN_UI` (`screen/i18n.js`) and all 12 packs (enforced by Test 55 and `scripts/validate_i18n.mjs`). Prune removed keys from `EN_UI` and all 12 packs so no orphans accumulate.
   - Event translations live under `pack.events.{types,names,phrases}` (not flat top-level `pack.events[key]`); locations live under `pack.locations.{countries,states,cities}` (compact badges keep ISO-2 codes like `BR`/`US`/`JP`).
   - In Visibility Planner headers (`query_form_ui.js` / `visibility_planner_ui.js`) and feasibility errors (`reminder_feasibility.js`), localize object/event/location names at display time via `localizeObjectName()`, `localizeEventText()`, and `localizeLocationString()` while keeping stored canonical names untouched so language switches stay clean.
4. **PWA Service Worker vs. manifest hash coupling**: Never serve app-shell JS (`pack_config.js`) cache-first while fetching `lang_*.json.gz` from the network—stale `pack_config.js` hashes reject newly deployed packs (`Compressed size mismatch`). Keep app shell, `pack_manifest.json`, `lang_*.json.gz`, and `data/events.json` **network-first** in `standalone/pwa/sw.js` (only immutable `.tsv.gz` packs are cache-first), and verify `gzBytes`/`rawBytes`/`rawSha256` inside the fallback URL loop in `standalone/platform_bridge.js`.
5. **RTL (`dir="rtl"`, Arabic) bidi & resize geometry**:
   - Signed astronomical readouts (`-13°`) flip to `13°-` unless isolated with `unicode-bidi: isolate; direction: ltr` (`.search-item>.muted-small`, `.ev-alt`, `.spec-val`).
   - Resize grips sit bottom-left in RTL (`[dir="rtl"]` CSS + bottom-left drag math in `attachDragAndResize` + flipped `.help-footer` padding so the grip never crowds the Next button).
6. **Locale numbers, Western digits & regional orthography**:
   - Enforce **Western digits (`0–9`, `numberingSystem: "latn"`) ONLY** in `ar` and `hi` across all astronomical numbers, dates, UI strings, and pack entries (checked by `validate_i18n.mjs`).
   - Use `formatLocaleNumber()` / `i18nFmtNum()` instead of `.toLocaleString()` or raw string interpolation.
   - Keep `pt-BR` strictly Brazilian post-1990 orthography (`polos`, `polo`, `tela`, `arquivo`, `usuário`, `configurações`, `bilhões`—never `pólos`, `ecrã`, `ficheiro`, `mil milhões`).
7. **Search cache invalidation & standalone Help numbering**:
   - `cityNormCache` and `objNormCache` in `screen/search_utils.js` must key on `getActiveLang()` so language switches rebuild localized tokens. Allow 2-char queries for non-ASCII scripts (e.g., `東京`) while keeping the 3-char rule + exact 2-letter ISO/code matches for ASCII.
   - Standalone omits Chapter 7 (`Kin Companion`); `localizeHelpContent()` preserves `p.num` (renumbering `loc.shortTitle` prefixes to `1.`–`8.`).

## 2. Trivia QA, Editorial Style, Paragraph Spacing & Wikipedia Hygiene
- **Audience, tone & factual priority**: Write trivia for casual amateur astronomers, sounding natural in the style of a **pop-science magazine**. **Factual/astronomical correctness always takes precedence over style and naturalness** if they conflict.
- **Target length**: Aim for **~1,000–1,500 characters** as a soft guideline. It is allowed to go longer when additional information is genuinely interesting enough to justify it, and it can be shorter when there is not enough substance to warrant more. **Never pad trivia text for length.**
- **Plain-text `\n\n` paragraph breaks**: Separate all multi-paragraph trivia entries across English (`screen/data_trivia.js`, `trivia.tsv.gz`) and all 12 `lang_*.json.gz` packs with a single blank line (`\n\n`). Do **not** use CSS/HTML hacks—`.trivia-box` uses `white-space: pre-line` and `backend/actions.js` sends plain text to the Kin. Enforced by `scripts/validate_i18n.mjs` (zero bare single `\n`).
- **Wikipedia hygiene**: Strip and ban localized citation tags (`[carece de fontes]?`, `[cita requerida]`, `[ ؟ ]`, `[*]`, etc.), raw wikilinks (`[[...]]`), disambiguation hatnotes, dangling colons/tables, empty `()`, and stray IPA. Preserve valid astronomical notation such as `[WC9]`. Keep Western digits (`0–9`) only in `ar` and `hi`. Enforced by `scripts/validate_i18n.mjs` and Test 62 in `tests/run_tests.mjs`.

## 3. UI Reactivity, Unified Async Buttons & Chat Bubble Mechanics
- **Unified async button UX**: Every pack, language, events-refresh, and backup export/import button must:
  1. Acquire an in-flight double-click guard immediately on click.
  2. Disable sibling/conflicting controls (e.g., `#lang-select` during language sync, sibling Download/Remove buttons in the same card).
  3. Switch the active button's text to a localized in-progress label protected from `tDom()` / `syncLanguageUi()` / `syncUiControls()` overwrites.
  4. Show localized **start** and **end** toasts (distinguishing success, partial failure, and error).
  5. Release the guard, re-enable controls, and restore the exact localized default label in a `finally` block.
- **Store early-return parity**: Store helpers must never omit fields on empty/error branches (e.g., `listChatsForKin` returning `{ chats: [], total: 0, allFilteredKeys: [] }`).
- **Minimized `.kin-bubble` desktop drag & `.kin-bubble-badge` centering**:
  - Keep `img.draggable = false` in `renderAvatarInto()`, `dragstart` `ev.preventDefault()` + mouse `pointerdown` `ev.preventDefault()` in `attachBubbleDrag()`, `-webkit-user-drag: none` on `.kin-bubble` / `.kin-bubble img`, and `pointer-events: none` on `.kin-bubble > *` so desktop mouse dragging moves the bubble instead of dragging the avatar image.
  - **Never add `.nv-emoji` to `.kin-bubble-badge`**: `.nv-emoji` sets `display: inline-block` later in `styles.css`, overriding `.kin-bubble-badge`'s `display: flex; align-items: center; justify-content: center; padding: 0;`. Night Vision tinting is already handled by `.night-vision .kin-bubble-badge`.

## 4. Pack Releases (`stargazer_dist_pack`), Standalone Transforms & Testing Pitfalls
- **Pinned immutable commit SHA & 4-point verification (`stargazer_dist_pack`)**:
  - **Always link to an immutable commit SHA** (`https://raw.githubusercontent.com/tbpaolini/stargazer_dist_pack/<commit-sha>`) in `PACK_CONFIG.baseUrl` (`screen/pack_config.js`)—never a moving branch like `main`—so deployed URLs never break or go stale when packs are updated later.
  - Every pack download enforces **4-point verification**: `gzBytes`, `gzSha256`, bounded `gunzipSync`, `rawBytes`, and `rawSha256`.
  - Release checklist whenever data or language packs change:
    1. Regenerate `.tsv.gz`, `stargazer_pack.tar.gz`, `lang_*.json.gz`, `pack_manifest.json`, and `README.md` with updated 4-point checksums/sizes.
    2. Copy updated pack files and `pack_manifest.json` into local `./dist_pack/` (both `run_tests.mjs` and `build_targets.mjs` prefer `./dist_pack/` when present).
    3. Commit and push `stargazer_dist_pack` (`main`) **first**, capture `git rev-parse HEAD`.
    4. Pin `PACK_CONFIG.baseUrl` to that commit SHA and sync all manifest entries in `screen/pack_config.js`.
    5. Verify with `node scripts/validate_i18n.mjs` and `node tests/run_tests.mjs` before committing `dev`.
- **Standalone exact-anchor transforms**: `scripts/standalone_transforms.mjs` uses `replaceExact` / `replaceAllExact` on `shared_utils.js`, `help_ui.js`, `renderer.js`, and `app.js` (e.g., 3× `[c.n, c.s, c.c]` in `app.js`). After editing those files, always run `node scripts/build_targets.mjs --target all && node tests/run_standalone_tests.mjs`.
- **Synced city counts**: Keep the displayed `cities.tsv` count synced with the live loaded dataset (not the 45-city bundled reserve), and keep `status.pack_installed` / `status.pack_core` labeling every count clearly (stars, DSOs, cities).
- **Testing `execKinRaw()` under `KIN_MOCK=1`**: `runKinWithMockFallback()` short-circuits before `execKinRaw()`. CLI/UTF-8 streaming regression tests must invoke the real exported `execKinRaw()` (via `execOverride`) against a real multi-byte UTF-8 child process.
- **CDP mouse drag in `tests/e2e_browser.mjs`**: Chromium's `setPointerCapture()` is a no-op if `ev.buttons === 0`. Always pass `buttons: 1` on `mousePressed` and `button: "left", buttons: 1` on `mouseMoved` (`buttons: 0` on `mouseReleased`).
- **Mercury twilight visibility parity**: Keep the target-aware solar altitude cutoff (`sunAlt <= 0` with light model / `<= -3` without for Mercury; `<= -6` for other nighttime targets) and 10-minute stepping shared across `screen/visibility_engine.js`, `screen/reminder_feasibility.js`, and `backend/reminders.js`.

## 5. Deep Architecture Reference
For detailed subsystem internals (dual-tier pack chunking, multi-name & comma-separated city search, weather/events/cron, UI layout/z-index, and in-app 2-pass `scope: "visibility"` chat flow), read [references/subsystems.md](./references/subsystems.md).
