# Stargazer handoff (2026-12-23)

State: `dev` pushed at `64532d6`. `kindroid`, `gh-pages`, `offline` are NOT yet synced with it.

## Done (on `dev`)
- Visibility Planner moved into `screen/` (`visibility_engine.js`, `planner_engine.js`, `visibility_planner_ui.js`, `query_form_ui.js`); `standalone/` copies removed, `standalone/companion_stub.js` added. Build scripts and transforms updated.
- `.hud-pill-cluster` holds Planner (silver) + Kins (orange). Standalone builds strip only Kins, Ask Kin and Remind.
- Observing Guide has the `?` help button (`#btn-open-help-guide`).
- Solar-system fixes: Moon phase polarity and limb rotation, topocentric J2000 eclipse frame, single occulting Moon disc, Blood Moon, event marker alignment and duplicate New/Full Moon suppression, Long Exposure tapered spikes, planet phase, Saturn ring tilt/pole PA, Jupiter bands/moons, Mars cap.
- Planner weather: `refresh_weather` with `plannerOnly` and `skipCacheWrite` (does not overwrite `cache/weather.json`).
- Clean dedup (no minification, JSDoc kept) to stay under budget; also fixed an `svgEl` bug in `help_ui.js`.
- Tests added/updated: Test 48, new Test 50, E2E Suite 12, and E2E 10/11 flake fixes.

## Verified
- `node tests/run_tests.mjs`: 50/50 pass.
- `node tests/run_standalone_tests.mjs`: 5/5 pass.
- `npm run test:e2e`: 12/12 pass.
- Build: `dist/kindroid` = 1,271,724 chars (budget 1,275,000; user also allows raising it if unavoidable, but never by removing features or changing behavior).

## Remaining
1. `/browser` visual audit (use `Model: "flash"`) was NOT done: the first attempt hit a quota error. Start `node tests/e2e_browser.mjs --serve` and a static server for `dist/`, then check:
   - Desktop and mobile pill cluster, Observing Guide `?` (including Night Vision), Info Sheet buttons.
   - Standalone web/offline show no Kins.
   - Moon phases, lunar/solar eclipses, planets, Long Exposure, comets, meteor showers.
   Fix any defects, then rerun all suites.
2. Rebuild: `node scripts/build_targets.mjs --target all --packs-dir /home/antigravity/tbpaolini/stargazer_dist_pack`.
3. Sync: `node scripts/sync_branches.mjs --target kindroid|gh-pages|offline --push` (each target).
4. Report the final char count and branch SHAs.

## Constraints
- NEVER run `kin send`; never commit `KIN_TOKEN`.
- Develop on `dev` only; `AGENTS.md` stays on `dev` only.
- No minification, no abbreviated identifiers, keep comments/JSDoc.
- Kill any daemon servers when finished.
