import { t } from "./i18n.js";
/** @file Shared registry, defaults, copy and Night-Vision-ready SVG avatars for built-in lower-credit AI assistants */
export const AI_ASSISTANT_IDS = {
 SKY_ASSISTANT: "ai:sky_assistant",
 SKY_EXPERT: "ai:sky_expert"
};
export const DEFAULT_AI_PERSONALITY =
 "A helpful, approachable astronomy AI assistant who explains the night sky clearly and concisely, with a touch of dry wit and gentle humor when the situation calls for it.";
export const AI_ASSISTANTS = [
 {
	id: AI_ASSISTANT_IDS.SKY_ASSISTANT,
	key: "sky_assistant",
	name: "Sky Assistant",
	model: "kin/flash",
	defaultTemperature: 0.65,
	defaultMaxTokens: 4000,
	defaultNoReasoning: false,
	defaultPersonality: DEFAULT_AI_PERSONALITY,
	introText:
	 "Hi! I'm Sky Assistant — a lightweight astronomy guide designed to use fewer credits than chatting with a Kindroid Kin (and fewer than Sky Expert). Because I'm a built-in assistant rather than a full Kin, my personality can't be customized as deeply and I don't have access to your Kindroid chat memory. Ask me what's up tonight, or have me slew the dome!",
	aboutText:
	 "Sky Assistant uses significantly fewer credits than chatting with a Kindroid Kin, making it ideal for quick sky checks, object lookups, and map controls. Sky Expert uses more credits than Sky Assistant in exchange for handling deeper, more complex astronomy questions. Unlike a Kindroid Kin, built-in assistants have lighter personality customization and do not access Kindroid chat memory or proactive Kin reminders."
 },
 {
	id: AI_ASSISTANT_IDS.SKY_EXPERT,
	key: "sky_expert",
	name: "Sky Expert",
	model: "kin/mid",
	defaultTemperature: 0.7,
	defaultMaxTokens: 6000,
	defaultPersonality: DEFAULT_AI_PERSONALITY,
	introText:
	 "Hello! I'm Sky Expert — a deeper astronomy companion built for trickier observing plans, astrophysics questions, and multi-target sessions. I use fewer credits than chatting with a Kindroid Kin, though more than Sky Assistant in exchange for stronger reasoning. Unlike a full Kin, my personality can't be customized as deeply and I don't have access to your Kindroid chat memory.",
	aboutText:
	 "Sky Expert uses fewer credits than chatting with a Kindroid Kin, while using more credits than Sky Assistant so it can tackle more complex astronomy questions, observing strategy, and detailed explanations. Unlike a Kindroid Kin, built-in assistants have lighter personality customization and do not access Kindroid chat memory or proactive Kin reminders."
 }
];
const BY_ID = new Map(AI_ASSISTANTS.map((a) => [a.id, a]));
/** Ret true if the given ID refers to one of Stargazer's built-in AI assistants @param {str|null|undef} id Candidate Kin or assistant ID @returns {bool} True when ID is a built-in AI assistant */
export function isAiAssistantId(id) {
 return typeof id === "string" && BY_ID.has(id);
}
/** Look up metadata for a built-in AI assistant by ID @param {str|null|undef} id Candidate assistant ID @returns {obj|null} Assistant descriptor or null */
export function getAiAssistant(id) {
 return typeof id === "string" ? (BY_ID.get(id) || null) : null;
}
/** Return localized display name, intro, and about text for a built-in AI assistant (LLM personality stays English). */
export function getLocalizedAiAssistant(id) {
 const a = getAiAssistant(id);
 if (!a) return null;
 const isExp = a.id === AI_ASSISTANT_IDS.SKY_EXPERT;
 return {
  ...a,
  displayName: t(isExp ? "ai.sky_expert_name" : "ai.sky_assistant_name"),
  localizedIntro: t(isExp ? "ai.sky_expert_intro" : "ai.sky_assistant_intro"),
  localizedAbout: t(isExp ? "ai.sky_expert_about" : "ai.sky_assistant_about")
 };
}
/** Build a lightweight, Night-Vision-compatible inline SVG robot avatar for a built-in AI assistant @param {str} assistantId Assistant ID (`ai:sky_assistant` or `ai:sky_expert`) @returns {SVGSVGElement|null} Inline SVG element or null if not in a DOM environment */
export function buildAiAvatarSvg(assistantId) {
 if (typeof document === "undefined") return null;
 const NS = "http://www.w3.org/2000/svg";
 const mkSvg = (tag, attrs = {}) => {
	const n = document.createElementNS(NS, tag);
	for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
	return n;
 };
 const isExpert = assistantId === AI_ASSISTANT_IDS.SKY_EXPERT;
 const svg = mkSvg("svg", {
	viewBox: "0 0 40 40",
	class: `kin-avatar-svg ${isExpert ? "kin-avatar-expert" : "kin-avatar-assistant"}`,
	role: "img",
	"aria-label": isExpert ? t("ai.sky_expert_name") : t("ai.sky_assistant_name")
 });
 // Circular cosmic backdrop
 svg.appendChild(mkSvg("circle", { cx: 20, cy: 20, r: 20, class: "ai-av-bg" }));
 // Tiny background stars
 svg.appendChild(mkSvg("circle", { cx: 7.5, cy: 9, r: 0.9, class: "ai-av-star" }));
 svg.appendChild(mkSvg("circle", { cx: 33, cy: 10.5, r: 0.8, class: "ai-av-star" }));
 if (!isExpert) {
	// Sky Assistant: cute compact stargazer robot with star antenna
	svg.appendChild(mkSvg("line", { x1: 20, y1: 12, x2: 20, y2: 7, class: "ai-av-stroke", "stroke-width": 1.6, "stroke-linecap": "round" }));
	svg.appendChild(mkSvg("path", { d: "M20 3.4 L21 5.8 L23.4 6.5 L21 7.2 L20 9.6 L19 7.2 L16.6 6.5 L19 5.8 Z", class: "ai-av-accent" }));
	// Ears
	svg.appendChild(mkSvg("rect", { x: 6.5, y: 18, width: 3.2, height: 6.5, rx: 1.5, class: "ai-av-shell" }));
	svg.appendChild(mkSvg("rect", { x: 30.3, y: 18, width: 3.2, height: 6.5, rx: 1.5, class: "ai-av-shell" }));
	// Head
	svg.appendChild(mkSvg("rect", { x: 9.5, y: 12.5, width: 21, height: 17.5, rx: 6, class: "ai-av-shell" }));
	// Visor
	svg.appendChild(mkSvg("rect", { x: 12.5, y: 16, width: 15, height: 8.5, rx: 4, class: "ai-av-visor" }));
	// Cheerful glowing eyes
	svg.appendChild(mkSvg("circle", { cx: 16.5, cy: 20.2, r: 1.8, class: "ai-av-eye" }));
	svg.appendChild(mkSvg("circle", { cx: 23.5, cy: 20.2, r: 1.8, class: "ai-av-eye" }));
	// Little smile
	svg.appendChild(mkSvg("path", { d: "M17.2 26.8 Q20 28.6 22.8 26.8", fill: "none", class: "ai-av-stroke", "stroke-width": 1.4, "stroke-linecap": "round" }));
 } else {
	// Sky Expert: sleek observatory scholar robot with Saturn ring & telescope lens eye
	svg.appendChild(mkSvg("ellipse", { cx: 20, cy: 23, rx: 16.5, ry: 4.5, transform: "rotate(-16 20 23)", fill: "none", class: "ai-av-ring", "stroke-width": 1.4 }));
	// Dome crest
	svg.appendChild(mkSvg("path", { d: "M14 12.5 A6 6 0 0 1 26 12.5 Z", class: "ai-av-accent" }));
	// Head
	svg.appendChild(mkSvg("rect", { x: 9.5, y: 12.5, width: 21, height: 18, rx: 7, class: "ai-av-shell" }));
	// Visor
	svg.appendChild(mkSvg("rect", { x: 12, y: 15.8, width: 16, height: 9, rx: 4.2, class: "ai-av-visor" }));
	// Asymmetric scholar optics: left round eye + right telescope aperture lens
	svg.appendChild(mkSvg("circle", { cx: 16.2, cy: 20.3, r: 1.7, class: "ai-av-eye" }));
	svg.appendChild(mkSvg("circle", { cx: 23.6, cy: 20.3, r: 2.9, fill: "none", class: "ai-av-accent-stroke", "stroke-width": 1.4 }));
	svg.appendChild(mkSvg("circle", { cx: 23.6, cy: 20.3, r: 1.2, class: "ai-av-eye" }));
	// Subtle confident smile
	svg.appendChild(mkSvg("path", { d: "M17.5 27.2 Q20 28.5 22.5 27.2", fill: "none", class: "ai-av-stroke", "stroke-width": 1.3, "stroke-linecap": "round" }));
 }
 return svg;
}
