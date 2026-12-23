/** @file Floating draggable/resizable Help & Astronomy Guide window for Stargazer; Renders all 8 progressive help pages,6 Night-Vision-compatible inline SVG diagrams, live search across pages and the A–Z glossary and Credits & Data Sources using strict DOM/SVG builders (no raw HTML str injection or network fetches) */
import { HELP_PAGES, HELP_GLOSSARY, HELP_CREDITS, HELP_CUSTOM_DIAGRAMS } from "./help_content.js";
import { createDebugPane } from "./debug_stub.js";
import { appendTextWithNvEmojis } from "./shared_utils.js";
const SVG_NS = "http://www.w3.org/2000/svg";
export const DEBUG_TRIGGER_CLICKS = 7;
export const DEBUG_TRIGGER_WINDOW_MS = 15000;
/** Record a badge click timestamp and report if 7 clicks occurred within 15 seconds @param {num[]} timestamps Mutable click timestamp array @param {num} [nowMs] cur epoch ms @returns {bool} True once the trigger threshold is reached */
export function recordDebugTriggerClick(timestamps, nowMs = Date.now()) {
 timestamps.push(nowMs);
 while (timestamps.length && nowMs - timestamps[0] > DEBUG_TRIGGER_WINDOW_MS) timestamps.shift();
 if (timestamps.length >= DEBUG_TRIGGER_CLICKS) {
 timestamps.length = 0;
 return true;
 }
 return false;
}
/** List of supported inline SVG diagram identifiers referenced by HELP_PAGES @type {str[]} */
export const HELP_DIAGRAM_IDS = [
 "sky_dome",
 "coords_mag",
 "bortle_reticles",
 "vis_chart_guide",
 "eclipse_opposition",
 "kin_flow"
];
/** Create an HTML element with optional attributes and child nodes/strings @param {str} tag HTML tag name @param {Record<str,str|bool|null|undef>} [attrs] Attributes/classes @param {...(Node|str|null|undef)} children Child elements or text @returns {HTMLElement} Created element */
function el(tag, attrs = {}, ...children) {
 const node = document.createElement(tag);
 for (const [k, v] of Object.entries(attrs || {})) {
 if (v === null || v === undefined || v === false) continue;
 if (k === "class") node.className = String(v);
 else if (k === "text") node.textContent = String(v);
 else if (v === true) node.setAttribute(k, "");
 else node.setAttribute(k, String(v));
 }
 for (const c of children) {
 if (c === null || c === undefined || c === false) continue;
 node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
 }
 return node;
}
/** Create an SVG element in the SVG namespace with optional attributes and children @param {str} tag SVG tag name @param {Record<str,str|num|null|undef>} [attrs] SVG attributes @param {...(Node|str|null|undef)} children Child SVG nodes or text @returns {SVGElement} Created SVG element */
function svgEl(tag, attrs = {}, ...children) {
 const node = document.createElementNS(SVG_NS, tag);
 for (const [k, v] of Object.entries(attrs || {})) {
 if (v === null || v === undefined) continue;
 if (k === "text") node.textContent = String(v);
 else node.setAttribute(k, String(v));
 }
 for (const c of children) {
 if (c === null || c === undefined) continue;
 node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
 }
 return node;
}
const sR = (x, y, width, height, cls, rx = 0) => svgEl("rect", { x, y, width, height, ...(rx ? { rx } : {}), class: cls });
const sC = (cx, cy, r, cls, ex) => svgEl("circle", { cx, cy, r, class: cls, ...ex });
const sL = (x1, y1, x2, y2, cls, sw = 1, ex) => svgEl("line", { x1, y1, x2, y2, class: cls, "stroke-width": sw, ...ex });
const sP = (d, cls, ex) => svgEl("path", { d, class: cls, ...ex });
const sT = (x, y, text, cls = "hsvg-lbl-muted", anchor) => svgEl("text", { x, y, class: cls, ...(anchor ? { "text-anchor": anchor } : {}), text });
const sWrap = (label, ...kids) => svgEl("svg", { viewBox: "0 0 420 190", class: "help-svg", role: "img", "aria-label": label }, sR(0,0,420,190, "hsvg-bg",10), ...kids);
/** Build one of Stargazer's 6 vector SVG illustrations for the Help pages; Uses CSS classes and variables so colors adapt automatically in Night Vision Red Mode @param {str} id Diagram ID from HELP_DIAGRAM_IDS @returns {SVGSVGElement} Responsive SVG diagram element */
export function buildHelpDiagram(id) {
 if (id === "sky_dome") {
 const stars = [[118,76,2.2,"hsvg-fill-star"],[152,52,1.8,"hsvg-fill-star"],[256,66,2.5,"hsvg-fill-gold"],[306,74,2.1,"hsvg-fill-star"],[132,102,1.5,"hsvg-fill-star"]];
 return sWrap("3D Sky Dome with Horizon, Compass, Zenith, and Field of View",
	sP("M 55 142 A 155 118 0 0 1 365 142", "hsvg-dome-fill"),
	sP("M 55 142 A 155 118 0 0 1 365 142", "hsvg-stroke-accent", { "stroke-width": 1.6, fill: "none" }),
	svgEl("ellipse", { cx: 210, cy: 142, rx: 155, ry: 26, class: "hsvg-horizon-fill" }),
	svgEl("ellipse", { cx: 210, cy: 142, rx: 155, ry: 26, class: "hsvg-stroke-muted", "stroke-width": 1.3, "stroke-dasharray": "4 3", fill: "none" }),
	sL(210,142,210,24, "hsvg-stroke-muted",1, { "stroke-dasharray": "3 3" }),
	sC(210,24,4, "hsvg-fill-gold"), sT(218,27, "Zenith (90° overhead)", "hsvg-lbl-strong"),
	sP("M 210 142 L 282 54 A 155 118 0 0 1 324 84 Z", "hsvg-fov-cone"),
	sT(288,50, "Field of View", "hsvg-lbl-accent"), sT(288,63, "(Zoom in / out)"),
	sC(210,142,4.5, "hsvg-fill-accent"), sT(210,158, "You", "hsvg-lbl-strong", "middle"),
	...stars.map(([x, y, r, c]) => sC(x, y, r, c)),
	sT(42,146, "W", "hsvg-lbl-strong", "end"), sT(378,146, "E", "hsvg-lbl-strong", "start"),
	sT(210,124, "N", "hsvg-lbl-muted", "middle"), sT(210,180, "S  •  Horizon (0°)", "hsvg-lbl-strong", "middle")
 );
 }
 if (id === "coords_mag") {
 const mags = [[228,7,"−27","Sun","hsvg-fill-gold"],[266,5.2,"−4","Venus","hsvg-fill-gold"],[302,3.8,"−1.5","Sirius","hsvg-fill-star"],[344,2.3,"+6","Eye limit","hsvg-fill-star"],[390,1.4,"+11","Scope","hsvg-fill-accent"]];
 return sWrap("Altitude and Azimuth diagram alongside Apparent Magnitude brightness scale",
	sL(205,14,205,176, "hsvg-stroke-muted",1, { opacity: 0.4 }),
	sT(102,22, "Altitude & Azimuth", "hsvg-lbl-strong", "middle"),
	svgEl("ellipse", { cx: 102, cy: 145, rx: 76, ry: 18, class: "hsvg-horizon-fill" }),
	svgEl("ellipse", { cx: 102, cy: 145, rx: 76, ry: 18, class: "hsvg-stroke-muted", "stroke-width": 1.1, fill: "none" }),
	sL(102,145,102,127, "hsvg-stroke-muted",1),
	sL(102,145,158,145, "hsvg-stroke-muted",1, { "stroke-dasharray": "3 2" }),
	sL(102,145,148,70, "hsvg-stroke-accent",1.8),
	sP("M 134 145 A 32 32 0 0 0 120 117", "hsvg-stroke-gold", { fill: "none", "stroke-width": 1.5 }),
	sC(148,70,4.5, "hsvg-fill-gold"), sT(148,58, "Star", "hsvg-lbl-gold", "middle"), sT(142,124, "Alt", "hsvg-lbl-gold"),
	sP("M 102 132 A 22 9 0 0 1 124 145", "hsvg-stroke-accent", { fill: "none", "stroke-width": 1.4 }),
	sT(102,175, "Az: 0° N → 90° E → 180° S", "hsvg-lbl-muted", "middle"),
	sT(102,122, "N", "hsvg-lbl-muted", "middle"), sT(184,149, "E"),
	sT(312,22, "Apparent Magnitude", "hsvg-lbl-strong", "middle"),
	sT(222,40, "← BRIGHTER", "hsvg-lbl-gold"), sT(402,40, "FAINTER →", "hsvg-lbl-muted", "end"),
	sL(222,68,402,68, "hsvg-stroke-accent",2),
	...mags.flatMap(([x, r, lbl, sub, cls]) => [sC(x,68, r, cls), sT(x,92, lbl, "hsvg-lbl-strong", "middle"), sT(x,106, sub, "hsvg-lbl-muted", "middle")]),
	sR(222,124,180,46, "hsvg-box",7),
	sT(312,143, "Lower number = Brighter", "hsvg-lbl-strong", "middle"),
	sT(312,159, "Each +1 step is ~2.5× dimmer", "hsvg-lbl-muted", "middle")
 );
 }
 if (id === "bortle_reticles") {
 const b1 = [[28,48,1.6],[44,62,1.2],[64,52,2],[36,88,1.5],[58,82,1.3],[72,96,1.2],[30,118,1.4],[50,108,1.8],[68,124,1.1],[42,44,1.1]];
 const b5 = [[106,52,1.9],[138,64,1.4],[118,92,1.5],[146,104,1.2]];
 const lbls = [[50,"Bortle 1","Dark Reserve"],[126,"Bortle 5","Suburban"],[202,"Bortle 9","Inner City"]];
 return sWrap("Bortle Light Pollution Classes 1,5, and 9 compared with Eyepiece Reticles",
	sT(126,22, "Bortle Light Pollution", "hsvg-lbl-strong", "middle"),
	sR(16,32,68,112, "hsvg-bortle-1",6), sR(92,32,68,112, "hsvg-bortle-5",6), sR(168,32,68,112, "hsvg-bortle-9",6),
	sP("M 24 138 Q 48 86 76 38", "hsvg-mw-band", { "stroke-width": 16, fill: "none", "stroke-linecap": "round" }),
	...[...b1, ...b5].map(([x, y, r]) => sC(x, y, r, "hsvg-fill-star")),
	sC(196,56,2.1, "hsvg-fill-star"), sC(216,84,1.5, "hsvg-fill-gold"),
	...lbls.flatMap(([x, a, b]) => [sT(x,160, a, "hsvg-lbl-strong", "middle"), sT(x,174, b, "hsvg-lbl-muted", "middle")]),
	sL(252,14,252,176, "hsvg-stroke-muted",1, { opacity: 0.4 }),
	sT(336,22, "Eyepiece Reticles", "hsvg-lbl-strong", "middle"),
	sC(336,96,58, "hsvg-stroke-accent", { fill: "none", "stroke-width": 1.4 }),
	sC(336,96,30, "hsvg-stroke-gold", { fill: "none", "stroke-width": 1.3, "stroke-dasharray": "4 2" }),
	sC(336,96,11, "hsvg-stroke-star", { fill: "none", "stroke-width": 1.3 }),
	sC(336,96,2, "hsvg-fill-gold"),
	sT(336,166, "6.5° Bino • 1.5° Wide • 0.5° High", "hsvg-lbl-accent", "middle")
 );
 }
 if (id === "vis_chart_guide") {
 const leg = [[42,"hsvg-vis-yellow","Visible Now","(Current LP)"],[80,"hsvg-vis-blue","Dark Sky Only","(Lower Bortle)"],[118,"hsvg-vis-gray","Daylight /","Too Faint"]];
 return sWrap("Annotated Annual Visibility Window heatmap chart",
	sT(210,20, "Annual Visibility Window (Jan – Dec)", "hsvg-lbl-strong", "middle"),
	sR(54,30,230,116, "hsvg-box",4),
	sP("M 54 114 Q 140 50 284 42 L 284 82 Q 160 96 54 146 Z", "hsvg-vis-gray"),
	sP("M 80 112 Q 156 58 248 56 L 248 92 Q 162 98 80 132 Z", "hsvg-vis-blue"),
	sP("M 108 100 Q 168 64 226 68 L 226 90 Q 170 92 108 114 Z", "hsvg-vis-yellow"),
	sL(54,88,284,88, "hsvg-stroke-muted",1, { "stroke-dasharray": "4 3" }),
	sT(48,38, "12h", "hsvg-lbl-muted", "end"), sT(48,91, "00h", "hsvg-lbl-strong", "end"), sT(48,145, "12h", "hsvg-lbl-muted", "end"),
	...[[64,"Jan"],[120,"Apr"],[176,"Jul"],[232,"Oct"],[268,"Dec"]].map(([x, m]) => sT(x,160, m)),
	sT(169,177, "Centered on Local Midnight (00h)", "hsvg-lbl-muted", "middle"),
	...leg.flatMap(([y, c, a, b]) => [sR(298, y,10,10, c,2), sT(314, y + 9, a, "hsvg-lbl-strong"), sT(314, y + 21, b)])
 );
 }
 if (id === "eclipse_opposition") {
 return sWrap("Alignment of Solar Eclipse, Lunar Eclipse, and Planetary Opposition",
	sT(210,20, "Sun – Earth – Moon & Outer Planet Alignments", "hsvg-lbl-strong", "middle"),
	sL(42,96,386,96, "hsvg-stroke-muted",1.1, { "stroke-dasharray": "4 3" }),
	sC(52,96,22, "hsvg-fill-gold"), sT(52,134, "Sun", "hsvg-lbl-gold", "middle"),
	sC(210,96,44, "hsvg-stroke-muted", { fill: "none", "stroke-width": 1, "stroke-dasharray": "2 3" }),
	sC(166,96,6.5, "hsvg-fill-star"), sT(152,52, "Solar Eclipse", "hsvg-lbl-accent", "middle"), sT(152,64, "(New Moon)", "hsvg-lbl-muted", "middle"),
	sL(156,69,164,88, "hsvg-stroke-accent",1),
	sC(210,96,12, "hsvg-fill-accent"), sT(210,156, "Earth", "hsvg-lbl-strong", "middle"),
	sC(254,96,6.5, "hsvg-fill-copper"), sT(274,52, "Lunar Eclipse", "hsvg-lbl-gold", "middle"), sT(274,64, "(Full Moon)", "hsvg-lbl-muted", "middle"),
	sL(266,69,256,88, "hsvg-stroke-gold",1),
	sC(364,96,11, "hsvg-fill-gold", { opacity: 0.9 }),
	sT(364,126, "Opposition", "hsvg-lbl-strong", "middle"), sT(364,140, "Closest & Up", "hsvg-lbl-muted", "middle"), sT(364,153, "All Night", "hsvg-lbl-muted", "middle")
 );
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
 [16,73, "hsvg-box", "3D Sky Dome", "hsvg-lbl-strong", ["• Live view & FoV", "• Info Sheets", "• Observing Log", "↩ Undo Chips"],3],
 [153,210, "hsvg-box-accent", "In-App Kins", "hsvg-lbl-gold", ["• Topic Subchats", "• Floating Bubbles", "• Live Map Control", "• Sky Reminders"],-1],
 [290,347, "hsvg-box", "Main Chat", "hsvg-lbl-strong", ["• Memory Sync", "• Sky Reminders", "• Sky Reports", "• Map Highlights"],-1]
 ];
 return sWrap("How Kin Companion connects your 3D Sky Dome, In-App Chat, and Main Kindroid Chat",
 sT(210,20, "How Kin Companion Works Together", "hsvg-lbl-strong", "middle"),
 ...cols.flatMap(([rx, cx, bCls, ttl, tCls, items, accIdx]) => [
	sR(rx,42,114,106, bCls,10), sT(cx,66, ttl, tCls, "middle"),
	...items.map((t, i) => sT(cx,86 + i * 16, t, i === accIdx ? "hsvg-lbl-accent" : "hsvg-lbl-muted", "middle"))
 ]),
 sL(130,95,153,95, "hsvg-stroke-accent",2), sL(267,95,290,95, "hsvg-stroke-gold",2),
 sT(210,173, "Optional: toggle anytime in Settings → Kin Companion", "hsvg-lbl-muted", "middle")
 );
}
/** Create an element and populate its text while wrapping inline emojis in `.nv-emoji` so Night Vision red-channel filtering tints them cleanly @param {str} tag HTML tag name @param {Record<str,str|bool|null|undef>} attrs Attributes/classes @param {str} text Raw text content @returns {HTMLElement} Created element */
function elNvText(tag, attrs, text) {
 const node = el(tag, attrs);
 appendTextWithNvEmojis(node, text);
 return node;
}
/** Render a bullet list item, bolding an optional "Lead: " prefix safely via DOM nodes and wrapping inline emojis in `.nv-emoji` @param {str} raw Bullet str @returns {HTMLLIElement} List item node */
function buildListItem(raw) {
 const li = el("li");
 const idx = raw.indexOf(":");
 if (idx > 0 && idx < 42) {
 li.appendChild(elNvText("strong", {}, raw.slice(0, idx + 1)));
 appendTextWithNvEmojis(li, raw.slice(idx + 1));
 } else {
 appendTextWithNvEmojis(li, raw);
 }
 return li;
}
/** Create and mount Stargazer's floating Help & Astronomy Guide window @param {Object} host Host hooks from screen/app.js @param {Function} host.makeDraggableResizable Drag/resize binder @param {Object} host.windowManager Shared z-index window manager @param {Function} host.setPanelOpen Panel open/close helper @param {Function} host.isPanelOpen Panel open-state query helper @returns {{open:(pageId?:str)=>void,close:()=>void,isOpen:()=>bool,setPage:(pageId:str)=>void}} Controller API */
export function createHelpWindow(host) {
 let activePageId = HELP_PAGES[0].id;
 let searchQuery = "";
 const appRoot = document.getElementById("app") || document.body;
 const titleEl = el("h2", { class: "help-win-title", text: "Help & Astronomy Guide" });
 const badgeEl = el("span", { class: "help-head-badge", text: "?" });
 const closeBtn = el("button", {
 id: "help-close-btn",
 type: "button",
 class: "icon-btn",
 title: "Close Help",
 "aria-label": "Close Help",
 text: "✕"
 });
 const head = el("div", { id: "help-drag-handle", class: "kin-head", title: "Drag to move" },
 el("div", { class: "kin-head-left" },
	el("span", { class: "drag-grip", "aria-hidden": "true", text: "⋮⋮" }),
	badgeEl,
	titleEl
 ),
 closeBtn
 );
 const searchInput = el("input", {
 id: "help-search",
 type: "text",
 class: "input-dark",
 placeholder: "Search help topics or glossary...",
 "aria-label": "Search help topics or glossary"
 });
 const searchClearBtn = el("button", {
 id: "help-search-clear",
 type: "button",
 class: "mini-btn hidden",
 text: "Clear"
 });
 const chapterLbl = el("span", { class: "help-chapter-select-lbl" });
 const chapterSelect = el("button", {
 id: "help-chapter-select",
 type: "button",
 class: "help-chapter-select",
 role: "combobox",
 "aria-expanded": "false",
 "aria-haspopup": "listbox",
 "aria-label": "Select help chapter"
 }, chapterLbl, el("span", { class: "help-chapter-chev", "aria-hidden": "true", text: "▾" }));
 const chapterMenu = el("div", { class: "help-chapter-menu hidden", role: "listbox", "aria-label": "Help chapters list" });
 const syncChapterMenu = () => {
 const cur = HELP_PAGES.find((p) => p.id === activePageId) || HELP_PAGES[0];
 chapterLbl.replaceChildren(
	el("span", { class: "nv-emoji", "aria-hidden": "true", text: cur.icon }),
	document.createTextNode(` ${cur.shortTitle}`)
 );
 chapterMenu.replaceChildren(...HELP_PAGES.map((p) => {
	const opt = el("button", {
	type: "button",
	role: "option",
	"aria-selected": String(p.id === activePageId),
	class: `help-chapter-opt${p.id === activePageId ? " active" : ""}`
	}, el("span", { class: "nv-emoji", "aria-hidden": "true", text: p.icon }), el("span", { text: p.shortTitle }));
	opt.addEventListener("click", () => { setChapterOpen(false); setPage(p.id); });
	return opt;
 }));
 };
 const setChapterOpen = (open) => {
 chapterMenu.classList.toggle("hidden", !open);
 chapterSelect.setAttribute("aria-expanded", String(Boolean(open)));
 };
 const chapterWrap = el("div", { class: "help-chapter-wrap" }, chapterSelect, chapterMenu);
 const toolbar = el("div", { class: "help-toolbar" },
 el("div", { class: "input-group help-search-group" }, searchInput, searchClearBtn),
 chapterWrap
 );
 const tocNav = el("nav", { class: "help-toc", "aria-label": "Help chapters" });
 const article = el("article", { id: "help-article", class: "help-article", tabindex: "0" });
 const mainLayout = el("div", { class: "help-layout" }, tocNav, article);
 const prevBtn = el("button", { id: "help-prev-btn", type: "button", class: "mini-btn", text: "← Previous" });
 const pageCounter = el("span", { id: "help-page-counter", class: "muted-small" });
 const nextBtn = el("button", { id: "help-next-btn", type: "button", class: "mini-btn accent", text: "Next →" });
 const footer = el("div", { class: "help-footer" }, prevBtn, pageCounter, nextBtn);
 const resizeHandle = el("div", {
 id: "help-resize-handle",
 class: "resize-grip",
 title: "Drag corner to resize",
 "aria-label": "Resize help window"
 });
 let debugMode = false;
 const badgeClicks = [];
 const debugPane = typeof createDebugPane === "function" ? createDebugPane({ host, onBack: () => setDebugMode(false) }) : null;
 function setDebugMode(on) {
 if (!debugPane) return;
 debugMode = Boolean(on);
 toolbar.classList.toggle("hidden", debugMode);
 mainLayout.classList.toggle("hidden", debugMode);
 footer.classList.toggle("hidden", debugMode);
 debugPane.el.classList.toggle("hidden", !debugMode);
 titleEl.textContent = debugMode ? "Debug & AI Guard" : "Help & Astronomy Guide";
 badgeEl.textContent = debugMode ? "⚙" : "?";
 if (debugMode) debugPane.refresh();
 }
 badgeEl.addEventListener("pointerdown", (e) => e.stopPropagation());
 badgeEl.addEventListener("click", (e) => {
 e.stopPropagation();
 if (!debugPane || debugMode) return;
 if (recordDebugTriggerClick(badgeClicks, Date.now())) setDebugMode(true);
 });
 const win = el("aside", {
 id: "help-window",
 class: "kin-sheet help-sheet anim-panel",
 role: "dialog",
 "aria-label": "Stargazer Help and Astronomy Guide",
 "aria-hidden": "true",
 inert: true
 }, head, toolbar, mainLayout, footer, debugPane?.el || null, resizeHandle);
 appRoot.appendChild(win);
 if (host?.makeDraggableResizable) {
 host.makeDraggableResizable(win, head, resizeHandle, { minW: 280, minH: 300 });
 }
 if (host?.windowManager?.registerWindow) {
 host.windowManager.registerWindow(win);
 }
 /** Ret full searchable text of a HelpPage for client-side substring matching @param {import('./help_content.js').HelpPage} page Page obj @returns {str} Lowercased combined text */
 function pageSearchBlob(page) {
 const parts = [page.title, page.summary];
 for (const b of page.blocks) {
	if (b.text) parts.push(b.text);
	if (b.caption) parts.push(b.caption);
	if (Array.isArray(b.items)) parts.push(...b.items);
	if (b.type === "glossary") {
	for (const g of HELP_GLOSSARY) parts.push(g.term, g.def);
	}
	if (b.type === "credits") {
	for (const t of HELP_CREDITS.team) parts.push(t.role, t.name, t.detail);
	for (const s of HELP_CREDITS.sources) parts.push(s.name, s.origin, s.usage);
	}
 }
 return parts.join(" ").toLowerCase();
 }
 const pageBlobs = new Map(HELP_PAGES.map((p) => [p.id, pageSearchBlob(p)]));
 /** Render the sidebar Table of Contents and sync the narrow-screen dropdown */
 function renderToc() {
 tocNav.replaceChildren();
 for (const p of HELP_PAGES) {
	const btn = el("button", {
	type: "button",
	class: `help-toc-btn${p.id === activePageId ? " active" : ""}`,
	"data-page": p.id
	},
	el("span", { class: "help-toc-icon", "aria-hidden": "true", text: p.icon }),
	el("span", { class: "help-toc-label", text: p.shortTitle })
	);
	btn.addEventListener("click", () => setPage(p.id));
	tocNav.appendChild(btn);
 }
 syncChapterMenu();
 }
 /** Render search match quick-jump cards when the user types in #help-search */
 function buildSearchBanner(qLower) {
 const matchedPages = HELP_PAGES.filter((p) => p.id !== "glossary" && pageBlobs.get(p.id)?.includes(qLower));
 const matchedGlossary = HELP_GLOSSARY.filter((g) =>
	g.term.toLowerCase().includes(qLower) || g.def.toLowerCase().includes(qLower)
 );
 const box = el("div", { class: "help-search-results" });
 const total = matchedPages.length + matchedGlossary.length;
 box.appendChild(el("div", {
	class: "help-search-head",
	text: total ? `Matches for "${searchQuery.trim()}" (${total})` : `No help topics or glossary entries matched "${searchQuery.trim()}".`
 }));
 if (matchedPages.length) {
	const row = el("div", { class: "help-search-chips" });
	for (const p of matchedPages) {
	const chip = el("button", { type: "button", class: "mini-btn accent" },
	 el("span", { class: "nv-emoji", "aria-hidden": "true", text: p.icon }),
	 document.createTextNode(` ${p.shortTitle}`)
	);
	chip.addEventListener("click", () => setPage(p.id));
	row.appendChild(chip);
	}
	box.appendChild(row);
 }
 if (matchedGlossary.length && activePageId !== "glossary") {
	const gWrap = el("div", { class: "help-search-glossary" });
	for (const g of matchedGlossary.slice(0,4)) {
	const gItem = el("div", { class: "help-search-gitem" }, elNvText("strong", {}, `${g.term}: `));
	appendTextWithNvEmojis(gItem, g.def);
	gWrap.appendChild(gItem);
	}
	if (matchedGlossary.length > 4) {
	const moreBtn = el("button", { type: "button", class: "mini-btn", text: `View all ${matchedGlossary.length} glossary matches →` });
	moreBtn.addEventListener("click", () => setPage("glossary"));
	gWrap.appendChild(moreBtn);
	}
	box.appendChild(gWrap);
 }
 return box;
 }
 /** Render the currently selected Help page and update Prev/Next footer controls */
 function renderPage() {
 const idx = Math.max(0, HELP_PAGES.findIndex((p) => p.id === activePageId));
 const page = HELP_PAGES[idx] || HELP_PAGES[0];
 activePageId = page.id;
 renderToc();
 article.replaceChildren();
 const qLower = searchQuery.trim().toLowerCase();
 searchClearBtn.classList.toggle("hidden", !qLower);
 if (qLower) {
	article.appendChild(buildSearchBanner(qLower));
 }
 const titleNode = el("h3", { class: "help-page-title" },
	el("span", { class: "nv-emoji", "aria-hidden": "true", text: page.icon })
 );
 appendTextWithNvEmojis(titleNode, ` ${page.num}. ${page.title}`);
 article.appendChild(titleNode);
 for (const b of page.blocks) {
	if (b.type === "heading") {
	article.appendChild(elNvText("h4", { class: "help-section-h" }, b.text));
	} else if (b.type === "p") {
	article.appendChild(elNvText("p", { class: "help-p" }, b.text));
	} else if (b.type === "list") {
	const ul = el("ul", { class: "help-list" });
	for (const item of b.items || []) ul.appendChild(buildListItem(item));
	article.appendChild(ul);
	} else if (b.type === "tip") {
	const tip = el("div", { class: "help-tip" }, el("strong", { text: "Tip: " }));
	appendTextWithNvEmojis(tip, b.text || "");
	article.appendChild(tip);
	} else if (b.type === "diagram") {
	const fig = el("figure", { class: "help-diagram-card" },
	 buildHelpDiagram(b.id),
	 b.caption ? elNvText("figcaption", { class: "help-diagram-cap" }, b.caption) : null
	);
	article.appendChild(fig);
	} else if (b.type === "glossary") {
	const filtered = qLower
	 ? HELP_GLOSSARY.filter((g) => g.term.toLowerCase().includes(qLower) || g.def.toLowerCase().includes(qLower))
	 : HELP_GLOSSARY;
	if (!filtered.length) {
	 article.appendChild(el("div", { class: "muted-small", text: "No glossary terms match your search." }));
	} else {
	 const list = el("dl", { class: "help-glossary" });
	 for (const g of filtered) {
	 list.appendChild(el("div", { class: "help-glossary-item" },
		elNvText("dt", {}, g.term),
		elNvText("dd", {}, g.def)
	 ));
	 }
	 article.appendChild(list);
	}
	} else if (b.type === "credits") {
	article.appendChild(el("h4", { class: "help-section-h", text: "Created By" }));
	const teamGrid = el("div", { class: "help-credits-grid" });
	for (const t of HELP_CREDITS.team) {
	 teamGrid.appendChild(el("div", { class: "help-credit-card help-credit-team" },
	 el("div", { class: "help-credit-role", text: t.role }),
	 el("div", { class: "help-credit-name", text: t.name }),
	 el("div", { class: "muted-small", text: t.detail })
	 ));
	}
	article.appendChild(teamGrid);
	article.appendChild(el("h4", { class: "help-section-h", text: "Databases, APIs & Scientific References" }));
	const srcStack = el("div", { class: "help-credits-stack" });
	for (const s of HELP_CREDITS.sources) {
	 srcStack.appendChild(el("div", { class: "help-credit-card" },
	 el("div", { class: "help-credit-name", text: s.name }),
	 el("div", { class: "help-credit-origin", text: s.origin }),
	 el("div", { class: "help-credit-usage" },
		el("strong", { text: "Used for: " }),
		document.createTextNode(s.usage)
	 )
	 ));
	}
	article.appendChild(srcStack);
	}
 }
 prevBtn.disabled = idx <= 0;
 nextBtn.disabled = idx >= HELP_PAGES.length - 1;
 pageCounter.textContent = `Page ${idx + 1} of ${HELP_PAGES.length}`;
 article.scrollTop = 0;
 }
 /** Switch to a specific Help page by ID @param {str} pageId Page ID from HELP_PAGES */
 function setPage(pageId) {
 if (HELP_PAGES.some((p) => p.id === pageId)) {
	activePageId = pageId;
 }
 renderPage();
 }
 /** Open the floating Help window (optionally jumping to a specific chapter) @param {str} [pageId] page ID to display */
 function open(pageId) {
 if (pageId && HELP_PAGES.some((p) => p.id === pageId)) {
	activePageId = pageId;
 }
 renderPage();
 if (host?.setPanelOpen) host.setPanelOpen(win, true);
 else {
	win.classList.add("is-open");
	win.removeAttribute("inert");
	win.setAttribute("aria-hidden", "false");
 }
 if (host?.windowManager?.bringToFront) host.windowManager.bringToFront(win);
 }
 /** Close the floating Help window */
 function close() {
 if (debugMode) setDebugMode(false);
 badgeClicks.length = 0;
 if (host?.setPanelOpen) host.setPanelOpen(win, false);
 else {
	win.classList.remove("is-open");
	win.setAttribute("inert", "");
	win.setAttribute("aria-hidden", "true");
 }
 }
 /** Check if the Help window is currently open @returns {bool} True when visible */
 function isOpen() {
 return host?.isPanelOpen ? host.isPanelOpen(win) : win.classList.contains("is-open");
 }
 closeBtn.addEventListener("click", close);
 chapterSelect.addEventListener("click", (e) => {
 e.stopPropagation();
 setChapterOpen(chapterMenu.classList.contains("hidden"));
 });
 chapterSelect.addEventListener("keydown", (e) => {
 const idx = HELP_PAGES.findIndex((p) => p.id === activePageId);
 if (e.key === "ArrowDown" && idx < HELP_PAGES.length - 1) { e.preventDefault(); setPage(HELP_PAGES[idx + 1].id); }
 else if (e.key === "ArrowUp" && idx > 0) { e.preventDefault(); setPage(HELP_PAGES[idx - 1].id); }
 else if (e.key === "Escape") setChapterOpen(false);
 });
 win.addEventListener("click", (e) => { if (!chapterWrap.contains(e.target)) setChapterOpen(false); });
 prevBtn.addEventListener("click", () => {
 const idx = HELP_PAGES.findIndex((p) => p.id === activePageId);
 if (idx > 0) setPage(HELP_PAGES[idx - 1].id);
 });
 nextBtn.addEventListener("click", () => {
 const idx = HELP_PAGES.findIndex((p) => p.id === activePageId);
 if (idx >= 0 && idx < HELP_PAGES.length - 1) setPage(HELP_PAGES[idx + 1].id);
 });
 searchInput.addEventListener("input", () => {
 searchQuery = searchInput.value;
 renderPage();
 });
 searchClearBtn.addEventListener("click", () => {
 searchQuery = "";
 searchInput.value = "";
 renderPage();
 searchInput.focus();
 });
 win.addEventListener("keydown", (e) => {
 if (e.key === "Escape") {
	e.stopPropagation();
	close();
 }
 });
 renderPage();
 return { open, close, isOpen, setPage };
}
