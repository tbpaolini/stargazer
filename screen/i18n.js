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
  "hud.save": "Save",
  "hud.delete": "Delete",
  "hud.set": "Set",

  // Time Machine
  "tm.title": "Time Machine",
  "tm.close_title": "Close Time Machine",
  "tm.now": "Now",
  "tm.tz_label": "TZ:",
  "tm.tz_user": "User Local",
  "tm.tz_user_default": "User Local (Default)",
  "tm.tz_utc": "UTC",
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
  "info.ra_dec": "RA / Dec",
  "info.constellation": "Constellation",
  "info.distance": "Distance",
  "info.size": "Angular Size",
  "info.spectral": "Spectral Type",
  "info.phase": "Phase",
  "info.rise_set": "Rise / Set",
  "info.transit": "Transit",
  "info.type": "Type",
  "info.event_peak": "Peak Time",
  "info.event_window": "Window",
  "info.event_visibility": "Local Visibility",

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
  "cfg.lang_status_not_downloaded": "Not downloaded yet ({size}). Selecting it downloads automatically.",
  "cfg.lang_status_downloading": "Downloading {lang} language pack...",
  "cfg.lang_status_offline_unavailable": "Cannot download {lang} while offline. Staying in {fallback}.",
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
  "cfg.tog_kin": "Enable Kin Companion (Chat & Reminders)",
  "cfg.kin_checking": "Checking attached Kins...",
  "cfg.card_events": "Dynamic Celestial Events",
  "cfg.events_desc": "Hybrid offline + USNO eclipses & COBS comets.",
  "cfg.events_age": "Auto-refresh (days):",
  "cfg.events_update_now": "Update Events Now",
  "cfg.events_auto_refresh": "Auto-refresh events when online",
  "cfg.card_packs": "Offline Data Packs (Sky & Cities)",
  "cfg.card_catalogs": "Included Astronomy Catalogs",
  "cfg.packs_custom_url": "Use custom base URL (remote manifest)",
  "cfg.packs_verify_btn": "Verify / Download Pack",
  "cfg.packs_delete_btn": "Delete Pack",
  "cfg.packs_delete_confirm": "Delete all cached offline star, DSO & city packs?",
  "cfg.packs_confirm_delete": "Confirm Delete",
  "cfg.catalog_stars": "Stars (HYG v4.1)",
  "cfg.catalog_dsos": "Deep-Sky Objects",
  "cfg.catalog_cities": "Global Cities",
  "cfg.catalog_trivia": "Trivia Notes",
  "cfg.card_backup": "Backup & Restore Data",
  "cfg.backup_desc": "Export or restore JSON backups across Stargazer editions. Unsupported categories are ignored on import.",
  "cfg.bak_settings": "Settings & Presets",
  "cfg.bak_log": "Log, Favs & Pins",
  "cfg.bak_watchlists": "Watchlists",
  "cfg.bak_kin_settings": "Kin Options",
  "cfg.bak_kin_reminders": "Sky Reminders",
  "cfg.bak_kin_chats": "Kin Chat Logs",
  "cfg.backup_export": "⬇ Export Backup JSON",
  "cfg.backup_import": "⬆ Import Backup JSON",

  // Location Tab
  "loc.card_default": "Default Location (Home)",
  "loc.no_default": "No default location set yet.",
  "loc.always_default": "Always open app at Default Location",
  "loc.set_default": "Set Active as Default",
  "loc.edit_default_light": "Edit Default Lights",
  "loc.clear_default": "Clear Default",
  "loc.def_bortle": "Default Bortle:",
  "loc.def_mag": "Default Mag Filter:",
  "loc.def_daylight": "Daylight",
  "loc.def_weather": "Weather",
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
  "guide.no_log": "No observed objects logged yet. Mark objects as Observed from their info sheet.",

  // Modals
  "modal.confirm_title": "Confirm",
  "modal.export_title": "Export Preview",
  "modal.export_desc": "File download is unavailable here. Copy the exported transcript below:",
  "modal.export_copy": "Copy to clipboard",
  "modal.import_title": "Import Backup JSON",
  "modal.import_desc": "Choose a backup file or paste Stargazer backup JSON below:",
  "modal.import_choose": "Choose JSON File",
  "modal.import_apply": "Restore Backup",

  // Help UI
  "help.title": "Help & Astronomy Guide",
  "help.tab_guide": "Guide",
  "help.tab_glossary": "Glossary",
  "help.tab_credits": "Credits",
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
  "count.events": { one: "{count} event", other: "{count} events" },
  "count.hours": { one: "{count} hr", other: "{count} hrs" },
  "count.days": { one: "{count} day", other: "{count} days" },
  "count.windows": { one: "{count} window", other: "{count} windows" },

  // Dynamic Status / Weather / Events
  "status.loading_catalogs": "Loading catalogs...",
  "status.loading_language": "Loading {lang}...",
  "status.pack_installed": "Installed ({stars}, {dsos}, {cities}) — 4-point SHA-256 verified",
  "status.pack_core": "Core offline bundle active ({stars}, {dsos}, {cities}).",
  "status.manifest_remote": "Validation Mode: Remote Manifest ({url})",
  "status.manifest_local": "Validation Mode: Local Bundled Manifest (tamper-hardened default)",
  "status.events_updated": "Updated {date} ({eclipses}, {comets}).",
  "status.events_offline": "Offline moon/meteor/planet events active. Daily cron checks USNO & COBS.",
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
  "help.debug_title": "Debug & AI Guard"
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

/** @returns {object|null} Active loaded language pack object (null for English) */
export function getActiveLanguagePack() {
  return activePack;
}

/** @returns {"local"|"latin"} Active constellation display mode */
export function getConstellationNameMode() {
  return constellationNameMode;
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

/** Reset active language to bundled English. */
export function clearActiveLanguagePack() {
  setActiveLanguagePack(DEFAULT_LANG, null);
}

/** Apply `lang` and `dir` attributes to `document.documentElement` when running in a browser. */
export function applyDocumentDirection() {
  if (typeof document === "undefined" || !document.documentElement) return;
  const dir = getActiveDir();
  document.documentElement.lang = activeLang;
  document.documentElement.dir = dir;
  document.documentElement.classList.toggle("is-rtl", dir === "rtl");
}

/* Plural rules cache per locale */
const pluralRulesCache = new Map();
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
        ? String(params[name])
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
 * Format a Date in the active locale with Western digits (`0-9`).
 * @param {Date} date Date instance
 * @param {Intl.DateTimeFormatOptions} [opts] Intl options
 * @returns {string} Formatted date string
 */
export function formatLocaleDate(date, opts = { month: "short", day: "numeric", year: "numeric" }) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(activeLang, { numberingSystem: "latn", ...opts }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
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
 * Return localized lore for a constellation (falls back to English lore).
 * @param {{id?:string, lore?:string}} conObj Constellation object
 * @returns {string} Lore text
 */
export function localizeConstellationLore(conObj) {
  const entry = conObj?.id ? activePack?.constellations?.[conObj.id] : null;
  return (entry && typeof entry.lore === "string" && entry.lore.trim()) ? entry.lore : (conObj?.lore || "");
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
export function localizeEventText(text) {
  if (!text || !activePack?.events) return text || "";
  const ev = activePack.events;
  const s = String(text).trim();
  if (ev.names?.[s]) return ev.names[s];
  if (ev.types?.[s]) return ev.types[s];
  // Check 8 Moon phases
  const mp = localizeMoonPhase(s);
  if (mp !== s) return mp;
  // Handle "<Shower> Meteor Shower" where "<Shower>" is in ev.names (e.g. "Perseids Meteor Shower")
  const msM = /^(.+?)\s+Meteor Shower$/i.exec(s);
  if (msM && ev.names?.[msM[1]]) return ev.names[msM[1]];
  // Pattern-based fallback for dynamic event titles
  let out = s;
  if (/^Comet\s+/i.test(out) && (ev.types?.Comet || activePack.objects?.types?.Comet)) {
    out = out.replace(/^Comet\s+/i, `${ev.types?.Comet || activePack.objects.types.Comet} `);
  }
  if (ev.phrases && typeof ev.phrases === "object") {
    for (const [enPhrase, locPhrase] of Object.entries(ev.phrases)) {
      if (out.includes(enPhrase)) out = out.split(enPhrase).join(locPhrase);
    }
  }
  if (activePack.objects?.names) {
    for (const body of ["Sun", "Moon", "Mercury", "Venus", "Mars", "Jupiter", "Saturn", "Uranus", "Neptune", "Pluto"]) {
      const locBody = activePack.objects.names[body];
      if (locBody && new RegExp(`\b${body}\b`, "g").test(out)) {
        out = out.replace(new RegExp(`\b${body}\b`, "g"), locBody);
      }
    }
  }
  return out;
}

/**
 * Look up localized pop-science trivia for a list of candidate object/event keys.
 * Supports both `trivia.keys` and `trivia.byKey` index tables (case-insensitive).
 * Returns `null` when no localized entry exists so the caller falls back to English `trivia.tsv`.
 * @param {string[]} candidateKeys Candidate keys (e.g., ["sirius", "alpha canis majoris"])
 * @returns {string|null} Localized trivia text or null
 */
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
    return {
      ...p,
      title: loc.title || p.title,
      shortTitle: loc.shortTitle || p.shortTitle,
      summary: loc.summary || loc.intro || p.summary,
      intro: loc.intro || loc.summary || p.intro,
      sections: Array.isArray(loc.sections) && loc.sections.length > 0 ? loc.sections : p.sections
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

export function getLocalizedWikiUrl(enWikiTitle, obj = null) {
  const meta = getLanguageMeta(activeLang);
  const wikiLang = meta.wikiLang || "en";
  if (wikiLang === "en" || !activePack) {
    return `https://en.wikipedia.org/wiki/${encodeURIComponent(String(enWikiTitle || "").replace(/ /g, "_"))}`;
  }
  // 1. Direct localized Wikipedia slug if provided in the language pack
  const slugKey = String(enWikiTitle || "").trim();
  const locSlug = activePack.wiki?.[slugKey] || activePack.wiki?.[slugKey.toLowerCase()];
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
