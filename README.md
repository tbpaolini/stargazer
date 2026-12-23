# Stargazer

An offline-first **3D WebGL star map, astronomy guide, and Visibility Planner** built with vanilla JavaScript and zero runtime dependencies.

## Editions

- **Web App (GitHub Pages PWA):** [https://tbpaolini.github.io/stargazer/](https://tbpaolini.github.io/stargazer/) — Multi-file progressive web app installable on desktop and mobile. Caches full catalogs offline via IndexedDB and Service Worker.
- **Single-File Offline HTML:** [Download `stargazer.html` from the `offline` branch](https://github.com/tbpaolini/stargazer/blob/offline/stargazer.html) — Self-contained HTML file (~4 MB) with all astronomy, city, and trivia catalogs baked in. Double-click to run in any modern browser with zero server or internet required.
- **Kindroid Edition (`kindroid` branch):** Full Kindroid Apps integration including Kin Companion, AI assistants, main-chat actions, and proactive Sky Reminders.

## Features

- **Real-time 3D WebGL Sky Dome:** 119,000+ stars (HYG v4.1) with B−V color temperatures, procedural pre-baked 4K Milky Way, 88 IAU constellations, 4,000+ Deep-Sky Objects (OpenNGC), Sun, topocentric Moon, major planets (JPL orbital elements & Mallama/Hilton magnitudes), bright comets, and solar/lunar eclipses.
- **Sky Realism & Optics:** Bortle 1–9 light pollution, continuous daylight/twilight simulation, Open-Meteo cloud cover (live, 16-day forecast, and ERA5 historical archive back to 1940), Naked Eye / Binoculars / Long Exposure modes, eyepiece reticles, and **Night Vision Red Mode**.
- **Time Machine & Global Locations:** Jump to any date/time, animate forward or backward, switch timezones (Local / UTC / Active Location IANA / Custom), search 12,496+ global cities (GeoNames), and save presets with independent light settings.
- **Visibility Planner & Watchlists (Standalone):** Scan 30–365 days ahead for up to 10 upcoming observing windows across single or multi-object combinations (`All`, `Any`, `At least K`), visible counts, or celestial events—complete with feasibility checks, sky-region & overnight local time windows, **Jump to Window**, **`.ics` calendar export**, and saved Watchlists.
- **Offline Help & Backup:** 8-chapter beginner-friendly astronomy guide with Night-Vision-compatible SVG diagrams, A–Z glossary, and JSON Backup/Restore for settings, favorites, observing log, pins, and watchlists.

## Repository Branches

| Branch | Purpose |
| :--- | :--- |
| `dev` | Single source of truth (`screen/`, `backend/`, `standalone/`, `scripts/`, `tests/`). |
| `gh-pages` | Generated multi-file standalone PWA (`index.html`, `packs/*.tsv.gz`, `data/events.json`, `sw.js`). |
| `offline` | Generated single-file offline distribution (`stargazer.html`, `README.md`, `LICENSE`). |
| `kindroid` | Generated Kindroid Apps release package (renamed from `master`). |

## Local Development & Build

Requires **Node.js 22+** (zero `npm install` needed):

```sh
# Run automated Kindroid test suite (uses ./dist_pack or sibling ../stargazer_dist_pack)
npm test

# Run standalone PWA/offline build & regression test suite
node tests/run_standalone_tests.mjs

# Build distribution targets into ./dist/
node scripts/build_targets.mjs --target kindroid
node scripts/build_targets.mjs --target web
node scripts/build_targets.mjs --target offline
node scripts/build_targets.mjs --target all

# Fetch fresh USNO eclipses/seasons/moon phases + COBS bright comets JSON
node scripts/update_events.mjs --existing sample/cache/events.json --out tmp/events_latest.json
```

GitHub Actions automatically refreshes `data/events.json` on `gh-pages` every 3 days, rebuilds `gh-pages` and `offline` on pushes to `dev`, and syncs `kindroid` via manual workflow dispatch.

## License & Data Attribution

Source code is licensed under the **MIT License** — see [`LICENSE`](./LICENSE).

Bundled astronomical and geographic datasets retain their respective open licenses:
- **HYG Database v4.1** (Astronexus) — [CC-BY-SA-4.0](https://creativecommons.org/licenses/by-sa/4.0/)
- **OpenNGC** (Mattia Verga) — [CC-BY-SA-4.0](https://creativecommons.org/licenses/by-sa/4.0/)
- **GeoNames** (`cities15000`, `admin1CodesASCII`, `countryInfo`) — [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/)
- **d3-celestial** (Olaf Frohn) — BSD-3-Clause
- **Wikipedia Trivia Extracts** — [CC-BY-SA-4.0](https://creativecommons.org/licenses/by-sa/4.0/)
- **Open-Meteo & Copernicus ERA5** — [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/)
- **U.S. Naval Observatory (USNO)** & **NASA/JPL** — Public Domain
- **COBS (Crni Vrh Observatory)** & **IAU MPC** — Comet observations & orbital elements
