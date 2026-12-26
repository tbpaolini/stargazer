/**
 * @file Internationalization (i18n) runtime for Stargazer's user-facing Screen UI.
 * Handles browser language detection (respecting `navigator.languages` priority),
 * on-demand language pack overlays (with English always acting as fallback),
 * `Intl.PluralRules` pluralization, `Intl.DateTimeFormat`/`NumberFormat` formatting,
 * RTL direction switching (`dir="rtl"`), localized constellation/object/event/trivia/help
 * resolution, localized Wikipedia URLs, and multi-script Canvas font stacks.
 *
 * Kin backend actions never activate a non-English pack, so all Kin outputs remain
 * strictly in English.
 */
import { PACK_CONFIG } from "./pack_config.js";

/** Bundled English language metadata (always available offline). */
export const DEFAULT_LANG = "en";

/** Canonical language metadata registry (English + downloadable packs from PACK_CONFIG). */
export const LANGUAGE_REGISTRY = [
 { code: "en", nativeName: "English", dir: "ltr", wikiLang: "en", bundled: true },
 { code: "pt-BR", nativeName: "Português (Brasil)", dir: "ltr", wikiLang: "pt" },
 { code: "ar", nativeName: "العربية", dir: "rtl", wikiLang: "ar" },
 { code: "es", nativeName: "Español", dir: "ltr", wikiLang: "es" },
 { code: "fr", nativeName: "Français", dir: "ltr", wikiLang: "fr" },
 { code: "de", nativeName: "Deutsch", dir: "ltr", wikiLang: "de" },
 { code: "it", nativeName: "Italiano", dir: "ltr", wikiLang: "it" },
 { code: "zh-Hans", nativeName: "简体中文", dir: "ltr", wikiLang: "zh" },
 { code: "ja", nativeName: "日本語", dir: "ltr", wikiLang: "ja" },
 { code: "ko", nativeName: "한국어", dir: "ltr", wikiLang: "ko" },
 { code: "ru", nativeName: "Русский", dir: "ltr", wikiLang: "ru" },
 { code: "id", nativeName: "Bahasa Indonesia", dir: "ltr", wikiLang: "id" },
 { code: "hi", nativeName: "हिन्दी", dir: "ltr", wikiLang: "hi" }
];

/** Regional/script tag aliases mapping browser tags to supported Stargazer codes. */
const LANG_ALIASES = {
 pt: "pt-BR",
 "pt-pt": "pt-BR",
 "pt-br": "pt-BR",
 ar: "ar",
 es: "es",
 fr: "fr",
 de: "de",
 it: "it",
 zh: "zh-Hans",
 "zh-cn": "zh-Hans",
 "zh-sg": "zh-Hans",
 "zh-hans": "zh-Hans",
 ja: "ja",
 ko: "ko",
 ru: "ru",
 id: "id",
 in: "id",
 hi: "hi",
 en: "en"
};

/**
 * Bundled English UI dictionary. Every translatable static or dynamic UI string
 * has a canonical key here; missing keys in any downloaded language pack fall back
 * cleanly to these English strings.
 */
export const EN_UI = {
 // Top HUD & Navigation
 "hud.search": "Search",
 "hud.search_title": "Search & Go-To",
 "hud.search_aria": "Search sky objects",
 "hud.loading": "Loading...",
 "hud.location_title": "Quick Location & Presets",
 "hud.home_title": "Snap to Default Location",
 "hud.time_title": "Time Machine",
 "hud.live": "LIVE",
 "hud.night_vision_title": "Night Vision Red Mode",
 "hud.night_vision_aria": "Toggle Night Vision Red Mode",
 "hud.settings_title": "Sky Settings & Layers",
 "hud.slew": "Slew",
 "hud.close": "Close",
 "hud.clear": "Clear",
 "hud.apply": "Apply",
 "hud.cancel": "Cancel",
 "hud.confirm": "Confirm",
 "hud.delete": "Delete",
 "hud.set": "Set",

 // Time Machine
 "tm.title": "Time Machine",
 "tm.close_title": "Close Time Machine",
 "tm.now": "Now",
 "tm.tz_label": "TZ:",
 "tm.tz_user": "User Local",
 "tm.tz_user_default": "User Local (Default)",
 "tm.tz_location": "Active Location's Time",
 "tm.tz_custom": "Custom",
 "tm.tz_custom_fmt": "Custom (UTC±HH:MM)",
 "tm.play": "Play",
 "tm.pause": "Pause",
 "tm.live": "Live",
 "tm.rev_title": "Reverse Playback",
 "tm.fwd_title": "Fast Forward",
 "tm.speed_paused": "Paused",

 // Quick Location Popover
 "locpop.title": "Quick Location",
 "locpop.close_title": "Close Quick Location",
 "locpop.placeholder": "City, state, country, ISO, or lat, lon...",
 "locpop.recents": "Recent Locations",
 "locpop.presets": "Saved Presets",
 "locpop.manage": "⚙ Manage Locations, Home & Presets…",
 "locpop.no_presets": "No saved presets yet.",

 // Zoom Rail & Bottom Dock
 "zoom.in_title": "Zoom In (PageUp)",
 "zoom.out_title": "Zoom Out (PageDown)",
 "zoom.reset_title": "Reset Zoom (Home)",
 "dock.planner": "Planner",
 "dock.planner_title": "Open Visibility Planner & Watchlists",
 "dock.kins": "Kins",
 "dock.kins_title": "Open Kin Companion (Chat & Reminders)",
 "dock.tier_title": "Cycle Optics: Naked Eye → Binoculars / Scope → Long Exposure",
 "dock.lines": "Lines",
 "dock.lines_title": "Toggle Constellation Lines",
 "dock.horizon": "Horizon",
 "dock.horizon_title": "Toggle Horizon",
 "dock.env_title": "Toggle Weather, Daylight & Light Pollution Filters Together",
 "dock.filters_on": "Filters On",
 "dock.filters_off": "Filters Off",
 "dock.guide_prefix": "Observing ",
 "dock.guide_short": "Guide",
 "dock.guide_title": "Open Observing Guide (Tonight's Best, Pinned & Log)",

 // Optics Tiers
 "tier.naked_eye": "Naked Eye",
 "tier.amateur": "Binoculars / Scope",
 "tier.long_exposure": "Long Exposure",
 "tier.naked_eye_opt": "Naked Eye (+0.0 mag)",
 "tier.amateur_opt": "Binoculars / Scope (+3.2 mag)",
 "tier.long_exposure_opt": "Long Exposure (+5.2 mag, Astro)",

 // Reticle options
 "reticle.off": "Off",
 "reticle.bino": "Binoculars (6.5°)",
 "reticle.wide": "Telescope Wide (1.5°)",
 "reticle.high": "Telescope High (0.5°)",

 // Bortle labels
 "bortle.1": "Excellent Dark Sky",
 "bortle.2": "Typical Dark Sky",
 "bortle.3": "Rural Sky",
 "bortle.4": "Rural / Suburban",
 "bortle.5": "Suburban Sky",
 "bortle.6": "Bright Suburban",
 "bortle.7": "Suburban / Urban",
 "bortle.8": "City Sky",
 "bortle.9": "Inner-City Sky",

 // Cardinal directions (Canvas HUD)
 "cardinal.N": "N",
 "cardinal.NE": "NE",
 "cardinal.E": "E",
 "cardinal.SE": "SE",
 "cardinal.S": "S",
 "cardinal.SW": "SW",
 "cardinal.W": "W",
 "cardinal.NW": "NW",

 // Search Drawer
 "search.title": "Search & Go-To",
 "search.close_title": "Close Search",
 "search.tab_objects": "Objects",
 "search.tab_favorites": "Favorites",
 "search.tab_events": "Events",
 "search.placeholder": "Sirius, Dog Star, M31, Orion...",
 "search.show_hidden": "Show objects not currently visible",
 "search.show_hidden_events": "Show events not visible from active location",
 "search.span_1d": "1 day",
 "search.span_30d": "±30 days",
 "search.span_90d": "±90 days",
 "search.span_365d": "1 year",
 "search.span_custom": "Custom range",
 "search.reset_date_title": "Reset date to displayed sky time",
 "search.no_results": "No matching objects found.",
 "search.no_favorites": "No favorite objects yet. Tap ☆ Favorite on any object to save it here.",
 "search.no_events": "No celestial events in this time range.",

 // Info Sheet
 "info.drag_title": "Drag to move",
 "info.resize_title": "Drag corner to resize",
 "info.vis_details": "Annual Visibility Window (Daylight + Light Settings)",
 "info.calculating": "Calculating...",
 "info.legend_lp": "Visible (Current LP)",
 "info.legend_dark": "Visible Only Without LP (Dark Sky)",
 "info.legend_off": "Above Horizon, Not Visible (Daylight / Too Faint)",
 "info.export_csv": "⬇ Export CSV",
 "info.export_json": "⬇ Export JSON",
 "info.export_png": "⬇ Export PNG",
 "info.vis_footnote": "Centered on local midnight (12h–00h–12h). Models continuous daylight/twilight intensity, solar glare, and your active location's light settings; weather may affect actual visibility. Hover or tap the chart to inspect windows, right-click/long-tap to save, or use the Export buttons.",
 "info.jump_event_time": "Jump to Event Time",
 "info.jump_event_loc": "Jump to Time & Location",
 "info.pin": "Pin Object",
 "info.unpin": "Unpin Object",
 "info.follow": "Follow",
 "info.following": "Following",
 "info.favorite": "☆ Favorite",
 "info.favorited": "★ Favorited",
 "info.observed": "✓ Observed",
 "info.mark_observed": "✓ Mark Observed",
 "info.find_windows": "Find Windows",
 "info.find_windows_title": "Find upcoming observing windows",
 "info.ask_kin": "Ask Kin",
 "info.remind": "Remind",
 "info.wikipedia": "Wikipedia ↗",
 "info.simbad": "SIMBAD ↗",
 "info.visible_now": "Visible Now",
 "info.below_horizon": "Below Horizon",
 "info.too_faint": "Too Faint / Glare",
 "info.also_known_as": "Also known as: {names}",
 "info.mag": "Magnitude",
 "info.alt_az": "Alt / Az",
 "info.constellation": "Constellation",
 "info.distance": "Distance",
 "info.size": "Angular Size",
 "info.spectral": "Spectral Type",
 "info.phase": "Phase",
 "info.rise_set": "Rise / Set",
 "info.transit": "Transit",
 "info.type": "Type",
 // Settings & Location Drawer
 "cfg.title": "Settings & Location",
 "cfg.help_title": "Help & Astronomy Guide",
 "cfg.tab_settings": "Settings",
 "cfg.tab_location": "Location",
 "cfg.card_language": "Language & Names",
 "cfg.language_label": "Interface Language",
 "cfg.language_auto": "Auto (Browser default — {resolved})",
 "cfg.constellation_names_label": "Constellation Names",
 "cfg.const_names_local": "Current Language (Latin fallback)",
 "cfg.const_names_latin": "Latin (IAU Standard)",
 "cfg.lang_status_bundled": "Bundled (always available offline).",
 "cfg.lang_status_cached": "Downloaded & cached locally ({size}).",
 "cfg.lang_status_downloading": "Downloading {lang} language pack...",
 "cfg.lang_download_all": "Download All Languages",
 "cfg.lang_downloading_all": "Downloading languages ({done}/{total})...",
 "cfg.lang_all_installed": "All {count} language packs are installed.",
 "cfg.lang_installed_summary": {
 one: "{count} language pack installed locally.",
 other: "{count} language packs installed locally."
 },
 "cfg.lang_clear_cache": "Remove Downloaded Languages",
 "cfg.lang_toast_applied": "Language switched to {lang}.",
 "cfg.lang_toast_downloaded": "{lang} language pack downloaded.",
 "cfg.lang_toast_failed": "Could not load {lang} language pack: {error}",

 "cfg.card_optics": "Light Pollution, Weather & Optics",
 "cfg.bortle_scale": "Bortle Scale:",
 "cfg.mag_filter": "Magnitude Filter:",
 "cfg.mag_auto": "Auto",
 "cfg.optics_mode": "Optics / Exposure Mode",
 "cfg.reticle": "Eyepiece Reticle",
 "cfg.tog_lp": "Light Pollution",
 "cfg.tog_daylight": "Daylight & Twilight",
 "cfg.tog_weather": "Weather (1940–+16d)",
 "cfg.card_tz": "Display Timezone",
 "cfg.tz_interface": "Interface Timezone",
 "cfg.tz_custom_ph": "e.g. UTC-03:00 or +05:30",
 "cfg.card_layers": "Sky Layers, Events & Pins",
 "cfg.tog_const": "Constellation Lines",
 "cfg.tog_const_lbl": "Constellation Labels",
 "cfg.tog_star_lbl": "Star Labels",
 "cfg.tog_dsos": "Deep-Sky Objects",
 "cfg.tog_mw": "Milky Way Band",
 "cfg.tog_horizon": "Ground Horizon",
 "cfg.tog_sun": "Show Sun",
 "cfg.tog_moon": "Show Moon",
 "cfg.tog_planets": "Show Planets",
 "cfg.tog_events": "Show Events on Map",
 "cfg.tog_event_anim": "Event Animations",
 "cfg.tog_ui_anim": "Interface Animations",
 "cfg.tog_pinned": "Pinned Markers",
 "cfg.tog_altaz": "Alt / Az Grid",
 "cfg.tog_eq": "Equatorial RA / Dec Grid",
 "cfg.tog_ecliptic": "Ecliptic & Galactic Lines",
 "cfg.max_pinned": "Max Pinned Objects:",
 "cfg.card_kin": "Kin Companion (Optional)",
 "cfg.kin_checking": "Checking attached Kins...",
 "cfg.card_events": "Dynamic Celestial Events",
 "cfg.events_age": "Auto-refresh (days):",
 "cfg.events_update_now": "Update Events Now",
 "cfg.events_updating_btn": "Updating...",
 "cfg.events_auto_refresh": "Auto-refresh events when online",
 "cfg.card_packs": "Offline Data Packs (Sky & Cities)",
 "cfg.card_catalogs": "Included Astronomy Catalogs",
 "cfg.packs_verify_btn": "Verify / Download Pack",
 "cfg.packs_confirm_delete": "Confirm Delete",
 "cfg.catalog_stars": "Stars (HYG v4.1)",
 "cfg.catalog_dsos": "Deep-Sky Objects",
 "cfg.catalog_cities": "Global Cities",
 "cfg.catalog_trivia": "Trivia Notes",
 "cfg.card_backup": "Backup & Restore Data",
 "cfg.backup_desc": "Export or restore JSON backups across Stargazer editions. Unsupported categories are ignored on import.",
 "cfg.backup_export": "⬇ Export Backup JSON",
 "cfg.backup_import": "⬆ Import Backup JSON",
 "cfg.card_support": "About & Support",
 "cfg.support_desc": "Found a bug or have a suggestion? Report it on GitHub.",
 "cfg.report_bug": "Report a Bug ↗",
 "chart.legend_visible_lp": "Visible (B{bortle} • {equip}{mag})",
 "chart.pop_with_bortle": "With B{bortle}: {ranges}",
 "chart.pop_dark_sky": "Dark Sky (No LP): {ranges}",
 "chart.not_visible": "Not visible",
 "chart.png_visible_lp": "Visible (Current LP)",
 "chart.png_no_lp": "No LP (Dark Sky)",
 "chart.png_horizon": "Horizon / Daylight",
 "chart.export_saved": "Visibility {ext} saved!",
 "chart.export_error": "Could not export chart image.",
 "chart.export_unavailable": "File save was cancelled or unavailable on this device.",
 "chart.error": "Visibility chart error: {err}",
 "help.tip_prefix": "Tip: ",
 "help.no_glossary_matches": "No glossary terms match your search.",
 "help.created_by": "Created By",
 "help.references_title": "Databases, APIs & Scientific References",
 "help.used_for": "Used for: ",
 "planner.scanning_watchlists": "Scanning {count} saved watchlists...",
 "planner.fetching_forecasts": "Fetching 16-day forecasts per location",
 "planner.checking_item": "Checking {idx}/{total}: {title}",
 "toast.filters_enabled": "Sky filters enabled (Weather, Daylight, Light Pollution)",
 "toast.filters_disabled": "Sky filters disabled (Clear Dark Sky)",
 "toast.optics_long_exposure": "Long Exposure Mode (+5.2 mag)",
 "toast.optics_amateur": "Binoculars / Scope Mode (+3.2 mag)",
 "toast.optics_naked_eye": "Naked Eye Mode",
 "toast.no_default_loc": "No Default Location set. Open Location & Presets to set one.",
 "toast.snapped_home": "Snapped to Home",
 "toast.tz_set": "Timezone set to {tz}",
 "toast.tz_invalid": "Invalid offset. Use e.g. UTC-03:00, +05:30, or UTC.",
 "toast.following": "Following {name}",
 "toast.pinned": "Pinned {name}",
 "toast.unpinned": "Unpinned {name}",
 "toast.pin_limit": "Pinned limit ({max}) reached. Unpin an item or raise the limit.",
 "toast.no_pins_clear": "No pinned markers to clear.",
 "toast.clear_pins_title": "Clear All Pinned Markers",
 "toast.clear_pins_msg": "Remove all {count} pinned markers?",
 "toast.clear_pins_btn": "Clear All",
 "toast.cleared_pins": "Cleared all pinned markers.",
 "toast.fav_added": "Added {name} to favorites.",
 "toast.fav_removed": "Removed {name} from favorites.",
 "toast.obs_added": "Logged {name} as observed.",
 "toast.obs_removed": "Removed {name} from observed log.",
 "toast.jumped_to": "Jumped to {name}",
 "toast.invalid_coords": "Enter valid Lat (-90..90) and Lon (-180..180)",
 "toast.clear_default_title": "Clear Default Location",
 "toast.clear_default_msg": "Clear \"{name}\" as your Default Location?",
 "toast.clear_default_btn": "Clear",
 "toast.default_cleared": "Default location cleared.",
 "toast.default_lights_saved": "Saved Default Location light settings.",
 "toast.preset_limit": "Preset limit ({max}) reached. Delete one first.",
 "toast.preset_saved": "Saved preset \"{name}\"",
 "toast.export_copied": "Copied export to clipboard!",
 "toast.export_copy_manual": "Select text and press Ctrl/Cmd+C to copy.",
 "toast.events_updating": "Updating events from USNO & COBS...",
 "toast.events_updated": "Celestial events database updated!",
 "toast.events_failed": "Events update failed: {err}",
 "toast.packs_delete_title": "Delete Offline Data Packs",
 "toast.packs_delete_msg": "Delete downloaded star, DSO, city, and trivia packs? Core offline data stays available and you can re-download anytime.",
 "toast.packs_delete_btn": "Delete Packs",
 "toast.packs_deleting": "Deleting offline data packs...",
 "toast.packs_deleted": "Offline data packs deleted.",
 "toast.delete_failed": "Delete failed: {err}",
 "toast.weather_unavailable": "Weather fetch unavailable: {err}",
 "toast.storage_read_unavailable": "Storage read still unavailable. Try again shortly.",
 "toast.lang_clear_failed": "Could not clear language packs",
 "app.title": "Stargazer — 3D Star Map & Planetarium",
 "svg.sky_dome.aria": "3D Sky Dome with Horizon, Compass, Zenith, and Field of View",
 "svg.sky_dome.zenith": "Zenith (90° overhead)",
 "svg.sky_dome.fov": "Field of View",
 "svg.sky_dome.zoom": "(Zoom in / out)",
 "svg.sky_dome.you": "You",
 "svg.sky_dome.horizon": "S  •  Horizon (0°)",
 "svg.coords_mag.aria": "Altitude and Azimuth diagram alongside Apparent Magnitude brightness scale",
 "svg.coords_mag.alt_az": "Altitude & Azimuth",
 "svg.coords_mag.star": "Star",
 "svg.coords_mag.alt": "Alt",
 "svg.coords_mag.az_axis": "Az: 0° N → 90° E → 180° S",
 "svg.coords_mag.app_mag": "Apparent Magnitude",
 "svg.coords_mag.brighter": "← BRIGHTER",
 "svg.coords_mag.fainter": "FAINTER →",
 "svg.coords_mag.eye_limit": "Eye limit",
 "svg.coords_mag.scope": "Scope",
 "svg.coords_mag.lower_brighter": "Lower number = Brighter",
 "svg.coords_mag.step_dimmer": "Each +1 step is ~2.5× dimmer",
 "svg.bortle.aria": "Bortle Light Pollution Classes 1, 5, and 9 compared with Eyepiece Reticles",
 "svg.bortle.title": "Bortle Light Pollution",
 "svg.bortle.b1": "Bortle 1",
 "svg.bortle.b1_sub": "Dark Reserve",
 "svg.bortle.b5": "Bortle 5",
 "svg.bortle.b5_sub": "Suburban",
 "svg.bortle.b9": "Bortle 9",
 "svg.bortle.b9_sub": "Inner City",
 "svg.bortle.reticles": "Eyepiece Reticles",
 "svg.bortle.reticles_sub": "6.5° Bino • 1.5° Wide • 0.5° High",
 "svg.vis.aria": "Annotated Annual Visibility Window heatmap chart",
 "svg.vis.title": "Annual Visibility Window (Jan – Dec)",
 "svg.vis.centered": "Centered on Local Midnight (00h)",
 "svg.vis.leg_now": "Visible Now",
 "svg.vis.leg_now_sub": "(Current LP)",
 "svg.vis.leg_dark": "Dark Sky Only",
 "svg.vis.leg_dark_sub": "(Lower Bortle)",
 "svg.vis.leg_off": "Daylight /",
 "svg.vis.leg_off_sub": "Too Faint",
 "svg.eclipse.aria": "Alignment of Solar Eclipse, Lunar Eclipse, and Planetary Opposition",
 "svg.eclipse.title": "Sun – Earth – Moon & Outer Planet Alignments",
 "svg.eclipse.earth": "Earth",
 "svg.eclipse.solar": "Solar Eclipse",
 "svg.eclipse.new_moon": "(New Moon)",
 "svg.eclipse.lunar": "Lunar Eclipse",
 "svg.eclipse.full_moon": "(Full Moon)",
 "svg.eclipse.opposition": "Opposition",
 "svg.eclipse.closest": "Closest & Up",
 "svg.eclipse.all_night": "All Night",
 "svg.planner.aria": "How Visibility Planner evaluates targets and conditions to find observing windows, jump the sky dome, or export calendar files",
 "svg.planner.title": "Visibility Planner Workflow",
 "svg.planner.c1": "1. Conditions",
 "svg.planner.c1_1": "• 1–10 Targets",
 "svg.planner.c1_2": "• Events or Count",
 "svg.planner.c1_3": "• Location & Optics",
 "svg.planner.c1_4": "• Region & Time Win",
 "svg.planner.c2": "2. Scan Engine",
 "svg.planner.c2_1": "• Feasibility Check",
 "svg.planner.c2_2": "• Bortle & Twilight",
 "svg.planner.c2_3": "• Weather Forecast",
 "svg.planner.c2_4": "• 30d–365d Horizon",
 "svg.planner.c3": "3. Observe",
 "svg.planner.c3_1": "• Up to 10 Windows",
 "svg.planner.c3_2": "→ Jump to Sky",
 "svg.planner.c3_3": "• Export .ics Alert",
 "svg.planner.c3_4": "• Saved Watchlists",
 "svg.planner.footer": "Open anytime via ✦ Planner or Find Windows on any Info Sheet",
 "svg.kin.aria": "How Kin Companion connects your 3D Sky Dome, In-App Chat, and Main Kindroid Chat",
 "svg.kin.title": "How Kin Companion Works Together",
 "svg.kin.c1": "3D Sky Dome",
 "svg.kin.c1_1": "• Live view & FoV",
 "svg.kin.c1_2": "• Info Sheets",
 "svg.kin.c1_3": "• Observing Log",
 "svg.kin.c1_4": "↩ Undo Chips",
 "svg.kin.c2": "In-App Kins",
 "svg.kin.c2_1": "• Topic Subchats",
 "svg.kin.c2_2": "• Floating Bubbles",
 "svg.kin.c2_3": "• Live Map Control",
 "svg.kin.c2_4": "• Sky Reminders",
 "svg.kin.c3": "Main Chat",
 "svg.kin.c3_1": "• Memory Sync",
 "svg.kin.c3_2": "• Sky Reminders",
 "svg.kin.c3_3": "• Sky Reports",
 "svg.kin.c3_4": "• Map Highlights",
 "svg.kin.footer": "Optional: toggle anytime in Settings → Kin Companion",
 "info.catalog_fallback": "{name} ({meta}) plotted from offline astronomy catalogs.",
 "info.celestial_object": "celestial object",
 "ui.are_you_sure": "Are you sure?",
 "ui.drag_to_move": "Drag to move",
 "ui.drag_to_resize": "Drag corner to resize",
 "ui.loading": "Loading…",
 "ui.days": "Days",
 "modal.download_unavailable": "Download Unavailable — {filename}",
 "status.pack_sync_failed": "Pack sync failed: {err}",
 "toast.storage_restored": "Saved data restored — auto-save re-enabled.",
 "toast.settings_read_failed": "Settings read failed on load — saving paused. Tap the top warning to retry.",
 "toast.log_read_failed": "Observing log read failed on load — saving paused. Tap the top warning to retry.",
 "search.fav_page": "Page {cur} / {total} ({count} favorites)",
 "guide.unpin_aria": "Unpin {name}",
 "guide.unpinned_toast": "Unpinned {name}.",
 "events.filter_from": "Anchor / From date",
 "events.filter_to": "To date",
 "help.select_chapter_aria": "Select help chapter",
 "help.chapters_aria": "Help chapters",
 "help.resize_aria": "Resize help window",
 "planner.capture_view_title": "Capture current map view",
 "planner.aria_label": "Visibility Planner and Watchlists",
 "kin.resize_aria": "Resize Companion",
 "kin.summary_paused": "Summary sync paused: {err}",
 "kin.copy_unavailable": "Copy unavailable in this browser.",
 "kin.deleting_msg": "Deleting message...",
 "kin.msg_deleted": "Message deleted.",
 "kin.reply_failed": "{name} reply failed: {err}",
 "kin.max_detached": "Maximum of {max} detached chats reached. Reattach one first.",
 "kin.export_preparing": "Preparing chat export...",
 "kin.export_none": "No chats found to export.",
 "kin.export_done": "Exported {filename}",
 "kin.export_failed": "Export failed: {err}",
 "kin.save_opts_failed": "Could not save options: {err}",
 "kin.ai_reset_done": "{name} reset to defaults.",
 "kin.clear_failed": "Clear failed: {err}",
 "kin.rem_cancel_none": "No matching reminder found to cancel.",
 "kin.rem_cancelled": "Cancelled reminder: {title}",
 "kin.rem_limit": "Reminder limit (100) reached.",
 "kin.rem_scheduled": "Scheduled reminder: {title}",
 "kin.rem_scheduled_note": "Scheduled reminder: {title} (Note: {note})",
 "kin.rem_sort_toggle": "Toggle sort order",
 "kin.rem_failed": "Failed: {err}",
 "kin.rem_invalid_date": "Choose a valid future date.",
 "debug.reset_title": "Reset AI Rate Limiter",
 "debug.reset_msg": "Clear all sliding-window AI call counters and reset the circuit breaker?",
 "debug.reset_confirm": "Reset All",
 "debug.reset_done": "AI counters & breaker reset!",
 "debug.rate_limits": "Rate Limit Caps",
 "debug.all_categories": "All categories ({count})",
 "cfg.card_updates": "Offline Edition Updates",
 "cfg.update_auto": "Automatically check for updates",
 "cfg.update_interval": "Check every (days):",
 "cfg.update_show_modal": "Show popup when an update is available",
 "cfg.update_check_now": "Check Now",
 "cfg.update_download": "Download Update",
 "cfg.update_download_raw": "Open Raw Link ↗",
 "cfg.update_checking": "Checking GitHub for updates...",
 "cfg.update_current": "Current build: {date} ({commit})",
 "cfg.update_up_to_date": "You are up to date (last checked {checked}).",
 "cfg.update_available": "Update available: {date} ({commit}).",
 "cfg.update_never_checked": "Not checked yet.",
 "cfg.update_failed": "Update check failed: {error}",
 "cfg.update_downloading": "Downloading stargazer.html...",
 "cfg.update_modal_title": "Update Available",
 "cfg.update_modal_body": "A newer offline build of Stargazer is available on GitHub ({remoteDate}). Your current build is from {localDate}.",
 "cfg.update_dont_show": "Don't show this popup again",
 "cfg.update_later": "Later",

 // Location Tab
 "loc.card_default": "Default Location (Home)",
 "loc.no_default": "No default location set yet.",
 "loc.always_default": "Always open app at Default Location",
 "loc.set_default": "Set Active as Default",
 "loc.edit_default_light": "Edit Default Lights",
 "loc.clear_default": "Clear Default",
 "loc.save_default_light": "Save Default Settings",
 "loc.card_search": "Search Global Cities",
 "loc.search_ph": "Type 3+ chars (city, state, country) or 2-letter ISO...",
 "loc.lat": "Lat (°)",
 "loc.lon": "Lon (°)",
 "loc.card_presets": "Saved Presets (with Light Settings)",
 "loc.preset_ph": "Preset name (optional)",
 "loc.save_preset": "Save Preset",

 // Observing Guide Drawer
 "guide.title": "Observing Guide",
 "guide.tab_tonight": "Tonight's Best",
 "guide.tab_pinned": "Pinned",
 "guide.tab_log": "My Log",
 "guide.max_pinned": "Max Pinned:",
 "guide.clear_all": "Clear All",
 "guide.no_pinned": "No pinned objects yet. Pin any object from its info sheet to track it on the sky map.",
 // Modals
 "modal.confirm_title": "Confirm",
 "modal.export_title": "Export Preview",
 "modal.export_copy": "Copy to clipboard",
 "modal.import_title": "Import Backup JSON",
 "modal.import_choose": "Choose JSON File",
 "modal.import_apply": "Restore Backup",

 // Help UI
 "help.title": "Help & Astronomy Guide",
 "help.search_ph": "Search guide & glossary...",
 "help.prev": "← Prev",
 "help.next": "Next →",
 "help.no_matches": "No matching topics or glossary terms.",

 // Dynamic Counts & Plurals
 "count.stars": { one: "{count} star", other: "{count} stars" },
 "count.dsos": { one: "{count} DSO", other: "{count} DSOs" },
 "count.cities": { one: "{count} city", other: "{count} cities" },
 "count.eclipses": { one: "{count} eclipse", other: "{count} eclipses" },
 "count.comets": { one: "{count} comet", other: "{count} comets" },
 "count.objects": { one: "{count} object", other: "{count} objects" },
 "count.windows": { one: "{count} window", other: "{count} windows" },

 // Dynamic Status / Weather / Events
 "status.loading_catalogs": "Loading catalogs...",
 "status.loading_language": "Loading {lang}...",
 "status.pack_installed": "Installed ({stars}, {dsos}, {cities}) — 4-point SHA-256 verified",
 "status.pack_core": "Core offline bundle active ({stars}, {dsos}, {cities}).",
 "status.manifest_remote": "Validation Mode: Remote Manifest ({url})",
 "status.manifest_local": "Validation Mode: Local Bundled Manifest (tamper-hardened default)",
 "status.events_updated": "Updated {date} ({eclipses}, {comets}).",
 "weather.off": "Weather simulation is off (100% offline).",
 "info.overcast": "Overcast",
 "info.circumpolar": "Circumpolar",
 "info.never_rises": "Never Rises",
 "info.parallax": "Parallax",
 "info.redshift": "Redshift (z)",
 "search.popular_prompt": "Search stars, constellations, Messier/NGC objects, planets, or comets — or pick a popular target:",
 "moon.new": "New Moon",
 "moon.waxing_crescent": "Waxing Crescent",
 "moon.first_quarter": "First Quarter",
 "moon.waxing_gibbous": "Waxing Gibbous",
 "moon.full": "Full Moon",
 "moon.waning_gibbous": "Waning Gibbous",
 "moon.last_quarter": "Last Quarter",
 "moon.waning_crescent": "Waning Crescent",
 "sky.blood_moon": "Blood Moon (Total Eclipse)",
 "sky.moon_eclipsed": "{moon} ({pct}% eclipsed)",
 "sky.moon_penumbral": "{moon} (Penumbral Eclipse)",
 "sky.sun_eclipsed": "{sun} ({pct}% eclipsed)",
 "sky.sun_overcast": "{sun} (overcast)",
 "sky.annular_eclipse": "Annular Eclipse",
 "info.solar_system": "Solar System",
 "info.constellation_prefix": "Constellation {con}",
 "info.source": "Source: {src}",
 "info.unit_au": "AU",
 "info.unit_ly": "ly",
 "info.closest_match": "closest match",
 "info.aka": "aka",
 "info.jump_perihelion": "Jump to Perihelion",
 "info.event_time": "Event Time",
 "info.timing": "Timing",
 "info.sky_position": "Sky Position",
 "info.local_obscuration": "Local Obscuration",
 "info.eclipse_depth": "Eclipse Depth",
 "info.peak_rate": "Peak Rate / Speed",
 "info.parent_body": "Parent Body",
 "info.solar_elongation": "Solar Elongation",
 "info.earth_sun_dist": "Earth / Sun Dist",
 "info.elong_phase": "Elong. / Phase",
 "info.perihelion": "Perihelion",
 "info.not_visible_here": "Not visible here",
 "search.fav_placeholder": "Filter favorites (shows all by default)...",
 "search.events_placeholder": "Search events (Perseids, Full Moon, Eclipse, Comet)...",
 "search.no_fav_match": "No favorites matching \"{query}\".",
 "search.range_summary": "Range: {start} – {end} ({basis})",
 "search.displayed_time": "displayed time",
 "search.matches": { "one": "{count} match", "other": "{count} matches" },
 "search.active_now": "Active now",
 "search.active_comet": "Active comet",
 "search.show_hidden_btn": "Show hidden",
 "search.hidden_hint": "{name} is currently hidden ({reason}).",
 "search.no_visible_match": "No currently visible objects matching \"{query}\". Try enabling \"Show objects not currently visible\".",
 "search.no_events_loc": "No events visible from your location in this range. Toggle hidden events or widen the range.",
 "search.perihelion_date": "Perihelion {date}",
 "search.info_btn": "Info",
 "guide.sec_solar_system": "Moon & Solar System",
 "guide.sec_dso": "Top Deep-Sky Targets Right Now",
 "guide.sec_events": "Upcoming Celestial Events ({tz})",
 "guide.pct_lit": "{pct}% lit",
 "guide.dso_hint": "Wait for darker skies, lower Bortle, or switch to Binoculars / Scope to reveal DSOs.",
 "guide.unpin_title": "Unpin object",
 "guide.event_marker": "Event marker",
 "guide.fav_badge": "★ Favorite",
 "guide.obs_badge": "✓ Observed",
 "guide.log_empty": "Tap any star, planet, or nebula to add Favorites or log Observations.",
 "loc.active_prefix": "Active: {name} ({lat}°, {lon}°)",
 "loc.no_default_hint": "No default location set yet. Select your location below and tap Set Active as Default.",
 "loc.search_hint": "Type at least 3 characters (city, state/province, country) or an exact 2-letter ISO/city code.",
 "loc.lp_on": "LP On",
 "loc.lp_off": "LP Off",
 "loc.day_on": "Day On",
 "loc.day_off": "Day Off",
 "loc.wx_on": "Wx On",
 "loc.wx_off": "Wx Off",
 "loc.mag_auto_short": "Mag Auto",
 "loc.edit_preset_title": "Edit preset name & light settings",
 "loc.updated_preset": "Updated preset \"{name}\"",
 "cfg.cached_locally": "Cached locally",
 "cfg.events_offline_full": "Offline moon/meteor/planet events active. Daily sync checks USNO & COBS.",
 "cfg.vis_lp_note": "Note: Sky Light Pollution overlay is toggled Off, but chart models your location's Bortle {bortle} ({equip}) against Dark Sky.",
 "planner.title": "Visibility Planner",
 "planner.tab_finder": "Find Windows",
 "planner.tab_watchlists": "Watchlists ({count})",
 "planner.trig_obj": "Object(s) Best Visibility",
 "planner.trig_count": "Visible Objects / Events Count",
 "planner.trig_ev_peak": "Event Peak Visibility",
 "planner.trig_ev_before": "Before Event Starts",
 "planner.loc_current": "Location: Current",
 "planner.loc_default": "Location: Default (Home)",
 "planner.loc_preset": "Location: Saved preset",
 "planner.loc_custom": "Location: Custom city / coords",
 "planner.optics": "Optics / Exposure",
 "planner.scan_horizon": "Scan Horizon",
 "planner.next_days": "Next {days} days",
 "planner.max_wins": "Max Wins",
 "planner.sky_any": "Any Sky Direction",
 "planner.sky_cardinal": "Cardinal Sector",
 "planner.sky_custom": "Custom Az/Alt",
 "planner.time_window": "Local Time Window",
 "planner.time_any": "Any time",
 "planner.time_custom": "Custom hours",
 "planner.obj_ph": "Object (e.g. Saturn, M31, Sirius)",
 "planner.wl_ph": "Optional watchlist label...",
 "planner.respect_env": "Respect Light, Daylight & Weather",
 "planner.add_obj": "＋ Add object",
 "planner.find_btn": "Find Upcoming Windows",
 "planner.save_wl": "☆ Save to Watchlist",
 "planner.save_wl_changes": "Save Watchlist Changes",
 "planner.cancel_edit": "Cancel Edit",
 "planner.cur_view": "Current View",
 "planner.scan_all": "Scan All",
 "planner.saved_browser": "Saved in browser storage",
 "planner.saved_app": "Saved in app storage",
 "planner.no_watchlists": "No saved watchlists yet. Configure a query in Find Windows and click Save to Watchlist to check it anytime.",
 "planner.jump_window": "Jump to Window",
 "planner.jump": "Jump",
 "planner.found_windows": "Found {windows} in next {days} days for {title}",
 "help.close_title": "Close Help",
 "help.page_of": "Page {cur} of {total}",
 "help.matches_for": "Matches for \"{query}\" ({count})",
 "help.view_all_glossary": "View all {count} glossary matches →",
 "help.debug_title": "Debug & AI Guard",

 // v1.13.0 — Complete UI coverage
 "info.wiki_cancelled": "External links were cancelled or are unavailable in this session.",
 "ev.lunar_phase": "Lunar Phase",
 "ev.planet_highlight": "Planet Highlight",
 "ev.active_comet": "Active Comet",
 "ev.celestial_event": "Celestial Event",
 "ev.solstice": "Solstice",
 "ev.equinox": "Equinox",
 "ev.june_solstice": "June Solstice",
 "ev.december_solstice": "December Solstice",
 "ev.march_equinox": "March Equinox",
 "ev.september_equinox": "September Equinox",
 "ev.perihelion": "Perihelion",
 "ev.aphelion": "Aphelion",
 "ev.perigee": "Perigee",
 "ev.apogee": "Apogee",
 "ev.opposition": "Opposition",
 "ev.conjunction": "Conjunction",
 "ev.greatest_elongation": "Greatest Elongation",
 "ev.well_placed": "{planet}: Well placed ({deg}° from Sun)",
 "ev.near_opposition": "{planet}: Near opposition ({deg}° from Sun)",
 "ev.bright_in_sky": "{planet}: Bright in sky",
 "ev.near_opposition_night": "{planet}: Near opposition ({deg}° from Sun — up all night!)",
 "ev.sum_moon_peak": "Lunar phase ({phase}) peaking {date} UTC.",
 "ev.sum_moon_meeus": "Lunar phase ({phase}) computed from Meeus lunar ephemeris.",
 "ev.sum_season_utc": "Astronomical {season} at {date} UTC.",
 "ev.sum_season_marker": "Solar equinox/solstice marker ({season}).",
 "ev.sum_comet_active": "Active observed comet at ~mag {mag}{dist}{perihelion}.",
 "ev.sum_comet_dist": " ({dist} AU from Earth)",
 "ev.sum_comet_perihelion": ", perihelion {date}",
 "ev.sum_comet_periodic": "Periodic comet ({desig}) computed from orbital elements (~mag {mag}, nearest perihelion {date}).",
 "ev.sum_meteor": "Annual meteor shower peaking around {date} (ZHR ~{zhr}, entry velocity {speed} km/s, parent {parent}).",
 "ev.sum_planet_hi": "{planet} highlight — {note}, mag {mag}.",
 "ev.sum_eclipse_usno": "{name} on {date} UTC (USNO ephemeris).",
 "ev.sum_eclipse_node": "{name} on {date} UTC (computed from lunar node geometry).",
 "ev.sum_solar_vis": "{name} — {pct}% {kind} from your location{src}.",
 "ev.sum_solar_hidden": "{name} — not visible from active location{src}.",
 "ev.sum_lunar_total": "{name} (total Blood Moon, umbral mag {mag}) — {vis}.",
 "ev.sum_lunar_partial": "{name} ({pct}% partial umbra) — {vis}.",
 "ev.sum_lunar_penumbral": "{name} ({pct}% penumbral) — {vis}.",
 "ev.eclipse_kind_total": "total",
 "ev.eclipse_kind_annular": "annular",
 "ev.eclipse_kind_partial": "partial",
 "ev.vis_from_loc": "visible from your location",
 "ev.total_solar_eclipse": "Total Solar Eclipse",
 "ev.annular_solar_eclipse": "Annular Solar Eclipse",
 "ev.partial_solar_eclipse": "Partial Solar Eclipse",
 "ev.hybrid_solar_eclipse": "Hybrid Solar Eclipse",
 "ev.total_lunar_eclipse": "Total Lunar Eclipse",
 "ev.partial_lunar_eclipse": "Partial Lunar Eclipse",
 "ev.penumbral_lunar_eclipse": "Penumbral Lunar Eclipse",
 "ev.not_visible_from_loc": "Not visible from location",
 "ev.below_horizon_eclipse": "Below horizon during eclipse",
 "ev.moon_above_horizon": "Moon Above Horizon",
 "ev.active_radiant": "Active Radiant",
 "ev.daylight_glare": "Daylight Glare",
 "ev.overcast": "Overcast",
 "ev.radiant_rises": "Radiant Rises",
 "ev.never_rises_lat": "Never rises at latitude",
 "status.repairing_files": "Repairing {count} offline data file(s)...",
 "status.checking_bundle": "Checking & syncing offline sky bundle...",
 "status.kin_highlight": "Kin Highlight: {name}",
 "cfg.kin_enable": "Enable Kin Companion (Chat & Reminders)",
 "cfg.events_hybrid": "Hybrid offline + USNO eclipses & COBS comets.",
 "cfg.pack_custom_url": "Use custom base URL (remote manifest)",
 "cfg.pack_delete_btn": "Delete Pack",
 "cfg.pack_delete_confirm": "Delete all cached offline star, DSO & city packs?",
 "cfg.def_bortle": "Default Bortle:",
 "cfg.def_mag": "Default Mag Filter:",
 "cfg.cities_heading": "Search Global Cities ({count})",
 "backup.desc": "Export or restore JSON backups across Stargazer editions. Unsupported categories are ignored on import.",
 "backup.settings": "Settings & Presets",
 "backup.log": "Log, Favs & Pins",
 "backup.watchlists": "Watchlists",
 "backup.kin_opts": "Kin Options",
 "backup.reminders": "Sky Reminders",
 "backup.chats": "Kin Chat Logs",
 "backup.import_hint": "Choose a backup file or paste Stargazer backup JSON below:",
 "backup.export_unavailable": "File download is unavailable here. Copy the exported data below:",
 "backup.select_one": "Select at least one category to export.",
 "backup.exported": "Backup exported.",
 "backup.restored": "Backup restored successfully.",
 "ui.confirm": "Confirm",
 "ui.cancel": "Cancel",
 "preset.updated": "Updated preset \"{name}\"",
 "preset.delete_title": "Delete Preset",
 "preset.deleted": "Deleted preset \"{name}\".",
 "planner.optics_naked_eye": "Naked Eye",
 "planner.optics_amateur": "Binoculars / Scope",
 "planner.optics_long_exposure": "Long Exposure",
 "planner.use_light_wx": "Use Light & Weather Filters",
 "planner.match_all": "All objects",
 "planner.match_any": "Any object",
 "planner.match_at_least": "At least K",
 "planner.cat_any": "Objects or Events",
 "planner.cat_planets": "Planets",
 "planner.cat_dsos": "Deep-Sky Objects",
 "planner.cat_events": "Celestial Events",
 "planner.lead_min": "Lead (min):",
 "planner.direction": "Direction",
 "planner.az_min": "Az min (°)",
 "planner.az_max": "Az max (°)",
 "planner.min_alt": "Min Alt (°)",
 "planner.ev_placeholder": "Event (e.g. Perseids, Eclipse, Full Moon)...",
 "planner.loc_placeholder": "Type city/country or lat, lon...",
 "planner.max_10_obj": "Maximum 10 objects allowed.",
 "planner.captured_view": "Captured current sky view bounds.",
 "planner.removed_item": "Removed watchlist item.",
 "planner.saved_item": "Saved \"{title}\" to Watchlists.",
 "planner.scanned_toast": "Watchlists scanned.",
 "planner.clear_title": "Clear Watchlists",
 "planner.clear_msg": "Delete all {count} saved watchlist queries?",
 "planner.clear_all": "Clear All",
 "planner.ics_export": "📅 .ics",
 "planner.scanning": "Scanning observing windows...",
 "planner.no_windows": "No qualifying observing windows found in this scan horizon.",
 "planner.close_title": "Close Planner",
 "planner.resize_title": "Resize Visibility Planner",
 "planner.start": "Start",
 "planner.end": "End",
 "planner.peak_at": "Peak ~{time}",
 "planner.scan_now": "Scan Now",
 "planner.edit": "Edit",
 "planner.not_scanned": "Not scanned yet",
 "planner.next_win": "Next: {when}",
 "planner.no_win_days": "No window in next {days}d",
 "planner.filters_off": "Filters off",
 "planner.clouds_forecast": "{pct}% clouds (forecast)",
 "planner.clear_sky_16d": "Clear-sky model (beyond 16d forecast)",
 "planner.clear_sky_unavail": "Clear-sky model (forecast unavailable)",
 "planner.win_duration": "~{hours}h window",
 "planner.lead_before_start": "{min}m before start",
 "planner.ics_exported": "Calendar .ics exported!",
 "planner.jumped_window": "Jumped to Window #{idx} ({title})",
 "planner.jumped_to": "Jumped to {title}",
 "planner.weather_unavail_note": "Weather forecast unavailable — clear-sky model used; Bortle & twilight filters still applied.",
 "planner.trig_badge_obj": "Target(s)",
 "planner.trig_badge_count": "Count",
 "planner.trig_badge_ev_peak": "Event Peak",
 "planner.trig_badge_ev_before": "Before Event",
 "planner.err_no_default": "No Default (Home) location is set yet. Set one in Settings → Location.",
 "planner.err_no_preset": "No saved location presets are available. Save one in Settings → Location.",
 "planner.err_custom_loc": "Enter a valid city name or coordinates (lat, lon) for Custom location.",
 "planner.overnight_hint": "Overnight window (crosses local midnight).",
 "planner.local_hours_hint": "Local hours ({tz}).",
 "planner.loc_default_named": "Location: Default ({name})",
 "planner.obj_n_ph": "Object #{n}...",
 "planner.remove_obj": "Remove object",
 "planner.manual_coords": "Manual coordinates",
 "planner.checking_feas": "Checking feasibility & 16-day weather...",
 "planner.fetching_wx": "Fetching 16-day weather forecast...",
 "planner.scanning_days": "Scanning next {days} days...",
 "planner.wl_limit": "Watchlist limit ({max}) reached.",
 "kin.tab_messages": "Messages",
 "kin.tab_reminders": "Reminders",
 "kin.options": "Options",
 "kin.close_companion": "Close Companion",
 "kin.loading": "Loading Companion...",
 "kin.main_chat": "Main Chat",
 "kin.open_sidebar": "Open chats sidebar",
 "kin.detach": "⧉ Detach",
 "kin.export": "⬇ Export",
 "kin.this_chat": "This Chat",
 "kin.all_active_kin": "All for Active Kin",
 "kin.all_kins": "All Kins",
 "kin.txt_transcript": "TXT Transcript",
 "kin.json_data": "JSON Data",
 "kin.kin_chats_txt": "Kin Chats (TXT)",
 "kin.kin_chats_json": "Kin Chats (JSON)",
 "kin.all_kins_txt": "All Kins (TXT)",
 "kin.all_kins_json": "All Kins (JSON)",
 "kin.detached_notice": "This chat is currently detached in a floating window.",
 "kin.reattach": "↙ Reattach Chat",
 "kin.focus_window": "Focus Window",
 "kin.input_placeholder": "Ask your Kin about tonight's sky...",
 "kin.msg_placeholder": "Message {name}...",
 "kin.send": "Send",
 "kin.thinking": "Thinking…",
 "kin.chats": "Chats",
 "kin.select_delete": "Select / Delete",
 "kin.search_chats": "Search chats...",
 "kin.check_all": "Check all",
 "kin.delete_count": "Delete ({count})",
 "kin.deleting": "Deleting...",
 "kin.deleting_chats": "Deleting selected chats...",
 "kin.no_chats": "No chats yet.",
 "kin.no_chats_match": "No chats matching \"{q}\".",
 "kin.load_more": "Load more ({count} left)…",
 "kin.load_earlier": "↑ Load earlier messages ({count} more)",
 "kin.integration_opts": "Integration Options",
 "kin.assistant_opts": "{name} Options",
 "kin.personality_title": "Assistant Personality & Creativity",
 "kin.about_assistant": "About {name} & Limitations",
 "kin.personality": "Personality",
 "kin.temperature": "Temperature:",
 "kin.reset_default": "Reset to default",
 "kin.behavior": "Behavior",
 "kin.auto_actions": "Auto-apply map actions (slew, select, time, filters)",
 "kin.summaries_title": "AI Chat Memory Summaries (kin tell)",
 "kin.enable_summaries": "Enable automatic chat summaries",
 "kin.summaries_warn": "Automatic chat summarization runs in the background and uses AI credits. You can turn it off at any time above.",
 "kin.retention_title": "Chat Retention & Storage",
 "kin.max_age_30": "Max Age: 30 days",
 "kin.max_age_90": "Max Age: 90 days",
 "kin.max_age_180": "Max Age: 180 days",
 "kin.max_age_365": "Max Age: 1 year",
 "kin.custom_days": "Custom days...",
 "kin.unlimited": "Unlimited",
 "kin.max_storage_1": "Max Storage: 1 MB",
 "kin.max_storage_2": "Max Storage: 2 MB",
 "kin.max_storage_5": "Max Storage: 5 MB",
 "kin.max_storage_10": "Max Storage: 10 MB",
 "kin.custom_mb": "Custom MB...",
 "kin.unlimited_warn": "Unlimited chat retention/storage keeps all transcripts indefinitely and may increase Kindroid credit usage.",
 "kin.rem_defaults": "Reminder Defaults & History",
 "kin.deliv_soon": "Default: Within ~1h",
 "kin.deliv_now": "Default: Exact time (1-on-1)",
 "kin.deliv_memory": "Default: Memory only",
 "kin.filter_light_wx": "Filter by lights/weather",
 "kin.chat_data_export": "Chat Data & Export",
 "kin.export_all_txt": "Export All (TXT)",
 "kin.export_all_json": "Export All (JSON)",
 "kin.clear_kin_history": "Clear Kin History",
 "kin.clear_all_history": "Clear All History",
 "kin.clearing": "Clearing...",
 "kin.copy_msg": "Copy message",
 "kin.del_msg_title": "Delete Message",
 "kin.del_msg_body": "Remove this message from the chat history?",
 "kin.dismiss_err": "Dismiss error",
 "kin.retry_boost": "↻ Retry (1.5× max tokens)",
 "kin.apply_action": "▶ Apply {label}",
 "kin.undo": "↩ Undo",
 "kin.reverted": "Reverted action.",
 "kin.start_discussing": "Start discussing {title} with {name}.",
 "kin.ask_tonight": "Ask {name} what's visible tonight or to slew/search the sky.",
 "kin.detached": "Detached",
 "kin.minimize_bubble": "Minimize to edge bubble",
 "kin.reattach_win": "Reattach to Kins window",
 "kin.reset_ai_title": "Reset Assistant Defaults",
 "kin.reset_ai_body": "Reset {name} personality, temperature, and token limits back to defaults?",
 "kin.del_chats_title": "Delete Selected Chats",
 "kin.del_chats_body": "Permanently delete {count} selected chat(s) and retract any associated Kin memory summaries?",
 "kin.clear_all_title": "Clear All Kins History",
 "kin.clear_all_body": "Permanently delete all Stargazer chats across every connected Kin?",
 "kin.clear_one_title": "Clear {name} History",
 "kin.clear_one_body": "Delete all object/event chats and clear Main Chat messages for {name}?",
 "kin.rem_no_kins": "Connect at least one Kin in Kindroid Apps settings to create and receive proactive Sky Reminders.",
 "kin.rem_create": "＋ Create new reminder...",
 "kin.rem_hide_form": "− Hide reminder form",
 "kin.rem_new_title": "New Sky Reminder",
 "kin.rem_edit_title": "Edit Sky Reminder",
 "kin.rem_collapse": "Collapse",
 "kin.rem_target_kin": "Target Kin:",
 "kin.rem_save": "Save Reminder & Schedule",
 "kin.rem_update": "Update Reminder",
 "kin.rem_show_all": "Show all reminders",
 "kin.rem_active": "Active",
 "kin.rem_expired": "Expired",
 "kin.rem_clear_expired": "Clear Expired",
 "kin.rem_clear_all": "Clear All",
 "kin.rem_clearing": "Clearing reminders…",
 "kin.rem_clearing_exp": "Clearing expired reminders…",
 "kin.rem_group_warn": "Group chats only support 'Reach out soon' or 'Memory only'.",
 "kin.rem_now_warn": "Kindroid limits '--reach-out now' to 12/day per account and honors quiet hours.",
 "kin.rem_feas_title": "Feasibility Warning",
 "kin.rem_feas_save": "Save anyway",
 "kin.rem_max_reached": "Maximum of {max} reminders reached.",
 "kin.rem_showing_all": "Showing all Kins' reminders",
 "kin.rem_filtered_to": "Filtered to {name}",
 "kin.rem_showing_kins": "Showing all Kins",
 "kin.rem_syncing": "Syncing…",
 "kin.rem_paused": "Paused",
 "kin.rem_scanning": "Scanning",
 "kin.rem_next": "Next:",
 "kin.rem_loc": "Loc:",
 "kin.rem_active_loc": "Active Location",
 "kin.rem_window": "Window:",
 "kin.rem_auto_del": "Auto-deletes in {days} day(s)",
 "kin.rem_del_title": "Delete Reminder",
 "kin.rem_del_body": "Delete reminder \"{title}\"?",
 "kin.rem_reactivate": "↻ Reactivate",
 "kin.rem_pause": "Pause",
 "kin.rem_enable": "Enable",
 "kin.rem_prev": "◀ Prev",
 "kin.rem_next_page": "Next ▶",
 "kin.rem_page_of": "Page {page} / {total} ({count})",
 "kin.rem_sort_asc": "↑ Asc",
 "kin.rem_sort_desc": "↓ Desc",
 "kin.rem_empty_active": "No active reminders yet.",
 "kin.rem_empty_expired": "No expired reminders.",
 "kin.back": "← Back",
 "kin.done": "Done",
 "kin.retry": "Retry",
 "kin.today": "Today",
 "kin.yesterday": "Yesterday",
 "kin.you": "You",
 "kin.error": "Error",
 "kin.failed": "Failed",
 "kin.empty": "Empty",
 "kin.your_kins": "Your Kins",
 "kin.ai_assistants": "AI Assistants",
 "kin.ask_name_ph": "Ask {name} about tonight's sky...",
 "kin.standalone_disabled": "Standalone mode: Companion disabled outside Kindroid.",
 "kin.opted_out": "Opted out by user.",
 "kin.assistants_ready": "Sky Assistant & Sky Expert ready (no Kins attached yet — connect a Kin in Apps settings for Kin chat & reminders).",
 "kin.connected_kins": "Connected to {count} Kin(s) ({names}) + Sky Assistant & Sky Expert.",
 "kin.opt_sum_model": "Summary model",
 "kin.opt_flash_noreason": "Disable reasoning on kin/flash (faster / cheaper)",
 "kin.opt_max_tokens": "Max tokens (500–16000)",
 "kin.opt_disable_reason": "Disable reasoning (faster / cheaper)",
 "kin.rem_deliv_soon": "Reach out soon (within ~1h of set time)",
 "kin.rem_deliv_now": "Exact time (1-on-1 only)",
 "kin.rem_deliv_memory": "Memory only (no proactive message)",
 "kin.rem_rec_once": "Once",
 "kin.rem_rec_count": "Fixed count (N times)",
 "kin.rem_rec_until": "Until date",
 "kin.rem_rec_forever": "Until disabled",
 "kin.rem_sort_next": "Sort: Next run",
 "kin.rem_sort_last": "Sort: Last run",
 "kin.rem_sort_recent": "Sort: Recently added",
 "kin.rem_main_chat": "1-on-1 Main Chat ({name})",
 "kin.rem_main_chat_short": "1-on-1 Main Chat",
 "kin.rem_group_chat": "Group: {name}",
 "kin.rem_run_once": "Run once more",
 "kin.rem_run_count": "Run N more times",
 "kin.rem_run_until": "Run until date",
 "debug.clear": "Clear",
 "debug.empty": "No debug entries recorded yet.",
 "ai.sky_assistant_name": "Sky Assistant",
 "ai.sky_expert_name": "Sky Expert",
 "ai.sky_assistant_intro": "Hi! I'm Sky Assistant — a lightweight astronomy guide designed to use fewer credits than chatting with a Kindroid Kin (and fewer than Sky Expert). Because I'm a built-in assistant rather than a full Kin, my personality can't be customized as deeply and I don't have access to your Kindroid chat memory. Ask me what's up tonight, or have me slew the dome!",
 "ai.sky_assistant_about": "Sky Assistant uses significantly fewer credits than chatting with a Kindroid Kin, making it ideal for quick sky checks, object lookups, and map controls. Sky Expert uses more credits than Sky Assistant in exchange for handling deeper, more complex astronomy questions. Unlike a Kindroid Kin, built-in assistants have lighter personality customization and do not access Kindroid chat memory or proactive Kin reminders.",
 "ai.sky_expert_intro": "Hello! I'm Sky Expert — a deeper astronomy companion built for trickier observing plans, astrophysics questions, and multi-target sessions. I use fewer credits than chatting with a Kindroid Kin, though more than Sky Assistant in exchange for stronger reasoning. Unlike a full Kin, my personality can't be customized as deeply and I don't have access to your Kindroid chat memory.",
 "ai.sky_expert_about": "Sky Expert uses fewer credits than chatting with a Kindroid Kin, while using more credits than Sky Assistant so it can tackle more complex astronomy questions, observing strategy, and detailed explanations. Unlike a Kindroid Kin, built-in assistants have lighter personality customization and do not access Kindroid chat memory or proactive Kin reminders.",
 "backup.exporting": "Exporting...",
 "backup.export_in_progress": "Data export in progress, please wait...",
 "backup.restoring": "Restoring...",
 "backup.restore_in_progress": "Restoring backup, please wait...",
 "backup.export_canceled": "Export canceled.",
 "backup.export_ready_copy": "Export ready — copy from the preview dialog.",
 "backup.export_failed": "Export failed: {msg}",
 "backup.file_read_failed": "File read failed: {msg}",
 "backup.choose_or_paste": "Choose a JSON file or paste backup JSON first.",
 "backup.restore_title": "Restore Backup",
 "backup.restore_confirm": "Restore",
 "backup.restore_line": "Restore: {items}.",
 "backup.ignored_line": "Ignored in this edition: {items}.",
 "backup.replace_standalone": "Present categories replace local data. Omitted categories stay untouched.",
 "backup.replace_kindroid": "Present categories replace local data (Kin chats merge by thread). Omitted categories stay untouched.",
 "backup.restored_skipped": "Restored ({count} unsupported skipped).",
 "backup.restore_failed": "Restore failed: {msg}",
 "backup.err_not_object": "Backup must be a JSON object.",
 "backup.err_not_stargazer": "Not a Stargazer backup file.",
 "backup.err_unsupported_only": "This backup only contains categories unsupported in this edition.",
 "backup.err_no_data": "Backup contains no recognized Stargazer data.",
 "chart.loading_cache": "Loading cached chart...",
 "chart.loaded_cache": "Loaded from cache",
 "chart.calc_pct": "Calculating annual visibility ({pct}%)...",
 "chart.next_day": "(next day)",
 "chart.status_0": "Below horizon or solar glare",
 "chart.status_1": "Above horizon, too faint / bright sky",
 "chart.status_2": "Visible only without Light Pollution",
 "chart.status_3": "Visible with current light settings",
 "debug.back_help": "← Back to Help",
 "debug.refresh": "↻ Refresh",
 "debug.tab_config": "Config",
 "debug.tab_guard": "AI Guard",
 "debug.tab_logs": "Logs",
 "debug.saving": "Saving...",
 "debug.saved": "Saved!",
 "debug.save_failed": "Save failed",
 "debug.disk_logging": "Disk Debug Logging",
 "debug.enable_logging": "Enable disk debug logging",
 "debug.include_raw": "Include raw prompts & payloads",
 "debug.detail_level": "Detail Level",
 "debug.tracked_cats": "Tracked Categories",
 "debug.all": "All",
 "debug.none": "None",
 "debug.reset_breaker": "Reset Breaker",
 "debug.reset_all": "Reset Counters & Breaker",
 "debug.save_limits": "Save Limits",
 "debug.delete_all": "Delete All",
 "debug.hide": "Hide",
 "debug.inspect": "Inspect",
 "cities.hint_empty": "Type at least 3 characters (city, state/province, country) or an exact 2-letter ISO/city code.",
 "cities.hint_short": "Keep typing — enter at least 3 characters (or an exact 2-letter code like BR, JP, Bo).",
 "cities.hint_no_code": "No exact 2-letter city or ISO code for \"{query}\". Type 3+ characters for partial search.",
 "cities.hint_no_match": "No matching cities found for \"{query}\". Try another city, state/province, country, or ISO code.",
 "weather.clouds_pct": "{pct}% clouds",
 "ui.az_short": "Az",
 "ui.alt_short": "Alt",
 "ui.fov_short": "FoV",
 "ui.location_prefix": "Location",
 "ui.custom_loc": "Custom",
 "ui.apply_coords": "Apply coordinates",
 "ui.active": "Active",
 "ui.switch": "Switch",
 "ui.switched_to": "Switched to",
 "ui.home": "Home",
 "status.syncing_custom": "Syncing custom pack & remote manifest...",
 "status.default_loc_set": "Default Location set: {name}",
 "preset.name_empty": "Preset name cannot be empty.",
 "preset.edit_aria": "Edit {name}",
 "preset.delete_msg": "Delete saved location preset \"{name}\"?",
 "preset.delete_aria": "Delete {name}",
 "debug.write_failed": "Write failed",
 "debug.save_err": "Could not save debug config: {err}",
 "debug.max_files": "Max Files (5–200)",
 "debug.max_payload": "Max Payload Chars",
 "debug.standalone_hint": "Standalone mode: changes stay in memory; connect inside Kindroid to persist logs to kin files.",
 "debug.cat_hint": "Toggling a category off stops future writes only—existing logs remain until deleted or rotated.",
 "debug.ai_errors": "AI + Errors",
 "debug.global_402_open": "Global 402: OPEN ({min}m)",
 "debug.global_402_ok": "Global 402: OK",
 "debug.model_open": "{model}: OPEN ({min}m)",
 "debug.model_fails": "{model}: {count} fail(s)",
 "debug.auto_ai_global": "Auto AI Global (1h/24h)",
 "debug.interactive_global": "Interactive (1h/24h)",
 "debug.resetting": "Resetting...",
 "debug.resetting_all": "Resetting AI counters & breaker...",
 "debug.resetting_breaker": "Resetting circuit breaker...",
 "debug.reset_failed": "Reset failed",
 "debug.breaker_reset": "Breaker reset!",
 "debug.breaker_heading": "Circuit Breaker & Live Usage",
 "debug.breaker_reason": "Breaker reason: {reason}",
 "debug.caps_heading": "Global Caps (Automated vs Interactive)",
 "debug.cap_auto_1h": "Auto / 1h",
 "debug.cap_auto_24h": "Auto / 24h",
 "debug.cap_user_1h": "User / 1h",
 "debug.cap_user_24h": "User / 24h",
 "debug.thresholds_heading": "Circuit Breaker Thresholds",
 "debug.fail_streak": "Fail Streak",
 "debug.cooldown_m": "Cooldown (m)",
 "debug.cool_402_m": "402 Cool (m)",
 "debug.del_all_title": "Delete All Debug Logs",
 "debug.del_sel_title": "Delete Selected Logs",
 "debug.del_all_msg": "Permanently delete all {count} stored debug logs?",
 "debug.del_sel_msg": "Permanently delete {count} debug log file(s)?",
 "debug.del_n": "Delete {count}",
 "debug.del_count": "Delete ({count})",
 "debug.deleting": "Deleting...",
 "debug.deleting_all": "Deleting all debug logs...",
 "debug.deleting_n": "Deleting {count} debug log(s)...",
 "debug.deleting_logs": "Deleting debug logs...",
 "debug.deleted": "Deleted!",
 "debug.deleted_all": "All debug logs deleted.",
 "debug.deleted_n": "Deleted {count} debug log(s).",
 "debug.delete_failed": "Delete failed",
 "debug.unable_read_log": "Unable to read log file.",
 "kin.loading_all": "Loading Kins, chats & settings...",
 "kin.loading_panel": "Loading Kin Companion...",
 "kin.no_response": "I couldn't respond just now.",
 "kin.reply_failed_short": "{name} reply failed.",
 "kin.msg_count": "{count} msg(s)",
 "kin.opt_flash_fast": "kin/flash (Fast / Default)",
 "kin.opt_mid_qual": "kin/mid (Higher quality)",
 "kin.opt_flash_tokens": "Flash max tokens",
 "kin.opt_mid_tokens": "Mid max tokens",
 "kin.opt_inactivity": "Inactivity (min)",
 "kin.opt_ckpt_msgs": "Checkpoint msgs",
 "kin.opt_ckpt_chars": "Checkpoint chars",
 "kin.opt_ttl_hours": "TTL hours (1-168)",
 "kin.opt_max_slots": "Max summary slots per Kin (1-10)",
 "kin.not_overwritten": "{err}. Existing chat was not overwritten.",
 "kin.retry_no_loss": "{err}. Tap Retry to reload without losing saved data.",
 "kin.retrying_read": "Retrying storage read...",
 "kin.deleted_chats": "Deleted {count} chat(s).",
 "kin.clearing_all_hist": "Clearing all Kins chat history...",
 "kin.clearing_kin_hist": "Clearing {name} history...",
 "kin.cleared_all_hist": "Cleared all Kins chat history.",
 "kin.cleared_kin_hist": "Cleared {name} history.",
 "kin.rem_load_err": "Could not load reminders: {err}",
 "kin.rem_cancel_save_err": "Failed to save reminder cancellation.",
 "kin.rem_blocked": "Reminder blocked: {reason}",
 "kin.rem_not_obs": "Not observable.",
 "kin.rem_new_save_err": "Failed to save new reminder.",
 "kin.act_action": "Action",
 "kin.act_slew": "Slew sky",
 "kin.act_select": "Select {q}",
 "kin.act_select_obj": "Select object",
 "kin.act_jump": "Jump to {q}",
 "kin.act_jump_ev": "Jump to event",
 "kin.act_set_loc": "Set location",
 "kin.act_set_loc_named": "Set location: {name}",
 "kin.act_live_time": "Return to live time",
 "kin.act_set_time": "Set time",
 "kin.act_pause": "Pause playback",
 "kin.act_speed": "Set playback speed",
 "kin.act_clear_pins": "Clear all pins",
 "kin.act_unpin": "Unpin {q}",
 "kin.act_unpin_obj": "Unpin object",
 "kin.act_pin": "Pin {q}",
 "kin.act_pin_obj": "Pin object",
 "kin.act_stop_follow": "Stop following",
 "kin.act_follow": "Follow {q}",
 "kin.act_follow_obj": "Follow object",
 "kin.act_toggle": "Toggle {name}",
 "kin.act_toggle_filters": "Toggle filters",
 "kin.act_set_optics": "Set optics",
 "kin.act_fav": "Favorite {q}",
 "kin.act_unfav": "Unfavorite {q}",
 "kin.act_mark_obs": "Mark {q} observed",
 "kin.act_mark_obs_obj": "Mark observed",
 "kin.act_unmark_obs": "Unmark {q} observed",
 "kin.act_unmark_obs_obj": "Unmark observed",
 "kin.act_log": "Log {q}",
 "kin.act_log_obj": "Log object",
 "kin.act_cancel_rem": "Cancel reminder",
 "kin.act_create_rem": "Create reminder",
 "kin.act_open_planner": "Open Visibility Planner",
 "kin.act_open_planner_for": "Open Visibility Planner: {q}",
 "kin.rem_save_storage_err": "Failed to save reminders to storage.",
 "kin.rem_updating": "Updating reminder…",
 "kin.rem_creating": "Creating & scheduling reminder…",
 "kin.rem_updated": "Reminder updated!",
 "kin.rem_scheduled_ok": "Reminder scheduled!",
 "kin.rem_scope_for": "for {name}",
 "kin.rem_scope_all": "across all Kins",
 "kin.rem_match_any": "Any",
 "kin.rem_match_all": "All",
 "kin.rem_deliv_exact": "Exact time",
 "kin.rem_deliv_mem": "Memory only",
 "kin.rem_deliv_1h": "Within ~1h",
 "kin.rem_deleting": "Deleting reminder…",
 "kin.rem_deleted": "Reminder deleted.",
 "kin.rem_reactivating": "Reactivating reminder…",
 "kin.rem_reactivated": "Reminder reactivated!",
 "kin.rem_read_timeout": "Timed out reading reminders. Tap Retry — saved reminders were not overwritten.",
 "kin.rem_read_err": "Could not read reminders from Kindroid storage.",
 "kin.rem_clear_exp_title": "Clear Expired Reminders",
 "kin.rem_clear_title": "Clear Reminders",
 "kin.rem_clear_exp_msg": "Delete {count} expired reminder(s) {scope}?",
 "kin.rem_clear_all_msg": "Delete {count} reminder(s) {scope}?",
 "kin.rem_cleared": "Cleared {count} reminder(s).",
 "feas.invalid_coords": "Location coordinates are missing or invalid.",
 "feas.repeat_min": "Repeat count must be at least 1.",
 "feas.until_invalid": "Choose a valid 'Until date'.",
 "feas.until_past": "The chosen 'Until date' is already in the past.",
 "feas.alt_range": "Sky region Min Altitude cannot exceed Max Altitude.",
 "feas.alt_bounds": "Sky region Min Altitude must be between 0° and 89°.",
 "feas.tw_identical": "Time window start and end times cannot be identical.",
 "feas.select_obj": "Select at least one celestial object.",
 "feas.obj_not_found": "Could not find celestial object \"{query}\" in Stargazer's catalogs.",
 "feas.never_rises": "{name} never rises to {minAlt}° from {loc} (max altitude {maxAlt}°).",
 "feas.barely_skims": "{name} barely skims the horizon from {loc} (max {maxAlt}° altitude).",
 "feas.too_faint": "{name} (mag {mag}) is fainter than your Bortle {bortle} ({equip}) dark-sky limit ({limit}).",
 "feas.few_rise": "Only {rise} of {total} selected objects ever rise above {minAlt}° at {loc} (need {need}).",
 "feas.no_win_before": "No matching observing window occurs before {until} from {loc}.",
 "feas.daylight_tw": "Configured time window ({tw}) only covers daylight hours, when {name} cannot be observed.",
 "feas.no_multi_win": "No date over the next 365 days has at least {need} of the selected objects simultaneously visible in your chosen region/time window from {loc}.",
 "feas.never_enters_win": "{name} never enters your configured region/time window from {loc}.",
 "feas.enter_event": "Enter an event name to watch for.",
 "feas.no_ev_until": "No upcoming events matching \"{query}\" found before {until}.",
 "feas.no_ev_365": "No upcoming events matching \"{query}\" found in the next 365 days.",
 "feas.ev_not_vis": "\"{name}\" is not visible from {loc}.",
 "feas.ev_no_elev_until": "No upcoming \"{query}\" window reaches observable elevation from {loc} before {until}.",
 "feas.ev_no_elev_365": "No upcoming \"{query}\" window reaches observable elevation from {loc} in the next 365 days.",
 "feas.ev_no_tw": "No matching \"{query}\" event falls within your configured time window ({tw}) at {loc}.",
 "feas.ev_no_reg": "No matching \"{query}\" event enters your configured sky region from {loc}.",
 "feas.min_count_1": "Minimum visible count must be at least 1.",
 "feas.max_planets": "At most 8 planets (incl. Pluto) can be observed from Earth (requested {count}).",
 "feas.max_dsos": "Requested {count} deep-sky objects, but only {total} exist in loaded catalogs.",
 "feas.no_count_reg": "Sampled skies never contain {count} visible {cat} inside your configured sky region from {loc} (peak {peak}).",
 "feas.low_count_sky": "Sampled clear skies only reached {peak} of {count} {cat}{env}.",
 "feas.low_count_env": " under Bortle {bortle} ({equip})",
 "feas.high_bortle_count": "Finding {count}+ naked-eye targets simultaneously under Bortle {bortle} may rarely or never trigger.",
 "feas.this_loc": "this location",
 "feas.cat_any": "objects/events",
 "planner.auto_title_default": "Sky Target Window",
 "planner.auto_any_of": "any of {names}",
 "planner.auto_at_least": "{min}+ of {names}",
 "planner.auto_count_title": "{min}+ visible {cat}",
 "planner.auto_event_default": "Celestial Event",
 "planner.custom_coords_name": "Custom ({lat}, {lon})",
 "planner.will_resolve_loc": "Will resolve \"{typed}\" on scan (or pick a suggestion)",
 "planner.enter_loc_hint": "Enter a city name or coordinates (lat, lon)",
 "vis.no_win_before": "No window before {date}",
 "vis.no_win_days": "No window in next {days} days",
 "vis.peaks_at": "{name} peaks at {alt}° {dir}",
 "vis.multi_visible": "{names} ({matched}/{total} visible, min {minAlt}°)",
 "tz.fallback_utc": "Location timezone unavailable — showing UTC",
 "pack.read_failed_hint": "Storage read failed for {keys}. Check connection or Kindroid Apps credits/allowance and tap Verify / Download Pack to retry.",
 "pack.verified_manifest": "Offline pack verified ({source} manifest)!",
 "pack.partial_issues": "Pack synced with partial read/verification issues.",
 "storage.paused_banner": "Storage read failed ({items}) — saving paused to protect your data.{hint} Tap to retry.",
 "storage.check_conn_hint": " Check connection or Kindroid Apps credits/allowance.",
 "weather.archive_unavail": "Archive unavailable ({err})",
 "weather.outside_range": "Outside 1940–+16d Open-Meteo range (using clear-sky model).",
 "weather.loading_era5": "Loading ERA5 historical weather for {date}...",
 "weather.fetching_16d": "Fetching weather & 16-day forecast...",
 "weather.summary_line": "Open-Meteo{tag}: {clouds}% clouds, {vis} km vis, {temp}°C",
 "weather.tag_era5": " Historical (ERA5)",
 "weather.tag_forecast": " Forecast",
 "time.active": "Active",
 "time.from_displayed": "{val} from displayed time",
 "time.ago": "{val} ago",
 "info.via_pax": " (via Pax)",
 "info.lunar_total_mag": "Total Blood Moon (mag {mag})",
 "info.lunar_partial_pct": "Partial ({pct}% umbra)",
 "info.lunar_penumbral_pct": "Penumbral ({pct}%)",
 "info.upcoming_ev_fallback": "Upcoming celestial event.",
 "info.color_neutral": "Neutral",
 "cfg.lang_unsupported": "Unsupported language",
 "cfg.lang_not_downloaded": "Not downloaded",
 "cfg.lang_verify_failed": "Verification failed after download",
 "backup.chat_idx_err": "Could not read existing chat index; aborting chat restore to prevent data loss.",
 "ev.reason_moon_above": "Moon Above Horizon",
 "ev.reason_total_blood": "Total (Blood Moon)",
 "ev.reason_no_orbit": "No Orbital Coords",
 "ev.reason_upcoming": "Upcoming",
 "ev.reason_past": "Past",
 "ev.reason_overcast": "Overcast",
 "ev.reason_below_horizon": "Below Horizon",
 "ev.reason_daylight_glare": "Daylight Glare",
 "ev.reason_active_radiant": "Active Radiant",
 "ev.reason_not_vis_loc": "Not visible from location",
 "ev.reason_above_horizon": "Above Horizon",
 "ev.reason_below_during_ec": "Below horizon during eclipse",
 "bridge.parse_err": "Stored data could not be parsed cleanly. Check connection or retry.",
 "bridge.read_rejected": "Kindroid storage read rejected{detail}. Please check your Kindroid Apps credits/allowance before retrying.",
 "bridge.read_timeout": "Storage read timed out. Check your connection or Kindroid Apps credits/allowance and retry.",
 "bridge.read_failed": "Storage read failed{detail}. Check your connection or Kindroid Apps credits/allowance and retry.",
 "bridge.jobs_kindroid_only": "Background jobs require running inside Kindroid Apps.",
 "bridge.job_write_err": "Could not write job request to Kindroid storage.",
 "bridge.job_failed": "Job failed",
 "bridge.job_timeout": "Timed out waiting for background runner.",
 "bridge.browser_read_unavail": "Browser storage read unavailable.",
 "bridge.events_offline_cached": "Offline or events feed unreachable — using cached events.",
 "bridge.offline_unreach": "Offline or unreachable",
 "bridge.lang_load_failed": "Language pack load failed",
 "bridge.network_err": "Network error",
 "bridge.unknown_err": "Unknown error",
 "zoom.controls_aria": "Zoom controls",
 "zoom.slider_aria": "Field of View Zoom",
 "url.invalid": "Invalid custom pack URL",
 "url.unsafe": "Custom pack URL contains unsafe path segments",
 "url.malformed": "Malformed custom pack URL",
 "url.no_creds": "Custom pack URL cannot include credentials, port, query, or fragment",
 "url.repo_ref": "Custom pack URL must include /<owner>/<repo>/<ref>",
 "url.must_raw_gh": "Custom pack URL must use https://raw.githubusercontent.com/",
 "url.empty_segs": "Custom pack URL path cannot contain empty segments",
 "ev.reason_too_faint_filter": "Too Faint for Filter",
 "ev.reason_visible": "Visible",
 "ev.reason_available": "Available",
 "ev.reason_totality_pct": "Totality ({pct}%)",
 "ev.reason_annular_pct": "Annular ({pct}%)",
 "ev.reason_partial_pct": "Partial ({pct}%)",
 "ev.reason_moonrise_night": "Visible at Moonrise/Night",
 "ev.reason_radiant_rises": "Radiant Rises",
 "ev.reason_never_rises_lat": "Never rises at latitude",
 "ev.reason_too_faint_optics": "Too faint for optics",
 "ev.reason_observable": "Observable",
 "ev.reason_vis_12h": "Visible within 12h",
 "vis.count_match": "{count} visible {cat} match criteria",
 "obj.dso_generic": "Deep-Sky Object",
 "obj.unknown": "Unknown Object",
 "backup.restore_err_generic": "Restore failed",
 "kin.err_save_chat_idx": "Failed to save chat index.",
 "kin.save_failed": "Failed to save Kin settings.",
 "cfg.packs_verifying_btn": "Verifying...",
 "cfg.packs_downloading_btn": "Downloading...",
 "cfg.packs_deleting_btn": "Deleting...",
 "cfg.packs_syncing_toast": "Verifying & syncing offline data packs...",
 "cfg.lang_downloading_btn": "Downloading...",
 "cfg.lang_downloading_prog_btn": "Downloading ({done}/{total})...",
 "cfg.lang_removing_btn": "Removing...",
 "cfg.lang_download_start_toast": "Downloading all language packs...",
 "cfg.lang_download_partial_toast": "Downloaded {done}/{total} language packs ({failed} failed).",
 "cfg.lang_clear_title": "Remove Downloaded Languages",
 "cfg.lang_clear_msg": "Remove all downloaded language packs? If a non-English language is active, the interface will switch back to English. You can re-download any language anytime.",
 "cfg.lang_clear_btn": "Remove Languages",
 "cfg.lang_clearing_toast": "Removing downloaded language packs...",
 "cfg.lang_cleared_toast": "Downloaded language packs removed.",
 "cfg.lang_switching_toast": "Loading {lang} language pack...",
 "storage.item_settings": "settings",
 "storage.item_log": "observing log",
 "star.color_blue": "Blue",
 "star.color_blue_white": "Blue-White",
 "star.color_white": "White",
 "star.color_yellow_white": "Yellow-White",
 "star.color_yellow": "Yellow",
 "star.color_orange": "Orange",
 "star.color_orange_red": "Orange-Red",
 "ev.loc_optimal": "Optimal Sky",
 "ev.loc_greatest_solar": "Greatest Eclipse",
 "ev.loc_greatest_lunar": "Greatest Lunar Eclipse",
 "ev.loc_sub_lunar": "Sub-Lunar Zenith",
 "ev.loc_radiant_zenith": "Pre-Dawn Radiant Zenith",
 "status.catalog_load_issue": "Catalog load issue: {err}",
 "ui.below_short": "below",
 "ui.mag_short": "mag",
};

/* Active runtime i18n state (defaults to English so Node/Kin backend stays strictly English). */
let activeLang = DEFAULT_LANG;
let activePack = null;
let constellationNameMode = "local"; // "local" | "latin"
const changeListeners = new Set();

/**
 * Return the list of language codes currently available in PACK_CONFIG (always includes "en").
 * @returns {string[]} Supported language codes
 */
export function getAvailableLanguageCodes() {
 const fromConfig = PACK_CONFIG?.languages ? Object.keys(PACK_CONFIG.languages) : [];
 const codes = [DEFAULT_LANG];
 for (const c of fromConfig) {
 if (c && !codes.includes(c)) codes.push(c);
 }
 return codes;
}

/**
 * Look up metadata for a language code from PACK_CONFIG or LANGUAGE_REGISTRY.
 * @param {string} code Language code (e.g., "pt-BR", "ar", "en")
 * @returns {{code:string, nativeName:string, dir:"ltr"|"rtl", wikiLang:string, bundled?:boolean, spec?:object}}
 */
export function getLanguageMeta(code) {
 const norm = String(code || DEFAULT_LANG);
 const reg = LANGUAGE_REGISTRY.find((l) => l.code.toLowerCase() === norm.toLowerCase());
 const spec = PACK_CONFIG?.languages?.[reg?.code || norm] || null;
 if (reg) return { ...reg, spec };
 if (spec) {
 return {
 code: norm,
 nativeName: spec.nativeName || norm,
 dir: spec.dir === "rtl" ? "rtl" : "ltr",
 wikiLang: spec.wikiLang || norm.split("-")[0] || "en",
 spec
 };
 }
 return { code: DEFAULT_LANG, nativeName: "English", dir: "ltr", wikiLang: "en", bundled: true, spec: null };
}

/**
 * Match a single BCP-47 browser language tag against available Stargazer language codes.
 * @param {string} rawTag Browser language tag (e.g., "pt-PT", "ar-EG", "zh-CN")
 * @param {string[]} availableCodes Available language codes
 * @returns {string|null} Matched code or null
 */
export function matchLanguageTag(rawTag, availableCodes = getAvailableLanguageCodes()) {
 if (typeof rawTag !== "string" || !rawTag.trim()) return null;
 const availLower = new Map(availableCodes.map((c) => [c.toLowerCase(), c]));
 const tag = rawTag.trim().replace(/_/g, "-").toLowerCase();
 if (availLower.has(tag)) return availLower.get(tag);
 if (LANG_ALIASES[tag] && availLower.has(LANG_ALIASES[tag].toLowerCase())) {
 return availLower.get(LANG_ALIASES[tag].toLowerCase());
 }
 const base = tag.split("-")[0];
 if (availLower.has(base)) return availLower.get(base);
 if (LANG_ALIASES[base] && availLower.has(LANG_ALIASES[base].toLowerCase())) {
 return availLower.get(LANG_ALIASES[base].toLowerCase());
 }
 return null;
}

/**
 * Detect the best matching supported language from the browser's priority list.
 * Respects `navigator.languages` priority order and falls back to English ("en").
 * @param {string[]} [availableCodes] Supported language codes
 * @param {string[]|null} [navLanguages] Override for `navigator.languages` (for testing)
 * @returns {string} Resolved language code
 */
export function detectBrowserLanguage(availableCodes = getAvailableLanguageCodes(), navLanguages = null) {
 let list = Array.isArray(navLanguages) ? navLanguages : null;
 if (!list && typeof navigator !== "undefined") {
 if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
 list = navigator.languages;
 } else if (typeof navigator.language === "string" && navigator.language) {
 list = [navigator.language];
 }
 }
 if (!list) return DEFAULT_LANG;
 for (const tag of list) {
 const matched = matchLanguageTag(tag, availableCodes);
 if (matched) return matched;
 }
 return DEFAULT_LANG;
}

/**
 * Resolve a persisted language setting ("auto" or explicit locale code) to a concrete code.
 * @param {string} settingValue Persisted setting ("auto" or locale code)
 * @param {string[]} [availableCodes] Supported language codes
 * @param {string[]|null} [navLanguages] Optional browser language list override
 * @returns {string} Concrete language code
 */
export function resolveLanguageCode(settingValue, availableCodes = getAvailableLanguageCodes(), navLanguages = null) {
 const val = String(settingValue || "auto").trim();
 if (!val || val === "auto") return detectBrowserLanguage(availableCodes, navLanguages);
 return matchLanguageTag(val, availableCodes) || DEFAULT_LANG;
}

/** @returns {string} Active language code */
export const getLanguage = () => activeLang;
/** Get Active Lang @returns {*} */
export function getActiveLang() {
 return activeLang;
}

/** @returns {"ltr"|"rtl"} Active text direction */
export function getActiveDir() {
 return activePack?.meta?.dir === "rtl" || getLanguageMeta(activeLang).dir === "rtl" ? "rtl" : "ltr";
}

/** @returns {boolean} True when active language is RTL */
export function isRtl() {
 return getActiveDir() === "rtl";
}

/**
 * Set constellation display mode ("local" or "latin").
 * @param {"local"|"latin"} mode Display mode
 */
export function setConstellationNameMode(mode) {
 const next = mode === "latin" ? "latin" : "local";
 if (constellationNameMode !== next) {
 constellationNameMode = next;
 notifyListeners();
 }
}

/**
 * Subscribe to language or constellation-name mode changes.
 * @param {Function} fn Callback invoked on change
 * @returns {Function} Unsubscribe function
 */
export function onI18nChange(fn) {
 if (typeof fn === "function") changeListeners.add(fn);
 return () => changeListeners.delete(fn);
}

/** Notify Listeners */
function notifyListeners() {
 for (const fn of changeListeners) {
 try { fn({ lang: activeLang, dir: getActiveDir(), constellationNameMode }); } catch {}
 }
}

/**
 * Activate a language and its parsed pack object (pass `null` for bundled English).
 * Updates `<html lang="..." dir="...">` in browser environments and notifies listeners.
 * @param {string} code Language code
 * @param {object|null} [packObj=null] Parsed language pack JSON
 */
export function setActiveLanguagePack(code, packObj = null) {
 const meta = getLanguageMeta(code);
 activeLang = packObj && meta.code !== DEFAULT_LANG ? meta.code : DEFAULT_LANG;
 activePack = activeLang === DEFAULT_LANG ? null : packObj;
 applyDocumentDirection();
 notifyListeners();
}

/** Apply `lang` and `dir` attributes to `document.documentElement` when running in a browser. */
export function applyDocumentDirection() {
 if (typeof document === "undefined" || !document.documentElement) return;
 const dir = getActiveDir();
 document.documentElement.lang = activeLang;
 document.documentElement.dir = dir;
 document.documentElement.classList.toggle("is-rtl", dir === "rtl");
 document.title = t("app.title");
}

/* Plural rules cache per locale */
const pluralRulesCache = new Map();
/** Select Plural Category @param {*} locale @param {*} count @returns {*} */
function selectPluralCategory(locale, count) {
 const n = Number(count);
 if (!Number.isFinite(n)) return "other";
 if (n === 0) {
 // Allow explicit `zero` override when present in the template object
 try {
 let pr = pluralRulesCache.get(locale);
 if (!pr) { pr = new Intl.PluralRules(locale); pluralRulesCache.set(locale, pr); }
 return pr.select(0);
 } catch { return "other"; }
 }
 try {
 let pr = pluralRulesCache.get(locale);
 if (!pr) { pr = new Intl.PluralRules(locale); pluralRulesCache.set(locale, pr); }
 return pr.select(n);
 } catch {
 return n === 1 ? "one" : "other";
 }
}

/**
 * Translate a UI key with optional `{placeholder}` interpolation and `Intl.PluralRules` pluralization.
 * Falls back cleanly to `EN_UI[key]` and finally to `key` if unmapped.
 * @param {string} key Message key (e.g., "hud.search", "count.stars")
 * @param {Record<string, unknown>} [params] Named placeholder values (`count` drives plural selection)
 * @returns {string} Translated and interpolated string
 */
export function t(key, params = null) {
 let raw = activePack?.ui?.[key];
 let useLocale = activeLang;
 if (raw === undefined || raw === null || raw === "") {
 raw = EN_UI[key];
 useLocale = DEFAULT_LANG;
 }
 if (raw === undefined || raw === null) return String(key);
 let template = raw;
 if (typeof raw === "object" && !Array.isArray(raw)) {
 const countVal = params && params.count !== undefined ? Number(params.count) : 0;
 if (countVal === 0 && typeof raw.zero === "string") {
 template = raw.zero;
 } else {
 const cat = selectPluralCategory(useLocale, countVal);
 template = raw[cat] ?? raw.other ?? raw.one ?? Object.values(raw)[0] ?? String(key);
 }
 }
 let out = String(template);
 if (params && typeof params === "object") {
 out = out.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) => (
 Object.prototype.hasOwnProperty.call(params, name) && params[name] !== undefined && params[name] !== null
 ? (name === "count" && typeof params[name] === "number" && Number.isFinite(params[name]) ? formatLocaleNumber(params[name]) : String(params[name]))
 : match
 ));
 }
 return out;
}

/**
 * Apply translations to all DOM elements carrying `data-i18n`, `data-i18n-placeholder`,
 * `data-i18n-title`, or `data-i18n-aria` inside `root`.
 * @param {ParentNode} [root=document] Root container to translate
 */
export function tDom(root = typeof document !== "undefined" ? document : null) {
 if (!root || typeof root.querySelectorAll !== "function") return;
 applyDocumentDirection();
 for (const el of root.querySelectorAll("[data-i18n]")) {
 const key = el.getAttribute("data-i18n");
 if (key) el.textContent = t(key);
 }
 for (const el of root.querySelectorAll("[data-i18n-placeholder]")) {
 const key = el.getAttribute("data-i18n-placeholder");
 if (key) el.setAttribute("placeholder", t(key));
 }
 for (const el of root.querySelectorAll("[data-i18n-title]")) {
 const key = el.getAttribute("data-i18n-title");
 if (key) el.setAttribute("title", t(key));
 }
 for (const el of root.querySelectorAll("[data-i18n-aria]")) {
 const key = el.getAttribute("data-i18n-aria");
 if (key) el.setAttribute("aria-label", t(key));
 }
}

/**
 * Format a number in the active locale while keeping Western Arabic digits (`0-9`)
 * for astronomical coordinates, magnitudes, and scientific readouts.
 * @param {number} num Number to format
 * @param {Intl.NumberFormatOptions} [opts] Optional Intl formatting options
 * @returns {string} Formatted numeric string
 */
export function formatLocaleNumber(num, opts = {}) {
 if (!Number.isFinite(Number(num))) return "—";
 try {
 return new Intl.NumberFormat(activeLang, { numberingSystem: "latn", ...opts }).format(Number(num));
 } catch {
 return String(num);
 }
}

/**
 * Format a Date or timestamp using the active interface language and Western digits for ar/hi.
 * @param {Date|number|string} value Date instance, timestamp ms, or ISO date string
 * @param {Intl.DateTimeFormatOptions} [opts] Intl.DateTimeFormat options
 * @returns {string} Locale-formatted date/time string
 */
export function formatLocaleDateTime(value, opts = {}) {
 const d = value instanceof Date ? value : new Date(value);
 if (!Number.isFinite(d.getTime())) return "—";
 const loc = activeLang === "ar" || activeLang === "hi" ? `${activeLang}-u-nu-latn` : activeLang;
 try {
 return new Intl.DateTimeFormat(loc, opts).format(d);
 } catch {
 return d.toISOString().slice(0, 16).replace("T", " ");
 }
}

/**
 * Return the localized Bortle class label (1..9).
 * @param {number} level Bortle scale level (1..9)
 * @returns {string} Localized Bortle label
 */
export function localizeBortleLabel(level) {
 const n = Math.max(1, Math.min(9, Math.round(Number(level) || 3)));
 return t(`bortle.${n}`);
}

/**
 * Return the localized display name for an IAU constellation object.
 * Respects `constellationNameMode` ("local" vs "latin") and falls back to Latin if
 * no localized name is available. In English, standard IAU Latin names are kept.
 * @param {{id?:string, name?:string, en?:string}|string} conObj Constellation object or 3-letter IAU code
 * @param {"local"|"latin"} [mode=constellationNameMode] Override display mode
 * @returns {string} Constellation display name
 */
export function localizeConstellationName(conObj, mode = constellationNameMode) {
 const id = typeof conObj === "string" ? conObj : conObj?.id;
 const latin = typeof conObj === "string" ? conObj : (conObj?.name || conObj?.id || "");
 if (mode === "latin" || activeLang === DEFAULT_LANG) return latin;
 const entry = id ? activePack?.constellations?.[id] : null;
 if (entry && typeof entry.name === "string" && entry.name.trim()) return entry.name.trim();
 return latin;
}

/**
 * Return localized alternate names for a constellation merged with its English/Latin alts.
 * @param {{id?:string, name?:string, alts?:string[]}} conObj Constellation object
 * @returns {string[]} Deduplicated alternate names
 */
export function localizeConstellationAlts(conObj) {
 const out = [];
 const seen = new Set();
 const add = (v) => {
 const s = String(v || "").trim();
 if (!s) return;
 const k = s.toLowerCase();
 if (!seen.has(k)) { seen.add(k); out.push(s); }
 };
 const entry = conObj?.id ? activePack?.constellations?.[conObj.id] : null;
 if (entry?.name) add(entry.name);
 if (Array.isArray(entry?.alts)) entry.alts.forEach(add);
 if (conObj?.name) add(conObj.name);
 if (Array.isArray(conObj?.alts)) conObj.alts.forEach(add);
 return out;
}

/**
 * Return the localized display name for a Solar System body, star, DSO, or constellation.
 * Falls back cleanly to the object's original English/catalog name.
 * @param {{name?:string, id?:string, kind?:string, m?:string}|string} obj Sky object or name string
 * @returns {string} Localized object name
 */
export function localizeCardinal(compassStr) {
 if (!compassStr) return "";
 const raw = String(compassStr).trim().toUpperCase();
 const baseKeys = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
 if (baseKeys.includes(raw)) return t(`cardinal.${raw}`);
 // 16-point compass (e.g., WSW -> W + SW, NNE -> N + NE)
 if (raw.length === 3 && baseKeys.includes(raw[0]) && baseKeys.includes(raw.slice(1))) {
 const p1 = t(`cardinal.${raw[0]}`), p2 = t(`cardinal.${raw.slice(1)}`);
 return `${p1}${p2}`;
 }
 return compassStr;
}

/**
 * Localize one of the 8 standard Moon phase names (e.g., "Full Moon", "Waxing Gibbous").
 * @param {string} phaseName English Moon phase name
 * @returns {string} Localized Moon phase name
 */
export function localizeMoonPhase(phaseName) {
 if (!phaseName) return "";
 const map = {
 "new moon": "moon.new",
 "waxing crescent": "moon.waxing_crescent",
 "first quarter": "moon.first_quarter",
 "waxing gibbous": "moon.waxing_gibbous",
 "full moon": "moon.full",
 "waning gibbous": "moon.waning_gibbous",
 "last quarter": "moon.last_quarter",
 "third quarter": "moon.last_quarter",
 "waning crescent": "moon.waning_crescent"
 };
 const key = map[String(phaseName).trim().toLowerCase()];
 return key ? t(key) : phaseName;
}

/** Localize Object Name @param {*} obj @returns {*} */
export function localizeObjectName(obj) {
 if (!obj) return "";
 if (typeof obj === "string") {
 const map = activePack?.objects?.names;
 if (!map) return obj;
 if (map[obj]) return map[obj];
 const lower = obj.toLowerCase();
 if (map[lower]) return map[lower];
 if (lower === "great orion nebula" && map["Orion Nebula"]) return map["Orion Nebula"];
 return obj;
 }
 if (obj.kind === "constellation") return localizeConstellationName(obj);
 const namesMap = activePack?.objects?.names;
 if (!namesMap) return obj.name || obj.m || obj.id || "";
 const candidates = [obj.name, obj.id, obj.m];
 if (obj.kind === "sun") candidates.unshift("Sun");
 if (obj.kind === "moon") candidates.unshift("Moon");
 for (const c of candidates.filter(Boolean)) {
 if (typeof namesMap[c] === "string" && namesMap[c].trim()) return namesMap[c];
 const lower = String(c).toLowerCase();
 if (typeof namesMap[lower] === "string" && namesMap[lower].trim()) return namesMap[lower];
 if (lower === "great orion nebula" && typeof namesMap["Orion Nebula"] === "string") return namesMap["Orion Nebula"];
 }
 return obj.name || obj.m || obj.id || "";
}

/**
 * Return the localized object type / category label (e.g., "Open Cluster", "Planet", "Star (G2V)").
 * @param {string} typeStr English type string
 * @returns {string} Localized type string
 */
export function localizeObjectType(typeStr) {
 if (!typeStr) return "";
 const map = activePack?.objects?.types;
 if (!map) return typeStr;
 const s = String(typeStr).trim();
 if (map[s]) return map[s];
 const lower = s.toLowerCase();
 // Case-insensitive match against known keys
 for (const [k, v] of Object.entries(map)) {
 if (k.toLowerCase() === lower) return v;
 }
 // Handle "Star (G2V)" or "Star G2V"
 const starM = /^Star(\s*\([^)]+\)|\s+[OBAFGKMLTY][^\s]*)$/i.exec(s);
 if (starM && map["Star"]) return `${map["Star"]}${starM[1]}`;
 if (lower === "natural satellite" && map["Moon"]) return map["Moon"];
 if (lower === "iau constellation" && map["Constellation"]) return map["Constellation"];
 if (lower === "dso" && map["Nebula"]) return t("cfg.catalog_dsos");
 return typeStr;
}

/**
 * Return localized aliases for an object key (for search indexing and Info Sheet).
 * @param {string} key Canonical English object name/key
 * @param {string[]} [baseAlts=[]] Existing English aliases
 * @returns {string[]} Merged deduplicated aliases
 */
export function localizeObjectAliases(key, baseAlts = []) {
 const out = [];
 const seen = new Set();
 const add = (v) => {
 const s = String(v || "").trim();
 if (!s) return;
 const k = s.toLowerCase();
 if (!seen.has(k)) { seen.add(k); out.push(s); }
 };
 const locMap = activePack?.objects?.aliases;
 if (locMap && key) {
 const list = locMap[key] || locMap[String(key).toLowerCase()];
 if (Array.isArray(list)) list.forEach(add);
 }
 if (Array.isArray(baseAlts)) baseAlts.forEach(add);
 return out;
}

/**
 * Localize an event name or event type using the active language pack's `events` table.
 * Supports exact lookup plus pattern replacement for recurring phrases (e.g. "Full Moon",
 * "Perseids Meteor Shower", "Total Lunar Eclipse", "Jupiter at Opposition", "Comet ...").
 * @param {string} text English event title or type
 * @returns {string} Localized event string
 */
/**
 * Localize an internal eventType code to a human-readable badge label.
 * @param {string} eventType Internal eventType key
 * @returns {string} Localized badge label
 */
export function localizeEventType(eventType) {
 const typeKeyMap = {
 meteor_shower: "Meteor Shower",
 solar_eclipse: "Solar Eclipse",
 lunar_eclipse: "Lunar Eclipse",
 moon_phase: "Moon Phase",
 "Lunar Phase": "Moon Phase",
 planet_highlight: "Planetary",
 "Planet Highlight": "Planetary",
 season: "Season",
 comet: "Comet",
 "Active Comet": "Comet"
 };
 const uiFallbackMap = {
 moon_phase: "ev.lunar_phase",
 "Lunar Phase": "ev.lunar_phase",
 planet_highlight: "ev.planet_highlight",
 "Planet Highlight": "ev.planet_highlight",
 comet: "ev.active_comet",
 "Active Comet": "ev.active_comet"
 };
 const enLabel = typeKeyMap[eventType] || eventType;
 if (activeLang !== "en" && activePack?.events?.types) {
 const hit = activePack.events.types[enLabel] || activePack.events.types[eventType];
 if (hit) return hit;
 }
 if (uiFallbackMap[eventType]) return t(uiFallbackMap[eventType]);
 return enLabel || t("ev.celestial_event");
}

/**
 * Format a Date shifted by a fixed timezone offset (minutes) using the active locale,
 * enforcing Western digits (0–9) for Arabic and Hindi.
 * @param {Date} date UTC Date instance
 * @param {number} tzOffsetMin Offset from UTC in minutes (e.g. -180 for UTC-03:00)
 * @param {{includeDate?:boolean, includeTime?:boolean, includeYear?:boolean}} [opts]
 * @returns {string} Locale-formatted date/time string
 */
export function formatTzDateTime(date, tzOffsetMin = 0, { includeDate = true, includeTime = true, includeYear = false } = {}) {
 if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return "—";
 const shifted = new Date(date.getTime() + (Number.isFinite(tzOffsetMin) ? tzOffsetMin : 0) * 60000);
 const loc = activeLang === "ar" || activeLang === "hi" ? `${activeLang}-u-nu-latn` : activeLang;
 try {
 const parts = [];
 if (includeDate) {
 const dOpts = { timeZone: "UTC", month: "short", day: "numeric", ...(includeYear ? { year: "numeric" } : {}) };
 parts.push(new Intl.DateTimeFormat(loc, dOpts).format(shifted));
 }
 if (includeTime) {
 const hh = String(shifted.getUTCHours()).padStart(2, "0");
 const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
 parts.push(`${hh}:${mm}`);
 }
 return parts.join(", ");
 } catch {
 return shifted.toISOString().slice(0, 16).replace("T", " ");
 }
}

/**
 * Localize an event title, visibility reason, or phrase using the active pack.
 * @param {string} text English event title or phrase
 * @returns {string} Localized text
 */
export function localizeEventText(text) {
 const s = String(text || "").trim();
 if (!s || activeLang === "en" || !activePack) return s;
 const evMap = activePack.events;
 const evNames = evMap?.names || evMap;
 const evTypes = evMap?.types;
 const evPhrases = evMap?.phrases;
 if (evNames) {
 const direct = (typeof evNames[s] === "string" && evNames[s]) || (typeof evNames[s.toLowerCase()] === "string" && evNames[s.toLowerCase()]);
 if (direct) return direct;
 }
 if (evTypes) {
 const directT = (typeof evTypes[s] === "string" && evTypes[s]) || (typeof evTypes[s.toLowerCase()] === "string" && evTypes[s.toLowerCase()]);
 if (directT) return directT;
 }
 if (evPhrases) {
 const directP = (typeof evPhrases[s] === "string" && evPhrases[s]) || (typeof evPhrases[s.toLowerCase()] === "string" && evPhrases[s.toLowerCase()]);
 if (directP) return directP;
 }
 const mp = localizeMoonPhase(s);
 if (mp !== s) return mp;
 const staticMap = {
 "Solstice": "ev.solstice",
 "Equinox": "ev.equinox",
 "June Solstice": "ev.june_solstice",
 "December Solstice": "ev.december_solstice",
 "March Equinox": "ev.march_equinox",
 "September Equinox": "ev.september_equinox",
 "Perihelion": "ev.perihelion",
 "Aphelion": "ev.aphelion",
 "Perigee": "ev.perigee",
 "Apogee": "ev.apogee",
 "Opposition": "ev.opposition",
 "Conjunction": "ev.conjunction",
 "Greatest Elongation": "ev.greatest_elongation",
 "Total Solar Eclipse": "ev.total_solar_eclipse",
 "Annular Solar Eclipse": "ev.annular_solar_eclipse",
 "Partial Solar Eclipse": "ev.partial_solar_eclipse",
 "Hybrid Solar Eclipse": "ev.hybrid_solar_eclipse",
 "Total Lunar Eclipse": "ev.total_lunar_eclipse",
 "Partial Lunar Eclipse": "ev.partial_lunar_eclipse",
 "Penumbral Lunar Eclipse": "ev.penumbral_lunar_eclipse",
 "Lunar Phase": "ev.lunar_phase",
 "Planet Highlight": "ev.planet_highlight",
 "Active Comet": "ev.active_comet",
 "Not visible from location": "ev.not_visible_from_loc",
 "Below horizon during eclipse": "ev.below_horizon_eclipse",
 "Moon Above Horizon": "ev.moon_above_horizon",
 "Active Radiant": "ev.active_radiant",
 "Daylight Glare": "ev.daylight_glare",
 "Overcast": "ev.overcast",
 "Radiant Rises": "ev.radiant_rises",
 "Never rises at latitude": "ev.never_rises_lat",
 "Above Horizon": "ev.reason_above_horizon",
 "Below Horizon": "info.below_horizon",
 "Too Faint": "info.too_faint",
 "Visible": "info.visible_now",
 "Active & Visible": "info.visible_now",
 "Visible Position": "info.visible_now"
 };
 if (staticMap[s]) return t(staticMap[s]);
 const wp = s.match(/^([A-Za-z]+):\s*Well placed\s*\(([\d.]+)° from Sun\)$/i);
 if (wp) return t("ev.well_placed", { planet: localizeObjectName({ name: wp[1] }), deg: formatLocaleNumber(Number(wp[2]), { maximumFractionDigits: 1 }) });
 const opn = s.match(/^([A-Za-z]+):\s*Near opposition\s*\(([\d.]+)° from Sun\s*[—-]\s*up all night!\)$/i);
 if (opn) return t("ev.near_opposition_night", { planet: localizeObjectName({ name: opn[1] }), deg: formatLocaleNumber(Number(opn[2]), { maximumFractionDigits: 1 }) });
 const op = s.match(/^([A-Za-z]+):\s*Near opposition\s*\(([\d.]+)° from Sun\)$/i);
 if (op) return t("ev.near_opposition", { planet: localizeObjectName({ name: op[1] }), deg: formatLocaleNumber(Number(op[2]), { maximumFractionDigits: 1 }) });
 const br = s.match(/^([A-Za-z]+):\s*Bright/i);
 if (br) return t("ev.bright_in_sky", { planet: localizeObjectName({ name: br[1] }) });
 const ms = s.match(/^(.+?)\s+Meteor Shower$/i);
 if (ms) {
 const showerName = (evNames && ((typeof evNames[ms[1]] === "string" && evNames[ms[1]]) || (typeof evNames[ms[1].toLowerCase()] === "string" && evNames[ms[1].toLowerCase()]))) || ms[1];
 return `${showerName} (${localizeEventType("meteor_shower")})`;
 }
 if (/^Comet\s+/i.test(s)) {
 const rest = s.replace(/^Comet\s+/i, "");
 const cometWord = localizeObjectType("comet");
 return `${cometWord} ${rest}`;
 }
 const mPeak = s.match(/^Lunar phase \(([^)]+)\) peaking (.+?) UTC\.$/);
 if (mPeak) return t("ev.sum_moon_peak", { phase: localizeMoonPhase(mPeak[1]), date: mPeak[2] });
 const mMeeus = s.match(/^Lunar phase \(([^)]+)\) computed from Meeus lunar ephemeris\.$/);
 if (mMeeus) return t("ev.sum_moon_meeus", { phase: localizeMoonPhase(mMeeus[1]) });
 const mSeaUtc = s.match(/^Astronomical (.+?) at (.+?) UTC\.$/);
 if (mSeaUtc) return t("ev.sum_season_utc", { season: localizeEventText(mSeaUtc[1]), date: mSeaUtc[2] });
 const mSeaMk = s.match(/^Solar equinox\/solstice marker \(([^)]+)\)\.$/);
 if (mSeaMk) return t("ev.sum_season_marker", { season: localizeEventText(mSeaMk[1]) });
 const mMet = s.match(/^Annual meteor shower peaking around ([\d-]+) \(ZHR ~([\d.]+), entry velocity ([\d.]+) km\/s, parent (.+?)\)\.$/);
 if (mMet) return t("ev.sum_meteor", { date: mMet[1], zhr: formatLocaleNumber(Number(mMet[2])), speed: formatLocaleNumber(Number(mMet[3])), parent: mMet[4] });
 const mComAct = s.match(/^Active observed comet at ~mag ([^\s(,]+)(?: \(([\d.]+) AU from Earth\))?(?:, perihelion ([\d-]+))?\.$/);
 if (mComAct) {
 const magRaw = mComAct[1];
 const magDec = (magRaw.split(".")[1] || "").length;
 const magFmt = Number.isFinite(Number(magRaw)) ? formatLocaleNumber(Number(magRaw), { minimumFractionDigits: magDec, maximumFractionDigits: Math.max(1, magDec) }) : magRaw;
 const dist = mComAct[2] ? t("ev.sum_comet_dist", { dist: formatLocaleNumber(Number(mComAct[2]), { maximumFractionDigits: 3 }) }) : "";
 const perih = mComAct[3] ? t("ev.sum_comet_perihelion", { date: mComAct[3] }) : "";
 return t("ev.sum_comet_active", { mag: magFmt, dist, perihelion: perih });
 }
 const mComPer = s.match(/^Periodic comet \(([^)]+)\) computed from orbital elements \(~mag ([^,]+), nearest perihelion ([\d-]+)\)\.$/);
 if (mComPer) {
 const magRaw = mComPer[2];
 const magDec = (magRaw.split(".")[1] || "").length;
 const magFmt = Number.isFinite(Number(magRaw)) ? formatLocaleNumber(Number(magRaw), { minimumFractionDigits: magDec, maximumFractionDigits: Math.max(1, magDec) }) : magRaw;
 return t("ev.sum_comet_periodic", { desig: mComPer[1], mag: magFmt, date: mComPer[3] });
 }
 const mPlHi = s.match(/^([A-Za-z]+) highlight\s*[—-]\s*(.+?), mag ([+-]?\d+(?:\.\d+)?)\.$/);
 if (mPlHi) {
 const magRaw = mPlHi[3];
 const magDec = (magRaw.split(".")[1] || "").length;
 // Format signed decimal magnitudes via Intl while preserving Western digits in ar/hi
 const magFmt = Number.isFinite(Number(magRaw)) ? formatLocaleNumber(Number(magRaw), { minimumFractionDigits: magDec, maximumFractionDigits: Math.max(2, magDec) }) : magRaw;
 // Strip leading planet name prefix across both ASCII ":" and CJK fullwidth "：" colons
 const locNote = localizeEventText(`${mPlHi[1]}: ${mPlHi[2]}`).replace(/^[^:：]+[:：]\s*/, "");
 return t("ev.sum_planet_hi", { planet: localizeObjectName({ name: mPlHi[1] }), note: locNote, mag: magFmt });
 }
 const mEcUsno = s.match(/^(.+?) on ([\d-]+) UTC \(USNO ephemeris\)\.$/);
 if (mEcUsno) return t("ev.sum_eclipse_usno", { name: localizeEventText(mEcUsno[1]), date: mEcUsno[2] });
 const mEcNode = s.match(/^(.+?) on ([\d-]+) UTC \(computed from lunar node geometry\)\.$/);
 if (mEcNode) return t("ev.sum_eclipse_node", { name: localizeEventText(mEcNode[1]), date: mEcNode[2] });
 const mSolVis = s.match(/^(.+?)\s*[—-]\s*(\d+)% (total|annular|partial) from your location( \(USNO ephemeris\))?\.$/);
 if (mSolVis) return t("ev.sum_solar_vis", { name: localizeEventText(mSolVis[1]), pct: formatLocaleNumber(Number(mSolVis[2])), kind: t(`ev.eclipse_kind_${mSolVis[3]}`), src: mSolVis[4] || "" });
 const mSolHid = s.match(/^(.+?)\s*[—-]\s*not visible from active location( \(USNO ephemeris\))?\.$/);
 if (mSolHid) return t("ev.sum_solar_hidden", { name: localizeEventText(mSolHid[1]), src: mSolHid[2] || "" });
 const mLunTot = s.match(/^(.+?) \(total Blood Moon \(umbral mag ([\d.]+)\)\)\s*[—-]\s*(visible from your location|below horizon during eclipse)\.$/);
 if (mLunTot) return t("ev.sum_lunar_total", { name: localizeEventText(mLunTot[1]), mag: formatLocaleNumber(Number(mLunTot[2]), { minimumFractionDigits: 2, maximumFractionDigits: 2 }), vis: mLunTot[3] === "visible from your location" ? t("ev.vis_from_loc") : t("ev.below_horizon_eclipse") });
 const mLunPart = s.match(/^(.+?) \((\d+)% partial umbra\)\s*[—-]\s*(visible from your location|below horizon during eclipse)\.$/);
 if (mLunPart) return t("ev.sum_lunar_partial", { name: localizeEventText(mLunPart[1]), pct: formatLocaleNumber(Number(mLunPart[2])), vis: mLunPart[3] === "visible from your location" ? t("ev.vis_from_loc") : t("ev.below_horizon_eclipse") });
 const mLunPen = s.match(/^(.+?) \((\d+)% penumbral\)\s*[—-]\s*(visible from your location|below horizon during eclipse)\.$/);
 if (mLunPen) return t("ev.sum_lunar_penumbral", { name: localizeEventText(mLunPen[1]), pct: formatLocaleNumber(Number(mLunPen[2])), vis: mLunPen[3] === "visible from your location" ? t("ev.vis_from_loc") : t("ev.below_horizon_eclipse") });
 return s;
}

/**
 * Localize a country name using the active language pack's CLDR country table.
 * @param {string} countryName English country name
 * @param {string} [cc] ISO 3166-1 alpha-2 country code (e.g., "BR", "US")
 * @returns {string} Localized country name or original fallback
 */
export function localizeCountryName(countryName, cc = "") {
 if (activeLang === "en" || !activePack?.locations?.countries) return countryName || "";
 const map = activePack.locations.countries;
 const code = String(cc || "").trim().toUpperCase();
 if (code && map[code]) return map[code];
 if (countryName && map[countryName]) return map[countryName];
 return countryName || "";
}

/**
 * Localize a state/province/region name using the active language pack.
 * @param {string} stateName Original state/admin1 name
 * @returns {string} Localized state name or original fallback
 */
export function localizeStateName(stateName) {
 if (!stateName || activeLang === "en" || !activePack?.locations?.states) return stateName || "";
 return activePack.locations.states[stateName] || stateName;
}

/**
 * Localize a city or dark-sky reserve name using the active language pack.
 * @param {string} cityName Original city name
 * @returns {string} Localized city name or original fallback
 */
export function localizeCityName(cityName) {
 if (!cityName || activeLang === "en" || !activePack?.locations?.cities) return cityName || "";
 return activePack.locations.cities[cityName] || cityName;
}

/**
 * Localize a city record for UI display (keeping compact ISO-2 country codes intact).
 * @param {{n:string, s?:string, c?:string, cn?:string}} city City catalog entry
 * @returns {{city:string, state:string, country:string, cc:string, displayName:string, regionLabel:string}}
 */
export function localizeCityRecord(city) {
 if (!city) return { name: "", city: "", state: "", country: "", cc: "", displayName: "", regionLabel: "" };
 const locCity = localizeCityName(city.n || "");
 const rawState = city.s && city.s !== city.n ? city.s : "";
 const locState = rawState ? localizeStateName(rawState) : "";
 const cc = city.c || "";
 const locCountry = localizeCountryName(city.cn || "", cc);
 const displayName = [locCity, locState && locState !== locCity ? locState : "", cc].filter(Boolean).join(", ");
 const regionLabel = [locState && locState !== locCity ? locState : "", locCountry || cc].filter(Boolean).join(", ");
 return { name: locCity, city: locCity, state: locState, country: locCountry, cc, displayName, regionLabel };
}

/**
 * Localize an arbitrary location display string (e.g., "New York, New York, US")
 * by translating recognized city/state/country segments while preserving ISO-2 codes.
 * @param {string} locStr Location display string
 * @returns {string} Localized location string
 */
export function localizeLocationString(locStr) {
 const raw = String(locStr || "").trim();
 if (!raw || activeLang === "en" || !activePack?.locations) return raw;
 const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
 if (!parts.length) return raw;
 const out = parts.map((part, idx) => {
 if (/^[A-Z]{2}$/.test(part)) return part;
 if (idx === 0) return localizeCityName(part);
 if (idx === parts.length - 1) {
 const asCountry = localizeCountryName(part, "");
 if (asCountry !== part) return asCountry;
 }
 return localizeStateName(part);
 });
 return out.join(", ");
}

/** Localize Trivia @param {*} candidateKeys @returns {*} */
export function localizeTrivia(candidateKeys) {
 const tr = activePack?.trivia;
 if (!tr || !Array.isArray(candidateKeys)) return null;
 const idxMap = tr.keys || tr.byKey;
 for (const raw of candidateKeys) {
 if (!raw) continue;
 const rawStr = String(raw).trim();
 const k = rawStr.toLowerCase();
 if (!k) continue;
 if (idxMap && tr.entries) {
 const eid = idxMap[k] !== undefined ? idxMap[k] : idxMap[rawStr];
 if (eid !== undefined && typeof tr.entries[eid] === "string" && tr.entries[eid].trim()) {
 return tr.entries[eid];
 }
 } else if (typeof tr[k] === "string" && tr[k].trim()) {
 return tr[k];
 }
 }
 return null;
}

/**
 * Merge localized Help pages and Glossary terms over the bundled English base content.
 * Any missing page or glossary term gracefully falls back to English.
 * @param {Array<object>} basePages English HELP_PAGES
 * @param {Array<object>} baseGlossary English HELP_GLOSSARY
 * @returns {{pages:Array<object>, glossary:Array<object>}} Localized help datasets
 */
export function localizeHelpContent(basePages, baseGlossary) {
 const helpPack = activePack?.help;
 if (!helpPack) return { pages: basePages, glossary: baseGlossary };
 const pageMap = helpPack.pages && typeof helpPack.pages === "object" ? helpPack.pages : {};
 const pages = (basePages || []).map((p) => {
 const loc = pageMap[p.id];
 if (!loc) return p;
 const isStPage = Boolean(p.isStandalone);
 let mergedBlocks = p.blocks;
 if (Array.isArray(loc.blocks) && loc.blocks.length > 0 && Array.isArray(p.blocks)) {
 const useStandalone = isStPage && Array.isArray(loc.standaloneBlocks) && loc.standaloneBlocks.length === p.blocks.length;
 const srcBlocks = useStandalone ? loc.standaloneBlocks : loc.blocks;
 mergedBlocks = p.blocks.map((blk, idx) => {
 const lb = srcBlocks[idx];
 if (!lb || typeof lb !== "object") return blk;
 const out = { ...blk };
 if (typeof lb.text === "string" && lb.text) out.text = lb.text;
 if (Array.isArray(lb.items) && lb.items.length) out.items = lb.items;
 if (typeof lb.caption === "string" && lb.caption) out.caption = lb.caption;
 return out;
 });
 }
 const rawShort = (isStPage && loc.standaloneShortTitle) ? loc.standaloneShortTitle : loc.shortTitle;
 const effSummary = (isStPage && loc.standaloneSummary) ? loc.standaloneSummary : (loc.summary || loc.intro || p.summary);
 return {
 ...p,
 title: (isStPage && loc.standaloneTitle) ? loc.standaloneTitle : (loc.title || p.title),
 shortTitle: (rawShort ? (Number.isFinite(p.num) ? rawShort.replace(/^\d+\.\s*/, `${p.num}. `) : rawShort) : p.shortTitle),
 summary: effSummary,
 intro: (isStPage && loc.standaloneSummary) ? loc.standaloneSummary : (loc.intro || loc.summary || p.intro),
 blocks: mergedBlocks
 };
 });
 const glossaryMap = helpPack.glossary && typeof helpPack.glossary === "object" ? helpPack.glossary : {};
 const glossary = (baseGlossary || []).map((g) => {
 const loc = glossaryMap[g.term];
 if (!loc) return g;
 return {
 ...g,
 term: loc.term || g.term,
 def: loc.def || g.def,
 category: loc.category || g.category
 };
 });
 return { pages, glossary };
}

/** Get Localized Wiki Url @param {*} enWikiTitle @param {*} obj @returns {*} */
export function getLocalizedWikiUrl(enWikiTitle, obj = null) {
 const meta = getLanguageMeta(activeLang);
 const wikiLang = meta.wikiLang || "en";
 if (wikiLang === "en" || !activePack) {
 return `https://en.wikipedia.org/wiki/${encodeURIComponent(String(enWikiTitle || "").replace(/ /g, "_"))}`;
 }
 // 1. Direct localized Wikipedia slug if provided in the language pack
 const slugKey = String(enWikiTitle || "").trim();
 const spacedKey = slugKey.replace(/_/g, " ");
 const objNameKey = String(obj?.name || "").trim();
 const locSlug =
 activePack.wiki?.[slugKey] ||
 activePack.wiki?.[spacedKey] ||
 activePack.wiki?.[slugKey.toLowerCase()] ||
 activePack.wiki?.[spacedKey.toLowerCase()] ||
 (objNameKey && (activePack.wiki?.[objNameKey] || activePack.wiki?.[objNameKey.toLowerCase()]));
 if (locSlug) {
 return `https://${wikiLang}.wikipedia.org/wiki/${encodeURIComponent(String(locSlug).replace(/ /g, "_"))}`;
 }
 // 2. If we have a localized name distinct from a pure catalog designation, use Special:Search
 const locName = obj ? localizeObjectName(obj) : "";
 if (locName && !/^(?:NGC|IC|HIP|HR|HD|M)\s*\d+$/i.test(locName)) {
 return `https://${wikiLang}.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(locName)}`;
 }
 // 3. Fallback to English Wikipedia for catalog-only identifiers
 return `https://en.wikipedia.org/wiki/${encodeURIComponent(String(enWikiTitle || "").replace(/ /g, "_"))}`;
}

/**
 * Return a crisp system font family stack suitable for 2D/WebGL Canvas labels
 * across Latin, Arabic, Cyrillic, Devanagari, and CJK scripts.
 * @returns {string} CSS font-family stack
 */
export function getCanvasFontFamily() {
 if (activeLang === "ar") {
 return '"Noto Sans Arabic", "Segoe UI", Tahoma, Arial, system-ui, sans-serif';
 }
 if (activeLang === "hi") {
 return '"Noto Sans Devanagari", "Kohinoor Devanagari", "Nirmala UI", system-ui, sans-serif';
 }
 if (activeLang === "zh-Hans" || activeLang === "ja" || activeLang === "ko") {
 return '"Noto Sans CJK SC", "PingFang SC", "Hiragino Sans", "Malgun Gothic", "Microsoft YaHei", system-ui, sans-serif';
 }
 return 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
}

/** Return localized star B-V color label @param {string} enLabel English label from bvToRgb @returns {string} Localized color label */
export function localizeStarColor(enLabel) {
 const map = { "Blue": "star.color_blue", "Blue-White": "star.color_blue_white", "White": "star.color_white", "Yellow-White": "star.color_yellow_white", "Yellow": "star.color_yellow", "Orange": "star.color_orange", "Orange-Red": "star.color_orange_red" };
 const k = map[String(enLabel || "").trim()];
 return k ? t(k) : (enLabel || "");
}

/** Return localized Help Credits (team roles/names/details and reference origins/usages), falling back to English @param {object} fallbackCredits Default HELP_CREDITS object @returns {object} Localized credits object */
export function getLocalizedHelpCredits(fallbackCredits) {
 const loc = activePack?.help?.credits;
 if (!loc || !fallbackCredits) return fallbackCredits;
 const isSt = Boolean(fallbackCredits.isStandalone);
 const teamLoc = (isSt && Array.isArray(loc.standaloneTeam)) ? loc.standaloneTeam : loc.team;
 const srcLoc = (isSt && Array.isArray(loc.standaloneSources)) ? loc.standaloneSources : loc.sources;
 const team = (fallbackCredits.team || []).map((item, i) => {
 const o = Array.isArray(teamLoc) ? teamLoc[i] : null;
 return o ? { role: o.role || item.role, name: o.name || item.name, detail: o.detail || item.detail } : item;
 });
 const sources = (fallbackCredits.sources || []).map((item, i) => {
 const o = Array.isArray(srcLoc) ? srcLoc[i] : null;
 return o ? { name: o.name || item.name, origin: o.origin || item.origin, usage: o.usage || item.usage } : item;
 });
 return { team, sources };
}
