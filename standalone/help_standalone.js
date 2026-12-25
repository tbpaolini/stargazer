/** @file Standalone offline help guide content, astronomy lessons, A–Z glossary, Credits & Data Sources, and planner_flow diagram spec */
import { HELP_GLOSSARY, HELP_PAGES as BASE_PAGES, HELP_CREDITS as BASE_CREDITS } from "../screen/help_content.js";

export { HELP_GLOSSARY };

/** Standalone credits with zero Kindroid-only references. */
export const HELP_CREDITS = {
  isStandalone: true,
  team: BASE_CREDITS.team.map((t) =>
    t.role === "Code Builder"
      ? { ...t, detail: "Application architecture, 3D WebGL sky dome, ephemeris engine, Visibility Planner, and testing." }
      : { ...t }
  ),
  sources: BASE_CREDITS.sources.map((s) => {
    if (s.name.includes("HYG Database")) {
      return { ...s, usage: "Powers Stargazer's built-in full star catalog (119,000+ stars with magnitude, color index, distance, and Bayer/Flamsteed designations)." };
    }
    if (s.name.includes("OpenNGC")) {
      return { ...s, usage: "Powers all built-in Messier, NGC, and IC deep-sky objects (4,000+ galaxies, nebulae, and star clusters with sizes, types, and distances)." };
    }
    if (s.name.includes("GeoNames")) {
      return { ...s, usage: "Powers global city search (12,496+ cities, national capitals, regions, coordinates, and IANA timezones) in Location & Visibility Planner." };
    }
    if (s.name.includes("Wikipedia")) {
      return { ...s, usage: "Powers the built-in astronomical trivia database (named stars, Messier/NGC/IC objects, 88 constellations & celestial events) plus optional external reference links on Info Sheets." };
    }
    return { ...s };
  })
};

/** Custom 3-column Night-Vision-compatible SVG diagram rendered by help_ui.js. */
export const HELP_CUSTOM_DIAGRAMS = {
  planner_flow: {
    ariaLabel: "How Visibility Planner evaluates targets and conditions to find observing windows, jump the sky dome, or export calendar files",
    title: "Visibility Planner Workflow",
    cols: [
      { title: "1. Conditions", items: ["• 1–10 Targets", "• Events or Count", "• Location & Optics", "• Region & Time Win"] },
      { title: "2. Scan Engine", accent: true, items: ["• Feasibility Check", "• Bortle & Twilight", "• Weather Forecast", "• 30d–365d Horizon"] },
      { title: "3. Observe", items: ["• Up to 10 Windows", "→ Jump to Sky", "• Export .ics Alert", "• Saved Watchlists"], accentItem: 1 }
    ],
    footer: "Open anytime via ✦ Planner or Find Windows on any Info Sheet"
  }
};

const STANDALONE_CHAPTER_6 = {
  id: "visibility_planner",
  num: 6,
  title: "Visibility Planner & Offline Mode",
  shortTitle: "6. Planner & Offline",
  icon: "✦",
  summary: "Multi-object visibility window scanning, feasibility checks, .ics calendar alerts, saved watchlists, offline mode, and JSON backup.",
  blocks: [
    { type: "p", text: "Stargazer runs completely standalone as an interactive planetarium—and includes a built-in Visibility Planner to calculate exactly when single objects, combinations of targets, or celestial events will next be visible from your chosen site." },
    { type: "diagram", id: "planner_flow", caption: "Configure targets and observing constraints, check astronomical feasibility, jump straight to predicted windows, export .ics calendar reminders, or save reusable Watchlists." },
    { type: "heading", text: "Finding Upcoming Observing Windows" },
    { type: "list", items: [
      "Opening the Planner: Tap '✦ Planner' in the bottom bar—or tap '🔭 Find Windows' inside any star, planet, DSO, or event Info Sheet to scan that target immediately.",
      "Four Query Modes: Search for Object(s) Best Visibility (1–10 objects using All, Any, or At least K), Visible Objects / Events Count, Event Peak Visibility, or Before Event Starts.",
      "Custom Conditions: Pick Current, Default, a saved Preset, or any custom city/coordinates, choose Optics (Naked Eye, Binoculars / Scope, or Long Exposure), optionally constrain a Sky Region (or capture your Current View), and set a local Time Window (overnight ranges like 21:00–02:00 work too).",
      "Feasibility Check: Before scanning, Stargazer flags impossible setups (for example, an object that never rises above your horizon or a window outside twilight limits) and shows clear warnings.",
      "Horizon & Results: Scan 30, 90, 180, or 365 days ahead for up to 10 upcoming windows. Each card displays local Start–Peak–End times, duration, peak altitude/compass, and weather status (forecast within 16 days or clear-sky model beyond)."
    ] },
    { type: "heading", text: "Jump to Window, .ics Alerts & Watchlists" },
    { type: "list", items: [
      "Jump to Window (🔭): Moves the Time Machine, active location (if different), and camera view straight to that predicted observing window.",
      "Calendar Export (📅 .ics): Downloads a standard .ics calendar event with a 30-minute alert so your phone or computer calendar notifies you even when Stargazer is closed.",
      "Saved Watchlists: Store up to 50 favorite queries in browser storage. Use 'Scan All' in the Watchlists tab to refresh next-window previews for all saved targets at once."
    ] },
    { type: "heading", text: "Offline Mode & Optional Online Updates" },
    { type: "list", items: [
      "Full Catalogs Included: All 119,000+ stars, 4,000+ DSOs, 12,496+ cities, and trivia ship right inside Stargazer—no separate pack downloads needed.",
      "Web App (PWA): On HTTPS, install Stargazer to your home screen or desktop. Once loaded, its Service Worker and IndexedDB cache let it launch and run fully offline.",
      "Single-File Offline HTML: Double-click stargazer.html directly from your computer with zero server or installation required. Catalogs unpack in-browser using native gzip decompression.",
      "Optional Live Updates: When online, Stargazer can check the latest dynamic eclipses/comets JSON and fetch Open-Meteo cloud cover forecasts (1940–+16 days). Turn off Weather and Auto-refresh events in Settings to stay strictly offline."
    ] },
    { type: "heading", text: "Backup & Restore Data" },
    { type: "p", text: "Settings, presets, Favorites, Observed logs, Pinned markers, and Watchlists are saved in your browser's local storage. Open Settings → Backup & Restore Data to export a single JSON backup file or restore it on another device or browser." }
  ]
};

/** Eight progressive standalone Help chapters (zero Kindroid references). */
export const HELP_PAGES = BASE_PAGES.filter((page) => page.id !== "kin_companion").map((page) => {
  if (page.id === "welcome") {
    return {
      ...page,
      blocks: page.blocks.map((b) =>
        b.type === "list"
          ? {
            ...b,
            items: b.items.map((it) =>
              it.includes("Kin Companion")
                ? "Bottom Bar: Quick Optics mode switcher, Constellation Lines, Horizon toggle, Sky Realism Filters (Filters On/Off), Observing Guide (📖), and the Visibility Planner button (✦ Planner)."
                : it
            )
          }
          : b
      )
    };
  }
  if (page.id === "realism") {
    return {
      ...page,
      summary: "Cities & presets, Time Machine & timezones, Bortle light pollution, weather, optics modes, reticles, and included catalogs.",
      blocks: page.blocks.map((b) => {
        if (b.type === "heading" && b.text === "Offline Data Packs") {
          return { ...b, text: "Included Offline Catalogs" };
        }
        if (b.type === "p" && b.text.includes("Amateur Pack")) {
          return { ...b, text: "Stargazer includes the full extended astronomy and city catalogs right out of the box—over 119,000 stars, 4,000+ deep-sky objects, 12,496 global cities, and astronomical trivia ready offline with zero extra downloads." };
        }
        if (b.type === "p" && b.text.includes("Kin Chat Logs")) {
          return { ...b, text: "Transfer or back up your setup anytime via Settings → Backup & Restore Data. Choose which categories to export as JSON (Settings, Observing Log, and Watchlists) and restore via file picker or pasted JSON; unsupported categories from other editions are skipped automatically." };
        }
        return b;
      })
    };
  }
  if (page.id === "visibility_planner") {
    return STANDALONE_CHAPTER_6;
  }
  if (page.id === "glossary") {
    return { ...page, num: 7, shortTitle: "7. Glossary (A–Z)" };
  }
  if (page.id === "credits") {
    return { ...page, num: 8, shortTitle: "8. Credits" };
  }
  return page;
}).map((p) => ({ ...p, isStandalone: true }));
