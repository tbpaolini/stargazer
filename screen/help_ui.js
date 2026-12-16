/**
 * @file Floating draggable/resizable Help & Astronomy Guide window for Stargazer.
 * Renders all 8 progressive help pages, 6 Night-Vision-compatible inline SVG diagrams,
 * live search across pages and the A–Z glossary, and Credits & Data Sources using
 * strict DOM/SVG builders (no raw HTML string injection or network fetches).
 */
import { HELP_PAGES, HELP_GLOSSARY, HELP_CREDITS } from "./help_content.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * List of supported inline SVG diagram identifiers referenced by HELP_PAGES.
 * @type {string[]}
 */
export const HELP_DIAGRAM_IDS = [
 "sky_dome",
 "coords_mag",
 "bortle_reticles",
 "vis_chart_guide",
 "eclipse_opposition",
 "kin_flow"
];

/**
 * Create an HTML element with optional attributes and child nodes/strings.
 * @param {string} tag HTML tag name.
 * @param {Record<string, string|boolean|null|undefined>} [attrs] Attributes/classes.
 * @param {...(Node|string|null|undefined)} children Child elements or text.
 * @returns {HTMLElement} Created element.
 */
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

/**
 * Create an SVG element in the SVG namespace with optional attributes and children.
 * @param {string} tag SVG tag name.
 * @param {Record<string, string|number|null|undefined>} [attrs] SVG attributes.
 * @param {...(Node|string|null|undefined)} children Child SVG nodes or text.
 * @returns {SVGElement} Created SVG element.
 */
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

/**
 * Build one of Stargazer's 6 vector SVG illustrations for the Help pages.
 * Uses CSS classes and variables so colors adapt automatically in Night Vision Red Mode.
 * @param {string} id Diagram identifier from HELP_DIAGRAM_IDS.
 * @returns {SVGSVGElement} Responsive SVG diagram element.
 */
export function buildHelpDiagram(id) {
 if (id === "sky_dome") {
  return svgEl("svg", { viewBox: "0 0 420 190", class: "help-svg", role: "img", "aria-label": "3D Sky Dome with Horizon, Compass, Zenith, and Field of View" },
   svgEl("rect", { x: 0, y: 0, width: 420, height: 190, rx: 10, class: "hsvg-bg" }),
   // Sky dome arc
   svgEl("path", { d: "M 55 142 A 155 118 0 0 1 365 142", class: "hsvg-dome-fill" }),
   svgEl("path", { d: "M 55 142 A 155 118 0 0 1 365 142", class: "hsvg-stroke-accent", "stroke-width": 1.6, fill: "none" }),
   // Horizon ellipse
   svgEl("ellipse", { cx: 210, cy: 142, rx: 155, ry: 26, class: "hsvg-horizon-fill" }),
   svgEl("ellipse", { cx: 210, cy: 142, rx: 155, ry: 26, class: "hsvg-stroke-muted", "stroke-width": 1.3, "stroke-dasharray": "4 3", fill: "none" }),
   // Zenith vertical line & marker
   svgEl("line", { x1: 210, y1: 142, x2: 210, y2: 24, class: "hsvg-stroke-muted", "stroke-width": 1, "stroke-dasharray": "3 3" }),
   svgEl("circle", { cx: 210, cy: 24, r: 4, class: "hsvg-fill-gold" }),
   svgEl("text", { x: 218, y: 27, class: "hsvg-lbl-strong", text: "Zenith (90° overhead)" }),
   // Field of view cone
   svgEl("path", { d: "M 210 142 L 282 54 A 155 118 0 0 1 324 84 Z", class: "hsvg-fov-cone" }),
   svgEl("text", { x: 288, y: 50, class: "hsvg-lbl-accent", text: "Field of View" }),
   svgEl("text", { x: 288, y: 63, class: "hsvg-lbl-muted", text: "(Zoom in / out)" }),
   // Observer dot
   svgEl("circle", { cx: 210, cy: 142, r: 4.5, class: "hsvg-fill-accent" }),
   svgEl("text", { x: 210, y: 158, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "You" }),
   // Stars inside dome
   svgEl("circle", { cx: 118, cy: 76, r: 2.2, class: "hsvg-fill-star" }),
   svgEl("circle", { cx: 152, cy: 52, r: 1.8, class: "hsvg-fill-star" }),
   svgEl("circle", { cx: 256, cy: 66, r: 2.5, class: "hsvg-fill-gold" }),
   svgEl("circle", { cx: 306, cy: 74, r: 2.1, class: "hsvg-fill-star" }),
   svgEl("circle", { cx: 132, cy: 102, r: 1.5, class: "hsvg-fill-star" }),
   // Compass letters
   svgEl("text", { x: 42, y: 146, "text-anchor": "end", class: "hsvg-lbl-strong", text: "W" }),
   svgEl("text", { x: 378, y: 146, "text-anchor": "start", class: "hsvg-lbl-strong", text: "E" }),
   svgEl("text", { x: 210, y: 124, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "N" }),
   svgEl("text", { x: 210, y: 180, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "S  •  Horizon (0°)" })
  );
 }

 if (id === "coords_mag") {
  return svgEl("svg", { viewBox: "0 0 420 190", class: "help-svg", role: "img", "aria-label": "Altitude and Azimuth diagram alongside Apparent Magnitude brightness scale" },
   svgEl("rect", { x: 0, y: 0, width: 420, height: 190, rx: 10, class: "hsvg-bg" }),
   // Divider
   svgEl("line", { x1: 205, y1: 14, x2: 205, y2: 176, class: "hsvg-stroke-muted", "stroke-width": 1, opacity: 0.4 }),
   // Left: Alt / Az
   svgEl("text", { x: 102, y: 22, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "Altitude & Azimuth" }),
   svgEl("ellipse", { cx: 102, cy: 145, rx: 76, ry: 18, class: "hsvg-horizon-fill" }),
   svgEl("ellipse", { cx: 102, cy: 145, rx: 76, ry: 18, class: "hsvg-stroke-muted", "stroke-width": 1.1, fill: "none" }),
   svgEl("line", { x1: 102, y1: 145, x2: 102, y2: 127, class: "hsvg-stroke-muted", "stroke-width": 1 }),
   svgEl("line", { x1: 102, y1: 145, x2: 158, y2: 145, class: "hsvg-stroke-muted", "stroke-width": 1, "stroke-dasharray": "3 2" }),
   svgEl("line", { x1: 102, y1: 145, x2: 148, y2: 70, class: "hsvg-stroke-accent", "stroke-width": 1.8 }),
   svgEl("path", { d: "M 134 145 A 32 32 0 0 0 120 117", fill: "none", class: "hsvg-stroke-gold", "stroke-width": 1.5 }),
   svgEl("circle", { cx: 148, cy: 70, r: 4.5, class: "hsvg-fill-gold" }),
   svgEl("text", { x: 148, y: 58, "text-anchor": "middle", class: "hsvg-lbl-gold", text: "Star" }),
   svgEl("text", { x: 142, y: 124, class: "hsvg-lbl-gold", text: "Alt" }),
   svgEl("path", { d: "M 102 132 A 22 9 0 0 1 124 145", fill: "none", class: "hsvg-stroke-accent", "stroke-width": 1.4 }),
   svgEl("text", { x: 102, y: 175, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "Az: 0° N → 90° E → 180° S" }),
   svgEl("text", { x: 102, y: 122, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "N" }),
   svgEl("text", { x: 184, y: 149, class: "hsvg-lbl-muted", text: "E" }),
   // Right: Apparent Magnitude ruler
   svgEl("text", { x: 312, y: 22, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "Apparent Magnitude" }),
   svgEl("text", { x: 222, y: 40, class: "hsvg-lbl-gold", text: "← BRIGHTER" }),
   svgEl("text", { x: 402, y: 40, "text-anchor": "end", class: "hsvg-lbl-muted", text: "FAINTER →" }),
   svgEl("line", { x1: 222, y1: 68, x2: 402, y2: 68, class: "hsvg-stroke-accent", "stroke-width": 2 }),
   // Magnitude markers
   ...[
    { x: 228, r: 7, lbl: "−27", sub: "Sun", cls: "hsvg-fill-gold" },
    { x: 266, r: 5.2, lbl: "−4", sub: "Venus", cls: "hsvg-fill-gold" },
    { x: 302, r: 3.8, lbl: "−1.5", sub: "Sirius", cls: "hsvg-fill-star" },
    { x: 344, r: 2.3, lbl: "+6", sub: "Eye limit", cls: "hsvg-fill-star" },
    { x: 390, r: 1.4, lbl: "+11", sub: "Scope", cls: "hsvg-fill-accent" }
   ].flatMap((m) => [
    svgEl("circle", { cx: m.x, cy: 68, r: m.r, class: m.cls }),
    svgEl("text", { x: m.x, y: 92, "text-anchor": "middle", class: "hsvg-lbl-strong", text: m.lbl }),
    svgEl("text", { x: m.x, y: 106, "text-anchor": "middle", class: "hsvg-lbl-muted", text: m.sub })
   ]),
   svgEl("rect", { x: 222, y: 124, width: 180, height: 46, rx: 7, class: "hsvg-box" }),
   svgEl("text", { x: 312, y: 143, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "Lower number = Brighter" }),
   svgEl("text", { x: 312, y: 159, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "Each +1 step is ~2.5× dimmer" })
  );
 }

 if (id === "bortle_reticles") {
  return svgEl("svg", { viewBox: "0 0 420 190", class: "help-svg", role: "img", "aria-label": "Bortle Light Pollution Classes 1, 5, and 9 compared with Eyepiece Reticles" },
   svgEl("rect", { x: 0, y: 0, width: 420, height: 190, rx: 10, class: "hsvg-bg" }),
   svgEl("text", { x: 126, y: 22, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "Bortle Light Pollution" }),
   // 3 panels: B1, B5, B9
   svgEl("rect", { x: 16, y: 32, width: 68, height: 112, rx: 6, class: "hsvg-bortle-1" }),
   svgEl("rect", { x: 92, y: 32, width: 68, height: 112, rx: 6, class: "hsvg-bortle-5" }),
   svgEl("rect", { x: 168, y: 32, width: 68, height: 112, rx: 6, class: "hsvg-bortle-9" }),
   // Milky Way band in B1
   svgEl("path", { d: "M 24 138 Q 48 86 76 38", stroke: "rgba(186,230,253,0.38)", "stroke-width": 16, fill: "none", "stroke-linecap": "round" }),
   // Many stars in B1
   ...[ [28,48,1.6],[44,62,1.2],[64,52,2],[36,88,1.5],[58,82,1.3],[72,96,1.2],[30,118,1.4],[50,108,1.8],[68,124,1.1],[42,44,1.1] ]
    .map(([x,y,r]) => svgEl("circle", { cx: x, cy: y, r, class: "hsvg-fill-star" })),
   // Moderate stars in B5
   ...[ [106,52,1.9],[138,64,1.4],[118,92,1.5],[146,104,1.2] ]
    .map(([x,y,r]) => svgEl("circle", { cx: x, cy: y, r, class: "hsvg-fill-star" })),
   // Only 2 bright stars in B9
   svgEl("circle", { cx: 196, cy: 56, r: 2.1, class: "hsvg-fill-star" }),
   svgEl("circle", { cx: 216, cy: 84, r: 1.5, class: "hsvg-fill-gold" }),
   // Labels under panels
   svgEl("text", { x: 50, y: 160, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "Bortle 1" }),
   svgEl("text", { x: 50, y: 174, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "Dark Reserve" }),
   svgEl("text", { x: 126, y: 160, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "Bortle 5" }),
   svgEl("text", { x: 126, y: 174, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "Suburban" }),
   svgEl("text", { x: 202, y: 160, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "Bortle 9" }),
   svgEl("text", { x: 202, y: 174, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "Inner City" }),
   // Divider
   svgEl("line", { x1: 252, y1: 14, x2: 252, y2: 176, class: "hsvg-stroke-muted", "stroke-width": 1, opacity: 0.4 }),
   // Right: Reticles
   svgEl("text", { x: 336, y: 22, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "Eyepiece Reticles" }),
   svgEl("circle", { cx: 336, cy: 96, r: 58, fill: "none", class: "hsvg-stroke-accent", "stroke-width": 1.4 }),
   svgEl("circle", { cx: 336, cy: 96, r: 30, fill: "none", class: "hsvg-stroke-gold", "stroke-width": 1.3, "stroke-dasharray": "4 2" }),
   svgEl("circle", { cx: 336, cy: 96, r: 11, fill: "none", class: "hsvg-stroke-star", "stroke-width": 1.3 }),
   svgEl("circle", { cx: 336, cy: 96, r: 2, class: "hsvg-fill-gold" }),
   svgEl("text", { x: 336, y: 166, "text-anchor": "middle", class: "hsvg-lbl-accent", text: "6.5° Bino • 1.5° Wide • 0.5° High" })
  );
 }

 if (id === "vis_chart_guide") {
  return svgEl("svg", { viewBox: "0 0 420 190", class: "help-svg", role: "img", "aria-label": "Annotated Annual Visibility Window heatmap chart" },
   svgEl("rect", { x: 0, y: 0, width: 420, height: 190, rx: 10, class: "hsvg-bg" }),
   svgEl("text", { x: 210, y: 20, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "Annual Visibility Window (Jan – Dec)" }),
   // Chart frame
   svgEl("rect", { x: 54, y: 30, width: 230, height: 116, rx: 4, class: "hsvg-box" }),
   // Gray band (daylight/too faint)
   svgEl("path", { d: "M 54 114 Q 140 50 284 42 L 284 82 Q 160 96 54 146 Z", class: "hsvg-vis-gray" }),
   // Blue band (dark sky only)
   svgEl("path", { d: "M 80 112 Q 156 58 248 56 L 248 92 Q 162 98 80 132 Z", class: "hsvg-vis-blue" }),
   // Yellow band (visible with current LP)
   svgEl("path", { d: "M 108 100 Q 168 64 226 68 L 226 90 Q 170 92 108 114 Z", class: "hsvg-vis-yellow" }),
   // Midnight line
   svgEl("line", { x1: 54, y1: 88, x2: 284, y2: 88, class: "hsvg-stroke-muted", "stroke-width": 1, "stroke-dasharray": "4 3" }),
   // Y-axis labels
   svgEl("text", { x: 48, y: 38, "text-anchor": "end", class: "hsvg-lbl-muted", text: "12h" }),
   svgEl("text", { x: 48, y: 91, "text-anchor": "end", class: "hsvg-lbl-strong", text: "00h" }),
   svgEl("text", { x: 48, y: 145, "text-anchor": "end", class: "hsvg-lbl-muted", text: "12h" }),
   // X-axis months
   svgEl("text", { x: 64, y: 160, class: "hsvg-lbl-muted", text: "Jan" }),
   svgEl("text", { x: 120, y: 160, class: "hsvg-lbl-muted", text: "Apr" }),
   svgEl("text", { x: 176, y: 160, class: "hsvg-lbl-muted", text: "Jul" }),
   svgEl("text", { x: 232, y: 160, class: "hsvg-lbl-muted", text: "Oct" }),
   svgEl("text", { x: 268, y: 160, class: "hsvg-lbl-muted", text: "Dec" }),
   svgEl("text", { x: 169, y: 177, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "Centered on Local Midnight (00h)" }),
   // Legend on right
   svgEl("rect", { x: 298, y: 42, width: 10, height: 10, rx: 2, class: "hsvg-vis-yellow" }),
   svgEl("text", { x: 314, y: 51, class: "hsvg-lbl-strong", text: "Visible Now" }),
   svgEl("text", { x: 314, y: 63, class: "hsvg-lbl-muted", text: "(Current LP)" }),
   svgEl("rect", { x: 298, y: 80, width: 10, height: 10, rx: 2, class: "hsvg-vis-blue" }),
   svgEl("text", { x: 314, y: 89, class: "hsvg-lbl-strong", text: "Dark Sky Only" }),
   svgEl("text", { x: 314, y: 101, class: "hsvg-lbl-muted", text: "(Lower Bortle)" }),
   svgEl("rect", { x: 298, y: 118, width: 10, height: 10, rx: 2, class: "hsvg-vis-gray" }),
   svgEl("text", { x: 314, y: 127, class: "hsvg-lbl-strong", text: "Daylight /" }),
   svgEl("text", { x: 314, y: 139, class: "hsvg-lbl-muted", text: "Too Faint" })
  );
 }

 if (id === "eclipse_opposition") {
  return svgEl("svg", { viewBox: "0 0 420 190", class: "help-svg", role: "img", "aria-label": "Alignment of Solar Eclipse, Lunar Eclipse, and Planetary Opposition" },
   svgEl("rect", { x: 0, y: 0, width: 420, height: 190, rx: 10, class: "hsvg-bg" }),
   svgEl("text", { x: 210, y: 20, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "Sun – Earth – Moon & Outer Planet Alignments" }),
   // Alignment line
   svgEl("line", { x1: 42, y1: 96, x2: 386, y2: 96, class: "hsvg-stroke-muted", "stroke-width": 1.1, "stroke-dasharray": "4 3" }),
   // Sun
   svgEl("circle", { cx: 52, cy: 96, r: 22, class: "hsvg-fill-gold" }),
   svgEl("text", { x: 52, y: 134, "text-anchor": "middle", class: "hsvg-lbl-gold", text: "Sun" }),
   // Moon orbit around Earth
   svgEl("circle", { cx: 210, cy: 96, r: 44, fill: "none", class: "hsvg-stroke-muted", "stroke-width": 1, "stroke-dasharray": "2 3" }),
   // Solar Eclipse Moon (between Sun & Earth)
   svgEl("circle", { cx: 166, cy: 96, r: 6.5, class: "hsvg-fill-star" }),
   svgEl("text", { x: 152, y: 52, "text-anchor": "middle", class: "hsvg-lbl-accent", text: "Solar Eclipse" }),
   svgEl("text", { x: 152, y: 64, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "(New Moon)" }),
   svgEl("line", { x1: 156, y1: 69, x2: 164, y2: 88, class: "hsvg-stroke-accent", "stroke-width": 1 }),
   // Earth
   svgEl("circle", { cx: 210, cy: 96, r: 12, class: "hsvg-fill-accent" }),
   svgEl("text", { x: 210, y: 156, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "Earth" }),
   // Lunar Eclipse Moon (behind Earth)
   svgEl("circle", { cx: 254, cy: 96, r: 6.5, class: "hsvg-fill-copper" }),
   svgEl("text", { x: 274, y: 52, "text-anchor": "middle", class: "hsvg-lbl-gold", text: "Lunar Eclipse" }),
   svgEl("text", { x: 274, y: 64, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "(Full Moon)" }),
   svgEl("line", { x1: 266, y1: 69, x2: 256, y2: 88, class: "hsvg-stroke-gold", "stroke-width": 1 }),
   // Outer Planet at Opposition
   svgEl("circle", { cx: 364, cy: 96, r: 11, class: "hsvg-fill-gold", opacity: 0.9 }),
   svgEl("text", { x: 364, y: 126, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "Opposition" }),
   svgEl("text", { x: 364, y: 140, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "Closest & Up" }),
   svgEl("text", { x: 364, y: 153, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "All Night" })
  );
 }

 // Default / "kin_flow"
 return svgEl("svg", { viewBox: "0 0 420 190", class: "help-svg", role: "img", "aria-label": "How Kin Companion connects your 3D Sky Dome, In-App Chat, and Main Kindroid Chat" },
  svgEl("rect", { x: 0, y: 0, width: 420, height: 190, rx: 10, class: "hsvg-bg" }),
  svgEl("text", { x: 210, y: 20, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "How Kin Companion Works Together" }),
  // Box 1: 3D Sky Dome
  svgEl("rect", { x: 16, y: 42, width: 114, height: 106, rx: 10, class: "hsvg-box" }),
  svgEl("text", { x: 73, y: 66, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "3D Sky Dome" }),
  svgEl("text", { x: 73, y: 86, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "• Live view & FoV" }),
  svgEl("text", { x: 73, y: 102, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "• Info Sheets" }),
  svgEl("text", { x: 73, y: 118, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "• Observing Log" }),
  svgEl("text", { x: 73, y: 134, "text-anchor": "middle", class: "hsvg-lbl-accent", text: "↩ Undo Chips" }),
  // Box 2: In-App Kin Window
  svgEl("rect", { x: 153, y: 42, width: 114, height: 106, rx: 10, class: "hsvg-box-accent" }),
  svgEl("text", { x: 210, y: 66, "text-anchor": "middle", class: "hsvg-lbl-gold", text: "In-App Kins" }),
  svgEl("text", { x: 210, y: 86, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "• Topic Subchats" }),
  svgEl("text", { x: 210, y: 102, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "• Floating Bubbles" }),
  svgEl("text", { x: 210, y: 118, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "• Live Map Control" }),
  svgEl("text", { x: 210, y: 134, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "• Sky Reminders" }),
  // Box 3: Main Kindroid Chat
  svgEl("rect", { x: 290, y: 42, width: 114, height: 106, rx: 10, class: "hsvg-box" }),
  svgEl("text", { x: 347, y: 66, "text-anchor": "middle", class: "hsvg-lbl-strong", text: "Main Chat" }),
  svgEl("text", { x: 347, y: 86, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "• Memory Sync" }),
  svgEl("text", { x: 347, y: 102, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "• Sky Reminders" }),
  svgEl("text", { x: 347, y: 118, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "• Sky Reports" }),
  svgEl("text", { x: 347, y: 134, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "• Map Highlights" }),
  // Connectors
  svgEl("line", { x1: 130, y1: 95, x2: 153, y2: 95, class: "hsvg-stroke-accent", "stroke-width": 2 }),
  svgEl("line", { x1: 267, y1: 95, x2: 290, y2: 95, class: "hsvg-stroke-gold", "stroke-width": 2 }),
  svgEl("text", { x: 210, y: 173, "text-anchor": "middle", class: "hsvg-lbl-muted", text: "Optional: toggle anytime in Settings → Kin Companion" })
 );
}

/**
 * Render a bullet list item, bolding an optional "Lead: " prefix safely via textContent.
 * @param {string} raw Bullet string.
 * @returns {HTMLLIElement} List item node.
 */
function buildListItem(raw) {
 const li = el("li");
 const idx = raw.indexOf(":");
 if (idx > 0 && idx < 42) {
  li.appendChild(el("strong", { text: raw.slice(0, idx + 1) }));
  li.appendChild(document.createTextNode(raw.slice(idx + 1)));
 } else {
  li.textContent = raw;
 }
 return li;
}

/**
 * Create and mount Stargazer's floating Help & Astronomy Guide window.
 * @param {Object} host Host hooks from screen/app.js.
 * @param {Function} host.makeDraggableResizable Drag/resize binder.
 * @param {Object} host.windowManager Shared z-index window manager.
 * @param {Function} host.setPanelOpen Panel open/close helper.
 * @param {Function} host.isPanelOpen Panel open-state query helper.
 * @returns {{open:(pageId?:string)=>void, close:()=>void, isOpen:()=>boolean, setPage:(pageId:string)=>void}} Controller API.
 */
export function createHelpWindow(host) {
 let activePageId = HELP_PAGES[0].id;
 let searchQuery = "";

 const appRoot = document.getElementById("app") || document.body;

 const titleEl = el("h2", { class: "help-win-title", text: "Help & Astronomy Guide" });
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
   el("span", { class: "help-head-badge", "aria-hidden": "true", text: "?" }),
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
 const chapterSelect = el("select", {
  id: "help-chapter-select",
  class: "input-dark help-chapter-select",
  "aria-label": "Select help chapter"
 });
 for (const p of HELP_PAGES) {
  chapterSelect.appendChild(el("option", { value: p.id, text: `${p.icon} ${p.shortTitle}` }));
 }

 const toolbar = el("div", { class: "help-toolbar" },
  el("div", { class: "input-group help-search-group" }, searchInput, searchClearBtn),
  chapterSelect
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

 const win = el("aside", {
  id: "help-window",
  class: "kin-sheet help-sheet anim-panel",
  role: "dialog",
  "aria-label": "Stargazer Help and Astronomy Guide",
  "aria-hidden": "true",
  inert: true
 }, head, toolbar, mainLayout, footer, resizeHandle);

 appRoot.appendChild(win);

 if (host?.makeDraggableResizable) {
  host.makeDraggableResizable(win, head, resizeHandle, { minW: 280, minH: 300 });
 }
 if (host?.windowManager?.register) {
  host.windowManager.register(win);
 }

 /**
  * Return the full searchable text of a HelpPage for client-side substring matching.
  * @param {import('./help_content.js').HelpPage} page Page object.
  * @returns {string} Lowercased combined text.
  */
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

 /** Render the sidebar Table of Contents and sync the narrow-screen dropdown. */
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
  chapterSelect.value = activePageId;
 }

 /** Render search match quick-jump cards when the user types in #help-search. */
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
    const chip = el("button", { type: "button", class: "mini-btn accent", text: `${p.icon} ${p.shortTitle}` });
    chip.addEventListener("click", () => setPage(p.id));
    row.appendChild(chip);
   }
   box.appendChild(row);
  }
  if (matchedGlossary.length && activePageId !== "glossary") {
   const gWrap = el("div", { class: "help-search-glossary" });
   for (const g of matchedGlossary.slice(0, 4)) {
    gWrap.appendChild(el("div", { class: "help-search-gitem" },
     el("strong", { text: `${g.term}: ` }),
     document.createTextNode(g.def)
    ));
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

 /** Render the currently selected Help page and update Prev/Next footer controls. */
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

  article.appendChild(el("h3", { class: "help-page-title", text: `${page.icon} ${page.num}. ${page.title}` }));

  for (const b of page.blocks) {
   if (b.type === "heading") {
    article.appendChild(el("h4", { class: "help-section-h", text: b.text }));
   } else if (b.type === "p") {
    article.appendChild(el("p", { class: "help-p", text: b.text }));
   } else if (b.type === "list") {
    const ul = el("ul", { class: "help-list" });
    for (const item of b.items || []) ul.appendChild(buildListItem(item));
    article.appendChild(ul);
   } else if (b.type === "tip") {
    article.appendChild(el("div", { class: "help-tip" },
     el("strong", { text: "Tip: " }),
     document.createTextNode(b.text || "")
    ));
   } else if (b.type === "diagram") {
    const fig = el("figure", { class: "help-diagram-card" },
     buildHelpDiagram(b.id),
     b.caption ? el("figcaption", { class: "help-diagram-cap", text: b.caption }) : null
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
       el("dt", { text: g.term }),
       el("dd", { text: g.def })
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

 /**
  * Switch to a specific Help page by ID.
  * @param {string} pageId Page ID from HELP_PAGES.
  */
 function setPage(pageId) {
  if (HELP_PAGES.some((p) => p.id === pageId)) {
   activePageId = pageId;
  }
  renderPage();
 }

 /**
  * Open the floating Help window (optionally jumping to a specific chapter).
  * @param {string} [pageId] Optional page ID to display.
  */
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

 /** Close the floating Help window. */
 function close() {
  if (host?.setPanelOpen) host.setPanelOpen(win, false);
  else {
   win.classList.remove("is-open");
   win.setAttribute("inert", "");
   win.setAttribute("aria-hidden", "true");
  }
 }

 /**
  * Check whether the Help window is currently open.
  * @returns {boolean} True when visible.
  */
 function isOpen() {
  return host?.isPanelOpen ? host.isPanelOpen(win) : win.classList.contains("is-open");
 }

 closeBtn.addEventListener("click", close);
 chapterSelect.addEventListener("change", () => setPage(chapterSelect.value));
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
