---
name: stargazer-qa
description: Stargazer-specific QA, i18n, trivia hygiene, dynamic UI reactivity, and pack/CLI testing guardrails. Use when editing Screen UI, localization packs, trivia, offline/PWA builds, or tests in Stargazer.
---

# Stargazer QA & Regression Guardrails

> Scope: This skill lives on `dev` only under `.agents/skills/stargazer-qa/`. Do not include it in `kindroid`, `gh-pages`, or `offline` builds (enforced by the explicit allowlist in `scripts/build_targets.mjs`).

## 1. Trivia QA & Wikipedia Hygiene
- Strip and ban Wikipedia artifacts in every language pack and English core trivia:
  - Localized citation tags: `[carece de fontes]?`, `[cita requerida]`, `[ ؟ ]`, `[*]`, and equivalent templates.
  - Raw wikilinks (`[[...]]`), disambiguation hatnotes, dangling colons/tables, empty `()`, and stray IPA.
- Preserve valid astronomical notation such as `[WC9]`.
- Keep Western digits (`0–9`) only in `ar` and `hi` across trivia entries and UI/pack strings.
- All rules above are enforced by `scripts/validate_i18n.mjs` and Test 62 in `tests/run_tests.mjs`; always re-run both after editing trivia.

## 2. Dynamic DOM i18n Reactivity & Store Contracts
- **Never put static `data-i18n` on headings containing live dynamic counts** (e.g., `#loc-search-heading`): calling `tDom()` on language switch will silently overwrite the dynamic count. Update such headings explicitly in render functions and `onI18nChange`.
- **Re-render dynamic modal bodies on `onI18nChange`**: For example, `#update-modal-body` in Offline builds must rebuild its localized content when the active language changes, not only when first constructed.
- **Keep early-return shapes identical to normal returns**: Store helpers must never omit fields on empty/error branches (e.g., `listChatsForKin` returning `{ chats: [], total: 0, allFilteredKeys: [] }`).

## 3. Unified Async Button UX
Every pack, language, events-refresh, and backup export/import button must implement the same lifecycle:
1. Acquire an in-flight double-click guard immediately on click.
2. Disable sibling/conflicting controls (e.g., `#lang-select` during language pack sync, sibling Download/Remove buttons in the same card).
3. Switch the active button's text to a localized in-progress label protected from `tDom()` / `syncLanguageUi()` / `syncUiControls()` overwrites.
4. Show localized **start** and **end** toasts (distinguishing success, partial failure, and error).
5. Always release the guard, re-enable controls, and restore the exact localized default label in a `finally` block.

## 4. Pack, City Sync & `execKinRaw` Testing Pitfalls
- **Synced city counts**: Keep the displayed `cities.tsv` count synced with the live loaded dataset (not the bundled reserve count), and verify `status.pack_installed` / `status.pack_core` label every count clearly (stars, DSOs, cities).
- **Test `execKinRaw()` directly**: Because `tests/run_tests.mjs` runs under `KIN_MOCK=1`, `runKinWithMockFallback()` short-circuits before calling `execKinRaw()`. Regression tests for CLI spawning or UTF-8 pipe decoding must call the real exported `execKinRaw()` (via `execOverride`) against a real multi-byte UTF-8 child process—never duplicate `spawn(...)` inline.
- **Keep local `dist_pack/` mirror & `pack_config.js` in sync**: Whenever `stargazer_dist_pack/` changes, copy updated packs and `pack_manifest.json` into local `./dist_pack/` and pin `PACK_CONFIG.baseUrl` to the pushed commit SHA.
