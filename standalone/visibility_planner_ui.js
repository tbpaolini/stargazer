/** @file Standalone Visibility Planner floating window: multi-object/event/count window scanner, feasibility checks, Jump to Window, .ics export, and saved Watchlists */
import { readKinJson, writeKinFile, saveKinFile, fetchPlannerWeather } from "./platform_bridge.js";
import { findUpcomingWindows, buildWindowIcs } from "./planner_engine.js";
import { resolveReminderLocation } from "./visibility_engine.js";
import { checkReminderFeasibility, normalizeReminderTargets } from "../screen/reminder_feasibility.js";
import { searchObjectsWithFuzzy, searchCitiesWithFuzzy } from "../screen/search_utils.js";
import { searchEvents, formatDateTimeInTz, formatUtcOffset, resolveIanaOffsetMinutes } from "../screen/events_engine.js";
import {
  mk,
  mkOpt,
  uid,
  normalizeTimeWindow,
  formatTimeWindowLabel,
  parseTimeMinutes,
  parseCoordQuery,
  appendTextWithNvEmojis
} from "../screen/shared_utils.js";

export const WATCHLISTS_PATH = "state/planner_watchlists.json";
const MAX_WATCHLISTS = 50;
const OPTICS_LABELS = {
  naked_eye: "Naked Eye",
  amateur: "Binoculars / Scope",
  long_exposure: "Long Exposure"
};
const TRIGGER_LABELS = {
  object_best_vis: "Object(s) Best Visibility",
  visible_count: "Visible Objects / Events Count",
  event_best_vis: "Event Peak Visibility",
  event_before: "Before Event Starts"
};

function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = String(v);
    else if (k === "text") node.textContent = String(v);
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, String(v));
  }
  for (const c of kids) {
    if (c === null || c === undefined || c === false) continue;
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

function attachAutocomplete(inputEl, listEl, getSuggestions, onSelect) {
  let activeIdx = -1;
  let items = [];
  const close = () => {
    items = [];
    activeIdx = -1;
    listEl.replaceChildren();
    listEl.classList.add("hidden");
  };
  const render = () => {
    const q = inputEl.value.trim();
    items = q ? (getSuggestions(q) || []).slice(0, 8) : [];
    activeIdx = -1;
    listEl.replaceChildren();
    if (!items.length) { listEl.classList.add("hidden"); return; }
    items.forEach((it, idx) => {
      const btn = el("button", { type: "button", class: "kin-ac-item", "data-idx": String(idx) },
        el("strong", { text: it.label }),
        el("span", { class: "muted-small", text: it.sub || "" })
      );
      btn.addEventListener("pointerdown", (ev) => {
        ev.preventDefault();
        onSelect(it);
        close();
      });
      listEl.appendChild(btn);
    });
    listEl.classList.remove("hidden");
  };
  const highlight = () => {
    listEl.querySelectorAll(".kin-ac-item").forEach((b, i) => b.classList.toggle("active", i === activeIdx));
  };
  inputEl.addEventListener("input", render);
  inputEl.addEventListener("focus", render);
  inputEl.addEventListener("blur", () => setTimeout(close, 160));
  inputEl.addEventListener("keydown", (ev) => {
    if (listEl.classList.contains("hidden") || !items.length) return;
    if (ev.key === "ArrowDown") { ev.preventDefault(); activeIdx = (activeIdx + 1) % items.length; highlight(); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); activeIdx = (activeIdx - 1 + items.length) % items.length; highlight(); }
    else if (ev.key === "Enter" && activeIdx >= 0 && items[activeIdx]) { ev.preventDefault(); ev.stopPropagation(); onSelect(items[activeIdx]); close(); }
    else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation(); close(); }
  });
}

function formatWinRange(win, loc, host) {
  const sDt = new Date(win.startMs);
  const pDt = new Date(win.peakMs ?? win.startMs);
  const eDt = new Date(win.endMs);
  const locOff = loc?.tz ? resolveIanaOffsetMinutes(loc.tz, pDt) : null;
  const fallback = host?.getDisplayTzInfo?.(pDt);
  const offMin = locOff !== null ? locOff : (fallback?.offsetMin ?? 0);
  const tzLbl = locOff !== null ? `${loc.tz.split("/").pop().replace(/_/g, " ")} (${formatUtcOffset(offMin)})` : formatUtcOffset(offMin);
  const startStr = formatDateTimeInTz(sDt, offMin, { includeDate: true, includeTime: true, includeYear: true });
  const peakStr = formatDateTimeInTz(pDt, offMin, { includeDate: false, includeTime: true });
  const sameDay = formatDateTimeInTz(sDt, offMin, { includeDate: true, includeTime: false }) === formatDateTimeInTz(eDt, offMin, { includeDate: true, includeTime: false });
  const endStr = formatDateTimeInTz(eDt, offMin, { includeDate: !sameDay, includeTime: true });
  return {
    header: `${startStr} – ${endStr} ${tzLbl}`,
    peak: win.peakMs && Math.abs(win.peakMs - win.startMs) > 60000 ? `Peak ~${peakStr}` : ""
  };
}

function buildAutoTitle(q) {
  if (q.triggerType === "object_best_vis") {
    const names = (q.targets || []).map((t) => t.name || t.query).filter(Boolean);
    if (!names.length) return "Sky Target Window";
    if (names.length === 1) return names[0];
    const modeTag = q.matchMode === "any" ? "any of " : q.matchMode === "at_least" ? `${q.matchMinCount}+ of ` : "";
    return `${modeTag}${names.slice(0, 3).join(", ")}${names.length > 3 ? "…" : ""}`;
  }
  if (q.triggerType === "visible_count") {
    return `${q.minCount}+ visible ${q.category === "any" ? "objects/events" : q.category}`;
  }
  return q.eventQuery ? `${q.eventQuery}` : "Celestial Event";
}

function sanitizeFileSlug(str) {
  return String(str || "window").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "window";
}

/** Create and mount the standalone floating Visibility Planner window. */
export function createVisibilityPlanner(host) {
  let watchlists = [];
  let activeTab = "finder";
  let editingId = null;
  let draftTargets = [{ query: "", resolved: null }];
  let draftCustomLoc = null;
  let lastScan = null;
  let lastQuery = null;
  let titleUserEdited = false;
  let scanRequestId = 0;
  let watchScanInFlight = false;

  const appRoot = document.getElementById("app") || document.body;

  const headTitle = el("h2", { class: "help-win-title", text: "Visibility Planner" });
  const closeBtn = el("button", { id: "planner-close-btn", type: "button", class: "icon-btn", title: "Close Planner", "aria-label": "Close Planner", text: "✕" });
  const head = el("div", { id: "planner-drag-handle", class: "drawer-header sheet-header", title: "Drag to move" },
    el("div", { class: "obj-title-wrap" },
      el("span", { class: "drag-grip", "aria-hidden": "true", text: "⋮⋮" }),
      el("span", { class: "planner-head-icon", "aria-hidden": "true", text: "✦" }),
      headTitle
    ),
    closeBtn
  );

  const tabFinderBtn = el("button", { id: "tab-planner-finder", type: "button", class: "tab-btn active", text: "Find Windows" });
  const tabWatchBtn = el("button", { id: "tab-planner-watch", type: "button", class: "tab-btn", text: "Watchlists (0)" });
  const tabBar = el("div", { class: "tab-bar" }, tabFinderBtn, tabWatchBtn);

  // --- Finder Controls ---
  const triggerSel = el("select", { id: "pl-trigger-type", class: "input-dark input-compact" },
    mkOpt("object_best_vis", "Object(s) Best Visibility"),
    mkOpt("visible_count", "Visible Objects / Events Count"),
    mkOpt("event_best_vis", "Event Peak Visibility"),
    mkOpt("event_before", "Before Event Starts")
  );
  const horizonSel = el("select", { id: "pl-horizon-days", class: "input-dark input-compact" },
    mkOpt("30", "Next 30 days"),
    mkOpt("90", "Next 90 days"),
    mkOpt("180", "Next 180 days"),
    mkOpt("365", "Next 365 days")
  );
  horizonSel.value = "90";
  const maxWinInp = el("input", { id: "pl-max-windows", type: "number", min: "1", max: "10", value: "5", class: "input-dark input-compact", style: "max-width:64px;" });

  const objectsRows = el("div", { id: "pl-objects-rows", class: "list-stack" });
  const addObjBtn = el("button", { id: "btn-pl-add-obj", type: "button", class: "mini-btn", text: "＋ Add object" });
  const matchModeSel = el("select", { id: "pl-match-mode", class: "input-dark input-compact" },
    mkOpt("all", "All objects"),
    mkOpt("any", "Any object"),
    mkOpt("at_least", "At least K")
  );
  const matchKInp = el("input", { id: "pl-match-k", type: "number", min: "1", max: "10", value: "2", class: "input-dark input-compact hidden", style: "max-width:58px;" });
  const matchWrap = el("div", { class: "coord-row hidden", style: "align-items:center;" }, matchModeSel, matchKInp);
  const objectsBox = el("div", { id: "pl-objects-box", class: "kin-rem-objects-box" },
    objectsRows,
    el("div", { class: "coord-row", style: "align-items:center;justify-content:space-between;margin-top:4px;" }, addObjBtn, matchWrap)
  );

  const eventInp = el("input", { id: "pl-event-query", type: "text", class: "input-dark input-compact", autocomplete: "off", placeholder: "Event (e.g. Perseids, Eclipse, Full Moon)..." });
  const eventAc = el("div", { id: "pl-event-ac", class: "kin-ac-list hidden" });
  const eventWrap = el("div", { id: "pl-event-wrap", class: "kin-ac-wrap hidden" }, eventInp, eventAc);

  const leadInp = el("input", { id: "pl-lead-min", type: "number", min: "5", max: "720", value: "30", class: "input-dark input-compact", style: "max-width:84px;" });
  const leadRow = el("div", { id: "pl-row-lead", class: "coord-row hidden", style: "align-items:center;" },
    el("label", { for: "pl-lead-min", class: "muted-small", text: "Lead before event (min):" }),
    leadInp
  );

  const minCountInp = el("input", { id: "pl-min-count", type: "number", min: "1", max: "50", value: "3", class: "input-dark input-compact", style: "max-width:74px;" });
  const countCatSel = el("select", { id: "pl-count-cat", class: "input-dark input-compact" },
    mkOpt("any", "Objects or Events"),
    mkOpt("planets", "Planets"),
    mkOpt("dsos", "Deep-Sky Objects"),
    mkOpt("events", "Celestial Events")
  );
  const countRow = el("div", { id: "pl-row-count", class: "coord-row hidden" }, minCountInp, countCatSel);

  const locModeSel = el("select", { id: "pl-loc-mode", class: "input-dark input-compact" },
    mkOpt("current", "Location: Current"),
    mkOpt("default", "Location: Default (Home)"),
    mkOpt("preset", "Location: Saved preset"),
    mkOpt("custom", "Location: Custom city / coords")
  );
  const locPresetSel = el("select", { id: "pl-loc-preset", class: "input-dark input-compact hidden" });
  const locCustomInp = el("input", { id: "pl-loc-custom-input", type: "text", class: "input-dark input-compact", autocomplete: "off", placeholder: "Type city/country or lat, lon..." });
  const locCustomAc = el("div", { id: "pl-loc-ac", class: "kin-ac-list hidden" });
  const locCustomWrap = el("div", { id: "pl-loc-custom-wrap", class: "kin-ac-wrap hidden" }, locCustomInp, locCustomAc);
  const locSummary = el("div", { id: "pl-loc-summary", class: "muted-small" });

  const opticsSel = el("select", { id: "pl-optics-mode", class: "input-dark input-compact" },
    mkOpt("naked_eye", "Naked Eye"),
    mkOpt("amateur", "Binoculars / Scope"),
    mkOpt("long_exposure", "Long Exposure")
  );
  const useLightChk = el("input", { id: "pl-use-light", type: "checkbox", checked: true });
  const regionModeSel = el("select", { id: "pl-region-mode", class: "input-dark input-compact", style: "max-width:150px;" },
    mkOpt("none", "Any Sky Direction"),
    mkOpt("cardinal", "Cardinal Sector"),
    mkOpt("custom", "Custom Az/Alt")
  );
  const cardSel = el("select", { id: "pl-region-cardinal", class: "input-dark input-compact" },
    ...["N", "NE", "E", "SE", "S", "SW", "W", "NW"].map((d) => mkOpt(d, d))
  );
  const cardWrap = el("label", { class: "kin-rem-field hidden", for: "pl-region-cardinal" }, el("span", { class: "muted-small", text: "Direction" }), cardSel);
  const azMinInp = el("input", { id: "pl-az-min", type: "number", min: "0", max: "360", placeholder: "0", class: "input-dark input-compact" });
  const azMinWrap = el("label", { class: "kin-rem-field hidden", for: "pl-az-min" }, el("span", { class: "muted-small", text: "Az min (°)" }), azMinInp);
  const azMaxInp = el("input", { id: "pl-az-max", type: "number", min: "0", max: "360", placeholder: "360", class: "input-dark input-compact" });
  const azMaxWrap = el("label", { class: "kin-rem-field hidden", for: "pl-az-max" }, el("span", { class: "muted-small", text: "Az max (°)" }), azMaxInp);
  const altMinInp = el("input", { id: "pl-alt-min", type: "number", min: "0", max: "90", value: "10", placeholder: "10", class: "input-dark input-compact" });
  const altMinWrap = el("label", { class: "kin-rem-field", for: "pl-alt-min" }, el("span", { class: "muted-small", text: "Min Alt (°)" }), altMinInp);
  const curViewBtn = el("button", { type: "button", class: "mini-btn", style: "align-self:flex-end;", title: "Capture current map view direction" });
  appendTextWithNvEmojis(curViewBtn, "🎯 Current View");
  const regionBox = el("div", { id: "pl-region-box", class: "kin-rem-region-grid hidden" }, cardWrap, azMinWrap, azMaxWrap, altMinWrap, curViewBtn);

  const twModeSel = el("select", { id: "pl-tw-mode", class: "input-dark input-compact" },
    mkOpt("any", "Any time"),
    mkOpt("custom", "Custom hours")
  );
  const twStartInp = el("input", { id: "pl-tw-start", type: "time", value: "19:00", class: "input-dark input-compact" });
  const twEndInp = el("input", { id: "pl-tw-end", type: "time", value: "23:30", class: "input-dark input-compact" });
  const twBox = el("div", { class: "coord-row hidden", style: "gap:6px;align-items:flex-end;" },
    el("label", { class: "kin-rem-field", for: "pl-tw-start" }, el("span", { class: "muted-small", text: "Start" }), twStartInp),
    el("label", { class: "kin-rem-field", for: "pl-tw-end" }, el("span", { class: "muted-small", text: "End" }), twEndInp)
  );
  const twHint = el("div", { class: "muted-small hidden" });

  const wlTitleInp = el("input", { id: "pl-wl-title", type: "text", class: "input-dark input-compact", placeholder: "Optional watchlist label..." });
  const feasBox = el("div", { id: "pl-feas-box", class: "planner-feas hidden" });
  const scanBtn = el("button", { id: "btn-pl-scan", type: "button", class: "mini-btn accent", text: "Find Upcoming Windows" });
  const saveWlBtn = el("button", { id: "btn-pl-save-wl", type: "button", class: "mini-btn", text: "☆ Save to Watchlist" });
  const cancelEditBtn = el("button", { id: "btn-pl-cancel-edit", type: "button", class: "mini-btn hidden", text: "Cancel Edit" });

  const formCard = el("div", { class: "kin-rem-form-card" },
    el("div", { class: "coord-row" }, triggerSel),
    objectsBox,
    eventWrap,
    leadRow,
    countRow,
    el("div", { class: "coord-row", style: "align-items:center;" }, locModeSel, locPresetSel),
    locCustomWrap,
    locSummary,
    el("div", { class: "coord-row", style: "align-items:center;" },
      el("label", { class: "kin-rem-field", for: "pl-optics-mode" }, el("span", { class: "muted-small", text: "Optics / Exposure" }), opticsSel),
      el("label", { class: "kin-rem-field", for: "pl-horizon-days" }, el("span", { class: "muted-small", text: "Scan Horizon" }), horizonSel),
      el("label", { class: "kin-rem-field", for: "pl-max-windows", style: "flex:0 0 74px;min-width:68px;" }, el("span", { class: "muted-small", text: "Max Wins" }), maxWinInp)
    ),
    el("div", { class: "coord-row", style: "align-items:center;justify-content:space-between;flex-wrap:wrap;" },
      el("label", { class: "toggle" }, useLightChk, el("span", { text: "Respect Light, Daylight & Weather" })),
      regionModeSel
    ),
    regionBox,
    el("div", { class: "coord-row", style: "align-items:flex-end;justify-content:space-between;flex-wrap:wrap;" },
      el("label", { class: "kin-rem-field", for: "pl-tw-mode", style: "min-width:130px;flex:1;" }, el("span", { class: "muted-small", text: "Local Time Window" }), twModeSel),
      twBox
    ),
    twHint,
    wlTitleInp,
    feasBox,
    el("div", { class: "btn-row" }, scanBtn, saveWlBtn, cancelEditBtn)
  );

  const resultsHeader = el("div", { class: "planner-res-head hidden" });
  const resultsBox = el("div", { id: "pl-results", class: "list-stack" });
  const finderPane = el("div", { class: "drawer-body planner-body" }, formCard, resultsHeader, resultsBox);

  // --- Watchlists Pane ---
  const scanAllBtn = el("button", { id: "btn-pl-scan-all", type: "button", class: "mini-btn accent", text: "Scan All" });
  const clearAllBtn = el("button", { id: "btn-pl-clear-wl", type: "button", class: "mini-btn danger", text: "Clear All" });
  const wlCtrlRow = el("div", { class: "kin-rem-ctrl-row" },
    el("span", { class: "muted-small", text: "Saved in browser storage" }),
    el("div", { class: "btn-row" }, scanAllBtn, clearAllBtn)
  );
  const wlListBox = el("div", { id: "pl-watchlists-list", class: "list-stack" });
  const watchPane = el("div", { class: "drawer-body planner-body hidden" }, wlCtrlRow, wlListBox);

  const resizeHandle = el("div", { id: "planner-resize-handle", class: "resize-grip", title: "Drag corner to resize", "aria-label": "Resize Visibility Planner" });
  const win = el("aside", {
    id: "planner-panel",
    class: "sheet planner-sheet anim-panel",
    role: "dialog",
    "aria-label": "Visibility Planner and Watchlists",
    "aria-hidden": "true",
    inert: true
  }, head, tabBar, finderPane, watchPane, resizeHandle);
  appRoot.appendChild(win);

  host?.makeDraggableResizable?.(win, head, resizeHandle);
  host?.windowManager?.registerWindow?.(win);

  function waitNextFrame() {
    return new Promise((resolve) => {
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => setTimeout(resolve, 0));
      } else {
        setTimeout(resolve, 16);
      }
    });
  }

  function scrollPlannerTo(targetEl) {
    if (!targetEl || !finderPane) return;
    const reduceMotion = document.documentElement.classList.contains("no-animations") ||
      (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    const behavior = reduceMotion ? "auto" : "smooth";
    const paneRect = finderPane.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    const desiredTop = Math.max(0, finderPane.scrollTop + (targetRect.top - paneRect.top) - 8);
    if (typeof finderPane.scrollTo === "function") {
      finderPane.scrollTo({ top: desiredTop, behavior });
    } else {
      finderPane.scrollTop = desiredTop;
    }
  }

  function buildScanningCard(primaryText, subtitleText = "") {
    return el("div", { class: "card planner-scanning-card", role: "status", "aria-live": "polite" },
      el("span", { class: "vis-spinner", "aria-hidden": "true" }),
      el("div", {},
        el("div", { class: "planner-scanning-title", text: primaryText }),
        subtitleText ? el("div", { class: "planner-scanning-sub", text: subtitleText }) : null
      )
    );
  }

  function formatCityEntry(city) {
    const displayName = [city.n, city.s && city.s !== city.n ? city.s : "", city.c].filter(Boolean).join(", ");
    const regionLabel = [city.s && city.s !== city.n ? city.s : "", city.cn || city.c].filter(Boolean).join(", ");
    return {
      label: displayName,
      sub: `${regionLabel}${Number.isFinite(city.b) ? ` • B${city.b}` : ""}`,
      item: {
        name: displayName,
        lat: city.lat,
        lon: city.lon,
        tz: city.tz || null,
        bortle: city.b ?? host.getState().bortle
      }
    };
  }

  function tryResolveCustomLocationFromInput() {
    const term = locCustomInp.value.trim();
    if (!term) return null;
    const coords = parseCoordQuery(term);
    if (coords) {
      return {
        name: `Custom (${coords.lat.toFixed(2)}, ${coords.lon.toFixed(2)})`,
        lat: coords.lat,
        lon: coords.lon,
        tz: null,
        bortle: host.getState().bortle
      };
    }
    host.ensureCitiesLoaded?.();
    const { results } = searchCitiesWithFuzzy(host.getCatalogs()?.cities || [], term, { limit: 1 });
    if (results.length) {
      return formatCityEntry(results[0]).item;
    }
    return null;
  }

  function syncLocPresets() {
    const st = host.getState();
    const prev = locPresetSel.value;
    locPresetSel.replaceChildren();
    (st.presets || []).forEach((p, idx) => locPresetSel.appendChild(mkOpt(String(idx), p.name)));
    if (prev && [...locPresetSel.options].some((o) => o.value === prev)) locPresetSel.value = prev;
  }

  function getResolvedLocationSpec({ strict = false } = {}) {
    const st = host.getState();
    const mode = locModeSel.value;
    const eqMode = opticsSel.value || st.equipmentMode || "naked_eye";
    if (mode === "default") {
      if (st.defaultLocation) {
        const def = st.defaultLocation;
        return {
          mode: "default",
          snapshot: { name: def.name, lat: def.lat, lon: def.lon, tz: def.tz || null, bortle: def.lightSettings?.bortle ?? def.bortle ?? st.bortle, equipmentMode: eqMode }
        };
      }
      if (strict) {
        return {
          mode: "default",
          error: "No Default (Home) location is set yet. Set one in Settings → Location, or choose another location mode."
        };
      }
      return {
        mode: "default",
        missingNotice: "No Default (Home) location configured — set one in Settings → Location",
        snapshot: { name: st.location.name, lat: st.location.lat, lon: st.location.lon, tz: st.location.tz || null, bortle: st.bortle, equipmentMode: eqMode }
      };
    }
    if (mode === "preset") {
      const idx = Number(locPresetSel.value);
      const p = st.presets?.[idx];
      if (p) {
        return {
          mode: "preset",
          presetName: p.name,
          snapshot: { name: p.name, lat: p.lat, lon: p.lon, tz: p.tz || null, bortle: p.lightSettings?.bortle ?? p.bortle ?? st.bortle, equipmentMode: eqMode }
        };
      }
      if (strict) {
        return {
          mode: "preset",
          error: "No saved location presets are available. Save a preset in Settings → Location, or choose another location mode."
        };
      }
    }
    if (mode === "custom") {
      if (draftCustomLoc) {
        return {
          mode: "custom",
          snapshot: { name: draftCustomLoc.name, lat: draftCustomLoc.lat, lon: draftCustomLoc.lon, tz: draftCustomLoc.tz || null, bortle: draftCustomLoc.bortle ?? st.bortle, equipmentMode: eqMode }
        };
      }
      if (strict) {
        const resolved = tryResolveCustomLocationFromInput();
        if (resolved) {
          draftCustomLoc = resolved;
          locCustomInp.value = resolved.name;
          syncFormUi();
          return {
            mode: "custom",
            snapshot: { name: resolved.name, lat: resolved.lat, lon: resolved.lon, tz: resolved.tz || null, bortle: resolved.bortle ?? st.bortle, equipmentMode: eqMode }
          };
        }
        return {
          mode: "custom",
          error: "Enter a valid city name or coordinates (lat, lon) for Custom location."
        };
      }
      const typed = locCustomInp.value.trim();
      return {
        mode: "custom",
        missingNotice: typed
          ? `Will resolve "${typed}" on scan (or pick a suggestion)`
          : "Enter a city name or coordinates (lat, lon)",
        snapshot: { name: st.location.name, lat: st.location.lat, lon: st.location.lon, tz: st.location.tz || null, bortle: st.bortle, equipmentMode: eqMode }
      };
    }
    return {
      mode: "current",
      snapshot: { name: st.location.name, lat: st.location.lat, lon: st.location.lon, tz: st.location.tz || null, bortle: st.bortle, equipmentMode: eqMode }
    };
  }

  function renderObjectRows() {
    objectsRows.replaceChildren();
    const cats = host.getCatalogs();
    const locSpec = getResolvedLocationSpec();
    const refDate = host.getSnapshotDate();
    draftTargets.forEach((entry, idx) => {
      const row = mk("div", "kin-rem-obj-row");
      const wrap = mk("div", "kin-ac-wrap");
      wrap.style.flex = "1";
      const inp = el("input", { type: "text", class: "input-dark input-compact", autocomplete: "off", placeholder: idx === 0 ? "Object (e.g. Saturn, M31, Sirius)" : `Object #${idx + 1}...` });
      inp.value = entry.query || "";
      inp.addEventListener("input", () => { entry.query = inp.value.trim(); entry.resolved = null; clearFeasBox(); });
      const ac = mk("div", "kin-ac-list hidden");
      attachAutocomplete(
        inp, ac,
        (term) => searchObjectsWithFuzzy(term, cats, refDate, { lat: locSpec.snapshot.lat, lon: locSpec.snapshot.lon, showHidden: true, limit: 8 }).map((m) => {
          const o = m.obj;
          return {
            label: o.name || o.messier || o.id || o.bf || `HIP ${o.hip}`,
            sub: `${o.type || o.kind}${Number.isFinite(o.mag) ? ` • mag ${o.mag.toFixed(1)}` : ""}${m.visible ? "" : ` • ${m.reason}`}`,
            item: o
          };
        }),
        (sel) => { inp.value = sel.label; entry.query = sel.label; entry.resolved = sel.item; clearFeasBox(); }
      );
      wrap.append(inp, ac);
      row.appendChild(wrap);
      if (draftTargets.length > 1) {
        const rm = el("button", { type: "button", class: "mini-btn danger", title: "Remove object", text: "✕" });
        rm.addEventListener("click", () => { draftTargets.splice(idx, 1); renderObjectRows(); syncFormUi(); });
        row.appendChild(rm);
      }
      objectsRows.appendChild(row);
    });
    matchWrap.classList.toggle("hidden", draftTargets.length < 2);
    matchKInp.classList.toggle("hidden", matchModeSel.value !== "at_least");
    matchKInp.max = String(Math.max(1, draftTargets.length));
  }

  function clearFeasBox() {
    feasBox.replaceChildren();
    feasBox.classList.add("hidden");
  }

  function formatFeasibilityMessage(msg) {
    return String(msg || "")
      .replace(/\(naked_eye\)/g, `(${OPTICS_LABELS.naked_eye})`)
      .replace(/\(amateur\)/g, `(${OPTICS_LABELS.amateur})`)
      .replace(/\(long_exposure\)/g, `(${OPTICS_LABELS.long_exposure})`);
  }

  function showFeasReport(hardErrors = [], softWarnings = []) {
    feasBox.replaceChildren();
    if (!hardErrors.length && !softWarnings.length) {
      feasBox.classList.add("hidden");
      return;
    }
    if (hardErrors.length) {
      const errDiv = el("div", { class: "planner-feas-err" });
      for (const msg of hardErrors) errDiv.appendChild(el("div", { text: `✕ ${formatFeasibilityMessage(msg)}` }));
      feasBox.appendChild(errDiv);
    }
    if (softWarnings.length) {
      const warnDiv = el("div", { class: "kin-warn" });
      for (const msg of softWarnings) warnDiv.appendChild(el("div", { text: `⚠ ${formatFeasibilityMessage(msg)}` }));
      feasBox.appendChild(warnDiv);
    }
    feasBox.classList.remove("hidden");
  }

  function syncFormUi() {
    const t = triggerSel.value;
    objectsBox.classList.toggle("hidden", t !== "object_best_vis");
    eventWrap.classList.toggle("hidden", t !== "event_before" && t !== "event_best_vis");
    leadRow.classList.toggle("hidden", t !== "event_before");
    countRow.classList.toggle("hidden", t !== "visible_count");
    matchWrap.classList.toggle("hidden", t !== "object_best_vis" || draftTargets.length < 2);
    matchKInp.classList.toggle("hidden", matchModeSel.value !== "at_least");
    syncLocPresets();
    locPresetSel.classList.toggle("hidden", locModeSel.value !== "preset");
    locCustomWrap.classList.toggle("hidden", locModeSel.value !== "custom");
    const spec = getResolvedLocationSpec();
    if (spec.missingNotice) {
      locSummary.textContent = spec.missingNotice;
    } else {
      const s = spec.snapshot;
      locSummary.textContent = `${s.name} • B${s.bortle} • ${OPTICS_LABELS[s.equipmentMode] || s.equipmentMode}${s.tz ? ` • ${s.tz}` : ""}`;
    }
    const rm = regionModeSel.value;
    regionBox.classList.toggle("hidden", rm === "none");
    cardWrap.classList.toggle("hidden", rm !== "cardinal");
    azMinWrap.classList.toggle("hidden", rm !== "custom");
    azMaxWrap.classList.toggle("hidden", rm !== "custom");
    const twOn = twModeSel.value === "custom";
    twBox.classList.toggle("hidden", !twOn);
    if (twOn) {
      const sMin = parseTimeMinutes(twStartInp.value), eMin = parseTimeMinutes(twEndInp.value);
      twHint.textContent = sMin !== null && eMin !== null && sMin > eMin ? "Overnight window (crosses local midnight)." : "Evaluated in target location local time.";
      twHint.classList.remove("hidden");
    } else twHint.classList.add("hidden");
    saveWlBtn.textContent = editingId ? "Save Watchlist Changes" : "☆ Save to Watchlist";
    cancelEditBtn.classList.toggle("hidden", !editingId);
  }

  function readQueryFromForm({ strict = false } = {}) {
    const triggerType = triggerSel.value;
    const locSpec = getResolvedLocationSpec({ strict });
    if (locSpec.error) return { error: locSpec.error };
    const targets = triggerType === "object_best_vis"
      ? draftTargets.filter((t) => t.query && t.query.trim()).map((t) => {
        const o = t.resolved;
        return {
          query: t.query.trim(),
          name: o?.name || o?.messier || o?.id || t.query.trim(),
          kind: o?.kind || null,
          id: o?.id || o?.messier || (o?.hip ? `HIP ${o.hip}` : null),
          ra: Number.isFinite(o?.ra) ? o.ra : null,
          dec: Number.isFinite(o?.dec) ? o.dec : null,
          mag: Number.isFinite(o?.mag) ? o.mag : null,
          eventType: o?.eventType || null,
          orbit: o?.orbit || null
        };
      })
      : [];
    const rm = regionModeSel.value;
    const skyRegion = rm === "none" ? { enabled: false } : {
      enabled: true,
      mode: rm,
      cardinal: rm === "cardinal" ? cardSel.value : undefined,
      minAz: rm === "custom" ? (azMinInp.value === "" ? undefined : Number(azMinInp.value)) : undefined,
      maxAz: rm === "custom" ? (azMaxInp.value === "" ? undefined : Number(azMaxInp.value)) : undefined,
      minAlt: altMinInp.value === "" ? 0 : Number(altMinInp.value)
    };
    const timeWindow = twModeSel.value === "custom"
      ? normalizeTimeWindow({ enabled: true, start: twStartInp.value, end: twEndInp.value })
      : { enabled: false };
    const q = {
      triggerType,
      targets,
      targetQuery: targets[0]?.query || "",
      matchMode: matchModeSel.value || "all",
      matchMinCount: Math.max(1, Math.min(10, parseInt(matchKInp.value, 10) || 2)),
      eventQuery: eventInp.value.trim(),
      leadMinutes: Math.max(5, Math.min(720, parseInt(leadInp.value, 10) || 30)),
      minCount: Math.max(1, Math.min(50, parseInt(minCountInp.value, 10) || 3)),
      category: countCatSel.value || "any",
      locationSpec: locSpec,
      bortle: locSpec.snapshot.bortle,
      equipmentMode: locSpec.snapshot.equipmentMode,
      useLightSettings: Boolean(useLightChk.checked),
      skyRegion,
      timeWindow,
      scanDays: Math.max(1, Math.min(365, parseInt(horizonSel.value, 10) || 90)),
      maxWindows: Math.max(1, Math.min(10, parseInt(maxWinInp.value, 10) || 5))
    };
    q.title = wlTitleInp.value.trim() || buildAutoTitle(q);
    return q;
  }

  function loadQueryIntoForm(q) {
    triggerSel.value = q.triggerType || "object_best_vis";
    const normTargets = normalizeReminderTargets(q);
    draftTargets = normTargets.length
      ? normTargets.map((t) => ({ query: t.query || t.name || "", resolved: Number.isFinite(t.ra) ? t : null }))
      : [{ query: "", resolved: null }];
    matchModeSel.value = q.matchMode || "all";
    matchKInp.value = String(q.matchMinCount || 2);
    eventInp.value = q.eventQuery || "";
    leadInp.value = String(q.leadMinutes || 30);
    minCountInp.value = String(q.minCount || 3);
    countCatSel.value = q.category || "any";
    const spec = q.locationSpec;
    if (spec?.mode === "default") locModeSel.value = "default";
    else if (spec?.mode === "preset") {
      locModeSel.value = "preset";
      syncLocPresets();
      const idx = (host.getState().presets || []).findIndex((p) => p.name === spec.presetName);
      if (idx >= 0) locPresetSel.value = String(idx);
    } else if (spec?.mode === "custom" && spec.snapshot) {
      locModeSel.value = "custom";
      draftCustomLoc = { ...spec.snapshot };
      locCustomInp.value = spec.snapshot.name || "";
    } else {
      locModeSel.value = "current";
    }
    opticsSel.value = q.equipmentMode || spec?.snapshot?.equipmentMode || host.getState().equipmentMode || "naked_eye";
    useLightChk.checked = q.useLightSettings !== false;
    const reg = q.skyRegion;
    if (reg?.enabled) {
      regionModeSel.value = reg.mode === "custom" ? "custom" : "cardinal";
      if (reg.cardinal) cardSel.value = reg.cardinal;
      azMinInp.value = Number.isFinite(reg.minAz) ? String(reg.minAz) : "";
      azMaxInp.value = Number.isFinite(reg.maxAz) ? String(reg.maxAz) : "";
      altMinInp.value = Number.isFinite(reg.minAlt) ? String(reg.minAlt) : "10";
    } else regionModeSel.value = "none";
    const tw = normalizeTimeWindow(q.timeWindow);
    twModeSel.value = tw.enabled ? "custom" : "any";
    if (tw.enabled) { twStartInp.value = tw.start; twEndInp.value = tw.end; }
    horizonSel.value = ["30", "90", "180", "365"].includes(String(q.scanDays)) ? String(q.scanDays) : "90";
    maxWinInp.value = String(Math.max(1, Math.min(10, q.maxWindows || 5)));
    const autoTitle = buildAutoTitle(q);
    wlTitleInp.value = q.title && (editingId || q.title !== autoTitle) ? q.title : "";
    titleUserEdited = Boolean(wlTitleInp.value.trim());
    renderObjectRows();
    syncFormUi();
  }

  function renderScanResults(q, scan, weatherMeta = null) {
    resultsBox.replaceChildren();
    if (!scan || !scan.windows.length) {
      resultsHeader.classList.add("hidden");
      resultsBox.appendChild(el("div", { class: "card muted-small", text: `No matching windows found in the next ${scan?.scanDays ?? q.scanDays} days. Try widening the sky direction, time window, horizon, or disabling light/weather filters.` }));
      return;
    }
    const displayTitle = titleUserEdited || editingId ? q.title : buildAutoTitle(q);
    resultsHeader.textContent = `Found ${scan.windows.length} window${scan.windows.length === 1 ? "" : "s"} in next ${scan.scanDays} days for ${displayTitle} at ${scan.location.name}`;
    resultsHeader.classList.remove("hidden");
    if (q.useLightSettings && weatherMeta?.source === "unavailable") {
      resultsBox.appendChild(el("div", {
        class: "planner-weather-note",
        text: "Weather forecast unavailable (offline or unreachable) — clear-sky model used; Bortle & twilight filters still applied."
      }));
    }
    const nowMs = Date.now();
    scan.windows.forEach((w, idx) => {
      const tFmt = formatWinRange(w, scan.location, host);
      const beyond16d = (w.startMs - nowMs) > 16 * 86400000;
      const weatherTxt = !q.useLightSettings
        ? "Filters off"
        : w.cloudPct !== null && w.cloudPct !== undefined
        ? `${w.cloudPct}% clouds (forecast)`
        : beyond16d
        ? "Clear-sky model (beyond 16d forecast)"
        : weatherMeta?.source === "unavailable"
        ? "Clear-sky model (forecast unavailable)"
        : "Clear-sky model (beyond 16d forecast)";
      const jumpBtn = el("button", { type: "button", class: "mini-btn accent" });
      appendTextWithNvEmojis(jumpBtn, "🔭 Jump to Window");
      jumpBtn.addEventListener("click", () => {
        host.jumpToSkyWindow?.({
          date: new Date(w.peakMs || w.startMs),
          location: scan.location,
          targets: w.matchedTargets
        });
        host.showToast?.(`Jumped to Window #${idx + 1} (${displayTitle})`);
      });
      const icsBtn = el("button", { type: "button", class: "mini-btn" });
      appendTextWithNvEmojis(icsBtn, "📅 .ics");
      icsBtn.addEventListener("click", async () => {
        const ics = buildWindowIcs({
          title: `Stargazer: ${displayTitle}`,
          window: w,
          location: scan.location,
          summaryNote: `Optics: ${OPTICS_LABELS[scan.location.equipmentMode] || scan.location.equipmentMode} | Bortle ${scan.location.bortle}`
        });
        const fname = `stargazer_${sanitizeFileSlug(displayTitle)}_${new Date(w.startMs).toISOString().slice(0, 10)}.ics`;
        const res = await saveKinFile(fname, ics);
        if (res.ok) host.showToast?.("Calendar .ics exported!");
        else host.showExportFallbackModal?.({ filename: fname, content: ics });
      });
      const card = el("div", { class: "card planner-win-card" },
        el("div", { class: "planner-win-head" },
          el("span", { class: "badge", text: `#${idx + 1}` }),
          el("strong", { class: "planner-win-time", text: tFmt.header })
        ),
        el("div", { class: "planner-win-detail", text: w.detail }),
        el("div", { class: "planner-badge-row" },
          q.triggerType === "event_before" ? el("span", { class: "badge muted", text: `${q.leadMinutes || 30}m before start` }) : null,
          tFmt.peak ? el("span", { class: "badge muted", text: tFmt.peak }) : null,
          el("span", { class: "badge muted", text: `~${Number(w.durationHours || 1).toFixed(1)}h window` }),
          el("span", { class: "badge muted", text: weatherTxt })
        ),
        el("div", { class: "btn-row planner-win-actions" }, jumpBtn, icsBtn)
      );
      resultsBox.appendChild(card);
    });
  }

  async function runScan(providedQuery = null, { scroll = true } = {}) {
    const reqId = ++scanRequestId;
    const q = providedQuery || readQueryFromForm({ strict: true });
    if (q?.error) {
      showFeasReport([q.error], []);
      resultsHeader.classList.add("hidden");
      resultsBox.replaceChildren();
      lastScan = null;
      if (scroll) scrollPlannerTo(feasBox);
      return null;
    }

    const st = host.getState();
    const cats = host.getCatalogs();
    const locSnapshot = q.locationSpec.snapshot;

    clearFeasBox();
    resultsHeader.classList.add("hidden");
    resultsBox.replaceChildren(
      buildScanningCard(
        q.useLightSettings ? "Checking feasibility & 16-day weather..." : "Scanning upcoming observing windows...",
        `${locSnapshot.name} • Next ${q.scanDays} days`
      )
    );
    scanBtn.disabled = true;

    if (scroll) scrollPlannerTo(resultsBox);
    await waitNextFrame();
    if (reqId !== scanRequestId) return null;

    try {
      const nowMs = Date.now();
      const feas = checkReminderFeasibility(q, {
        loc: locSnapshot,
        bortle: q.bortle,
        equipmentMode: q.equipmentMode,
        cats,
        dynamicEvents: st.dynamicEvents,
        nowMs
      });
      if (reqId !== scanRequestId) return null;
      showFeasReport(feas.hardErrors, feas.softWarnings);
      if (feas.hardErrors.length) {
        resultsHeader.classList.add("hidden");
        resultsBox.replaceChildren();
        lastScan = null;
        if (scroll) scrollPlannerTo(feasBox);
        return null;
      }

      let weatherMeta = { payload: null, source: "disabled" };
      if (q.useLightSettings) {
        resultsBox.replaceChildren(
          buildScanningCard(
            "Fetching 16-day weather forecast...",
            `${locSnapshot.name} • Open-Meteo cloud cover`
          )
        );
        weatherMeta = await fetchPlannerWeather(locSnapshot.lat, locSnapshot.lon, {
          existingPayload: host.getWeatherPayload?.() || null
        });
        if (reqId !== scanRequestId) return null;
        if (!locSnapshot.tz && weatherMeta.payload?.timezone && resolveIanaOffsetMinutes(weatherMeta.payload.timezone, new Date()) !== null) {
          locSnapshot.tz = weatherMeta.payload.timezone;
          if (q.locationSpec.mode === "custom" && draftCustomLoc) {
            draftCustomLoc.tz = weatherMeta.payload.timezone;
            syncFormUi();
          }
        }
        resultsBox.replaceChildren(
          buildScanningCard(
            `Scanning next ${q.scanDays} days...`,
            `${locSnapshot.name} • ${weatherMeta.payload ? "16-day forecast active" : "Clear-sky model fallback"}`
          )
        );
        await waitNextFrame();
        if (reqId !== scanRequestId) return null;
      }

      const scan = findUpcomingWindows(q, {
        maxWindows: q.maxWindows,
        scanDays: q.scanDays,
        nowMs: Date.now(),
        settings: st,
        cats,
        dynamicEvents: st.dynamicEvents,
        weatherPayload: weatherMeta.payload
      });
      if (reqId !== scanRequestId) return null;
      lastQuery = q;
      lastScan = scan;
      renderScanResults(q, scan, weatherMeta);
      if (scroll) {
        scrollPlannerTo(feas.softWarnings.length ? feasBox : (resultsHeader.classList.contains("hidden") ? resultsBox : resultsHeader));
      }
      return scan;
    } finally {
      if (reqId === scanRequestId) scanBtn.disabled = false;
    }
  }

  async function saveWatchlists() {
    await writeKinFile(WATCHLISTS_PATH, { version: 1, updatedAtMs: Date.now(), items: watchlists.slice(0, MAX_WATCHLISTS) });
    syncTabCounts();
  }

  function syncTabCounts() {
    tabWatchBtn.textContent = `Watchlists (${watchlists.length})`;
  }

  function renderWatchlists() {
    syncTabCounts();
    wlListBox.replaceChildren();
    clearAllBtn.classList.toggle("hidden", !watchlists.length);
    scanAllBtn.classList.toggle("hidden", !watchlists.length);
    if (!watchlists.length) {
      wlListBox.appendChild(el("div", { class: "card muted-small", text: "No saved watchlists yet. Configure a query in Find Windows and click 'Save to Watchlist' to check it anytime." }));
      return;
    }
    watchlists.forEach((item) => {
      const twLabel = item.timeWindow?.enabled ? formatTimeWindowLabel(item.timeWindow) : "";
      const nextTxt = item.lastWindow
        ? `Next: ${formatWinRange(item.lastWindow, item.lastLocation || item.locationSpec?.snapshot, host).header}`
        : item.lastScanEmpty
        ? `No window in next ${item.scanDays || 90}d`
        : "Not scanned yet";
      const scanNowBtn = el("button", { type: "button", class: "mini-btn accent", text: "Scan Now" });
      scanNowBtn.addEventListener("click", async () => {
        editingId = null;
        loadQueryIntoForm(item);
        switchTab("finder");
        await waitNextFrame();
        runScan(null, { scroll: true });
      });
      const jumpBtn = item.lastWindow ? el("button", { type: "button", class: "mini-btn" }) : null;
      if (jumpBtn) {
        appendTextWithNvEmojis(jumpBtn, "🔭 Jump");
        jumpBtn.addEventListener("click", () => {
          host.jumpToSkyWindow?.({
            date: new Date(item.lastWindow.peakMs || item.lastWindow.startMs),
            location: item.lastLocation || item.locationSpec?.snapshot,
            targets: item.lastWindow.matchedTargets || []
          });
          host.showToast?.(`Jumped to ${item.title}`);
        });
      }
      const editBtn = el("button", { type: "button", class: "mini-btn", text: "Edit" });
      editBtn.addEventListener("click", () => {
        editingId = item.id;
        loadQueryIntoForm(item);
        switchTab("finder");
      });
      const delBtn = el("button", { type: "button", class: "mini-btn danger", text: "Delete" });
      delBtn.addEventListener("click", async () => {
        watchlists = watchlists.filter((w) => w.id !== item.id);
        if (editingId === item.id) {
          editingId = null;
          titleUserEdited = false;
          syncFormUi();
        }
        await saveWatchlists();
        renderWatchlists();
        host.showToast?.("Removed watchlist item.");
      });
      const badges = [
        el("span", { class: "badge muted", text: TRIGGER_LABELS[item.triggerType] || item.triggerType }),
        el("span", { class: "badge muted", text: item.locationSpec?.snapshot?.name || "Current" }),
        el("span", { class: "badge muted", text: OPTICS_LABELS[item.equipmentMode] || item.equipmentMode }),
        twLabel ? el("span", { class: "badge muted", text: twLabel }) : null
      ];
      wlListBox.appendChild(el("div", { class: "card planner-wl-card" },
        el("div", { class: "planner-win-head" }, el("strong", { text: item.title || buildAutoTitle(item) })),
        el("div", { class: "planner-badge-row" }, ...badges),
        el("div", { class: "muted-small", text: nextTxt }),
        el("div", { class: "btn-row planner-win-actions" }, scanNowBtn, jumpBtn, editBtn, delBtn)
      ));
    });
  }

  function switchTab(tab) {
    activeTab = tab === "watch" ? "watch" : "finder";
    tabFinderBtn.classList.toggle("active", activeTab === "finder");
    tabWatchBtn.classList.toggle("active", activeTab === "watch");
    finderPane.classList.toggle("hidden", activeTab !== "finder");
    watchPane.classList.toggle("hidden", activeTab !== "watch");
    if (activeTab === "watch") renderWatchlists();
  }

  // Bind UI events
  closeBtn.addEventListener("click", () => close());
  tabFinderBtn.addEventListener("click", () => switchTab("finder"));
  tabWatchBtn.addEventListener("click", () => switchTab("watch"));
  triggerSel.addEventListener("change", () => {
    scanRequestId++;
    scanBtn.disabled = false;
    clearFeasBox();
    resultsHeader.classList.add("hidden");
    resultsBox.replaceChildren();
    lastScan = null;
    if (!editingId && !titleUserEdited) wlTitleInp.value = "";
    syncFormUi();
  });
  wlTitleInp.addEventListener("input", () => {
    titleUserEdited = Boolean(wlTitleInp.value.trim());
  });
  matchModeSel.addEventListener("change", () => syncFormUi());
  locModeSel.addEventListener("change", () => {
    clearFeasBox();
    if (locModeSel.value === "custom") host.ensureCitiesLoaded?.();
    syncFormUi();
  });
  locCustomInp.addEventListener("input", () => {
    draftCustomLoc = null;
    clearFeasBox();
    syncFormUi();
  });
  locPresetSel.addEventListener("change", () => { clearFeasBox(); syncFormUi(); });
  opticsSel.addEventListener("change", () => syncFormUi());
  regionModeSel.addEventListener("change", () => { clearFeasBox(); syncFormUi(); });
  twModeSel.addEventListener("change", () => { clearFeasBox(); syncFormUi(); });
  twStartInp.addEventListener("input", () => { clearFeasBox(); syncFormUi(); });
  twEndInp.addEventListener("input", () => { clearFeasBox(); syncFormUi(); });
  addObjBtn.addEventListener("click", () => {
    if (draftTargets.length >= 10) return;
    draftTargets.push({ query: "", resolved: null });
    renderObjectRows();
    syncFormUi();
  });
  curViewBtn.addEventListener("click", () => {
    const cam = host.getState().camera || { az: 180, alt: 30 };
    const az = ((cam.az % 360) + 360) % 360;
    regionModeSel.value = "custom";
    azMinInp.value = String(Math.round((az - 30 + 360) % 360));
    azMaxInp.value = String(Math.round((az + 30) % 360));
    altMinInp.value = String(Math.max(0, Math.round(cam.alt - 15)));
    syncFormUi();
  });
  attachAutocomplete(
    eventInp, eventAc,
    (term) => searchEvents(host.getUnifiedEvents?.() || [], term, { limit: 8 }).map((ev) => ({
      label: ev.name,
      sub: ev.date ? ev.date.toISOString().slice(0, 10) : (ev.eventType || ""),
      item: ev
    })),
    (sel) => { eventInp.value = sel.label; clearFeasBox(); }
  );
  attachAutocomplete(
    locCustomInp, locCustomAc,
    (term) => {
      const coords = parseCoordQuery(term);
      if (coords) {
        return [{
          label: `${coords.lat.toFixed(2)}, ${coords.lon.toFixed(2)}`,
          sub: "Coordinates",
          item: { name: `Custom (${coords.lat.toFixed(2)}, ${coords.lon.toFixed(2)})`, lat: coords.lat, lon: coords.lon, tz: null, bortle: host.getState().bortle }
        }];
      }
      host.ensureCitiesLoaded?.();
      const { results } = searchCitiesWithFuzzy(host.getCatalogs()?.cities || [], term, { limit: 8 });
      return results.map((city) => formatCityEntry(city));
    },
    (sel) => { draftCustomLoc = sel.item; locCustomInp.value = sel.label; clearFeasBox(); syncFormUi(); }
  );
  scanBtn.addEventListener("click", () => {
    runScan(null, { scroll: true });
  });
  cancelEditBtn.addEventListener("click", () => {
    editingId = null;
    titleUserEdited = false;
    clearFeasBox();
    resultsHeader.classList.add("hidden");
    resultsBox.replaceChildren();
    lastScan = null;
    syncFormUi();
  });
  window.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape" || !isOpen()) return;
    const openAcLists = win.querySelectorAll(".kin-ac-list:not(.hidden)");
    if (openAcLists.length) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      openAcLists.forEach((listEl) => {
        listEl.replaceChildren();
        listEl.classList.add("hidden");
      });
    }
  }, true);
  saveWlBtn.addEventListener("click", async () => {
    const q = readQueryFromForm({ strict: true });
    if (q?.error) {
      showFeasReport([q.error], []);
      scrollPlannerTo(feasBox);
      return;
    }
    const st = host.getState();
    const feas = checkReminderFeasibility(q, {
      loc: q.locationSpec.snapshot, bortle: q.bortle, equipmentMode: q.equipmentMode,
      cats: host.getCatalogs(), dynamicEvents: st.dynamicEvents, nowMs: Date.now()
    });
    showFeasReport(feas.hardErrors, feas.softWarnings);
    if (feas.hardErrors.length) {
      scrollPlannerTo(feasBox);
      return;
    }
    if (editingId) {
      const idx = watchlists.findIndex((w) => w.id === editingId);
      if (idx >= 0) watchlists[idx] = { ...watchlists[idx], ...q, id: editingId, updatedAtMs: Date.now() };
      editingId = null;
    } else {
      if (watchlists.length >= MAX_WATCHLISTS) { host.showToast?.(`Watchlist limit (${MAX_WATCHLISTS}) reached.`); return; }
      const item = {
        ...q,
        id: uid("wl"),
        createdAtMs: Date.now(),
        lastWindow: lastScan && lastQuery?.title === q.title ? (lastScan.windows[0] || null) : null,
        lastLocation: lastScan && lastQuery?.title === q.title ? lastScan.location : q.locationSpec.snapshot
      };
      watchlists.unshift(item);
    }
    await saveWatchlists();
    syncFormUi();
    host.showToast?.(`Saved "${q.title}" to Watchlists.`);
  });
  scanAllBtn.addEventListener("click", async () => {
    if (watchScanInFlight || !watchlists.length) return;
    watchScanInFlight = true;
    scanAllBtn.disabled = true;
    try {
      const st = host.getState();
      const cats = host.getCatalogs();
      const existingWeather = host.getWeatherPayload?.() || null;
      const weatherByLocationKey = new Map();

      wlListBox.prepend(
        buildScanningCard(
          `Scanning ${watchlists.length} saved watchlist${watchlists.length === 1 ? "" : "s"}...`,
          "Fetching 16-day forecasts per location"
        )
      );
      await waitNextFrame();

      for (let i = 0; i < watchlists.length; i++) {
        const item = watchlists[i];
        const statusCard = wlListBox.querySelector(".planner-scanning-sub");
        if (statusCard) {
          statusCard.textContent = `Checking ${i + 1}/${watchlists.length}: ${item.title || buildAutoTitle(item)}`;
        }
        const resolvedLoc = resolveReminderLocation(item, st);
        let weatherPayload = null;
        if (item.useLightSettings !== false && resolvedLoc) {
          const locKey = `${resolvedLoc.lat.toFixed(2)},${resolvedLoc.lon.toFixed(2)}`;
          if (!weatherByLocationKey.has(locKey)) {
            const fetched = await fetchPlannerWeather(resolvedLoc.lat, resolvedLoc.lon, { existingPayload: existingWeather });
            weatherByLocationKey.set(locKey, fetched.payload);
          }
          weatherPayload = weatherByLocationKey.get(locKey) || null;
        }
        await waitNextFrame();
        const res = findUpcomingWindows(item, {
          maxWindows: 1,
          scanDays: item.scanDays || 90,
          nowMs: Date.now(),
          settings: st,
          cats,
          dynamicEvents: st.dynamicEvents,
          weatherPayload
        });
        item.lastWindow = res.windows[0] || null;
        item.lastLocation = res.location;
        item.lastScanEmpty = res.windows.length === 0;
      }
      await saveWatchlists();
      renderWatchlists();
      host.showToast?.("Watchlists scanned.");
    } finally {
      watchScanInFlight = false;
      scanAllBtn.disabled = false;
    }
  });
  clearAllBtn.addEventListener("click", async () => {
    if (!watchlists.length) return;
    const ok = await host.showConfirmDialog({ title: "Clear Watchlists", message: `Delete all ${watchlists.length} saved watchlist queries?`, confirmLabel: "Clear All", danger: true });
    if (!ok) return;
    watchlists = [];
    editingId = null;
    titleUserEdited = false;
    syncFormUi();
    await saveWatchlists();
    renderWatchlists();
  });

  async function reloadWatchlists() {
    const rd = await readKinJson(WATCHLISTS_PATH);
    watchlists = rd?.ok && !rd.missing && Array.isArray(rd.data?.items) ? rd.data.items : [];
    syncTabCounts();
    if (activeTab === "watch") renderWatchlists();
  }

  function syncVisibility() {
    const pBtn = document.getElementById("btn-kin-companion");
    if (pBtn) pBtn.classList.remove("hidden");
    const rBtn = document.getElementById("btn-info-remind-kin");
    if (rBtn) rBtn.classList.remove("hidden");
    const aBtn = document.getElementById("btn-info-ask-kin");
    if (aBtn) aBtn.classList.add("hidden");
  }

  function open(tab = "finder") {
    syncVisibility();
    renderObjectRows();
    syncFormUi();
    switchTab(tab === "watch" ? "watch" : "finder");
    host.setPanelOpen(win, true);
    host.windowManager?.bringToFront?.(win);
  }

  function close() {
    scanRequestId++;
    scanBtn.disabled = false;
    host.setPanelOpen(win, false);
  }

  function isOpen() {
    return Boolean(host.isPanelOpen?.(win));
  }

  async function openReminderForSubject(obj) {
    editingId = null;
    titleUserEdited = false;
    if (!obj) { open("finder"); return; }
    opticsSel.value = host.getState().equipmentMode || "naked_eye";
    locModeSel.value = "current";
    regionModeSel.value = "none";
    twModeSel.value = "any";
    useLightChk.checked = true;
    wlTitleInp.value = "";
    clearFeasBox();
    if (obj.kind === "event") {
      triggerSel.value = "event_best_vis";
      eventInp.value = obj.name || "";
      draftTargets = [{ query: "", resolved: null }];
      if (["meteor_shower", "solar_eclipse", "lunar_eclipse", "season"].includes(obj.eventType)) {
        horizonSel.value = "365";
      }
    } else {
      triggerSel.value = "object_best_vis";
      const label = obj.name || obj.messier || obj.id || obj.bf || (obj.hip ? `HIP ${obj.hip}` : "Target");
      draftTargets = [{ query: label, resolved: obj }];
      eventInp.value = "";
    }
    open("finder");
    await waitNextFrame();
    runScan(null, { scroll: true });
  }

  async function init() {
    syncVisibility();
    opticsSel.value = host.getState().equipmentMode || "naked_eye";
    await reloadWatchlists();
    renderObjectRows();
    syncFormUi();
  }

  return {
    init,
    open,
    close,
    isOpen,
    syncVisibility,
    onViewportResize: () => {},
    reloadWatchlists,
    openReminderForSubject,
    openForSubject: openReminderForSubject,
    getActiveRemindersSummary: () => [],
    undoReminderActions: async () => {},
    applyReminderAction: async () => null
  };
}

export { createVisibilityPlanner as createKinCompanion };
