/** @file Floating draggable/resizable Help & Astronomy Guide window (9 chapters, 7 NV-safe SVG diagrams, search, A–Z glossary, Credits) */
import { HELP_PAGES, HELP_GLOSSARY, HELP_CREDITS, HELP_CUSTOM_DIAGRAMS } from "./help_content.js";
import { t, localizeHelpContent, getLocalizedHelpCredits, localizeObjectName, getActiveLang, onI18nChange } from "./i18n.js";
import { createDebugPane } from "./debug_stub.js";
import { appendTextWithNvEmojis, el } from "./shared_utils.js";
const SVG_NS = "http://www.w3.org/2000/svg";
const getLocalizedHelpPages = () => localizeHelpContent(HELP_PAGES, HELP_GLOSSARY).pages;
const getLocalizedHelpGlossary = () => localizeHelpContent(HELP_PAGES, HELP_GLOSSARY).glossary;
export const DEBUG_TRIGGER_CLICKS = 7, DEBUG_TRIGGER_WINDOW_MS = 15000;
/** Record a badge click timestamp and report if 7 clicks occurred within 15 seconds @param {num[]} timestamps Mutable click timestamp array @param {num} [nowMs] cur epoch ms @returns {bool} True once the trigger threshold is reached */
export function recordDebugTriggerClick(timestamps, nowMs = Date.now()) {
 timestamps.push(nowMs);
 while (timestamps.length && nowMs - timestamps[0] > DEBUG_TRIGGER_WINDOW_MS) timestamps.shift();
 if (timestamps.length >= DEBUG_TRIGGER_CLICKS) { timestamps.length = 0; return true; }
 return false;
}
/** List of supported inline SVG diagram identifiers referenced by getLocalizedHelpPages() @type {str[]} */
export const HELP_DIAGRAM_IDS = ["sky_dome", "coords_mag", "bortle_reticles", "vis_chart_guide", "eclipse_opposition", "planner_flow", "kin_flow"];
/** Create an SVG element in the SVG namespace with optional attributes and children @param {str} tag SVG tag name @param {Record<str,str|num|null|undef>} [attrs] SVG attributes @param {...(Node|str|null|undef)} children Child SVG nodes or text @returns {SVGElement} Created SVG element */
function svgEl(tag, attrs = {}, ...children) {
 const node = document.createElementNS(SVG_NS, tag);
 for (const [k, v] of Object.entries(attrs || {})) if (v != null) { if (k === "text") node.textContent = String(v); else node.setAttribute(k, String(v)); }
 for (const c of children) if (c != null) node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
 return node;
}
const sR = (x, y, width, height, cls, rx = 0) => svgEl("rect", { x, y, width, height, ...(rx ? { rx } : {}), class: cls });
const sC = (cx, cy, r, cls, ex) => svgEl("circle", { cx, cy, r, class: cls, ...ex });
const sL = (x1, y1, x2, y2, cls, sw = 1, ex) => svgEl("line", { x1, y1, x2, y2, class: cls, "stroke-width": sw, ...ex });
const sP = (d, cls, ex) => svgEl("path", { d, class: cls, ...ex });
const sT = (x, y, text, cls = "hsvg-lbl-muted", anchor) => svgEl("text", { x, y, class: cls, ...(anchor ? { "text-anchor": anchor } : {}), text });
const sWrap = (label, ...kids) => svgEl("svg", { viewBox: "0 0 420 190", class: "help-svg", role: "img", "aria-label": label }, sR(0,0,420,190, "hsvg-bg",10), ...kids);
/** Build one of Stargazer's 7 vector SVG illustrations for the Help pages; Uses CSS classes and variables so colors adapt automatically in Night Vision Red Mode @param {str} id Diagram ID from HELP_DIAGRAM_IDS @returns {SVGSVGElement} Responsive SVG diagram element */
function fmtSvgMonth(mIdx) {
 const fb = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][mIdx] || "";
 try { return new Intl.DateTimeFormat(getActiveLang() || "en", { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2026, mIdx, 15))).replace(/\.$/, ""); } catch { return fb; }
}
export function buildHelpDiagram(id) {
 if (id === "sky_dome") {
 const stars = [[118,76,2.2,"hsvg-fill-star"],[152,52,1.8,"hsvg-fill-star"],[256,66,2.5,"hsvg-fill-gold"],[306,74,2.1,"hsvg-fill-star"],[132,102,1.5,"hsvg-fill-star"]];
 return sWrap(t("svg.sky_dome.aria"),
	sP("M 55 142 A 155 118 0 0 1 365 142", "hsvg-dome-fill"), sP("M 55 142 A 155 118 0 0 1 365 142", "hsvg-stroke-accent", { "stroke-width": 1.6, fill: "none" }),
	svgEl("ellipse", { cx: 210, cy: 142, rx: 155, ry: 26, class: "hsvg-horizon-fill" }), svgEl("ellipse", { cx: 210, cy: 142, rx: 155, ry: 26, class: "hsvg-stroke-muted", "stroke-width": 1.3, "stroke-dasharray": "4 3", fill: "none" }),
	sL(210,142,210,24, "hsvg-stroke-muted",1, { "stroke-dasharray": "3 3" }), sC(210,24,4, "hsvg-fill-gold"), sT(218,20, t("svg.sky_dome.zenith"), "hsvg-lbl-strong"),
	sP("M 210 142 L 282 54 A 155 118 0 0 1 324 84 Z", "hsvg-fov-cone"), sT(336,42, t("svg.sky_dome.fov"), "hsvg-lbl-accent", "middle"), sT(336,54, t("svg.sky_dome.zoom"), "hsvg-lbl-muted", "middle"),
	sC(210,142,4.5, "hsvg-fill-accent"), sT(210,158, t("svg.sky_dome.you"), "hsvg-lbl-strong", "middle"), ...stars.map(([x, y, r, c]) => sC(x, y, r, c)),
	sT(42,146, t("cardinal.W"), "hsvg-lbl-strong", "end"), sT(378,146, t("cardinal.E"), "hsvg-lbl-strong", "start"), sT(202,126, t("cardinal.N"), "hsvg-lbl-muted", "end"), sT(210,180, t("svg.sky_dome.horizon"), "hsvg-lbl-strong", "middle"));
 }
 if (id === "coords_mag") {
 const mags = [[228,7,"−27",localizeObjectName("Sun"),"hsvg-fill-gold"],[266,5.2,"−4",localizeObjectName("Venus"),"hsvg-fill-gold"],[302,3.8,"−1.5",localizeObjectName("Sirius"),"hsvg-fill-star"],[344,2.3,"+6",t("svg.coords_mag.eye_limit"),"hsvg-fill-star"],[390,1.4,"+11",t("svg.coords_mag.scope"),"hsvg-fill-accent"]];
 return sWrap(t("svg.coords_mag.aria"),
	sL(205,14,205,176, "hsvg-stroke-muted",1, { opacity: 0.4 }), sT(102,22, t("svg.coords_mag.alt_az"), "hsvg-lbl-strong", "middle"),
	svgEl("ellipse", { cx: 102, cy: 145, rx: 76, ry: 18, class: "hsvg-horizon-fill" }), svgEl("ellipse", { cx: 102, cy: 145, rx: 76, ry: 18, class: "hsvg-stroke-muted", "stroke-width": 1.1, fill: "none" }),
	sL(102,145,102,127, "hsvg-stroke-muted",1), sL(102,145,158,145, "hsvg-stroke-muted",1, { "stroke-dasharray": "3 2" }), sL(102,145,148,70, "hsvg-stroke-accent",1.8),
	sP("M 134 145 A 32 32 0 0 0 120 117", "hsvg-stroke-gold", { fill: "none", "stroke-width": 1.5 }), sC(148,70,4.5, "hsvg-fill-gold"), sT(148,58, t("svg.coords_mag.star"), "hsvg-lbl-gold", "middle"), sT(148,132, t("svg.coords_mag.alt"), "hsvg-lbl-gold"),
	sP("M 102 132 A 22 9 0 0 1 124 145", "hsvg-stroke-accent", { fill: "none", "stroke-width": 1.4 }), sT(102,175, t("svg.coords_mag.az_axis"), "hsvg-lbl-muted", "middle"), sT(102,118, t("cardinal.N"), "hsvg-lbl-muted", "middle"), sT(184,149, t("cardinal.E")),
	sT(312,22, t("svg.coords_mag.app_mag"), "hsvg-lbl-strong", "middle"), sT(222,40, t("svg.coords_mag.brighter"), "hsvg-lbl-gold"), sT(402,40, t("svg.coords_mag.fainter"), "hsvg-lbl-muted", "end"), sL(222,68,402,68, "hsvg-stroke-accent",2),
	...mags.flatMap(([x, r, lbl, sub, cls]) => [sC(x,68, r, cls), sT(x,92, lbl, "hsvg-lbl-strong", "middle"), sT(x,106, sub, "hsvg-lbl-muted", "middle")]),
	sR(222,124,180,46, "hsvg-box",7), sT(312,143, t("svg.coords_mag.lower_brighter"), "hsvg-lbl-strong", "middle"), sT(312,159, t("svg.coords_mag.step_dimmer"), "hsvg-lbl-muted", "middle"));
 }
 if (id === "bortle_reticles") {
 const b1 = [[28,48,1.6],[44,62,1.2],[64,52,2],[36,88,1.5],[58,82,1.3],[72,96,1.2],[30,118,1.4],[50,108,1.8],[68,124,1.1],[42,44,1.1]], b5 = [[106,52,1.9],[138,64,1.4],[118,92,1.5],[146,104,1.2]];
 return sWrap(t("svg.bortle.aria"),
	sT(126,22, t("svg.bortle.title"), "hsvg-lbl-strong", "middle"), sR(16,32,68,112, "hsvg-bortle-1",6), sR(92,32,68,112, "hsvg-bortle-5",6), sR(168,32,68,112, "hsvg-bortle-9",6),
	sP("M 24 138 Q 48 86 76 38", "hsvg-mw-band", { "stroke-width": 16, fill: "none", "stroke-linecap": "round" }), ...[...b1, ...b5].map(([x, y, r]) => sC(x, y, r, "hsvg-fill-star")),
	sC(196,56,2.1, "hsvg-fill-star"), sC(216,84,1.5, "hsvg-fill-gold"), ...[[50,t("svg.bortle.b1"),t("svg.bortle.b1_sub")],[126,t("svg.bortle.b5"),t("svg.bortle.b5_sub")],[202,t("svg.bortle.b9"),t("svg.bortle.b9_sub")]].flatMap(([x, a, b]) => [sT(x,160, a, "hsvg-lbl-strong", "middle"), sT(x,174, b, "hsvg-lbl-muted", "middle")]),
	sL(252,14,252,176, "hsvg-stroke-muted",1, { opacity: 0.4 }), sT(336,22, t("svg.bortle.reticles"), "hsvg-lbl-strong", "middle"),
	sC(336,96,58, "hsvg-stroke-accent", { fill: "none", "stroke-width": 1.4 }), sC(336,96,30, "hsvg-stroke-gold", { fill: "none", "stroke-width": 1.3, "stroke-dasharray": "4 2" }),
	sC(336,96,11, "hsvg-stroke-star", { fill: "none", "stroke-width": 1.3 }), sC(336,96,2, "hsvg-fill-gold"), svgEl("text", { x: 336, y: 168, class: "hsvg-lbl-accent", "text-anchor": "middle", style: "font-size:9px", text: t("svg.bortle.reticles_sub") }));
 }
 if (id === "vis_chart_guide") {
 const leg = [[42,"hsvg-vis-yellow",t("svg.vis.leg_now"),t("svg.vis.leg_now_sub")],[80,"hsvg-vis-blue",t("svg.vis.leg_dark"),t("svg.vis.leg_dark_sub")],[118,"hsvg-vis-gray",t("svg.vis.leg_off"),t("svg.vis.leg_off_sub")]];
 return sWrap(t("svg.vis.aria"),
	sT(210,20, t("svg.vis.title"), "hsvg-lbl-strong", "middle"), sR(42,30,222,116, "hsvg-box",4),
	sP("M 42 114 Q 126 50 264 42 L 264 82 Q 146 96 42 146 Z", "hsvg-vis-gray"), sP("M 68 112 Q 142 58 232 56 L 232 92 Q 148 98 68 132 Z", "hsvg-vis-blue"), sP("M 96 100 Q 154 64 212 68 L 212 90 Q 156 92 96 114 Z", "hsvg-vis-yellow"),
	sL(42,88,264,88, "hsvg-stroke-muted",1, { "stroke-dasharray": "4 3" }), sT(36,38, "12h", "hsvg-lbl-muted", "end"), sT(36,91, "00h", "hsvg-lbl-strong", "end"), sT(36,145, "12h", "hsvg-lbl-muted", "end"),
	...[[50,0],[102,3],[154,6],[206,9],[246,11]].map(([x, m]) => sT(x,160, fmtSvgMonth(m))), sT(153,177, t("svg.vis.centered"), "hsvg-lbl-muted", "middle"),
	...leg.flatMap(([y, c, a, b]) => [sR(276, y,10,10, c,2), sT(292, y + 9, a, "hsvg-lbl-strong"), sT(292, y + 21, b)]));
 }
 if (id === "eclipse_opposition") {
 return sWrap(t("svg.eclipse.aria"),
	sT(210,20, t("svg.eclipse.title"), "hsvg-lbl-strong", "middle"), sL(42,96,386,96, "hsvg-stroke-muted",1.1, { "stroke-dasharray": "4 3" }),
	sC(52,96,22, "hsvg-fill-gold"), sT(52,134, localizeObjectName("Sun"), "hsvg-lbl-gold", "middle"), sC(210,96,44, "hsvg-stroke-muted", { fill: "none", "stroke-width": 1, "stroke-dasharray": "2 3" }),
	sC(166,96,6.5, "hsvg-fill-star"), sT(152,52, t("svg.eclipse.solar"), "hsvg-lbl-accent", "middle"), sT(152,64, t("svg.eclipse.new_moon"), "hsvg-lbl-muted", "middle"), sL(156,69,164,88, "hsvg-stroke-accent",1),
	sC(210,96,12, "hsvg-fill-accent"), sT(210,156, t("svg.eclipse.earth"), "hsvg-lbl-strong", "middle"), sC(254,96,6.5, "hsvg-fill-copper"), sT(274,52, t("svg.eclipse.lunar"), "hsvg-lbl-gold", "middle"), sT(274,64, t("svg.eclipse.full_moon"), "hsvg-lbl-muted", "middle"),
	sL(266,69,256,88, "hsvg-stroke-gold",1), sC(356,96,11, "hsvg-fill-gold", { opacity: 0.9 }), sT(356,126, t("svg.eclipse.opposition"), "hsvg-lbl-strong", "middle"), sT(356,140, t("svg.eclipse.closest"), "hsvg-lbl-muted", "middle"), sT(356,153, t("svg.eclipse.all_night"), "hsvg-lbl-muted", "middle"));
 }
 if (id === "planner_flow") {
  const pCols = [
  [16,73, "hsvg-box", t("svg.planner.c1"), "hsvg-lbl-strong", [t("svg.planner.c1_1"), t("svg.planner.c1_2"), t("svg.planner.c1_3"), t("svg.planner.c1_4")],-1],
  [153,210, "hsvg-box-accent", t("svg.planner.c2"), "hsvg-lbl-gold", [t("svg.planner.c2_1"), t("svg.planner.c2_2"), t("svg.planner.c2_3"), t("svg.planner.c2_4")],-1],
  [290,347, "hsvg-box", t("svg.planner.c3"), "hsvg-lbl-strong", [t("svg.planner.c3_1"), t("svg.planner.c3_2"), t("svg.planner.c3_3"), t("svg.planner.c3_4")],1]
  ];
  return sWrap(t("svg.planner.aria"),
  sT(210,20, t("svg.planner.title"), "hsvg-lbl-strong", "middle"),
  ...pCols.flatMap(([rx, cx, bCls, ttl, tCls, items, accIdx]) => [sR(rx,42,114,106, bCls,10), sT(cx,66, ttl, tCls, "middle"), ...items.map((lbl, i) => sT(cx,86 + i * 16, lbl, i === accIdx ? "hsvg-lbl-accent" : "hsvg-lbl-muted", "middle"))]),
  sL(130,95,153,95, "hsvg-stroke-accent",2), sL(267,95,290,95, "hsvg-stroke-gold",2), sT(210,173, t("svg.planner.footer"), "hsvg-lbl-muted", "middle"));
 }
 const customDiagram = HELP_CUSTOM_DIAGRAMS?.[id];
 if (customDiagram && Array.isArray(customDiagram.cols)) {
  const columnLeftPositions = [16, 153, 290];
  return sWrap(customDiagram.ariaLabel || customDiagram.title || "",
   sT(210, 20, customDiagram.title || "", "hsvg-lbl-strong", "middle"),
   ...customDiagram.cols.flatMap((column, columnIndex) => {
    const columnLeftX = columnLeftPositions[columnIndex] ?? 16;
    const columnCenterX = columnLeftX + 57;
    return [
     sR(columnLeftX, 42, 114, 106, column.accent ? "hsvg-box-accent" : "hsvg-box", 10),
     sT(columnCenterX, 66, column.title || "", column.accent ? "hsvg-lbl-gold" : "hsvg-lbl-strong", "middle"),
     ...(column.items || []).map((itemText, itemIndex) =>
      sT(columnCenterX, 86 + itemIndex * 16, itemText, itemIndex === column.accentItem ? "hsvg-lbl-accent" : "hsvg-lbl-muted", "middle")
     )
    ];
   }),
   sL(130, 95, 153, 95, "hsvg-stroke-accent", 2),
   sL(267, 95, 290, 95, "hsvg-stroke-gold", 2),
   sT(210, 173, customDiagram.footer || "", "hsvg-lbl-muted", "middle")
  );
 }
 const cols = [
 [16,73, "hsvg-box", t("svg.kin.c1"), "hsvg-lbl-strong", [t("svg.kin.c1_1"), t("svg.kin.c1_2"), t("svg.kin.c1_3"), t("svg.kin.c1_4")],3],
 [153,210, "hsvg-box-accent", t("svg.kin.c2"), "hsvg-lbl-gold", [t("svg.kin.c2_1"), t("svg.kin.c2_2"), t("svg.kin.c2_3"), t("svg.kin.c2_4")],-1],
 [290,347, "hsvg-box", t("svg.kin.c3"), "hsvg-lbl-strong", [t("svg.kin.c3_1"), t("svg.kin.c3_2"), t("svg.kin.c3_3"), t("svg.kin.c3_4")],-1]
 ];
 return sWrap(t("svg.kin.aria"),
 sT(210,20, t("svg.kin.title"), "hsvg-lbl-strong", "middle"),
 ...cols.flatMap(([rx, cx, bCls, ttl, tCls, items, accIdx]) => [sR(rx,42,114,106, bCls,10), sT(cx,66, ttl, tCls, "middle"), ...items.map((lbl, i) => sT(cx,86 + i * 16, lbl, i === accIdx ? "hsvg-lbl-accent" : "hsvg-lbl-muted", "middle"))]),
 sL(130,95,153,95, "hsvg-stroke-accent",2), sL(267,95,290,95, "hsvg-stroke-gold",2), sT(210,173, t("svg.kin.footer"), "hsvg-lbl-muted", "middle"));
}
/** Create element wrapping inline emojis in `.nv-emoji` for Night Vision @param {str} tag Tag @param {obj} attrs Attrs @param {str} text Text @returns {HTMLElement} */
function elNvText(tag, attrs, text) { const node = el(tag, attrs); appendTextWithNvEmojis(node, text); return node; }
/** Render a bullet list item, bolding an optional "Lead: " prefix safely via DOM nodes and wrapping inline emojis in `.nv-emoji` @param {str} raw Bullet str @returns {HTMLLIElement} List item node */
function buildListItem(raw) {
 const li = el("li"), ci = raw.indexOf(":"), fi = raw.indexOf("："), idx = ci >= 0 && (fi < 0 || ci < fi) ? ci : fi;
 if (idx > 0 && idx < 42) { li.appendChild(elNvText("strong", {}, raw.slice(0, idx + 1))); appendTextWithNvEmojis(li, raw.slice(idx + 1)); }
 else appendTextWithNvEmojis(li, raw);
 return li;
}
/** Create and mount floating Help & Astronomy Guide window @param {obj} host Host hooks @returns {{open:Function,close:Function,isOpen:Function,setPage:Function}} */
export function createHelpWindow(host) {
 let activePageId = getLocalizedHelpPages()[0].id, searchQuery = "", debugMode = false;
 const appRoot = document.getElementById("app") || document.body, badgeClicks = [];
 const titleEl = el("h2", { class: "help-win-title" }, t("help.title")), badgeEl = el("span", { class: "help-head-badge" }, "?");
 const closeBtn = el("button", { id: "help-close-btn", type: "button", class: "icon-btn", title: t("help.close_title"), "aria-label": t("help.close_title") }, "✕");
 const head = el("div", { id: "help-drag-handle", class: "kin-head", title: t("ui.drag_to_move") }, el("div", { class: "kin-head-left" }, el("span", { class: "drag-grip", "aria-hidden": "true" }, "⋮⋮"), badgeEl, titleEl), closeBtn);
 const searchInput = el("input", { id: "help-search", type: "text", class: "input-dark", placeholder: t("help.search_ph"), "aria-label": t("help.search_ph") });
 const searchClearBtn = el("button", { id: "help-search-clear", type: "button", class: "mini-btn hidden" }, t("debug.clear"));
 const chapterLbl = el("span", { class: "help-chapter-select-lbl" });
 const chapterSelect = el("button", { id: "help-chapter-select", type: "button", class: "help-chapter-select", role: "combobox", "aria-expanded": "false", "aria-haspopup": "listbox", "aria-label": t("help.select_chapter_aria") }, chapterLbl, el("span", { class: "help-chapter-chev", "aria-hidden": "true" }, "▾"));
 const chapterMenu = el("div", { class: "help-chapter-menu hidden", role: "listbox", "aria-label": t("help.chapters_aria") });
 const setChapterOpen = (open) => { chapterMenu.classList.toggle("hidden", !open); chapterSelect.setAttribute("aria-expanded", String(Boolean(open))); };
 const syncChapterMenu = () => {
	const cur = getLocalizedHelpPages().find((p) => p.id === activePageId) || getLocalizedHelpPages()[0];
	chapterLbl.replaceChildren(el("span", { class: "nv-emoji", "aria-hidden": "true" }, cur.icon), document.createTextNode(` ${cur.shortTitle}`));
	chapterMenu.replaceChildren(...getLocalizedHelpPages().map((p) => {
		const opt = el("button", { type: "button", role: "option", "aria-selected": String(p.id === activePageId), class: `help-chapter-opt${p.id === activePageId ? " active" : ""}` }, el("span", { class: "nv-emoji", "aria-hidden": "true" }, p.icon), el("span", {}, p.shortTitle));
		opt.addEventListener("click", () => { setChapterOpen(false); setPage(p.id); }); return opt;
	}));
 };
 const chapterWrap = el("div", { class: "help-chapter-wrap" }, chapterSelect, chapterMenu);
 const toolbar = el("div", { class: "help-toolbar" }, el("div", { class: "input-group help-search-group" }, searchInput, searchClearBtn), chapterWrap);
 const tocNav = el("nav", { class: "help-toc", "aria-label": t("help.chapters_aria") }), article = el("article", { id: "help-article", class: "help-article", tabindex: "0" });
 const mainLayout = el("div", { class: "help-layout" }, tocNav, article);
 const prevBtn = el("button", { id: "help-prev-btn", type: "button", class: "mini-btn" }, t("help.prev")), pageCounter = el("span", { id: "help-page-counter", class: "muted-small" });
 const nextBtn = el("button", { id: "help-next-btn", type: "button", class: "mini-btn accent" }, t("help.next")), footer = el("div", { class: "help-footer" }, prevBtn, pageCounter, nextBtn);
 const resizeHandle = el("div", { id: "help-resize-handle", class: "resize-grip", title: t("ui.drag_to_resize"), "aria-label": t("help.resize_aria") });
 const debugPane = typeof createDebugPane === "function" ? createDebugPane({ host, onBack: () => setDebugMode(false) }) : null;
 function setDebugMode(on) {
 if (!debugPane) return;
 debugMode = Boolean(on);
 toolbar.classList.toggle("hidden", debugMode); mainLayout.classList.toggle("hidden", debugMode); footer.classList.toggle("hidden", debugMode);
 debugPane.el.classList.toggle("hidden", !debugMode); titleEl.textContent = debugMode ? t("help.debug_title") : t("help.title"); badgeEl.textContent = debugMode ? "⚙" : "?";
 if (debugMode) debugPane.refresh();
 }
 badgeEl.addEventListener("pointerdown", (e) => e.stopPropagation());
 badgeEl.addEventListener("click", (e) => {
 e.stopPropagation();
 if (!debugPane || debugMode) return;
 if (recordDebugTriggerClick(badgeClicks, Date.now())) setDebugMode(true);
 });
 const win = el("aside", {
 id: "help-window", class: "kin-sheet help-sheet anim-panel", role: "dialog", "aria-label": t("help.title"), "aria-hidden": "true", inert: true
 }, head, toolbar, mainLayout, footer, debugPane?.el || null, resizeHandle);
 appRoot.appendChild(win);
 host?.makeDraggableResizable?.(win, head, resizeHandle, { minW: 280, minH: 300 });
 host?.windowManager?.registerWindow?.(win);
 /** Ret full searchable text of a HelpPage for client-side substring matching @param {import('./help_content.js').HelpPage} page Page obj @returns {str} Lowercased combined text */
 function pageSearchBlob(page) {
	const parts = [page.title, page.summary];
	for (const b of page.blocks) {
		if (b.text) parts.push(b.text);
		if (b.caption) parts.push(b.caption);
		if (Array.isArray(b.items)) parts.push(...b.items);
		if (b.type === "glossary") for (const g of getLocalizedHelpGlossary()) parts.push(g.term, g.def);
		if (b.type === "credits") { const cr = getLocalizedHelpCredits(HELP_CREDITS); for (const tm of cr.team) parts.push(tm.role, tm.name, tm.detail); for (const s of cr.sources) parts.push(s.name, s.origin, s.usage); }
	}
	return parts.join(" ").toLowerCase();
 }
 let pageBlobs = new Map(getLocalizedHelpPages().map((p) => [p.id, pageSearchBlob(p)]));
 /** Render the sidebar Table of Contents and sync the narrow-screen dropdown */
 function renderToc() {
	tocNav.replaceChildren(...getLocalizedHelpPages().map((p) => {
		const btn = el("button", { type: "button", class: `help-toc-btn${p.id === activePageId ? " active" : ""}`, "data-page": p.id }, el("span", { class: "help-toc-icon", "aria-hidden": "true" }, p.icon), el("span", { class: "help-toc-label" }, p.shortTitle));
		btn.addEventListener("click", () => setPage(p.id)); return btn;
	}));
	syncChapterMenu();
 }
 /** Render search match quick-jump cards when the user types in #help-search */
 function buildSearchBanner(qLower) {
	const matchedPages = getLocalizedHelpPages().filter((p) => p.id !== "glossary" && pageBlobs.get(p.id)?.includes(qLower));
	const matchedGlossary = getLocalizedHelpGlossary().filter((g) => g.term.toLowerCase().includes(qLower) || g.def.toLowerCase().includes(qLower));
	const total = matchedPages.length + matchedGlossary.length;
	const box = el("div", { class: "help-search-results" }, el("div", { class: "help-search-head" }, total ? t("help.matches_for", { query: searchQuery.trim(), count: total }) : t("help.no_matches")));
	if (matchedPages.length) {
		box.appendChild(el("div", { class: "help-search-chips" }, ...matchedPages.map((p) => {
			const chip = el("button", { type: "button", class: "mini-btn accent" }, el("span", { class: "nv-emoji", "aria-hidden": "true" }, p.icon), document.createTextNode(` ${p.shortTitle}`));
			chip.addEventListener("click", () => setPage(p.id)); return chip;
		})));
	}
	if (matchedGlossary.length && activePageId !== "glossary") {
		const gWrap = el("div", { class: "help-search-glossary" }, ...matchedGlossary.slice(0, 4).map((g) => {
			const gItem = el("div", { class: "help-search-gitem" }, elNvText("strong", {}, `${g.term}: `)); appendTextWithNvEmojis(gItem, g.def); return gItem;
		}));
		if (matchedGlossary.length > 4) { const mb = el("button", { type: "button", class: "mini-btn" }, t("help.view_all_glossary", { count: matchedGlossary.length })); mb.addEventListener("click", () => setPage("glossary")); gWrap.appendChild(mb); }
		box.appendChild(gWrap);
	}
	return box;
 }
 /** Render the currently selected Help page and update Prev/Next footer controls */
 function renderPage() {
	const idx = Math.max(0, getLocalizedHelpPages().findIndex((p) => p.id === activePageId)), page = getLocalizedHelpPages()[idx] || getLocalizedHelpPages()[0];
	activePageId = page.id; renderToc(); article.replaceChildren();
	const qLower = searchQuery.trim().toLowerCase(); searchClearBtn.classList.toggle("hidden", !qLower);
	if (qLower) article.appendChild(buildSearchBanner(qLower));
	const titleNode = el("h3", { class: "help-page-title" }, el("span", { class: "nv-emoji", "aria-hidden": "true" }, page.icon));
	appendTextWithNvEmojis(titleNode, ` ${page.num}. ${page.title}`); article.appendChild(titleNode);
	for (const b of page.blocks) {
		if (b.type === "heading") article.appendChild(elNvText("h4", { class: "help-section-h" }, b.text));
		else if (b.type === "p") article.appendChild(elNvText("p", { class: "help-p" }, b.text));
		else if (b.type === "list") article.appendChild(el("ul", { class: "help-list" }, ...(b.items || []).map(buildListItem)));
		else if (b.type === "tip") { const tip = el("div", { class: "help-tip" }, el("strong", {}, t("help.tip_prefix"))); appendTextWithNvEmojis(tip, b.text || ""); article.appendChild(tip); }
		else if (b.type === "diagram") article.appendChild(el("figure", { class: "help-diagram-card" }, buildHelpDiagram(b.id), b.caption ? elNvText("figcaption", { class: "help-diagram-cap" }, b.caption) : null));
		else if (b.type === "glossary") {
			const filtered = qLower ? getLocalizedHelpGlossary().filter((g) => g.term.toLowerCase().includes(qLower) || g.def.toLowerCase().includes(qLower)) : getLocalizedHelpGlossary();
			article.appendChild(filtered.length ? el("dl", { class: "help-glossary" }, ...filtered.map((g) => el("div", { class: "help-glossary-item" }, elNvText("dt", {}, g.term), elNvText("dd", {}, g.def)))) : el("div", { class: "muted-small" }, t("help.no_glossary_matches")));
		} else if (b.type === "credits") {
			const locCredits = getLocalizedHelpCredits(HELP_CREDITS);
			article.append(
				el("h4", { class: "help-section-h" }, t("help.created_by")),
				el("div", { class: "help-credits-grid" }, ...locCredits.team.map((tm) => el("div", { class: "help-credit-card help-credit-team" }, el("div", { class: "help-credit-role" }, tm.role), el("div", { class: "help-credit-name" }, tm.name), el("div", { class: "muted-small" }, tm.detail)))),
				el("h4", { class: "help-section-h" }, t("help.references_title")),
				el("div", { class: "help-credits-stack" }, ...locCredits.sources.map((s) => el("div", { class: "help-credit-card" }, el("div", { class: "help-credit-name" }, s.name), el("div", { class: "help-credit-origin" }, s.origin), el("div", { class: "help-credit-usage" }, el("strong", {}, t("help.used_for")), document.createTextNode(s.usage))))),
				...(host?.canOpenExternalLinks?.() === false ? [] : [
					el("h4", { class: "help-section-h" }, t("cfg.card_support")),
					el("div", { class: "help-credit-card" },
						el("div", { class: "muted-small mb-8" }, t("cfg.support_desc")),
						el("button", { type: "button", class: "mini-btn", onclick: async () => { if (!(await host?.openExternalUrl?.("https://github.com/tbpaolini/stargazer/issues/new"))) host?.showToast?.(t("info.wiki_cancelled")); } },
							el("span", { class: "nv-emoji" }, "🐞"), document.createTextNode(" "), document.createTextNode(t("cfg.report_bug"))
						)
					)
				])
			);
		}
	}
	prevBtn.disabled = idx <= 0; nextBtn.disabled = idx >= getLocalizedHelpPages().length - 1;
	pageCounter.textContent = t("help.page_of", { cur: idx + 1, total: getLocalizedHelpPages().length }); article.scrollTop = 0;
 }
 const setOpen = (on) => {
	if (host?.setPanelOpen) host.setPanelOpen(win, on);
	else { win.classList.toggle("is-open", on); win.toggleAttribute("inert", !on); win.setAttribute("aria-hidden", String(!on)); }
 };
 /** Switch to a specific Help page by ID @param {str} pageId Page ID from getLocalizedHelpPages() */
 function setPage(pageId) { if (getLocalizedHelpPages().some((p) => p.id === pageId)) activePageId = pageId; renderPage(); }
 /** Open the floating Help window (optionally jumping to a specific chapter) @param {str} [pageId] page ID to display */
 function open(pageId) { if (typeof window !== "undefined" && window.innerWidth < 600) { host?.closeAllDrawers?.(); host?.closeFloatingSheets?.("help-window"); } if (pageId && getLocalizedHelpPages().some((p) => p.id === pageId)) activePageId = pageId; renderPage(); setOpen(true); host?.windowManager?.bringToFront?.(win); }
 /** Close the floating Help window */
 function close() { if (debugMode) setDebugMode(false); badgeClicks.length = 0; setOpen(false); }
 /** Check if the Help window is currently open @returns {bool} True when visible */
 function isOpen() { return host?.isPanelOpen ? host.isPanelOpen(win) : win.classList.contains("is-open"); }
 closeBtn.addEventListener("click", close);
 chapterSelect.addEventListener("click", (e) => { e.stopPropagation(); setChapterOpen(chapterMenu.classList.contains("hidden")); });
 chapterSelect.addEventListener("keydown", (e) => {
	const idx = getLocalizedHelpPages().findIndex((p) => p.id === activePageId);
	if (e.key === "ArrowDown" && idx < getLocalizedHelpPages().length - 1) { e.preventDefault(); setPage(getLocalizedHelpPages()[idx + 1].id); }
	else if (e.key === "ArrowUp" && idx > 0) { e.preventDefault(); setPage(getLocalizedHelpPages()[idx - 1].id); }
	else if (e.key === "Escape") setChapterOpen(false);
 });
 win.addEventListener("click", (e) => { if (!chapterWrap.contains(e.target)) setChapterOpen(false); });
 prevBtn.addEventListener("click", () => { const idx = getLocalizedHelpPages().findIndex((p) => p.id === activePageId); if (idx > 0) setPage(getLocalizedHelpPages()[idx - 1].id); });
 nextBtn.addEventListener("click", () => { const idx = getLocalizedHelpPages().findIndex((p) => p.id === activePageId); if (idx >= 0 && idx < getLocalizedHelpPages().length - 1) setPage(getLocalizedHelpPages()[idx + 1].id); });
 searchInput.addEventListener("input", () => { searchQuery = searchInput.value; renderPage(); });
 searchClearBtn.addEventListener("click", () => { searchQuery = ""; searchInput.value = ""; renderPage(); searchInput.focus(); });
 win.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } });
 renderPage();
 const syncHelpChrome = () => {
  titleEl.textContent = debugMode ? t("help.debug_title") : t("help.title");
  closeBtn.title = t("help.close_title");
  closeBtn.setAttribute("aria-label", t("help.close_title"));
  searchInput.placeholder = t("help.search_ph");
  searchInput.setAttribute("aria-label", t("help.search_ph"));
  prevBtn.textContent = t("help.prev");
  nextBtn.textContent = t("help.next");
  searchClearBtn.textContent = t("debug.clear");
  head.title = t("ui.drag_to_move");
  resizeHandle.title = t("ui.drag_to_resize");
  win.setAttribute("aria-label", t("help.title"));
  chapterSelect.setAttribute("aria-label", t("help.select_chapter_aria"));
  chapterMenu.setAttribute("aria-label", t("help.chapters_aria"));
  tocNav.setAttribute("aria-label", t("help.chapters_aria"));
  resizeHandle.setAttribute("aria-label", t("help.resize_aria"));
  pageBlobs = new Map(getLocalizedHelpPages().map((p) => [p.id, pageSearchBlob(p)]));
  renderPage();
 };
 onI18nChange(syncHelpChrome);
 return { open, close, isOpen, setPage };
}
