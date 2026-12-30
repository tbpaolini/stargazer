import { t, localizeCardinal, localizeConstellationName, localizeObjectName, localizeEventText, getCanvasFontFamily } from "./i18n.js";
/** @file WebGL2 + 2D HUD stereographic planetarium renderer for Stargazer; Renders the atmospheric sky dome, progressively baked 4K Milky Way texture, GPU-accelerated starfield, coordinate grids, constellation stick figures, procedural DSOs, Solar System bodies, celestial events and 3-segment leader-line callout labels */
import {
 julianDate,
 julianDateTT,
 lastHours,
 precessMatrix,
 equatorialToHorizontal,
 eclipticToEquatorial,
 galacticToEquatorial,
 EQ_TO_GAL,
 bvToRgb,
 effectiveLimitingMag
} from "./astro.js";
import { resolveEventPosition } from "./events_engine.js";
const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
const CALLOUT_OFFSETS = [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5, -6, 6, -7, 7, -8, 8, -9, 9];
const fillArc = (ctx, x, y, r) => { ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill(); };
const strokeArc = (ctx, x, y, r) => { ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.stroke(); };
const radGrad = (ctx, x0, y0, r0, x1, y1, r1, stops) => {
 const g = ctx.createRadialGradient(x0, y0, r0, x1, y1, r1);
 for (const [o, c] of stops) g.addColorStop(o, c);
 return g;
};
/** Hermite smoothstep interpolation with degenerate-edge guard @param {num} e0 Lower edge @param {num} e1 Upper edge @param {num} x Input value @returns {num} Smoothly interpolated value in [0, 1] */
const smoothstep = (e0, e1, x) => {
 if (e1 === e0) return x < e0 ? 0 : 1;
 const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
 return t * t * (3 - 2 * t);
};
/** De-overlap 2D sky labels by greedily placing higher-priority items first, falling back to stacked 3-segment leader-line callouts (horizontal stub -> diagonal arm -> underline beneath text) when natural positions collide @param {Array<{text:str,ax:num,ay:num,x:num,y:num,w?:num,h?:num,priority?:num,foreground?:bool,color?:str,font?:str}>} items Candidate labels @param {num} width Viewport CSS width in px @param {num} height Viewport CSS height in px @param {{maxClusterCallouts?:num}} [opts] Per-90px-cell callout cap for background items @returns {Array<{item:obj,x:num,y:num,leader:{pts:num[][]}|null}>} Placed labels with optional 3-segment leader polylines */
export function layoutSkyLabels(items, width, height, { maxClusterCallouts = 6 } = {}) {
 const sorted = [...(items || [])].sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.ay - b.ay || a.ax - b.ax);
 const placed = [], out = [], clusterCounts = new Map();
 const minX = 8, maxX = Math.max(120, width - 8), minY = 44, maxY = Math.max(160, height - 54);
 const overlaps = (rx, ry, rw, rh) => placed.some((p) => rx - 3 < p.x + p.w && rx + rw + 3 > p.x && ry - 3 < p.y + p.h && ry + rh + 3 > p.y);
 for (const item of sorted) {
 const w = Math.max(12, item.w || item.text.length * 6.5), h = item.h || 11, natBoxY = item.y - h;
 if (item.x >= minX && item.x + w <= maxX && natBoxY >= minY && natBoxY + h <= maxY && !overlaps(item.x, natBoxY, w, h)) {
	placed.push({ x: item.x, y: natBoxY, w, h }); out.push({ item, x: item.x, y: item.y, leader: null }); continue;
 }
 const cKey = `${Math.round(item.ax / 90)},${Math.round(item.ay / 90)}`;
 if (!item.foreground && (clusterCounts.get(cKey) || 0) >= maxClusterCallouts) continue;
 const stub = Math.max(10, Math.min(18, Math.abs(item.x - item.ax) || 10)), prefRight = item.ax + stub + 12 + w <= maxX;
 let chosen = null;
 for (const dir of prefRight ? [1, -1] : [-1, 1]) {
	const boxX = dir > 0 ? Math.min(maxX - w, item.ax + stub + 10) : Math.max(minX, item.ax - stub - 10 - w);
	for (const step of CALLOUT_OFFSETS) {
	const boxY = Math.max(minY, Math.min(maxY - h, item.ay - h * 0.5 + step * (h + 5)));
	if (!overlaps(boxX, boxY, w, h)) { chosen = { dir, boxX, boxY }; break; }
	}
	if (chosen) break;
 }
 if (!chosen && !item.foreground) continue;
 if (!chosen) { const dir = prefRight ? 1 : -1; chosen = { dir, boxX: Math.max(minX, Math.min(maxX - w, dir > 0 ? item.ax + stub + 10 : item.ax - stub - 10 - w)), boxY: Math.max(minY, Math.min(maxY - h, natBoxY)) }; }
 const { dir, boxX, boxY } = chosen, lineY = boxY + h + 1;
 placed.push({ x: boxX, y: boxY, w, h });
 clusterCounts.set(cKey, (clusterCounts.get(cKey) || 0) + 1);
 // 4-point polyline: anchor -> horizontal stub -> diagonal to label baseline -> full underline
 out.push({ item, x: boxX, y: boxY + h - 1, leader: { pts: [[item.ax, item.ay], [item.ax + dir * stub, item.ay], [dir > 0 ? boxX : boxX + w, lineY], [dir > 0 ? boxX + w : boxX, lineY]] } });
 }
 return out;
}
/** Convert equatorial (RA hours, Dec deg) to a Cartesian unit vector @param {num} raHours Right ascension hr [0, 24) @param {num} decDeg Declination deg [-90, 90] @returns {[num,num,num]} Unit vector in equatorial frame */
function eqToVec3(raHours, decDeg) {
 const ra = raHours * 15 * DEG;
 const dec = decDeg * DEG;
 const cd = Math.cos(dec);
 return [cd * Math.cos(ra), cd * Math.sin(ra), Math.sin(dec)];
}
/** Build column-major 3x3 matrix rotating Equatorial vectors to local ENU (East, North, Up) using apparent sidereal time; when `date` is provided, applies IAU 1976 Lieske precession (`R_enu * P_J2000_to_Date`) for J2000 inputs, and when `date` is null returns Equatorial-of-Date-to-ENU (`R_enu`) @param {num} lstHours Local Apparent Sidereal Time hr @param {num} latDeg Lat deg @param {Float32Array} [out] preallocated 9-float output matrix @param {Date|null} [date] Date for J2000→Of-Date precession matrix, or null for Equatorial-of-Date @returns {Float32Array} Column-major 3x3 matrix */
export function buildEqToEnuMatrix(lstHours, latDeg, out = new Float32Array(9), date = null) {
 const L = lstHours * 15 * DEG, phi = latDeg * DEG;
 const cL = Math.cos(L), sL = Math.sin(L), cP = Math.cos(phi), sP = Math.sin(phi);
 const r00 = -sL, r01 = cL, r02 = 0;
 const r10 = -sP * cL, r11 = -sP * sL, r12 = cP;
 const r20 = cP * cL, r21 = cP * sL, r22 = sP;
 if (!date) {
 out[0] = r00; out[1] = r10; out[2] = r20;
 out[3] = r01; out[4] = r11; out[5] = r21;
 out[6] = r02; out[7] = r12; out[8] = r22;
 return out;
 }
 const P = precessMatrix((julianDateTT(date) - 2451545.0) / 36525.0);
 for (let c = 0; c < 3; c++) {
 out[c * 3 + 0] = r00 * P[c] + r01 * P[3 + c] + r02 * P[6 + c];
 out[c * 3 + 1] = r10 * P[c] + r11 * P[3 + c] + r12 * P[6 + c];
 out[c * 3 + 2] = r20 * P[c] + r21 * P[3 + c] + r22 * P[6 + c];
 }
 return out;
}
/** Build column-major 3x3 matrix mapping local ENU vectors to Galactic Cartesian vectors @param {Float32Array} eqToEnu Column-major Equatorial-to-ENU matrix @param {Float32Array} [out] preallocated 9-float output matrix @returns {Float32Array} Column-major 3x3 ENU-to-Galactic matrix */
function buildEnuToGalMatrix(eqToEnu, out = new Float32Array(9)) {
 for (let i = 0; i < 3; i++) {
 const g = EQ_TO_GAL[i];
 for (let j = 0; j < 3; j++) {
	out[j * 3 + i] = g[0] * eqToEnu[j] + g[1] * eqToEnu[3 + j] + g[2] * eqToEnu[6 + j];
 }
 }
 return out;
}
/** Build ENU-to-Camera orthonormal basis (Right, Up, Forward) and column-major 3x3 matrix @param {num} camAzDeg Camera az deg (0=N, 90=E) @param {num} camAltDeg Camera alt deg [-88, 88] @param {Float32Array} [outMat] preallocated 9-float matrix @param {{R:num[],U:num[],F:num[],mat3:Float32Array}} [outBasis] scratch basis obj to avoid per-frame allocations @returns {{R:num[],U:num[],F:num[],mat3:Float32Array}} Camera basis & matrix */
function buildEnuToCamMatrix(camAzDeg, camAltDeg, outMat = new Float32Array(9), outBasis = null) {
 const az = camAzDeg * DEG;
 const alt = camAltDeg * DEG;
 const cAlt = Math.cos(alt), sAlt = Math.sin(alt);
 const cAz = Math.cos(az), sAz = Math.sin(az);
 outMat[0] = cAz;  outMat[1] = -sAlt * sAz; outMat[2] = cAlt * sAz;
 outMat[3] = -sAz; outMat[4] = -sAlt * cAz; outMat[5] = cAlt * cAz;
 outMat[6] = 0;    outMat[7] = cAlt;        outMat[8] = sAlt;
 if (outBasis) {
 outBasis.R[0] = cAz; outBasis.R[1] = -sAz; outBasis.R[2] = 0;
 outBasis.U[0] = -sAlt * sAz; outBasis.U[1] = -sAlt * cAz; outBasis.U[2] = cAlt;
 outBasis.F[0] = cAlt * sAz; outBasis.F[1] = cAlt * cAz; outBasis.F[2] = sAlt;
 outBasis.mat3 = outMat;
 return outBasis;
 }
 return {
 R: [cAz, -sAz, 0],
 U: [-sAlt * sAz, -sAlt * cAz, cAlt],
 F: [cAlt * sAz, cAlt * cAz, sAlt],
 mat3: outMat
 };
}
const SKY_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_pos;
out vec2 v_ndc;
void main(){v_ndc=a_pos;gl_Position=vec4(a_pos,0.0,1.0);}`;
const MW_BAKE_FRAG = `#version 300 es
precision highp float;
in vec2 v_ndc;
out vec4 outColor;
float hash3(vec3 p){p=fract(p*vec3(443.897,441.423,437.195));p+=dot(p,p.yzx+19.19);return fract((p.x+p.y)*p.z);}
float noise3(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);return mix(mix(mix(hash3(i),hash3(i+vec3(1,0,0)),f.x),mix(hash3(i+vec3(0,1,0)),hash3(i+vec3(1,1,0)),f.x),f.y),mix(mix(hash3(i+vec3(0,0,1)),hash3(i+vec3(1,0,1)),f.x),mix(hash3(i+vec3(0,1,1)),hash3(i+vec3(1,1,1)),f.x),f.y),f.z);}
float fbm3(vec3 p){float v=0.0,a=0.5;for(int i=0;i<4;i++){v+=a*noise3(p);p=p*2.07+vec3(13.1,7.7,5.3);a*=0.5;}return v;}
float angDiff(float a,float b){float d=abs(a-b);return min(d,6.2831853-d);}
void main(){
 vec2 uv=v_ndc*0.5+0.5;
 float l=(uv.x-0.5)*6.2831853,b=uv.y*1.7-0.85,ab=abs(b),cb=cos(b);
 vec3 g=vec3(cb*cos(l),cb*sin(l),sin(b));
 float bulge=exp(-(l*l*2.4+b*b*15.0));
 float dS=angDiff(l,0.46),dCy=angDiff(l,1.32),dCa=angDiff(l,-1.18),dN=angDiff(l,-0.52);
 float cld=0.35+0.55*pow(0.5+0.5*cos(l),1.3)+0.42*exp(-dS*dS*14.0)+0.38*exp(-dCy*dCy*10.0)+0.4*exp(-dCa*dCa*9.0)+0.25*exp(-dN*dN*16.0);
 vec3 wp=vec3(fbm3(g*3.8),fbm3(g*3.8+5.2),fbm3(g*3.8+9.7))-0.5;
 float n1=fbm3(g*5.2+wp*0.42),n2=fbm3(g*13.5+wp*0.75),fn=noise3(g*38.0);
 float dsk=exp(-ab/(0.105+0.055*bulge)),halo=exp(-ab/0.29);
 float ch=(dsk*(0.55+0.45*n1)*cld+halo*0.28*(0.5+0.5*n1)+bulge*0.75)*smoothstep(0.85,0.76,ab);
 float rb=exp(-pow((b-0.015*sin(l*2.0)-wp.z*0.05)/0.058,2.0));
 float gr=smoothstep(-0.65,-0.1,l)*(1.0-smoothstep(1.35,1.75,l)),cs=exp(-angDiff(l,-1.03)*angDiff(l,-1.03)*28.0);
 float rft=clamp(rb*(0.35+0.65*max(gr,cs))*smoothstep(0.36,0.74,fbm3(g*8.5+wp*0.95)),0.0,1.0);
 float base=ch*mix(0.62,1.25,n2*0.75+fn*0.25);
 float am=smoothstep(0.08,0.65,bulge+0.35*exp(-dCa*dCa*8.0)+0.25*exp(-dS*dS*10.0));
 float kn=smoothstep(0.6,0.86,n2)*dsk*(exp(-dCa*dCa*16.0)+exp(-dCy*dCy*16.0)+bulge);
 outColor=vec4(sqrt(clamp(base*0.25,0.0,1.0)),rft,am,clamp(kn*(0.45/0.42),0.0,1.0));
}`;
const SKY_FRAG = `#version 300 es
precision highp float;
in vec2 v_ndc;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_scale;
uniform mat3 u_camToEnu;
uniform float u_daylight;
uniform float u_bortleNorm;
uniform float u_cloud;
uniform float u_horizonOn;
uniform float u_nightVision;
uniform vec3 u_sunDir;
uniform mat3 u_enuToGal;
uniform float u_mwOn;
uniform float u_mwVis;
uniform float u_mwLongExp;
uniform sampler2D u_mwTex;
void main(){
 vec2 st=v_ndc*(u_res*0.5)/u_scale;
 float r2=dot(st,st),inv=1.0/(1.0+r2);
 vec3 dir=normalize(u_camToEnu*vec3(2.0*st.x*inv,2.0*st.y*inv,(1.0-r2)*inv));
 float alt=dir.z,up=clamp(alt,0.0,1.0);
 vec3 sky=mix(vec3(0.035,0.058,0.11),vec3(0.012,0.022,0.055),pow(up,0.55));
 sky+=vec3(0.24,0.15,0.07)*u_bortleNorm*pow(1.0-up,2.2)*(1.0-0.7*u_daylight);
 if(u_mwOn>0.5&&u_mwVis>0.004){
 vec3 g=normalize(u_enuToGal*dir);float b=asin(clamp(g.z,-1.0,1.0));
 vec2 uv=vec2(atan(g.y,g.x)*0.15915494+0.5,(b+0.85)*0.5882353);
 vec2 dx=dFdx(uv),dy=dFdy(uv);dx.x-=round(dx.x);dy.x-=round(dy.x);
 if(abs(b)<0.85&&(u_horizonOn<0.5||alt>-0.02)){
	vec4 mw=textureGrad(u_mwTex,uv,dx,dy);
	float bnd=(mw.r*mw.r*4.0)*(1.0-mw.g*mix(0.66,0.84,u_mwLongExp));
	vec3 nk=mix(vec3(0.55,0.66,0.84),vec3(0.86,0.81,0.72),mw.b);
	vec3 lg=mix(mix(vec3(0.52,0.64,0.86),vec3(1.0,0.71,0.42),clamp(mw.b*1.15,0.0,1.0)),vec3(0.88,0.34,0.48),mw.a*0.42);
	sky+=mix(nk,lg,u_mwLongExp)*bnd*u_mwVis*mix(0.24,0.44,u_mwLongExp)*(u_horizonOn>0.5?smoothstep(-0.02,0.24,alt):1.0);
 }
 }
 if(u_daylight>0.005){
 float sunDot=max(0.0,dot(dir,u_sunDir)),dayMix=smoothstep(0.15,0.85,u_daylight);
 vec3 lit=mix(mix(vec3(0.55,0.25,0.14),vec3(0.06,0.13,0.30),pow(up,0.5)),mix(vec3(0.45,0.68,0.90),vec3(0.08,0.28,0.68),pow(up,0.65)),dayMix);
 lit+=vec3(0.35,0.20,0.08)*pow(sunDot,6.0)*(1.0-dayMix);
 sky=mix(sky,lit,clamp(u_daylight,0.0,1.0));
 }
 if(u_cloud>0.02){sky=mix(sky,mix(vec3(0.08,0.09,0.12),vec3(0.58,0.63,0.70),u_daylight),u_cloud*0.72);}
 if(u_horizonOn>0.5&&alt<0.0){sky=mix(sky,mix(vec3(0.015,0.02,0.03),vec3(0.05,0.06,0.08),u_daylight),smoothstep(0.0,-0.06,alt)*0.96);}
 if(u_nightVision>0.5){float lum=dot(sky,vec3(0.299,0.587,0.114));sky=vec3(lum*1.15+0.015,lum*0.08,lum*0.05);}
 outColor=vec4(sky,1.0);
}`;
const STAR_VERT = `#version 300 es
precision highp float;
in vec3 a_eq;in float a_mag;in vec3 a_col;
uniform mat3 u_eqToEnu,u_enuToCam;
uniform vec2 u_res;
uniform float u_scale,u_nelm,u_fovDeg,u_dpr,u_horizonOn,u_timeSec,u_nightVision,u_cloud,u_longExposure;
out vec3 v_col;out float v_alpha,v_spike;
void main(){
 if(a_mag>u_nelm+0.6||u_cloud>0.98){gl_Position=vec4(2.0);gl_PointSize=0.0;v_alpha=0.0;v_spike=0.0;return;}
 vec3 enu=u_eqToEnu*a_eq;
 if(u_horizonOn>0.5&&enu.z<-0.015){gl_Position=vec4(2.0);gl_PointSize=0.0;v_alpha=0.0;v_spike=0.0;return;}
 vec3 cam=u_enuToCam*enu;
 if(cam.z<-0.45){gl_Position=vec4(2.0);gl_PointSize=0.0;v_alpha=0.0;v_spike=0.0;return;}
 vec2 ndc=(cam.xy/(1.0+cam.z))*u_scale/(u_res*0.5);
 float magDiff=clamp(u_nelm-a_mag,-0.6,8.5),fovBoost=clamp(65.0/u_fovDeg,0.75,2.2);
 float baseSize=(1.35+pow(max(0.0,magDiff),1.32)*0.92)*pow(fovBoost,0.35);
 float airmassFade=u_horizonOn>0.5?smoothstep(-0.01,0.14,enu.z):1.0,twinkle=1.0;
 if(enu.z>0.0&&enu.z<0.55){float seed=fract(sin(dot(a_eq.xy,vec2(12.9898,78.233)))*43758.5453);twinkle=0.88+0.12*sin(u_timeSec*(4.0+seed*5.0)+seed*60.0);}
 float cloudAtten=(1.0-pow(u_cloud,1.5)*0.65)*(1.0-smoothstep(0.80, 0.98, u_cloud));
 v_alpha=smoothstep(-0.6,1.2,magDiff)*airmassFade*twinkle*cloudAtten;
 vec3 col=a_col;
 if(u_longExposure>0.5){float luma=dot(col,vec3(0.299,0.587,0.114));col=clamp(mix(vec3(luma),col,1.65),0.0,1.0);}
 if(u_nightVision>0.5){float lum=dot(col,vec3(0.299,0.587,0.114));col=vec3(min(1.0,lum*1.2),lum*0.14,lum*0.08);}
 float spike=(u_longExposure>0.5&&a_mag<1.8)?clamp((1.8-a_mag)/2.2,0.25,1.0):0.0;
 v_col=col;v_spike=spike;
 gl_Position=vec4(ndc,0.0,1.0);
 gl_PointSize=clamp(baseSize*u_dpr*1.65*(1.0+spike*0.7),1.5,42.0);
}`;
const STAR_FRAG = `#version 300 es
precision highp float;
in vec3 v_col;in float v_alpha,v_spike;
uniform float u_longExposure;
out vec4 outColor;
void main(){
 if(v_alpha<=0.01)discard;
 vec2 d=gl_PointCoord*2.0-1.0;float r=length(d);if(r>1.0)discard;
 float core=exp(-r*r*14.0),halo=exp(-r*r*(u_longExposure>0.5?2.6:3.2))*(u_longExposure>0.5?0.68:0.48);
 float spikes=v_spike>0.01?(exp(-abs(d.x)*26.0)*exp(-abs(d.y)*2.6)+exp(-abs(d.y)*26.0)*exp(-abs(d.x)*2.6))*v_spike*0.48:0.0;
 float intensity=(core+halo+spikes)*v_alpha;
 outColor=vec4(mix(v_col,vec3(1.0),core*(u_longExposure>0.5?0.25:0.55))*intensity,intensity);
}`;
/** Dual-canvas (WebGL2 + 2D HUD) stereographic sky renderer; Falls back gracefully to pure 2D canvas rendering if WebGL2 is unavailable or context is lost */
export class SkyRenderer {
 /** @param {HTMLCanvasElement} glCanvas WebGL2 background & starfield canvas @param {HTMLCanvasElement} hudCanvas 2D overlay canvas (grids, labels, DSOs, planets) @param {obj} state Shared mutable Stargazer application state */
 constructor(glCanvas, hudCanvas, state) {
 this.glCanvas = glCanvas;
 this.hudCanvas = hudCanvas;
 this.ctx = hudCanvas.getContext("2d");
 this.state = state;
 this.width = 390;
 this.height = 640;
 this.dpr = Math.min(window.devicePixelRatio || 1, 2);
 this.gl = null;
 this.starCount = 0;
 this.starDataCpu = [];
 this._slewAnim = null;
 this._camToEnu = new Float32Array(9);
 this._camBasis = { R: [0, 0, 0], U: [0, 0, 0], F: [0, 0, 0], mat3: null };
 this._tmpEnu = [0, 0, 0];
 this.quadVbo = null;
 this.mwTex = this.mwFbo = this.mwBakeProg = null;
 this.mwReadyMs = this.mwBakeStep = this.mwStrips = 0;
 if (glCanvas?.addEventListener) {
	glCanvas.addEventListener("webglcontextlost", (e) => {
	e.preventDefault();
	this.gl = this.mwTex = this.mwFbo = this.mwBakeProg = null;
	this.mwReadyMs = 0;
	});
	glCanvas.addEventListener("webglcontextrestored", () => {
	this._initWebGL();
	this.resize();
	if (this.starDataCpu.length) this.uploadStars(this.starDataCpu);
	});
 }
 this._initWebGL();
 this.resize();
 }
 /** Init Web GL @returns {*} */
 _initWebGL() {
 try {
	const gl = this.glCanvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
	if (!gl) return;
	const compile = (type, src) => {
	const sh = gl.createShader(type);
	gl.shaderSource(sh, src);
	gl.compileShader(sh);
	if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
	 const log = gl.getShaderInfoLog(sh);
	 gl.deleteShader(sh);
	 throw new Error(log);
	}
	return sh;
	};
	const link = (vsSrc, fsSrc) => {
	const prog = gl.createProgram(), vs = compile(gl.VERTEX_SHADER, vsSrc), fs = compile(gl.FRAGMENT_SHADER, fsSrc);
	gl.attachShader(prog, vs); gl.attachShader(prog, fs);
	gl.linkProgram(prog);
	gl.deleteShader(vs); gl.deleteShader(fs);
	if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
	 const log = gl.getProgramInfoLog(prog);
	 gl.deleteProgram(prog);
	 throw new Error(log);
	}
	return prog;
	};
	this.skyProg = link(SKY_VERT, SKY_FRAG);
	this.starProg = link(STAR_VERT, STAR_FRAG);
	const cacheU = (p, names) => Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)]));
	this.skyU = cacheU(this.skyProg, ["u_res","u_scale","u_camToEnu","u_daylight","u_bortleNorm","u_cloud","u_horizonOn","u_nightVision","u_sunDir","u_enuToGal","u_mwOn","u_mwVis","u_mwLongExp","u_mwTex"]);
	this.starU = cacheU(this.starProg, ["u_eqToEnu","u_enuToCam","u_res","u_scale","u_nelm","u_fovDeg","u_dpr","u_horizonOn","u_timeSec","u_nightVision","u_cloud","u_longExposure"]);
	gl.useProgram(this.skyProg);
	gl.uniform1i(this.skyU.u_mwTex, 0);
	this.quadVao = gl.createVertexArray();
	gl.bindVertexArray(this.quadVao);
	this.quadVbo = gl.createBuffer();
	gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
	gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
	gl.enableVertexAttribArray(0);
	gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
	const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048;
	this.mwW = maxTex >= 4096 ? 4096 : 2048;
	this.mwH = this.mwW >> 2;
	this.mwStrips = this.mwW >= 4096 ? 8 : 4;
	this.mwBakeStep = this.mwReadyMs = 0;
	this.mwTex = gl.createTexture();
	gl.bindTexture(gl.TEXTURE_2D, this.mwTex);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.mwW, this.mwH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
	this.mwFbo = gl.createFramebuffer();
	gl.bindFramebuffer(gl.FRAMEBUFFER, this.mwFbo);
	gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.mwTex, 0);
	if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
	this.mwBakeProg = link(SKY_VERT, MW_BAKE_FRAG);
	} else {
	gl.deleteFramebuffer(this.mwFbo); gl.deleteTexture(this.mwTex);
	this.mwFbo = this.mwTex = this.mwBakeProg = null;
	}
	gl.bindFramebuffer(gl.FRAMEBUFFER, null);
	gl.bindTexture(gl.TEXTURE_2D, null);
	this.starVao = gl.createVertexArray();
	this.starVbo = gl.createBuffer();
	gl.bindVertexArray(null);
	this.gl = gl;
 } catch {
	this.gl = null;
 }
 }
 /** Progressively bake the 4K (or 2K) equirectangular Galactic Milky Way texture one vertical scissor strip per frame so startup stays stutter-free; Once all strips complete, generate mipmaps and free the temporary FBO and bake shader @param {num} nowMs cur frame timestamp in ms */
 _stepMwBake(nowMs) {
 const gl = this.gl;
 if (!gl || !this.mwBakeProg || this.mwBakeStep >= this.mwStrips) return;
 const sw = Math.ceil(this.mwW / this.mwStrips), x0 = this.mwBakeStep * sw, w = Math.min(sw, this.mwW - x0);
 gl.bindFramebuffer(gl.FRAMEBUFFER, this.mwFbo);
 gl.viewport(0, 0, this.mwW, this.mwH);
 gl.enable(gl.SCISSOR_TEST);
 gl.scissor(x0, 0, w, this.mwH);
 gl.disable(gl.BLEND);
 gl.useProgram(this.mwBakeProg);
 gl.bindVertexArray(this.quadVao);
 gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
 gl.disable(gl.SCISSOR_TEST);
 gl.bindFramebuffer(gl.FRAMEBUFFER, null);
 gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height);
 if (++this.mwBakeStep >= this.mwStrips) {
	gl.bindTexture(gl.TEXTURE_2D, this.mwTex);
	gl.generateMipmap(gl.TEXTURE_2D);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
	gl.bindTexture(gl.TEXTURE_2D, null);
	gl.deleteFramebuffer(this.mwFbo);
	gl.deleteProgram(this.mwBakeProg);
	this.mwFbo = this.mwBakeProg = null;
	this.mwReadyMs = nowMs;
 }
 }
 /** Upload the star catalog to a GPU vertex buffer (stride 7 floats: xyz, mag, rgb) @param {Array<{ra:num,dec:num,mag:num,bv?:num}>} stars Star records */
 uploadStars(stars) {
 this.starDataCpu = stars;
 this.starCount = stars.length;
 if (!this.gl || !stars.length) return;
 const gl = this.gl;
 // Stride = 7 floats: [ex, ey, ez, mag, r, g, b]
 const data = new Float32Array(stars.length * 7);
 for (let i = 0; i < stars.length; i++) {
	const s = stars[i];
	const [ex, ey, ez] = eqToVec3(s.ra, s.dec);
	const rgb = bvToRgb(s.bv);
	const off = i * 7;
	data[off] = ex;
	data[off + 1] = ey;
	data[off + 2] = ez;
	data[off + 3] = s.mag;
	data[off + 4] = rgb.r / 255;
	data[off + 5] = rgb.g / 255;
	data[off + 6] = rgb.b / 255;
 }
 gl.bindVertexArray(this.starVao);
 gl.bindBuffer(gl.ARRAY_BUFFER, this.starVbo);
 gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
 const stride = 7 * 4;
 const eqLoc = gl.getAttribLocation(this.starProg, "a_eq");
 const magLoc = gl.getAttribLocation(this.starProg, "a_mag");
 const colLoc = gl.getAttribLocation(this.starProg, "a_col");
 gl.enableVertexAttribArray(eqLoc);
 gl.vertexAttribPointer(eqLoc, 3, gl.FLOAT, false, stride, 0);
 gl.enableVertexAttribArray(magLoc);
 gl.vertexAttribPointer(magLoc, 1, gl.FLOAT, false, stride, 3 * 4);
 gl.enableVertexAttribArray(colLoc);
 gl.vertexAttribPointer(colLoc, 3, gl.FLOAT, false, stride, 4 * 4);
 gl.bindVertexArray(null);
 }
 /** Synchronize both WebGL2 and 2D HUD canvas backing buffers with CSS viewport size and DPR */
 resize() {
 this.dpr = Math.min(window.devicePixelRatio || 1, 2);
 this.width = this.hudCanvas.clientWidth || window.innerWidth || 390;
 this.height = this.hudCanvas.clientHeight || window.innerHeight || 640;
 for (const c of [this.glCanvas, this.hudCanvas]) {
	c.width = Math.round(this.width * this.dpr);
	c.height = Math.round(this.height * this.dpr);
 }
 if (this.gl) {
	this.gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height);
 }
 }
 /** Smoothly animate the camera az/alt toward a target using cubic ease-out @param {num} targetAz Target az deg @param {num} targetAlt Target alt deg @param {num} [durationMs=650] Animation duration in ms */
 slewTo(targetAz, targetAlt, durationMs = 650) {
 if (!Number.isFinite(targetAz) || !Number.isFinite(targetAlt)) return;
 const startAz = this.state.camera.az;
 const startAlt = this.state.camera.alt;
 const dAz = ((((targetAz - startAz) % 360) + 540) % 360) - 180;
 const dAlt = Math.max(-88, Math.min(88, targetAlt)) - startAlt;
 this._slewAnim = {
	startMs: performance.now(),
	durationMs: Math.max(50, Number(durationMs) || 650),
	startAz,
	startAlt,
	dAz,
	dAlt
 };
 }
 /** Stereographic projection scale in CSS pixels: maps angular radius theta to `tan(theta / 2) * scale` so the shorter viewport edge spans `camera.fov` @returns {num} Scale factor in px */
 _stereographicScale() {
 const minDim = Math.min(this.width, this.height);
 const fovRad = Math.max(5, Math.min(115, this.state.camera.fov)) * DEG;
 return (minDim * 0.5) / Math.tan(fovRad * 0.25);
 }
 /** Project Vec Enu @param {*} enuVec @param {*} camBasis @param {*} scale @returns {*} */
 _projectVecEnu(enuVec, camBasis, scale) {
 const cx = enuVec[0] * camBasis.R[0] + enuVec[1] * camBasis.R[1] + enuVec[2] * camBasis.R[2];
 const cy = enuVec[0] * camBasis.U[0] + enuVec[1] * camBasis.U[1] + enuVec[2] * camBasis.U[2];
 const cz = enuVec[0] * camBasis.F[0] + enuVec[1] * camBasis.F[1] + enuVec[2] * camBasis.F[2];
 if (cz < -0.55) return null;
 const denom = 1.0 + cz;
 if (denom <= 0.05) return null;
 const sx = this.width * 0.5 + (cx / denom) * scale;
 const sy = this.height * 0.5 - (cy / denom) * scale;
 return { x: sx, y: sy, cz };
 }
 /** Project Alt Az @param {*} altDeg @param {*} azDeg @param {*} camBasis @param {*} scale @returns {*} */
 _projectAltAz(altDeg, azDeg, camBasis, scale) {
 const alt = altDeg * DEG;
 const az = azDeg * DEG;
 const ca = Math.cos(alt);
 return this._projectVecEnu([ca * Math.sin(az), ca * Math.cos(az), Math.sin(alt)], camBasis, scale);
 }
 /** Vec To Enu @param {*} x @param {*} y @param {*} z @param {*} eqToEnu @param {*} out @returns {*} */
 _vecToEnu(x, y, z, eqToEnu, out) {
 out[0] = eqToEnu[0] * x + eqToEnu[3] * y + eqToEnu[6] * z;
 out[1] = eqToEnu[1] * x + eqToEnu[4] * y + eqToEnu[7] * z;
 out[2] = eqToEnu[2] * x + eqToEnu[5] * y + eqToEnu[8] * z;
 return out;
 }
 /** Eq To Enu Vec @param {*} raHours @param {*} decDeg @param {*} eqToEnu @returns {*} */
 _eqToEnuVec(raHours, decDeg, eqToEnu) {
 const [x, y, z] = eqToVec3(raHours, decDeg);
 return [
	eqToEnu[0] * x + eqToEnu[3] * y + eqToEnu[6] * z,
	eqToEnu[1] * x + eqToEnu[4] * y + eqToEnu[7] * z,
	eqToEnu[2] * x + eqToEnu[5] * y + eqToEnu[8] * z
 ];
 }
 /** Sun Eq J2000 @param {*} snapshot @returns {*} */
 _sunEqJ2000(snapshot) {
 const ec = snapshot?.solarEclipse;
 if (ec?.isEclipsed && Number.isFinite(ec.sunRaJ2000) && Number.isFinite(ec.sunDecJ2000)) {
	return { ra: ec.sunRaJ2000, dec: ec.sunDecJ2000 };
 }
 const s = snapshot?.sun;
 return s ? { ra: s.raJ2000 ?? s.ra, dec: s.decJ2000 ?? s.dec } : null;
 }
 /** Sun Radius Px @param {*} sun @param {*} scale @returns {*} */
 _sunRadiusPx(sun, scale) {
 const trueR = (((sun?.angDiamArcsec || 1920) / 3600) * 0.5 * DEG * 0.5) * scale;
 return Math.max(12, Math.min(Math.min(84, this.height * 0.16), trueR));
 }
 /** Moon Radius Px @param {*} moon @param {*} scale @returns {*} */
 _moonRadiusPx(moon, scale) {
 const trueR = (((moon?.angDiamArcsec || 1860) / 3600) * 0.5 * DEG * 0.5) * scale;
 return Math.max(9, Math.min(Math.min(84, this.height * 0.16), trueR));
 }
 /** Dir To Screen Rad @param {*} bodyEnu @param {*} targetEnu @param {*} camBasis @param {*} scale @param {*} basePt @returns {*} */
 _dirToScreenRad(bodyEnu, targetEnu, camBasis, scale, basePt) {
 if (!bodyEnu || !targetEnu || !basePt) return 0;
 const dot = targetEnu[0] * bodyEnu[0] + targetEnu[1] * bodyEnu[1] + targetEnu[2] * bodyEnu[2];
 const tx = targetEnu[0] - dot * bodyEnu[0], ty = targetEnu[1] - dot * bodyEnu[1], tz = targetEnu[2] - dot * bodyEnu[2];
 const len = Math.hypot(tx, ty, tz);
 if (len < 1e-6) return 0;
 const eps = 0.01;
 let sx = bodyEnu[0] + (tx / len) * eps, sy = bodyEnu[1] + (ty / len) * eps, sz = bodyEnu[2] + (tz / len) * eps;
 const sLen = Math.hypot(sx, sy, sz) || 1;
 const p1 = this._projectVecEnu([sx / sLen, sy / sLen, sz / sLen], camBasis, scale);
 return p1 ? Math.atan2(p1.y - basePt.y, p1.x - basePt.x) : 0;
 }
 /** Resolve Obj Eq @param {*} obj @param {*} snapshot @returns {*} */
 _resolveObjEq(obj, snapshot) {
 if (!obj) return null;
 if (obj.kind === "sun" && snapshot?.sun) {
	return { ...snapshot.sun, ...this._sunEqJ2000(snapshot) };
 }
 if (obj.kind === "moon" && snapshot?.moon) {
	return { ...snapshot.moon, ra: snapshot.moon.raJ2000 ?? snapshot.moon.ra, dec: snapshot.moon.decJ2000 ?? snapshot.moon.dec };
 }
 if (obj.kind === "planet" && snapshot?.planets) {
	return snapshot.planets.find((p) => p.name === obj.name || p.id === obj.id) || obj;
 }
 if (obj.kind === "event") {
	if ((obj.eventType === "moon_phase" || obj.eventType === "lunar_eclipse") && snapshot?.moon) {
	 return { ra: snapshot.moon.raJ2000 ?? snapshot.moon.ra, dec: snapshot.moon.decJ2000 ?? snapshot.moon.dec };
	}
	if ((obj.eventType === "solar_eclipse" || obj.eventType === "season") && snapshot?.sun) {
	 return this._sunEqJ2000(snapshot);
	}
	return resolveEventPosition(obj, snapshot?.date || new Date(), this.state?.location) || obj;
 }
 return obj;
 }
 /** Project a celestial obj onto 2D screen coords and compute its Alt/Az @param {obj} obj Celestial obj record (star, DSO, planet, sun, moon or event) @param {obj} snapshot cur frame ephemeris snapshot @returns {{x:num,y:num,cz:num,alt:num,az:num,onScreen:bool}|null} Screen projection or null if behind camera */
 projectObjectToScreen(obj, snapshot) {
 const resolved = this._resolveObjEq(obj, snapshot);
 if (!resolved || !Number.isFinite(resolved.ra) || !Number.isFinite(resolved.dec)) return null;
 const st = this.state, jd = julianDate(snapshot.date), eqToEnu = buildEqToEnuMatrix(lastHours(jd, st.location.lon), st.location.lat, undefined, snapshot.date);
 const camBasis = buildEnuToCamMatrix(st.camera.az, st.camera.alt), scale = this._stereographicScale();
 const enu = this._eqToEnuVec(resolved.ra, resolved.dec, eqToEnu), pt = this._projectVecEnu(enu, camBasis, scale);
 if (!pt) return null;
 const h = equatorialToHorizontal(resolved.ra, resolved.dec, st.location.lat, st.location.lon, snapshot.date);
 return { x: pt.x, y: pt.y, cz: pt.cz, alt: h.alt, az: h.az, onScreen: pt.x >= 0 && pt.x <= this.width && pt.y >= 0 && pt.y <= this.height };
 }
 /** Render one complete frame: WebGL2 sky dome + starfield followed by 2D HUD overlays (grids, constellations, DSOs, Solar System bodies, events, markers and callouts) @param {num} nowMs High-resolution timestamp in ms (`performance.now()`) @param {obj} snapshot Ephemeris & catalog snapshot for the active time/location */
 renderFrame(nowMs, snapshot) {
 const st = this.state;
 if (st.followObject) {
	const targetPos = this._resolveObjEq(st.followObject, snapshot);
	if (targetPos && Number.isFinite(targetPos.ra) && Number.isFinite(targetPos.dec)) {
	const h = equatorialToHorizontal(targetPos.ra, targetPos.dec, st.location.lat, st.location.lon, snapshot.date, false);
	st.camera.az = h.az; st.camera.alt = Math.max(-88, Math.min(88, h.trueAlt));
	}
 } else if (this._slewAnim) {
	const t = Math.min(1, (nowMs - this._slewAnim.startMs) / this._slewAnim.durationMs), ease = 1 - Math.pow(1 - t, 3);
	st.camera.az = (this._slewAnim.startAz + this._slewAnim.dAz * ease + 360) % 360;
	st.camera.alt = this._slewAnim.startAlt + this._slewAnim.dAlt * ease;
	if (t >= 1) this._slewAnim = null;
 }
 const jd = julianDate(snapshot.date);
 if (!this._eqToEnu) { this._eqToEnu = new Float32Array(9); this._eqOfDateToEnu = new Float32Array(9); this._enuToGal = new Float32Array(9); this._enuToCam = new Float32Array(9); }
 const lst = lastHours(jd, st.location.lon);
 const eqToEnu = buildEqToEnuMatrix(lst, st.location.lat, this._eqToEnu, snapshot.date);
 const eqOfDateToEnu = buildEqToEnuMatrix(lst, st.location.lat, this._eqOfDateToEnu, null);
 const camBasis = buildEnuToCamMatrix(st.camera.az, st.camera.alt, this._enuToCam, this._camBasis), scale = this._stereographicScale();
 const sunHoriz = snapshot.sunHoriz, moonHoriz = snapshot.moonHoriz, cloudPct = st.weather?.cloudCoverPct ?? 0;
 const lim = effectiveLimitingMag({
	bortle: st.bortle, sunAlt: sunHoriz.alt, moonAlt: moonHoriz.alt, moonIllum: snapshot.moon.illumination,
	cloudCoverPct: cloudPct, eclipseObscuration: snapshot.solarEclipse?.obscuration ?? 0,
	lunarEclipseUmbralObs: snapshot.lunarEclipse?.umbralObs ?? 0, lunarEclipsePenumbralObs: snapshot.lunarEclipse?.penumbralObs ?? 0,
	equipmentMode: st.equipmentMode, useLightPollution: st.toggles.lightPollution, useDaylight: st.toggles.daylight,
	useWeather: st.toggles.weather, manualMagLimit: st.manualMagLimit
 });
 snapshot.limiting = lim;
 const sunEq = this._sunEqJ2000(snapshot);
 const sunEnu = this._eqToEnuVec(sunEq.ra, sunEq.dec, eqToEnu), bortleNorm = st.toggles.lightPollution ? (st.bortle - 1) / 8 : 0;
 const cloudNorm = st.toggles.weather ? Math.min(1, cloudPct / 100) : 0, daylightNorm = st.toggles.daylight ? lim.daylightFactor : 0;
 const isLongExp = st.equipmentMode === "long_exposure";
 const overcastFade = 1 - smoothstep(0.80, 0.98, cloudNorm);
 const bortleFade = st.toggles.lightPollution
	? Math.pow(Math.max(0, 1 - (st.bortle - 1) / (isLongExp ? 8.2 : 6.8)), isLongExp ? 1.15 : 1.35)
	: 1;
 const dayFade = 1 - smoothstep(0.02, 0.34, daylightNorm);
 const moonFade = 1 - smoothstep(0.0, 1.45, lim.moonlightLoss || 0) * 0.72;
 const cloudFade = (1 - Math.pow(cloudNorm, 1.4) * 0.78) * overcastFade;
 const mwVis = bortleFade * dayFade * moonFade * cloudFade;
 // 1. WebGL2 Sky & Starfield
 if (this.gl) {
	const gl = this.gl;
	if (this.mwBakeProg) this._stepMwBake(nowMs);
	const mwVisEff = this.mwTex && this.mwReadyMs ? mwVis * Math.min(1, (nowMs - this.mwReadyMs) / 250) : 0;
	const m = camBasis.mat3, c = this._camToEnu;
	c[0] = m[0]; c[1] = m[3]; c[2] = m[6]; c[3] = m[1]; c[4] = m[4]; c[5] = m[7]; c[6] = m[2]; c[7] = m[5]; c[8] = m[8];
	const u = this.skyU, su = this.starU;
	gl.useProgram(this.skyProg);
	gl.bindVertexArray(this.quadVao);
	if (this.mwTex) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.mwTex); }
	gl.uniform2f(u.u_res, this.width, this.height);
	gl.uniformMatrix3fv(u.u_camToEnu, false, c);
	gl.uniform3f(u.u_sunDir, sunEnu[0], sunEnu[1], sunEnu[2]);
	gl.uniformMatrix3fv(u.u_enuToGal, false, buildEnuToGalMatrix(eqToEnu, this._enuToGal));
	gl.uniform1f(u.u_scale, scale); gl.uniform1f(u.u_daylight, daylightNorm); gl.uniform1f(u.u_bortleNorm, bortleNorm);
	gl.uniform1f(u.u_cloud, cloudNorm); gl.uniform1f(u.u_horizonOn, st.toggles.horizon ? 1 : 0);
	gl.uniform1f(u.u_nightVision, st.toggles.nightVision ? 1 : 0); gl.uniform1f(u.u_mwOn, st.toggles.milkyWay ? 1 : 0);
	gl.uniform1f(u.u_mwVis, mwVisEff); gl.uniform1f(u.u_mwLongExp, isLongExp ? 1 : 0);
	gl.disable(gl.BLEND);
	gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
	if (this.starCount > 0) {
	gl.useProgram(this.starProg);
	gl.bindVertexArray(this.starVao);
	gl.uniformMatrix3fv(su.u_eqToEnu, false, eqToEnu);
	gl.uniformMatrix3fv(su.u_enuToCam, false, m);
	gl.uniform2f(su.u_res, this.width, this.height);
	gl.uniform1f(su.u_scale, scale); gl.uniform1f(su.u_nelm, lim.nelm); gl.uniform1f(su.u_fovDeg, st.camera.fov);
	gl.uniform1f(su.u_dpr, this.dpr); gl.uniform1f(su.u_horizonOn, st.toggles.horizon ? 1 : 0);
	gl.uniform1f(su.u_timeSec, nowMs * 0.001); gl.uniform1f(su.u_nightVision, st.toggles.nightVision ? 1 : 0);
	gl.uniform1f(su.u_cloud, cloudNorm); gl.uniform1f(su.u_longExposure, isLongExp ? 1 : 0);
	gl.enable(gl.BLEND);
	gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
	gl.drawArrays(gl.POINTS, 0, this.starCount);
	}
	gl.bindVertexArray(null);
 }
 // 2. 2D HUD Canvas
 const ctx = this.ctx;
 ctx.save();
 ctx.scale(this.dpr, this.dpr);
 ctx.clearRect(0, 0, this.width, this.height);
 const nv = st.toggles.nightVision;
 const redTint = (r, g, b, a = 1) =>
	nv ? `rgba(${Math.min(255, Math.round(r * 0.9 + g * 0.35))}, ${Math.round(g * 0.14)}, ${Math.round(b * 0.08)}, ${a})` : `rgba(${r},${g},${b},${a})`;
 if (!this.gl) {
	this._render2DFallback(ctx, eqToEnu, camBasis, scale, lim, daylightNorm, bortleNorm, cloudNorm, nv, mwVis, isLongExp);
 }
 // Grids (Alt/Az, Equatorial, Ecliptic, Galactic)
 if (st.toggles.altAzGrid) {
	this._drawAltAzGrid(ctx, camBasis, scale, redTint);
 }
 if (st.toggles.eqGrid) {
	this._drawEqGrid(ctx, eqOfDateToEnu, camBasis, scale, redTint);
 }
 if (st.toggles.ecliptic) {
	const T = (julianDateTT(snapshot.date) - 2451545.0) / 36525.0;
	this._drawGreatCircle(ctx, eqOfDateToEnu, camBasis, scale, (t) => eclipticToEquatorial(t * 360, 0, T), redTint(235, 195, 90, 0.35), [5, 5]);
	this._drawGreatCircle(ctx, eqToEnu, camBasis, scale, (t) => galacticToEquatorial(t * 360, 0), redTint(140, 195, 255, 0.28), [2, 5]);
 }
 // Constellation Lines & Labels (smooth daylight & cloud fade)
 this._lastConstLabels = [];
 this._lastPlacedLabels = [];
 const constFade = (1 - smoothstep(0.20, 0.85, daylightNorm)) * (1 - smoothstep(0.65, 0.96, cloudNorm));
 if (st.toggles.constellations && snapshot.constellations?.length && constFade > 0.01) {
	const selConstId = st.selectedObject?.kind === "constellation" ? st.selectedObject.id : null;
	const drawConstLines = (list, strokeStyle, lineWidth) => {
	ctx.strokeStyle = strokeStyle;
	ctx.lineWidth = lineWidth;
	ctx.beginPath();
	for (const c of list) {
	 if (!c._segVecs) {
	 c._segVecs = c.lines.map((seg) => seg.map(([ra, dec]) => eqToVec3(ra, dec)));
	 }
	 for (const seg of c._segVecs) {
	 let prev = null;
	 for (const [ex, ey, ez] of seg) {
		const enu = this._vecToEnu(ex, ey, ez, eqToEnu, this._tmpEnu);
		if (st.toggles.horizon && enu[2] < -0.05) {
		prev = null;
		continue;
		}
		const pt = this._projectVecEnu(enu, camBasis, scale);
		if (!pt || (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) > this.width * 0.6)) {
		prev = pt;
		if (pt) ctx.moveTo(pt.x, pt.y);
		continue;
		}
		if (!prev) ctx.moveTo(pt.x, pt.y);
		else ctx.lineTo(pt.x, pt.y);
		prev = pt;
	 }
	 }
	}
	ctx.stroke();
	};
	drawConstLines(snapshot.constellations, redTint(130, 185, 255, 0.42 * constFade), 1.15);
	if (selConstId) {
	const selC = snapshot.constellations.find((c) => c.id === selConstId);
	if (selC) drawConstLines([selC], redTint(175, 230, 255, 0.88 * constFade), 2.1);
	}
	if (st.toggles.constellationLabels) {
	const cFont = `600 11px ${getCanvasFontFamily()}`;
	ctx.font = cFont;
	ctx.textAlign = "center";
	ctx.fillStyle = redTint(165, 205, 255, 0.65 * constFade);
	if (!this._textWidthCache) this._textWidthCache = new Map();
	for (const c of snapshot.constellations) {
	 const enu = this._eqToEnuVec(c.ra, c.dec, eqToEnu);
	 if (st.toggles.horizon && enu[2] < 0.03) continue;
	 const pt = this._projectVecEnu(enu, camBasis, scale);
	 if (!pt || pt.x < -30 || pt.x > this.width + 30 || pt.y < -20 || pt.y > this.height + 20) continue;
	 const lbl = localizeConstellationName(c).toUpperCase();
	 const wKey = `${cFont}|${lbl}`;
	 let w = this._textWidthCache.get(wKey);
	 if (w === undefined) {
	 w = Math.max(16, ctx.measureText(lbl).width);
	 this._textWidthCache.set(wKey, w);
	 }
	 ctx.fillText(lbl, pt.x, pt.y);
	 this._lastConstLabels.push({ x: pt.x - w * 0.5 - 4, y: pt.y - 12, w: w + 8, h: 16, target: { ...c, kind: "constellation", type: "Constellation" } });
	}
	}
 }
 // Deep-Sky Objects (smoothly fade with NELM margin, daylight, and clouds)
 const labelQueue = [];
 const dsoEnvFade = (1 - smoothstep(0.15, 0.45, daylightNorm)) * (1 - smoothstep(0.72, 0.96, cloudNorm));
 if (st.toggles.dsos && snapshot.dsos?.length && dsoEnvFade > 0.01) {
	for (const d of snapshot.dsos) {
	const dMag = d.mag ?? 9.5;
	if (dMag > lim.nelm + 0.3) continue;
	const dsoAlpha = smoothstep(-0.3, 1.8, lim.nelm - dMag) * 0.92 * dsoEnvFade * (1 - Math.pow(cloudNorm, 1.5) * 0.5);
	if (dsoAlpha < 0.01) continue;
	const enu = this._eqToEnuVec(d.ra, d.dec, eqToEnu);
	if (st.toggles.horizon && enu[2] < 0) continue;
	const pt = this._projectVecEnu(enu, camBasis, scale);
	if (!pt || pt.x < -30 || pt.x > this.width + 30 || pt.y < -30 || pt.y > this.height + 30) continue;
	const rMaj = Math.max(4, Math.min(isLongExp ? 48 : 14, (((d.sizeArcmin || 10) * 0.5) / 60) * (scale * DEG)));
	const axisRatio = d.sizeArcmin && d.minAxArcmin ? Math.max(0.22, Math.min(1, d.minAxArcmin / d.sizeArcmin)) : 0.58;
	const angleRad = Number.isFinite(d.posAngDeg)
	 ? this._skyPaToScreenRad(d.ra, d.dec, d.posAngDeg, eqToEnu, camBasis, scale, pt)
	 : -0.4;
	this._drawProceduralDso(ctx, d, pt, rMaj, axisRatio, angleRad, dsoAlpha, isLongExp, redTint);
	if (st.camera.fov < 55 || d.messier || d.mag < 5.0) {
	 this._pushLabel(ctx, labelQueue, {
	 text: d.messier || localizeObjectName(d) || d.id,
	 ax: pt.x, ay: pt.y, x: pt.x + rMaj + 4, y: pt.y + 3,
	 color: redTint(135, 228, 205, dsoAlpha), font: `500 10px ${getCanvasFontFamily()}`,
	 priority: 40 - Math.min(15, dMag), foreground: false, target: d
	 });
	}
	}
 }
 // Bright Star Labels (smooth fade)
 const lblEnvFade = (1 - smoothstep(0.22, 0.58, daylightNorm)) * (1 - smoothstep(0.75, 0.96, cloudNorm));
 if (st.toggles.starLabels && lblEnvFade > 0.02) {
	const maxLabelMag = st.camera.fov < 25 ? 4.2 : st.camera.fov < 55 ? 2.6 : 1.45;
	const magCap = Math.min(lim.nelm + 0.2, maxLabelMag);
	for (const s of this.starDataCpu) {
	if (s.mag > magCap) break;
	if (!s.name) continue;
	const lAlpha = 0.78 * lblEnvFade * smoothstep(-0.2, 1.0, lim.nelm - s.mag);
	if (lAlpha < 0.02) continue;
	const enu = this._eqToEnuVec(s.ra, s.dec, eqToEnu);
	if (st.toggles.horizon && enu[2] < 0) continue;
	const pt = this._projectVecEnu(enu, camBasis, scale);
	if (!pt || pt.x < 10 || pt.x > this.width - 30 || pt.y < 10 || pt.y > this.height - 10) continue;
	this._pushLabel(ctx, labelQueue, {
	 text: localizeObjectName(s), ax: pt.x, ay: pt.y, x: pt.x + 7, y: pt.y + 3,
	 color: redTint(235, 242, 255, lAlpha), font: `500 11px ${getCanvasFontFamily()}`,
	 priority: 55 - Math.max(-2, s.mag) * 4, foreground: false, target: s
	});
	}
 }
 // Planets (realistic dual-scale sky appearance obeying smooth visibility & atmospheric conditions)
 if (st.toggles.planets && snapshot.planets?.length && overcastFade > 0.01) {
	for (const p of snapshot.planets) {
	if (p.mag > lim.nelm + 0.4) continue;
	const enu = this._eqToEnuVec(p.ra, p.dec, eqToEnu);
	if (st.toggles.horizon && enu[2] < 0) continue;
	const pt = this._projectVecEnu(enu, camBasis, scale);
	if (!pt || pt.x < -30 || pt.x > this.width + 30 || pt.y < -30 || pt.y > this.height + 30) continue;
	this._drawPlanet(ctx, p, pt, enu, scale, lim, daylightNorm, cloudNorm, isLongExp, nv, jd, sunEnu, eqToEnu, camBasis, redTint, labelQueue);
	}
 }
 const sunVisible = Boolean(st.toggles.sun && snapshot.sun && (!st.toggles.horizon || sunEnu[2] >= -0.02));
 const solarEclipseActive = Boolean(sunVisible && snapshot.solarEclipse?.isEclipsed && snapshot.solarEclipse.obscuration > 0.001);
 // Moon (skip separate disc when solar eclipse renders the single occulting Moon over the Sun)
 if (st.toggles.moon && snapshot.moon && overcastFade > 0.01 && !solarEclipseActive) {
	const enu = this._eqToEnuVec(snapshot.moon.raJ2000 ?? snapshot.moon.ra, snapshot.moon.decJ2000 ?? snapshot.moon.dec, eqToEnu);
	if (!st.toggles.horizon || enu[2] >= -0.02) {
	const pt = this._projectVecEnu(enu, camBasis, scale);
	if (pt) {
	 this._drawMoonDisc(ctx, pt.x, pt.y, snapshot.moon, scale, nv, cloudNorm, snapshot.lunarEclipse, eqToEnu, camBasis, labelQueue, enu, sunEnu);
	}
	}
 }
 // Sun (with unified topocentric occulting Moon disc, corona, annular ring & diamond ring)
 if (sunVisible) {
	const pt = this._projectVecEnu(sunEnu, camBasis, scale);
	if (pt) {
	 this._drawSunDisc(ctx, pt.x, pt.y, scale, nv, cloudNorm, snapshot.solarEclipse, eqToEnu, camBasis, nowMs, labelQueue, snapshot.sun, sunEnu, snapshot.moon);
	}
 }
 // Horizon Line & Cardinal Markers
 this._drawHorizon(ctx, camBasis, scale, st.toggles.horizon, redTint);
 // Map Celestial Events & Optional Animations
 if (st.toggles.events && snapshot.mapEvents?.length) {
	this._drawMapEvents(ctx, snapshot, eqToEnu, camBasis, scale, lim, daylightNorm, bortleNorm, cloudNorm, nowMs, redTint, labelQueue);
 }
 // Persistent Pinned Object Markers (always shown when toggle is ON, ignoring visibility/horizon)
 if (st.toggles.pinnedMarkers && st.pinnedObjects?.length) {
	this._drawPinnedMarkers(ctx, snapshot, eqToEnu, camBasis, scale, redTint, labelQueue);
 }
 this._flushLabels(ctx, labelQueue);
 // Binocular / Telescope Eyepiece Reticle
 if (st.fovReticleDeg > 0) {
	const rPx = Math.tan((st.fovReticleDeg * DEG) * 0.25) * scale;
	ctx.strokeStyle = redTint(255, 110, 90, 0.65);
	ctx.lineWidth = 1.3;
	ctx.beginPath();
	ctx.arc(this.width * 0.5, this.height * 0.5, rPx, 0, Math.PI * 2);
	ctx.stroke();
	ctx.font = `600 10px ${getCanvasFontFamily()}`;
	ctx.fillStyle = redTint(255, 120, 100, 0.8);
	ctx.textAlign = "center";
	ctx.fillText(`${st.fovReticleDeg}° ${t("ui.fov_short")}`, this.width * 0.5, this.height * 0.5 - rPx - 6);
 }
 // Selected Object & Kin Highlight Brackets
 if (st.selectedObject) {
	const selEq = this._resolveObjEq(st.selectedObject, snapshot);
	if (selEq && Number.isFinite(selEq.ra)) {
	this._drawBracket(ctx, selEq, eqToEnu, camBasis, scale, nv ? "#ff5544" : "#38bdf8", false);
	}
 }
 if (st.kinHighlight) {
	this._drawBracket(ctx, st.kinHighlight, eqToEnu, camBasis, scale, nv ? "#ff8866" : "#facc15", true, nowMs);
 }
 ctx.restore();
 }
 /** Render2 DFallback @param {*} ctx @param {*} eqToEnu @param {*} camBasis @param {*} scale @param {*} lim @param {*} daylightNorm @param {*} bortleNorm @param {*} cloudNorm @param {*} nv @param {*} mwVis @param {*} isLongExp */
 _render2DFallback(ctx, eqToEnu, camBasis, scale, lim, daylightNorm, bortleNorm, cloudNorm, nv, mwVis = 0, isLongExp = false) {
 const grad = ctx.createLinearGradient(0, 0, 0, this.height);
 if (nv) {
	grad.addColorStop(0, "#120303");
	grad.addColorStop(1, "#260707");
 } else if (daylightNorm > 0.3) {
	grad.addColorStop(0, "#164690");
	grad.addColorStop(1, "#6ea2d8");
 } else {
	grad.addColorStop(0, "#040816");
	grad.addColorStop(1, bortleNorm > 0.4 ? "#231a18" : "#0b1428");
 }
 ctx.fillStyle = grad;
 ctx.fillRect(0, 0, this.width, this.height);
 // Procedural Milky Way fallback (soft projected Galactic clouds behind stars)
 if (this.state.toggles.milkyWay && mwVis > 0.01) {
	for (let l = 0; l < 360; l += 6) {
	const ls = l > 180 ? l - 360 : l, bg = Math.exp(-(ls * ls) / 900);
	const cl = 0.42 + 0.45 * Math.pow(0.5 + 0.5 * Math.cos(l * DEG), 1.3) + bg * 0.7;
	for (const [bOff, rDeg, w] of [[0, 7.5 + bg * 5, 1], [-4.5, 5, 0.45], [4.5, 5, 0.45]]) {
	 const { ra, dec } = galacticToEquatorial(l, bOff + 1.5 * Math.sin(l * 2 * DEG));
	 const enu = this._eqToEnuVec(ra, dec, eqToEnu);
	 if (this.state.toggles.horizon && enu[2] < -0.02) continue;
	 const pt = this._projectVecEnu(enu, camBasis, scale);
	 if (!pt || pt.x < -120 || pt.x > this.width + 120 || pt.y < -120 || pt.y > this.height + 120) continue;
	 const a = Math.min(0.28, (isLongExp ? 0.16 : 0.09) * mwVis * cl * w * (this.state.toggles.horizon ? smoothstep(-0.02, 0.24, enu[2]) : 1));
	 if (a < 0.004) continue;
	 const rPx = Math.max(18, rDeg * DEG * scale * 0.9);
	 const col = nv ? `rgba(220,45,35,${a.toFixed(3)})` : isLongExp && bg > 0.3 ? `rgba(245,180,115,${a.toFixed(3)})` : `rgba(165,195,245,${a.toFixed(3)})`;
	 ctx.fillStyle = radGrad(ctx, pt.x, pt.y, 0, pt.x, pt.y, rPx, [[0, col], [1, "rgba(0,0,0,0)"]]);
	 fillArc(ctx, pt.x, pt.y, rPx);
	}
	}
 }
 const overcastFade = 1 - smoothstep(0.80, 0.98, cloudNorm);
 const dim = (1 - Math.pow(cloudNorm, 1.5) * 0.65) * overcastFade;
 if (dim > 0.01) {
	for (const s of this.starDataCpu) {
	if (s.mag > lim.nelm + 0.6) break;
	const sAlpha = dim * smoothstep(-0.6, 1.2, lim.nelm - s.mag);
	if (sAlpha < 0.01) continue;
	const enu = this._eqToEnuVec(s.ra, s.dec, eqToEnu);
	if (this.state.toggles.horizon && enu[2] < 0) continue;
	const pt = this._projectVecEnu(enu, camBasis, scale);
	if (!pt || pt.x < -5 || pt.x > this.width + 5 || pt.y < -5 || pt.y > this.height + 5) continue;
	const r = Math.max(0.7, 3.2 - s.mag * 0.42);
	const rgb = bvToRgb(s.bv);
	ctx.globalAlpha = sAlpha;
	ctx.fillStyle = nv ? "rgba(255,80,60,0.85)" : rgb.hex;
	ctx.beginPath();
	ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
	ctx.fill();
	}
	ctx.globalAlpha = 1;
 }
 if (cloudNorm > 0.05) {
	ctx.fillStyle = nv ? `rgba(70,12,12,${cloudNorm * 0.55})` : `rgba(120,130,145,${cloudNorm * 0.55})`;
	ctx.fillRect(0, 0, this.width, this.height);
 }
 }
 /** Sky Pa To Screen Rad @param {*} raHours @param {*} decDeg @param {*} paDeg @param {*} eqToEnu @param {*} camBasis @param {*} scale @param {*} basePt @returns {*} */
 _skyPaToScreenRad(raHours, decDeg, paDeg, eqToEnu, camBasis, scale, basePt = null) {
 const p0 = basePt || this._projectVecEnu(this._eqToEnuVec(raHours, decDeg, eqToEnu), camBasis, scale);
 if (!p0) return 0;
 const pa = paDeg * DEG;
 const step = 0.15;
 const cosD = Math.max(0.1, Math.cos(decDeg * DEG));
 const ra2 = raHours + (step * Math.sin(pa)) / (15 * cosD);
 const dec2 = Math.max(-89.9, Math.min(89.9, decDeg + step * Math.cos(pa)));
 const p1 = this._projectVecEnu(this._eqToEnuVec(ra2, dec2, eqToEnu), camBasis, scale);
 if (!p1) return 0;
 return Math.atan2(p1.y - p0.y, p1.x - p0.x);
 }
 /** Draw Procedural Dso @param {*} ctx @param {*} d @param {*} pt @param {*} rMaj @param {*} axisRatio @param {*} angleRad @param {*} dsoAlpha @param {*} isLongExp @param {*} redTint */
 _drawProceduralDso(ctx, d, pt, rMaj, axisRatio, angleRad, dsoAlpha, isLongExp, redTint) {
 const t = d.type || "";
 const r = Math.max(4, rMaj);
 if (!isLongExp) {
	const col = redTint(120, 225, 195, dsoAlpha);
	ctx.strokeStyle = col;
	ctx.lineWidth = 1.1;
	ctx.beginPath();
	if (t.includes("Galaxy")) {
	ctx.ellipse(pt.x, pt.y, r * 1.2, Math.max(2.5, r * 1.2 * axisRatio), angleRad, 0, Math.PI * 2);
	ctx.stroke();
	} else if (t.includes("Globular")) {
	ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
	ctx.moveTo(pt.x - r, pt.y);
	ctx.lineTo(pt.x + r, pt.y);
	ctx.moveTo(pt.x, pt.y - r);
	ctx.lineTo(pt.x, pt.y + r);
	ctx.stroke();
	} else if (t.includes("Cluster") || t.includes("Association")) {
	ctx.setLineDash([2, 2]);
	ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
	ctx.stroke();
	ctx.setLineDash([]);
	} else {
	ctx.strokeRect(pt.x - r, pt.y - r, r * 2, r * 2);
	}
	return;
 }
 const seed = (d.ra || 1) * 19.3 + (d.dec || 1) * 7.1;
 const hash = (i) => {
	const x = Math.sin(seed + i * 12.9898) * 43758.5453;
	return x - Math.floor(x);
 };
 const a = Math.min(0.9, dsoAlpha * 0.92);
 if (r <= 5) {
	ctx.save();
	ctx.fillStyle = t.includes("Dark") ? "rgba(4,6,14,0.65)" : t.includes("Galaxy") ? redTint(225, 215, 240, a * 0.72) : t.includes("Nebula") ? redTint(235, 110, 150, a * 0.68) : redTint(190, 225, 255, a * 0.8);
	fillArc(ctx, pt.x, pt.y, Math.max(2.5, r * 0.7));
	ctx.restore();
	return;
 }
 ctx.save(); ctx.translate(pt.x, pt.y);
 if (t.includes("Galaxy")) {
	const rx = Math.max(6, r * 1.35), ry = Math.max(3, rx * axisRatio);
	ctx.rotate(angleRad); ctx.save(); ctx.scale(1, ry / rx);
	// Soft galactic bulge + diffuse outer disk halo
	ctx.fillStyle = radGrad(ctx, 0, 0, rx * 0.04, 0, 0, rx, [
	[0, redTint(255, 238, 198, a * 0.96)],
	[0.18, redTint(242, 224, 192, a * 0.72)],
	[0.44, redTint(180, 196, 240, a * 0.36)],
	[0.76, redTint(115, 155, 235, a * 0.14)],
	[1, redTint(85, 125, 215, 0)]
	]);
	fillArc(ctx, 0, 0, rx);
	const hubble = d.hubble || "";
	if (/^S/i.test(hubble) && axisRatio > 0.35 && rx > 9) {
	const isBarred = /^SB/i.test(hubble);
	const armCount = rx > 20 ? 4 : 2;
	const steps = rx > 26 ? 20 : 14;
	if (isBarred) {
	 ctx.save();
	 ctx.scale(1, 0.34);
	 ctx.fillStyle = radGrad(ctx, 0, 0, rx * 0.04, 0, 0, rx * 0.42, [
	 [0, redTint(255, 234, 192, a * 0.52)],
	 [0.65, redTint(225, 212, 218, a * 0.22)],
	 [1, redTint(170, 190, 235, 0)]
	 ]);
	 fillArc(ctx, 0, 0, rx * 0.42);
	 ctx.restore();
	}
	ctx.lineCap = "round";
	for (let arm = 0; arm < armCount; arm++) {
	 const isPrimary = arm < 2;
	 const baseAng = (arm % 2) * Math.PI + (isPrimary ? 0 : 0.72);
	 const armGain = isPrimary ? 1.0 : 0.45;
	 const startR = isBarred && isPrimary ? 0.28 : 0.16;
	 const wind = isPrimary ? 3.25 : 2.5;
	 // Pass 1: feathered radial puffs along the spiral for soft natural glow
	 const puffStep = rx > 24 ? 1 : 2;
	 for (let s = 1; s < steps; s += puffStep) {
	 const u = s / steps;
	 const env = Math.sin(u * Math.PI) * (1 - 0.42 * u);
	 const th = baseAng + u * wind;
	 const sr = (startR + Math.pow(u, 0.92) * (0.94 - startR)) * rx;
	 const px = Math.cos(th) * sr, py = Math.sin(th) * sr;
	 const pr = Math.max(1.8, rx * (0.21 - 0.11 * u) * (isPrimary ? 1 : 0.78));
	 const pAlpha = a * 0.17 * armGain * env;
	 if (pAlpha < 0.006) continue;
	 const cr = Math.round(218 - 72 * u), cg = Math.round(218 - 32 * u), cb = 255;
	 ctx.fillStyle = radGrad(ctx, px, py, 0, px, py, pr, [
		[0, redTint(cr, cg, cb, pAlpha)],
		[0.55, redTint(cr - 15, cg - 10, cb, pAlpha * 0.42)],
		[1, redTint(100, 145, 235, 0)]
	 ]);
	 fillArc(ctx, px, py, pr);
	 }
	 // Pass 2: delicate tapered inner filament segments
	 for (let s = 0; s < steps; s++) {
	 const u0 = s / steps, u1 = (s + 1) / steps, um = (u0 + u1) * 0.5;
	 const env = Math.pow(Math.sin(um * Math.PI), 0.8) * (1 - 0.5 * um);
	 const segA = a * 0.24 * armGain * env;
	 if (segA < 0.008) continue;
	 const th0 = baseAng + u0 * wind, r0 = (startR + Math.pow(u0, 0.92) * (0.94 - startR)) * rx;
	 const th1 = baseAng + u1 * wind, r1 = (startR + Math.pow(u1, 0.92) * (0.94 - startR)) * rx;
	 ctx.strokeStyle = redTint(Math.round(230 - 70 * um), Math.round(226 - 28 * um), 255, segA);
	 ctx.lineWidth = Math.max(0.8, rx * (0.095 - 0.065 * um) * (isPrimary ? 1 : 0.7));
	 ctx.beginPath();
	 ctx.moveTo(Math.cos(th0) * r0, Math.sin(th0) * r0);
	 ctx.lineTo(Math.cos(th1) * r1, Math.sin(th1) * r1);
	 ctx.stroke();
	 }
	 // Pass 3: subtle deterministic star-forming knots on larger primary arms
	 if (isPrimary && rx > 16) {
	 for (let k = 0; k < 4; k++) {
		const u = 0.24 + (k * 0.17) + hash(arm * 11 + k) * 0.08;
		const th = baseAng + u * wind + (hash(arm * 17 + k) - 0.5) * 0.14;
		const sr = (startR + Math.pow(u, 0.92) * (0.94 - startR)) * rx;
		const kr = Math.max(1.1, rx * (0.045 - 0.015 * u));
		const ka = a * 0.28 * (1 - 0.55 * u);
		ctx.fillStyle = radGrad(ctx, Math.cos(th) * sr, Math.sin(th) * sr, 0, Math.cos(th) * sr, Math.sin(th) * sr, kr * 2.2, [
		[0, redTint(210, 232, 255, ka)],
		[1, redTint(150, 190, 255, 0)]
		]);
		fillArc(ctx, Math.cos(th) * sr, Math.sin(th) * sr, kr * 2.2);
	 }
	 }
	}
	} else if (axisRatio <= 0.35 && rx > 8) {
	// Feathered equatorial dust lane for edge-on spirals
	const dlGrad = ctx.createLinearGradient(-rx * 0.88, 0, rx * 0.88, 0);
	dlGrad.addColorStop(0, redTint(24, 16, 14, 0));
	dlGrad.addColorStop(0.2, redTint(24, 16, 14, a * 0.42));
	dlGrad.addColorStop(0.5, redTint(20, 14, 12, a * 0.56));
	dlGrad.addColorStop(0.8, redTint(24, 16, 14, a * 0.42));
	dlGrad.addColorStop(1, redTint(24, 16, 14, 0));
	ctx.strokeStyle = dlGrad;
	ctx.lineCap = "round";
	ctx.lineWidth = Math.max(1.4, rx * 0.11);
	ctx.beginPath(); ctx.moveTo(-rx * 0.86, 0); ctx.lineTo(rx * 0.86, 0); ctx.stroke();
	}
	ctx.restore();
 } else if (t.includes("Planetary")) {
	const pr = Math.max(5, r);
	ctx.fillStyle = radGrad(ctx, 0, 0, pr * 0.12, 0, 0, pr, [[0, redTint(220, 255, 255, a * 0.3)], [0.62, redTint(70, 235, 220, a * 0.78)], [0.85, redTint(240, 105, 145, a * 0.38)], [1, redTint(60, 180, 190, 0)]]);
	fillArc(ctx, 0, 0, pr); ctx.fillStyle = redTint(255, 255, 255, a); fillArc(ctx, 0, 0, 1.3);
 } else if (t.includes("Globular")) {
	const gr = Math.max(5, r);
	ctx.fillStyle = radGrad(ctx, 0, 0, 0, 0, 0, gr, [[0, redTint(255, 238, 195, a * 0.92)], [0.45, redTint(250, 210, 150, a * 0.38)], [1, redTint(220, 175, 120, 0)]]);
	fillArc(ctx, 0, 0, gr); ctx.fillStyle = redTint(255, 240, 200, a * 0.85);
	for (let i = 0; i < 20; i++) { const ang = hash(i) * TAU, rad = Math.pow(hash(i + 30), 1.5) * gr; ctx.fillRect(Math.cos(ang) * rad, Math.sin(ang) * rad, 1.2, 1.2); }
 } else if (t.includes("Cluster") && !t.includes("Nebula")) {
	const cr = Math.max(5, r); ctx.fillStyle = redTint(185, 220, 255, a * 0.92);
	for (let i = 0; i < 14; i++) { const ang = hash(i) * TAU, rad = Math.sqrt(hash(i + 40)) * cr; fillArc(ctx, Math.cos(ang) * rad, Math.sin(ang) * rad, hash(i + 80) > 0.65 ? 1.8 : 1.1); }
 } else if (t.includes("Dark")) {
	const dr = Math.max(6, r); ctx.rotate(angleRad);
	ctx.fillStyle = radGrad(ctx, 0, 0, dr * 0.1, 0, 0, dr, [[0, "rgba(4,6,14,0.72)"], [1, "rgba(4,6,14,0)"]]);
	ctx.beginPath(); ctx.ellipse(0, 0, dr, dr * axisRatio, 0, 0, TAU); ctx.fill();
 } else {
	const nr = Math.max(6, r * 1.15), isRefl = t.includes("Reflection"); ctx.rotate(angleRad);
	for (let i = 0; i < 4; i++) {
	const ox = (hash(i) - 0.5) * nr * 0.65, oy = (hash(i + 10) - 0.5) * nr * axisRatio * 0.65, pr = nr * (0.55 + hash(i + 20) * 0.45), teal = i % 2 === 1;
	ctx.fillStyle = radGrad(ctx, ox, oy, pr * 0.08, ox, oy, pr, isRefl ? [[0, redTint(110, 175, 255, a * 0.52)], [1, redTint(70, 130, 235, 0)]] : [[0, teal ? redTint(75, 210, 210, a * 0.36) : redTint(240, 88, 132, a * 0.52)], [1, teal ? redTint(60, 165, 190, 0) : redTint(190, 60, 115, 0)]]);
	fillArc(ctx, ox, oy, pr);
	}
	if (t.includes("Cluster")) {
	ctx.fillStyle = redTint(220, 238, 255, a * 0.9);
	for (let i = 0; i < 6; i++) ctx.fillRect((hash(i + 50) - 0.5) * nr * 0.6, (hash(i + 60) - 0.5) * nr * 0.6, 1.4, 1.4);
	}
 }
 ctx.restore();
 }
 /** Push Label @param {*} ctx @param {*} queue @param {*} spec */
 _pushLabel(ctx, queue, spec) {
 if (!spec.foreground && queue.length >= 80) return;
 const font = spec.font || `500 11px ${getCanvasFontFamily()}`;
 const text = String(spec.text || "");
 if (!this._textWidthCache) this._textWidthCache = new Map();
 const key = `${font}|${text}`;
 let w = this._textWidthCache.get(key);
 if (w === undefined) {
	ctx.font = font;
	w = Math.max(12, ctx.measureText(text).width);
	if (this._textWidthCache.size >= 600) this._textWidthCache.clear();
	this._textWidthCache.set(key, w);
 }
 queue.push({ ...spec, w, h: 11 });
 }
 /** Emit Label @param {*} ctx @param {*} labelQueue @param {*} spec */
 _emitLabel(ctx, labelQueue, spec) {
 if (labelQueue) { this._pushLabel(ctx, labelQueue, spec); return; }
 ctx.font = spec.font || `600 10px ${getCanvasFontFamily()}`;
 ctx.fillStyle = spec.color;
 ctx.textAlign = "left";
 ctx.fillText(spec.text, spec.x, spec.y);
 }
 /** Flush Labels @param {*} ctx @param {*} queue */
 _flushLabels(ctx, queue) {
 if (!queue.length) return;
 const placed = layoutSkyLabels(queue, this.width, this.height);
 ctx.save();
 ctx.textAlign = "left";
 ctx.lineWidth = 1.1;
 for (const p of placed) {
	const { item, leader } = p;
	ctx.font = item.font || `500 11px ${getCanvasFontFamily()}`;
	ctx.fillStyle = item.color;
	if (leader) {
	ctx.strokeStyle = item.color;
	ctx.beginPath();
	const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = leader.pts;
	ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.lineTo(x2, y2); ctx.lineTo(x3, y3);
	ctx.stroke();
	}
	ctx.fillText(item.text, p.x, p.y);
	if (item.target) {
	this._lastPlacedLabels.push({ x: p.x - 4, y: p.y - 12, w: item.w + 8, h: 16, target: item.target, priority: item.priority || 0 });
	}
 }
 ctx.restore();
 }
 /** Draw Moon Disc @param {*} ctx @param {*} x @param {*} y @param {*} moon @param {*} scale @param {*} nv @param {*} cloudNorm @param {*} le @param {*} eqToEnu @param {*} camBasis @param {*} labelQueue @param {*} moonEnu @param {*} sunEnu */
 _drawMoonDisc(ctx, x, y, moon, scale, nv, cloudNorm = 0, le = null, eqToEnu = null, camBasis = null, labelQueue = null, moonEnu = null, sunEnu = null) {
 const mFade = (1 - smoothstep(0.80, 0.98, cloudNorm)) * (1 - Math.pow(cloudNorm, 1.5) * 0.55);
 if (mFade < 0.01) return;
 const r = this._moonRadiusPx(moon, scale), eclipsed = Boolean(le?.isEclipsed && le.phase !== "none");
 const uObs = eclipsed ? le.umbralObs || 0 : 0, pObs = eclipsed ? le.penumbralObs || 0 : 0, haloScale = Math.max(0.08, 1 - uObs * 0.85 - pObs * 0.15);
 ctx.save(); ctx.globalAlpha = mFade;
 ctx.fillStyle = radGrad(ctx, x, y, r * 0.5, x, y, r * 3.1, [[0, nv ? `rgba(255,100,80,${(0.35 * haloScale).toFixed(3)})` : `rgba(235,240,255,${(0.36 * haloScale).toFixed(3)})`], [1, "rgba(0,0,0,0)"]]);
 fillArc(ctx, x, y, r * 3.1);
 if (uObs > 0.25) {
	ctx.fillStyle = radGrad(ctx, x, y, r * 0.65, x, y, r * 2.8, [[0, nv ? `rgba(255,70,45,${(0.28 * uObs).toFixed(3)})` : `rgba(218,82,42,${(0.32 * uObs).toFixed(3)})`], [1, "rgba(0,0,0,0)"]]);
	fillArc(ctx, x, y, r * 2.8);
 }
 ctx.fillStyle = nv ? "#331010" : "#222836"; fillArc(ctx, x, y, r);
 const illum = Math.max(0, Math.min(1, moon.illumination));
 const sunAng = moonEnu && sunEnu && camBasis ? this._dirToScreenRad(moonEnu, sunEnu, camBasis, scale, { x, y }) : (moon.elongLon <= 180 ? 0 : Math.PI);
 ctx.save(); ctx.translate(x, y); ctx.rotate(sunAng);
 ctx.fillStyle = nv ? "#ff8877" : "#f4f6fa";
 if (illum >= 0.998) {
	fillArc(ctx, 0, 0, r);
 } else if (illum > 0.002) {
	ctx.beginPath(); ctx.arc(0, 0, r, -Math.PI * 0.5, Math.PI * 0.5, false);
	ctx.ellipse(0, 0, Math.abs(2 * illum - 1) * r, r, 0, Math.PI * 0.5, -Math.PI * 0.5, illum < 0.5);
	ctx.closePath(); ctx.fill();
 }
 ctx.restore();
 if (eclipsed) {
	const antiEnu = eqToEnu ? this._eqToEnuVec(le.antiRaJ2000 ?? le.antiRa, le.antiDecJ2000 ?? le.antiDec, eqToEnu) : null;
	const ang = moonEnu && antiEnu && camBasis ? this._dirToScreenRad(moonEnu, antiEnu, camBasis, scale, { x, y }) : 0;
	const rM = Math.max(0.01, le.rMoon || 0.26), offPx = ((le.sepDeg || 0) / rM) * r;
	const px = x + Math.cos(ang) * offPx, py = y + Math.sin(ang) * offPx, rU = r * ((le.rUmbra || 0.72) / rM), rP = r * ((le.rPenumbra || 1.25) / rM);
	ctx.save(); ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.clip();
	if (pObs > 0.001) {
	ctx.fillStyle = radGrad(ctx, px, py, rU * 0.85, px, py, rP, [[0, nv ? "rgba(42,10,8,0.58)" : "rgba(38,24,18,0.62)"], [0.6, nv ? "rgba(40,10,8,0.32)" : "rgba(36,26,20,0.34)"], [1, "rgba(0,0,0,0)"]]);
	ctx.fillRect(x - r, y - r, r * 2, r * 2);
	}
	if (uObs > 0.001) {
	const c = le.centrality || 0;
	const darkCore = nv ? "rgba(75,12,8,0.94)" : `rgba(${Math.round(92 - c * 32)},${Math.round(24 - c * 10)},14,0.92)`;
	const midCopper = nv ? "rgba(155,34,24,0.88)" : `rgba(${Math.round(196 - c * 38)},${Math.round(70 - c * 22)},28,0.88)`;
	const rimGlow = nv ? "rgba(210,58,42,0.72)" : "rgba(232,124,62,0.70)";
	ctx.fillStyle = radGrad(ctx, px, py, rU * 0.12, px, py, rU * 1.06, [[0, darkCore], [0.62, midCopper], [0.90, rimGlow], [1, "rgba(0,0,0,0)"]]);
	ctx.fillRect(x - r, y - r, r * 2, r * 2);
	if (uObs > 0.30) {
	 ctx.fillStyle = nv ? `rgba(32,4,4,${(0.30 * uObs).toFixed(2)})` : `rgba(40,14,10,${(0.30 * uObs).toFixed(2)})`;
	 for (const [mx, my, mr] of [[-0.28, -0.22, 0.28], [0.22, -0.15, 0.24], [-0.08, 0.22, 0.22], [0.35, 0.26, 0.16]]) fillArc(ctx, x + mx * r, y + my * r, mr * r);
	}
	}
	ctx.restore();
 }
 const mCol = eclipsed && le.phase === "total" ? (nv ? "#ff7766" : "#fca5a5") : (nv ? "#ff9988" : "#f1f5f9");
 const locMoon = localizeObjectName({ kind: "moon", name: "Moon" });
 const moonLbl = eclipsed ? (le.phase === "total" ? t("sky.blood_moon") : le.phase === "partial" ? t("sky.moon_eclipsed", { moon: locMoon, pct: Math.round(uObs * 100) }) : t("sky.moon_penumbral", { moon: locMoon })) : `${locMoon} (${Math.round(illum * 100)}%)`;
 this._emitLabel(ctx, labelQueue, { text: moonLbl, ax: x, ay: y, x: x + r + 6, y: y + 4, color: mCol, font: `600 11px ${getCanvasFontFamily()}`, priority: 98, foreground: true, target: { ...moon, kind: "moon" } });
 ctx.restore();
 }
 /** Draw Sun Disc @param {*} ctx @param {*} x @param {*} y @param {*} scale @param {*} nv @param {*} cloudNorm @param {*} ec @param {*} eqToEnu @param {*} camBasis @param {*} nowMs @param {*} labelQueue @param {*} sunObj @param {*} sunEnu @param {*} moonObj */
 _drawSunDisc(ctx, x, y, scale, nv, cloudNorm = 0, ec = null, eqToEnu = null, camBasis = null, nowMs = 0, labelQueue = null, sunObj = null, sunEnu = null, moonObj = null) {
 const overcast = cloudNorm > 0.85, r = this._sunRadiusPx(sunObj, scale), eclipsed = Boolean(ec?.isEclipsed && ec.obscuration > 0.001), obs = eclipsed ? ec.obscuration : 0;
 const isTotal = Boolean(eclipsed && ec.isTotal), isAnnular = Boolean(eclipsed && ec.isAnnular);
 ctx.save(); ctx.globalAlpha = overcast ? 0.28 : Math.max(0.32, 1 - cloudNorm * 0.65);
 if (eclipsed && !isAnnular && (isTotal || obs > 0.90) && !overcast) {
	const corR = r * (2.6 + Math.max(0, obs - 0.9) * 18);
	ctx.fillStyle = radGrad(ctx, x, y, r * 0.92, x, y, corR, [[0, nv ? "rgba(255,150,120,0.90)" : "rgba(232,242,255,0.92)"], [0.35, nv ? "rgba(255,100,80,0.32)" : "rgba(186,214,255,0.34)"], [1, "rgba(0,0,0,0)"]]);
	fillArc(ctx, x, y, corR);
	if (isTotal) {
	 ctx.save(); ctx.translate(x, y); ctx.rotate(0.28);
	 for (const [sx, sy, sr] of [[r * 2.5, r * 0.42, 0.36], [r * 1.9, r * 0.52, 0.22]]) {
	  ctx.fillStyle = radGrad(ctx, 0, 0, r * 0.9, 0, 0, sx, [[0, nv ? `rgba(255,120,100,${sr})` : `rgba(220,235,255,${sr})`], [1, "rgba(0,0,0,0)"]]);
	  ctx.beginPath(); ctx.ellipse(0, 0, sx, sy, 0, 0, TAU); ctx.fill();
	 }
	 ctx.restore();
	}
 }
 const glowR = r * (overcast ? 5.2 : 4.5), glowScale = isAnnular ? 0.48 : Math.max(0.15, 1 - obs * 0.85);
 ctx.fillStyle = radGrad(ctx, x, y, r * (overcast ? 0.2 : 0.6), x, y, glowR, [[0, nv ? `rgba(255,100,70,${0.95 * glowScale})` : `rgba(255,245,190,${0.95 * glowScale})`], [0.35, nv ? `rgba(255,70,50,${0.45 * glowScale})` : `rgba(255,210,110,${0.42 * glowScale})`], [1, "rgba(0,0,0,0)"]]);
 fillArc(ctx, x, y, glowR);
 if (!overcast) { ctx.fillStyle = nv ? "#ff7755" : (isAnnular ? "#ffe099" : "#fff7d6"); fillArc(ctx, x, y, r); }
 if (eclipsed && eqToEnu && camBasis) {
	const mRa = ec.moonRaJ2000 ?? moonObj?.raJ2000 ?? ec.moonRa, mDec = ec.moonDecJ2000 ?? moonObj?.decJ2000 ?? ec.moonDec;
	const moonEnu = this._eqToEnuVec(mRa, mDec, eqToEnu);
	const ang = sunEnu ? this._dirToScreenRad(sunEnu, moonEnu, camBasis, scale, { x, y }) : 0;
	const offPx = (ec.sepDeg / Math.max(0.01, ec.rSun)) * r, rM = r * (ec.rMoon / Math.max(0.01, ec.rSun));
	const mx = x + Math.cos(ang) * offPx, my = y + Math.sin(ang) * offPx;
	if (isTotal && !overcast) {
	 ctx.fillStyle = radGrad(ctx, mx, my, Math.max(1, rM - 1.5), mx, my, rM + 3.5, [[0, nv ? "rgba(255,60,40,0.9)" : "rgba(255,95,120,0.85)"], [1, "rgba(0,0,0,0)"]]);
	 fillArc(ctx, mx, my, rM + 3.5);
	}
	ctx.fillStyle = nv ? "#160303" : "#070b14"; fillArc(ctx, mx, my, rM);
	if (!isAnnular && obs >= 0.965 && obs < 0.999 && !overcast) {
	 const dAng = ang + Math.PI, gx = x + Math.cos(dAng) * r, gy = y + Math.sin(dAng) * r, flareR = r * (0.45 + 0.1 * Math.sin(nowMs * 0.008));
	 ctx.fillStyle = radGrad(ctx, gx, gy, 0.5, gx, gy, flareR, [[0, nv ? "rgba(255,95,70,0.98)" : "rgba(255,255,255,0.98)"], [0.35, nv ? "rgba(210,45,30,0.55)" : "rgba(255,235,170,0.55)"], [1, "rgba(0,0,0,0)"]]);
	 fillArc(ctx, gx, gy, flareR);
	}
 }
 const sCol = nv ? "#ff8866" : "#fde68a";
 const locSun = localizeObjectName({ kind: "sun", name: "Sun" });
 const sunLbl = eclipsed ? `${ec.isTotal ? localizeEventText("Total Solar Eclipse") : ec.isAnnular ? t("sky.annular_eclipse") : t("sky.sun_eclipsed", { sun: locSun, pct: Math.round(obs * 100) })}${overcast ? ` (${t("info.overcast").toLowerCase()})` : ""}` : (overcast ? t("sky.sun_overcast", { sun: locSun }) : locSun);
 this._emitLabel(ctx, labelQueue, { text: sunLbl, ax: x, ay: y, x: x + r + 6, y: y + 4, color: sCol, font: `600 11px ${getCanvasFontFamily()}`, priority: 100, foreground: true, target: sunObj ? { ...sunObj, kind: "sun" } : null });
 ctx.restore();
 }
 /** Draw Planet @param {*} ctx @param {*} p @param {*} pt @param {*} planetEnu @param {*} scale @param {*} lim @param {*} daylightNorm @param {*} cloudNorm @param {*} isLongExp @param {*} nv @param {*} jd @param {*} sunEnu @param {*} eqToEnu @param {*} camBasis @param {*} redTint @param {*} labelQueue */
 _drawPlanet(ctx, p, pt, planetEnu, scale, lim, daylightNorm, cloudNorm, isLongExp, nv, jd, sunEnu, eqToEnu, camBasis, redTint, labelQueue = null) {
 const n = parseInt((p.color || "#ffffff").slice(1), 16), pr = (n >> 16) & 255, pg = (n >> 8) & 255, pb = n & 255, col = (a = 1) => redTint(pr, pg, pb, a);
 const vis = smoothstep(-0.4, 0.8, (lim?.nelm ?? 6.2) + 0.4 - p.mag) * (1 - smoothstep(0.80, 0.98, cloudNorm)) * (1 - Math.pow(cloudNorm, 1.5) * 0.58) * (1 - smoothstep(0.25, 0.95, daylightNorm) * 0.65);
 if (vis < 0.015) return;
 const trueR = ((p.angDiamArcsec || 4) / 3600) * 0.5 * DEG * scale, eqB = isLongExp ? 1 : this.state.equipmentMode === "amateur" ? 0.65 : 0;
 const resolve = Math.max(0, Math.min(1, eqB * 0.55 + Math.max(0, Math.min(1, (30 - this.state.camera.fov) / 22)) * 0.85));
 const pointR = Math.max(2.2, Math.min(8.5, 4.4 - p.mag * 0.42)), discR = Math.max(2.8, Math.min(22, Math.max(trueR * 12, (2.2 + (p.angDiamArcsec || 5) * 0.12) * (0.4 + resolve * 1.15))));
 ctx.save();
 const haloR = (resolve < 0.25 ? pointR * 3.1 : discR * 2.4) * (1 - daylightNorm * 0.35);
 ctx.fillStyle = radGrad(ctx, pt.x, pt.y, 0.5, pt.x, pt.y, haloR, [[0, col(0.65 * vis)], [0.38, col(0.22 * vis)], [1, col(0)]]);
 fillArc(ctx, pt.x, pt.y, haloR);
 if (isLongExp && p.mag < 1.2) {
	const spGain = Math.max(0.25, Math.min(1, (1.2 - p.mag) / 3.2)), spLen = haloR * (1.25 + spGain * 0.75);
	ctx.save(); ctx.translate(pt.x, pt.y);
	for (let ray = 0; ray < 4; ray++) {
	 ctx.rotate(Math.PI * 0.5);
	 const g = ctx.createLinearGradient(0, 0, spLen, 0);
	 g.addColorStop(0, redTint(255, 250, 240, 0.58 * spGain * vis));
	 g.addColorStop(0.22, col(0.32 * spGain * vis));
	 g.addColorStop(1, col(0));
	 ctx.fillStyle = g;
	 ctx.beginPath(); ctx.moveTo(0, -1.8 * spGain); ctx.lineTo(spLen, 0); ctx.lineTo(0, 1.8 * spGain); ctx.closePath(); ctx.fill();
	 const w = ctx.createLinearGradient(0, 0, spLen * 0.75, 0);
	 w.addColorStop(0, col(0.22 * spGain * vis)); w.addColorStop(1, col(0));
	 ctx.fillStyle = w;
	 ctx.beginPath(); ctx.moveTo(0, -4.2 * spGain); ctx.lineTo(spLen * 0.75, 0); ctx.lineTo(0, 4.2 * spGain); ctx.closePath(); ctx.fill();
	}
	ctx.restore();
 }
 if (resolve < 0.25) {
	ctx.fillStyle = radGrad(ctx, pt.x, pt.y, 0, pt.x, pt.y, pointR, [[0, redTint(255, 250, 240, vis)], [0.55, col(vis * 0.92)], [1, col(0)]]);
	fillArc(ctx, pt.x, pt.y, pointR);
 } else {
	const sunAng = this._dirToScreenRad(planetEnu, sunEnu, camBasis, scale, pt);
	const poleAng = Number.isFinite(p.polePaDeg) && eqToEnu && camBasis
	 ? this._skyPaToScreenRad(p.ra, p.dec, p.polePaDeg, eqToEnu, camBasis, scale, pt)
	 : -Math.PI * 0.5 - 0.35;
	const eqAng = poleAng + Math.PI * 0.5;
	const tiltDeg = Number.isFinite(p.ringTiltDeg) ? p.ringTiltDeg : -15;
	const ringRy = Math.max(discR * 0.10, discR * 2.25 * Math.abs(Math.sin(tiltDeg * DEG)));
	const drawRings = (front) => {
	 if (p.name !== "Saturn" || resolve < 0.35) return;
	 const northFacing = tiltDeg >= 0;
	 const a0 = front ? (northFacing ? 0 : Math.PI) : (northFacing ? Math.PI : 0);
	 const a1 = front ? (northFacing ? Math.PI : TAU) : (northFacing ? TAU : Math.PI);
	 ctx.save(); ctx.translate(pt.x, pt.y); ctx.rotate(eqAng); ctx.globalAlpha = vis * resolve;
	 ctx.strokeStyle = nv ? "rgba(255,115,95,0.75)" : "rgba(232,208,148,0.82)"; ctx.lineWidth = Math.max(1.1, discR * 0.28);
	 ctx.beginPath(); ctx.ellipse(0, 0, discR * 2.25, ringRy, 0, a0, a1); ctx.stroke();
	 ctx.strokeStyle = nv ? "rgba(90,20,20,0.45)" : "rgba(18,20,30,0.45)"; ctx.lineWidth = Math.max(0.6, discR * 0.06);
	 ctx.beginPath(); ctx.ellipse(0, 0, discR * 1.92, ringRy * 0.85, 0, a0, a1); ctx.stroke();
	 ctx.restore();
	};
	drawRings(false);
	ctx.save(); ctx.beginPath(); ctx.arc(pt.x, pt.y, discR, 0, TAU); ctx.clip();
	ctx.fillStyle = radGrad(ctx, pt.x + Math.cos(sunAng) * discR * 0.28, pt.y + Math.sin(sunAng) * discR * 0.28, discR * 0.08, pt.x, pt.y, discR, [[0, col(vis)], [0.75, col(vis * 0.82)], [1, redTint(Math.round(pr * 0.45), Math.round(pg * 0.45), Math.round(pb * 0.45), vis * 0.9)]]);
	ctx.fillRect(pt.x - discR, pt.y - discR, discR * 2, discR * 2);
	if (p.name === "Jupiter" && resolve >= 0.4) {
	 ctx.save(); ctx.translate(pt.x, pt.y); ctx.rotate(eqAng);
	 ctx.fillStyle = redTint(175, 118, 82, vis * 0.48 * resolve);
	 for (const off of [-0.32, 0.14, 0.48]) ctx.fillRect(-discR * 1.1, discR * off - discR * 0.08, discR * 2.2, discR * 0.14);
	 ctx.restore();
	} else if (p.name === "Mars" && resolve >= 0.55) {
	 ctx.save(); ctx.translate(pt.x, pt.y); ctx.rotate(eqAng);
	 ctx.fillStyle = redTint(245, 248, 255, vis * 0.65 * resolve);
	 ctx.beginPath(); ctx.ellipse(0, -discR * 0.78, discR * 0.3, discR * 0.14, 0, 0, TAU); ctx.fill();
	 ctx.restore();
	}
	if (Number.isFinite(p.phaseDeg) && p.phaseDeg > 18) {
	 const illum = Math.max(0.04, Math.min(0.98, (1 + Math.cos(p.phaseDeg * DEG)) * 0.5));
	 ctx.save(); ctx.translate(pt.x, pt.y); ctx.rotate(sunAng);
	 ctx.fillStyle = nv ? `rgba(28,4,4,${(0.86 * vis * resolve).toFixed(2)})` : `rgba(6,10,20,${(0.86 * vis * resolve).toFixed(2)})`;
	 ctx.beginPath(); ctx.arc(0, 0, discR + 1, Math.PI * 0.5, -Math.PI * 0.5, false);
	 ctx.ellipse(0, 0, Math.abs(2 * illum - 1) * discR, discR + 1, 0, -Math.PI * 0.5, Math.PI * 0.5, illum >= 0.5);
	 ctx.closePath(); ctx.fill(); ctx.restore();
	}
	ctx.restore();
	drawRings(true);
	if (p.name === "Jupiter" && resolve >= 0.45) {
	 const days = (jd || 2461000) - 2451545.0;
	 ctx.fillStyle = redTint(245, 240, 215, vis * 0.78 * resolve);
	 for (const [rj, per, ph0] of [[5.9, 1.769, 0.4], [9.4, 3.551, 1.9], [15.0, 7.155, 3.6], [26.3, 16.689, 5.1]]) {
	  const orbPhase = (days / per) * TAU + ph0, xOff = Math.sin(orbPhase) * discR * (rj / 6.5);
	  if (Math.abs(xOff) < discR * 0.98 && Math.cos(orbPhase) < 0) continue;
	  fillArc(ctx, pt.x + Math.cos(eqAng) * xOff, pt.y + Math.sin(eqAng) * xOff, 1.15);
	 }
	}
 }
 const lblOff = Math.max(pointR, resolve >= 0.25 ? discR : pointR) + 5;
 const pCol = redTint(255, 232, 175, Math.max(0.28, vis * 0.94));
 this._emitLabel(ctx, labelQueue, { text: localizeObjectName(p), ax: pt.x, ay: pt.y, x: pt.x + lblOff, y: pt.y + 4, color: pCol, font: `600 11px ${getCanvasFontFamily()}`, priority: 86 - Math.max(-4, p.mag), foreground: true, target: { ...p, kind: "planet" } });
 ctx.restore();
 }
 /** Stroke Curve @param {*} ctx @param {*} start @param {*} end @param {*} step @param {*} ptFn @param {*} maxJumpRatio */
 _strokeCurve(ctx, start, end, step, ptFn, maxJumpRatio = 0.4) {
 ctx.beginPath();
 let prev = null;
 for (let v = start; v <= end + 1e-6; v += step) {
	const pt = ptFn(v);
	if (!pt || (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) > this.width * maxJumpRatio)) {
	prev = pt; if (pt) ctx.moveTo(pt.x, pt.y); continue;
	}
	if (!prev) ctx.moveTo(pt.x, pt.y); else ctx.lineTo(pt.x, pt.y);
	prev = pt;
 }
 ctx.stroke();
 }
 /** Draw Horizon @param {*} ctx @param {*} camBasis @param {*} scale @param {*} horizonOn @param {*} redTint */
 _drawHorizon(ctx, camBasis, scale, horizonOn, redTint) {
 ctx.save(); ctx.strokeStyle = horizonOn ? redTint(90, 165, 255, 0.55) : redTint(120, 160, 210, 0.25); ctx.lineWidth = horizonOn ? 1.5 : 1.0;
 if (!horizonOn) ctx.setLineDash([5, 6]);
 this._strokeCurve(ctx, 0, 360, 3, (az) => this._projectAltAz(0, az, camBasis, scale), 0.5);
 ctx.setLineDash([]); ctx.font = `700 11px ${getCanvasFontFamily()}`; ctx.textAlign = "center";
 for (const [az, label] of [[0, "N"], [45, "NE"], [90, "E"], [135, "SE"], [180, "S"], [225, "SW"], [270, "W"], [315, "NW"]]) {
	const pt = this._projectAltAz(1.8, az, camBasis, scale);
	if (!pt || pt.x < 12 || pt.x > this.width - 12 || pt.y < 12 || pt.y > this.height - 12) continue;
	const locCard = localizeCardinal(label);
	ctx.fillStyle = label.length === 1 ? redTint(125, 211, 252, 0.9) : redTint(148, 163, 184, 0.72); ctx.fillText(locCard, pt.x, pt.y);
 }
 ctx.restore();
 }
 /** Draw Alt Az Grid @param {*} ctx @param {*} camBasis @param {*} scale @param {*} redTint @returns {*} */
 _drawAltAzGrid(ctx, camBasis, scale, redTint) {
 ctx.save(); ctx.strokeStyle = redTint(100, 190, 255, 0.16); ctx.lineWidth = 0.8;
 for (let alt = -60; alt <= 75; alt += 15) this._strokeCurve(ctx, 0, 360, 5, (az) => this._projectAltAz(alt, az, camBasis, scale));
 for (let az = 0; az < 360; az += 30) this._strokeCurve(ctx, -75, 90, 5, (alt) => this._projectAltAz(alt, az, camBasis, scale));
 ctx.restore();
 }
 /** Draw Eq Grid @param {*} ctx @param {*} eqToEnu @param {*} camBasis @param {*} scale @param {*} redTint @returns {*} */
 _drawEqGrid(ctx, eqToEnu, camBasis, scale, redTint) {
 ctx.save(); ctx.strokeStyle = redTint(180, 140, 255, 0.14); ctx.lineWidth = 0.8;
 const pEq = (ra, dec) => this._projectVecEnu(this._eqToEnuVec(ra, dec, eqToEnu), camBasis, scale);
 for (let dec = -60; dec <= 60; dec += 30) this._strokeCurve(ctx, 0, 24, 0.4, (ra) => pEq(ra, dec));
 for (let ra = 0; ra < 24; ra += 2) this._strokeCurve(ctx, -80, 80, 5, (dec) => pEq(ra, dec));
 ctx.restore();
 }
 /** Draw Great Circle @param {*} ctx @param {*} eqToEnu @param {*} camBasis @param {*} scale @param {*} fn @param {*} strokeStyle @param {*} dash @returns {*} */
 _drawGreatCircle(ctx, eqToEnu, camBasis, scale, fn, strokeStyle, dash) {
 ctx.save(); ctx.strokeStyle = strokeStyle; ctx.lineWidth = 1.1; ctx.setLineDash(dash);
 this._strokeCurve(ctx, 0, 90, 1, (i) => { const { ra, dec } = fn(i / 90); return this._projectVecEnu(this._eqToEnuVec(ra, dec, eqToEnu), camBasis, scale); });
 ctx.restore();
 }
 /** Draw Pinned Markers @param {*} ctx @param {*} snapshot @param {*} eqToEnu @param {*} camBasis @param {*} scale @param {*} redTint @param {*} labelQueue */
 _drawPinnedMarkers(ctx, snapshot, eqToEnu, camBasis, scale, redTint, labelQueue = null) {
 const pins = this.state.pinnedObjects || [];
 ctx.save(); ctx.font = `600 10px ${getCanvasFontFamily()}`; ctx.textAlign = "left";
 for (const pin of pins) {
	const pos = this._resolveObjEq(pin, snapshot) || pin;
	if (!Number.isFinite(pos.ra) || !Number.isFinite(pos.dec)) continue;
	const enu = this._eqToEnuVec(pos.ra, pos.dec, eqToEnu), pt = this._projectVecEnu(enu, camBasis, scale);
	if (!pt || pt.x < -30 || pt.x > this.width + 30 || pt.y < -30 || pt.y > this.height + 30) continue;
	const below = this.state.toggles.horizon && enu[2] < 0, col = redTint(34, 211, 238, below ? 0.65 : 0.95), r = 8;
	ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1.6; ctx.setLineDash(below ? [3, 3] : []);
	ctx.beginPath(); ctx.moveTo(pt.x, pt.y - r); ctx.lineTo(pt.x + r, pt.y); ctx.lineTo(pt.x, pt.y + r); ctx.lineTo(pt.x - r, pt.y); ctx.closePath(); ctx.stroke();
	ctx.setLineDash([]); fillArc(ctx, pt.x, pt.y, 2);
	const pName = pin.kind === "constellation" ? localizeConstellationName(pin) : pin.kind === "event" ? localizeEventText(pin.name || "") : (localizeObjectName(pin) || pin.name);
	if (Array.isArray(labelQueue)) { for (let qi = labelQueue.length - 1; qi >= 0; qi--) if (Math.hypot(labelQueue[qi].ax - pt.x, labelQueue[qi].ay - pt.y) < 4) labelQueue.splice(qi, 1); }
	this._emitLabel(ctx, labelQueue, { text: below ? `${pName} (${t("ui.below_short")})` : pName, ax: pt.x, ay: pt.y, x: pt.x + r + 5, y: pt.y + 3, color: col, font: `600 10px ${getCanvasFontFamily()}`, priority: 89, foreground: true, target: pin });
 }
 ctx.restore();
 }
 /** Draw Map Events @param {*} ctx @param {*} snapshot @param {*} eqToEnu @param {*} camBasis @param {*} scale @param {*} lim @param {*} daylightNorm @param {*} bortleNorm @param {*} cloudNorm @param {*} nowMs @param {*} redTint @param {*} labelQueue */
 _drawMapEvents(ctx, snapshot, eqToEnu, camBasis, scale, lim, daylightNorm, bortleNorm, cloudNorm, nowMs, redTint, labelQueue = null) {
 const events = snapshot.mapEvents || [], animate = Boolean(this.state.toggles.eventAnimations), nv = Boolean(this.state.toggles.nightVision);
 const selectedId = this.state.selectedObject?.kind === "event" ? this.state.selectedObject.id : null;
 const hasSolarEc = Boolean(snapshot.solarEclipse?.isEclipsed) || events.some((e) => e.eventType === "solar_eclipse" && e.visible && e.activeNow && e.visibleLocally);
 const hasLunarEc = Boolean(snapshot.lunarEclipse?.isEclipsed) || events.some((e) => e.eventType === "lunar_eclipse" && e.visible && e.activeNow && e.visibleLocally !== false);
 ctx.save();
 for (const ev of events) {
	const isSelected = selectedId && selectedId === ev.id;
	if ((!ev.visible || !ev.activeNow) && !isSelected) continue;
	if (!isSelected && ev.eventType === "moon_phase" && ((hasSolarEc && /new\s+moon/i.test(ev.name || "")) || (hasLunarEc && /full\s+moon/i.test(ev.name || "")))) continue;
	const pos = this._resolveObjEq(ev, snapshot);
	if (!pos || !Number.isFinite(pos.ra) || !Number.isFinite(pos.dec)) continue;
	const enu = this._eqToEnuVec(pos.ra, pos.dec, eqToEnu);
	if (this.state.toggles.horizon && enu[2] < -0.04 && !isSelected) continue;
	const pt = this._projectVecEnu(enu, camBasis, scale);
	if (!pt || pt.x < -80 || pt.x > this.width + 80 || pt.y < -80 || pt.y > this.height + 80) continue;
	if (ev.eventType === "meteor_shower") {
	const fade = Math.max(0.25, (1 - daylightNorm * 0.8) * (1 - cloudNorm * 0.8) * (1 - bortleNorm * 0.35)), pulse = animate ? 0.85 + 0.15 * Math.sin(nowMs * 0.004) : 1;
	ctx.strokeStyle = redTint(250, 204, 21, 0.85 * fade * pulse); ctx.lineWidth = 1.4;
	for (let a = 0; a < 8; a++) {
	 const ang = (a * Math.PI) / 4, r2 = a % 2 === 0 ? 11 : 7;
	 ctx.beginPath(); ctx.moveTo(pt.x + Math.cos(ang) * 4, pt.y + Math.sin(ang) * 4); ctx.lineTo(pt.x + Math.cos(ang) * r2, pt.y + Math.sin(ang) * r2); ctx.stroke();
	}
	this._emitLabel(ctx, labelQueue, { text: `${nv ? "✦" : "☄"} ${localizeEventText(ev.shortName || ev.name)} (ZHR ${ev.zhr || "?"})`, ax: pt.x, ay: pt.y, x: pt.x + 14, y: pt.y + 3, color: redTint(253, 224, 71, 0.92 * fade), font: `600 10px ${getCanvasFontFamily()}`, priority: 91, foreground: true, target: ev });
	if (animate && daylightNorm < 0.55 && cloudNorm < 0.96) {
	 const pProx = ev.peakProximity ?? 1, streakCount = Math.max(2, Math.min(12, Math.round(((ev.zhr || 30) / 10) * pProx))), tSec = nowMs * 0.001;
	 for (let i = 0; i < streakCount; i++) {
	 const period = 2.6 + (i % 4) * 0.65, phase = ((tSec + i * 1.37) % period) / period;
	 if (phase > 0.72) continue;
	 const normP = phase / 0.72, ang = (i * 137.5 + Math.floor((tSec + i * 1.37) / period) * 53) * DEG, startR = 16 + normP * 110, tailR = Math.max(12, startR - (24 + normP * 26));
	 ctx.strokeStyle = redTint(255, 245, 200, Math.sin(normP * Math.PI) * 0.85 * fade * (0.45 + 0.55 * pProx)); ctx.lineWidth = 1.5;
	 ctx.beginPath(); ctx.moveTo(pt.x + Math.cos(ang) * tailR, pt.y + Math.sin(ang) * tailR); ctx.lineTo(pt.x + Math.cos(ang) * startR, pt.y + Math.sin(ang) * startR); ctx.stroke();
	 }
	}
	} else if (ev.eventType === "solar_eclipse") {
	if (ev.visibleLocally) {
	 const sunR = Math.max(14, this._sunRadiusPx(snapshot.sun, scale) * 1.15);
	 ctx.strokeStyle = redTint(251, 146, 60, animate ? 0.5 + 0.25 * Math.sin(nowMs * 0.004) : 0.65); ctx.lineWidth = 1.6; strokeArc(ctx, pt.x, pt.y, sunR * 1.35);
	 this._emitLabel(ctx, labelQueue, { text: `${nv ? "●" : "🌑"} ${localizeEventText(ev.name)}`, ax: pt.x, ay: pt.y, x: pt.x + sunR + 10, y: pt.y - 10, color: redTint(253, 186, 116, 0.95), font: `600 10px ${getCanvasFontFamily()}`, priority: 95, foreground: true, target: ev });
	}
	} else if (ev.eventType === "lunar_eclipse") {
	if (ev.visibleLocally !== false) {
	 const moonR = Math.max(12, this._moonRadiusPx(snapshot.moon, scale)), isPen = ev.lunarPhase === "penumbral";
	 ctx.strokeStyle = isPen ? redTint(203, 213, 225, animate ? 0.45 + 0.2 * Math.sin(nowMs * 0.004) : 0.55) : redTint(239, 68, 68, animate ? 0.55 + 0.25 * Math.sin(nowMs * 0.004) : 0.72);
	 ctx.lineWidth = 1.6; strokeArc(ctx, pt.x, pt.y, moonR * 1.4);
	 this._emitLabel(ctx, labelQueue, { text: `${nv ? (isPen ? "○" : "◉") : (isPen ? "🌕" : "🩸")} ${localizeEventText(ev.name)}`, ax: pt.x, ay: pt.y, x: pt.x + moonR * 1.4 + 6, y: pt.y - 10, color: isPen ? redTint(226, 232, 240, 0.92) : redTint(252, 165, 165, 0.95), font: `600 10px ${getCanvasFontFamily()}`, priority: 95, foreground: true, target: ev });
	}
	} else if (ev.eventType === "moon_phase") {
	const pulseR = animate ? 19 + Math.sin(nowMs * 0.004) * 3 : 19;
	ctx.strokeStyle = redTint(147, 197, 253, 0.72); ctx.lineWidth = 1.4; strokeArc(ctx, pt.x, pt.y, pulseR);
	this._emitLabel(ctx, labelQueue, { text: localizeEventText(ev.name), ax: pt.x, ay: pt.y, x: pt.x + pulseR + 4, y: pt.y - 8, color: redTint(191, 219, 254, 0.92), font: `600 10px ${getCanvasFontFamily()}`, priority: 90, foreground: true, target: ev });
	} else if (ev.eventType === "comet") {
	const isLE = this.state.equipmentMode === "long_exposure", eqScale = isLE ? 1.7 : this.state.equipmentMode === "amateur" ? 1 : 0.55;
	const cMag = Number.isFinite(ev.mag) ? ev.mag : pos.mag ?? 10, contrast = Math.max(0.28, Math.min(1.2, 0.35 + ((lim?.nelm ?? 8) + 0.4 - cMag) * 0.18));
	const tailAng = this._skyPaToScreenRad(pos.ra, pos.dec, Number.isFinite(pos.tailPaDeg) ? pos.tailPaDeg : 45, eqToEnu, camBasis, scale, pt);
	const fade = Math.max(0.24, (1 - daylightNorm * 0.85) * (1 - cloudNorm * 0.85) * (1 - bortleNorm * 0.25)) * contrast;
	const tailLen = Math.max(18, 36 * eqScale * (animate ? 0.88 + 0.12 * Math.sin(nowMs * 0.004 + pos.ra) : 1)), markR = animate ? 13 + Math.sin(nowMs * 0.004) * 1.6 : 13;
	ctx.save(); ctx.strokeStyle = redTint(94, 234, 212, Math.min(0.95, 0.55 + fade * 0.35)); ctx.lineWidth = 1.25; ctx.setLineDash([4, 3]);
	strokeArc(ctx, pt.x, pt.y, markR); ctx.setLineDash([]); ctx.restore();
	ctx.save(); ctx.translate(pt.x, pt.y); ctx.rotate(tailAng);
	const ion = ctx.createLinearGradient(0, 0, tailLen, 0);
	ion.addColorStop(0, redTint(110, 235, 255, Math.min(0.85, 0.65 * fade))); ion.addColorStop(1, redTint(90, 180, 255, 0));
	ctx.fillStyle = ion; ctx.beginPath(); ctx.moveTo(0, -2.5 * eqScale); ctx.lineTo(tailLen, -5.2 * eqScale); ctx.lineTo(tailLen, 3.2 * eqScale); ctx.lineTo(0, 2.5 * eqScale); ctx.closePath(); ctx.fill();
	const dust = ctx.createLinearGradient(0, 0, tailLen * 0.78, tailLen * 0.16);
	dust.addColorStop(0, redTint(255, 228, 175, Math.min(0.7, 0.42 * fade))); dust.addColorStop(1, redTint(255, 210, 140, 0));
	ctx.fillStyle = dust; ctx.beginPath(); ctx.moveTo(0, 0); ctx.quadraticCurveTo(tailLen * 0.45, tailLen * 0.05, tailLen * 0.78, tailLen * 0.22); ctx.lineTo(tailLen * 0.68, tailLen * 0.04); ctx.closePath(); ctx.fill();
	if (animate && daylightNorm < 0.55 && cloudNorm < 0.96) {
	 for (let i = 0; i < 6; i++) {
	 const pPhase = (nowMs * 0.00055 + i * 0.17) % 1;
	 ctx.fillStyle = redTint(180, 250, 255, Math.sin(pPhase * Math.PI) * 0.75 * fade);
	 ctx.fillRect(pPhase * tailLen * 0.92, Math.sin(i * 2.1 + pPhase * 4) * (2.5 * pPhase * eqScale), 1.6, 1.6);
	 }
	}
	ctx.restore();
	const comaR = Math.max(5, 7.5 * eqScale);
	ctx.fillStyle = radGrad(ctx, pt.x, pt.y, 1, pt.x, pt.y, comaR, [[0, redTint(235, 255, 250, Math.min(1, 0.95 * fade))], [0.45, redTint(95, 240, 200, Math.min(0.75, 0.52 * fade))], [1, redTint(70, 210, 190, 0)]]);
	fillArc(ctx, pt.x, pt.y, comaR);
	this._emitLabel(ctx, labelQueue, { text: `${nv ? "✦" : "☄"} ${ev.designation || localizeEventText(ev.name)}`, ax: pt.x, ay: pt.y, x: pt.x + markR + 4, y: pt.y - 6, color: redTint(165, 243, 252, Math.max(0.45, Math.min(0.95, 0.75 * fade))), font: `600 10px ${getCanvasFontFamily()}`, priority: 93, foreground: true, target: ev });
	} else {
	const pulseR = animate ? 15 + Math.sin(nowMs * 0.0035) * 2.5 : 15;
	ctx.strokeStyle = redTint(250, 204, 21, 0.72); ctx.lineWidth = 1.3; strokeArc(ctx, pt.x, pt.y, pulseR);
	this._emitLabel(ctx, labelQueue, { text: localizeEventText(ev.name), ax: pt.x, ay: pt.y, x: pt.x + pulseR + 4, y: pt.y - 6, color: redTint(253, 224, 71, 0.92), font: `600 10px ${getCanvasFontFamily()}`, priority: 92, foreground: true, target: ev });
	}
 }
 ctx.restore();
 }
 /** Draw Bracket @param {*} ctx @param {*} obj @param {*} eqToEnu @param {*} camBasis @param {*} scale @param {*} color @param {*} pulse @param {*} nowMs @returns {*} */
 _drawBracket(ctx, obj, eqToEnu, camBasis, scale, color, pulse, nowMs = 0) {
 const pt = this._projectVecEnu(this._eqToEnuVec(obj.ra, obj.dec, eqToEnu), camBasis, scale);
 if (!pt) return;
 const r = pulse ? 16 + Math.sin(nowMs * 0.005) * 3 : 14, s = 5;
 ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = 1.8;
 for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
	ctx.beginPath(); ctx.moveTo(pt.x + dx * r, pt.y + dy * (r - s)); ctx.lineTo(pt.x + dx * r, pt.y + dy * r); ctx.lineTo(pt.x + dx * (r - s), pt.y + dy * r); ctx.stroke();
 }
 ctx.restore();
 }
 /** Point To Seg Dist @param {*} px @param {*} py @param {*} x1 @param {*} y1 @param {*} x2 @param {*} y2 @returns {*} */
 _pointToSegDist(px, py, x1, y1, x2, y2) {
 const dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
 if (len2 < 1e-6) return Math.hypot(px - x1, py - y1);
 const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
 return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
 }
 /** Hit Test @param {*} px @param {*} py @param {*} snapshot */
 hitTest(px, py, snapshot) {
 const st = this.state, jd = julianDate(snapshot.date), eqToEnu = buildEqToEnuMatrix(lastHours(jd, st.location.lon), st.location.lat, undefined, snapshot.date);
 const camBasis = buildEnuToCamMatrix(st.camera.az, st.camera.alt), scale = this._stereographicScale();
 const lim = snapshot.limiting || {};
 const nelm = lim.nelm ?? 6.2;
 const cloudNorm = st.toggles.weather ? Math.min(1, (st.weather?.cloudCoverPct ?? 0) / 100) : 0;
 const daylightNorm = st.toggles.daylight ? (lim.daylightFactor ?? 0) : 0;
 const overcastFade = 1 - smoothstep(0.80, 0.98, cloudNorm);
 const dsoEnvFade = (1 - smoothstep(0.15, 0.45, daylightNorm)) * (1 - smoothstep(0.72, 0.96, cloudNorm));
 const constFade = (1 - smoothstep(0.20, 0.85, daylightNorm)) * (1 - smoothstep(0.65, 0.96, cloudNorm));
 const isLongExp = st.equipmentMode === "long_exposure";
 let best = null, bestDist = Infinity;
 const consider = (obj, dist, hitR, bias = 0) => {
	if (dist <= hitR && dist - bias < bestDist) {
	bestDist = dist - bias;
	best = obj;
	}
 };
 if (st.toggles.pinnedMarkers && st.pinnedObjects?.length) {
	for (const pin of st.pinnedObjects) {
	const pos = this._resolveObjEq(pin, snapshot) || pin;
	if (!Number.isFinite(pos.ra) || !Number.isFinite(pos.dec)) continue;
	const pt = this._projectVecEnu(this._eqToEnuVec(pos.ra, pos.dec, eqToEnu), camBasis, scale);
	if (pt) consider(pin, Math.hypot(pt.x - px, pt.y - py), 28, 10);
	}
 }
 if (st.toggles.events && snapshot.mapEvents?.length) {
	const hasSolarEc = Boolean(snapshot.solarEclipse?.isEclipsed) || snapshot.mapEvents.some((e) => e.eventType === "solar_eclipse" && e.visible && e.activeNow && e.visibleLocally);
	const hasLunarEc = Boolean(snapshot.lunarEclipse?.isEclipsed) || snapshot.mapEvents.some((e) => e.eventType === "lunar_eclipse" && e.visible && e.activeNow && e.visibleLocally !== false);
	for (const ev of snapshot.mapEvents) {
	if (!ev.visible || !ev.activeNow) continue;
	if (ev.eventType === "solar_eclipse" && !ev.visibleLocally) continue;
	if (ev.eventType === "lunar_eclipse" && ev.visibleLocally === false) continue;
	if (ev.eventType === "moon_phase" && ((hasSolarEc && /new\s+moon/i.test(ev.name || "")) || (hasLunarEc && /full\s+moon/i.test(ev.name || "")))) continue;
	const pos = this._resolveObjEq(ev, snapshot);
	if (!pos || !Number.isFinite(pos.ra) || !Number.isFinite(pos.dec)) continue;
	const enu = this._eqToEnuVec(pos.ra, pos.dec, eqToEnu);
	if (st.toggles.horizon && enu[2] < -0.04) continue;
	const pt = this._projectVecEnu(enu, camBasis, scale);
	if (pt) consider(ev, Math.hypot(pt.x - px, pt.y - py), 28, 6);
	}
 }
 if (st.toggles.sun && snapshot.sun) {
	const sunEq = this._sunEqJ2000(snapshot);
	const enu = this._eqToEnuVec(sunEq.ra, sunEq.dec, eqToEnu);
	if (!st.toggles.horizon || enu[2] >= -0.02) {
	const pt = this._projectVecEnu(enu, camBasis, scale);
	if (pt) {
	 const sunR = this._sunRadiusPx(snapshot.sun, scale);
	 consider({ ...snapshot.sun, kind: "sun" }, Math.hypot(pt.x - px, pt.y - py), Math.max(28, sunR + 6), 8);
	}
	}
 }
 if (overcastFade > 0.01) {
	if (st.toggles.moon && snapshot.moon) {
	const enu = this._eqToEnuVec(snapshot.moon.raJ2000 ?? snapshot.moon.ra, snapshot.moon.decJ2000 ?? snapshot.moon.dec, eqToEnu);
	if (!st.toggles.horizon || enu[2] >= -0.02) {
	 const pt = this._projectVecEnu(enu, camBasis, scale);
	 if (pt) {
	 const moonR = this._moonRadiusPx(snapshot.moon, scale);
	 consider({ ...snapshot.moon, kind: "moon" }, Math.hypot(pt.x - px, pt.y - py), Math.max(28, moonR + 6), 8);
	 }
	}
	}
	if (st.toggles.planets && snapshot.planets) {
	const eqB = isLongExp ? 1 : st.equipmentMode === "amateur" ? 0.65 : 0;
	const resolve = Math.max(0, Math.min(1, eqB * 0.55 + Math.max(0, Math.min(1, (30 - st.camera.fov) / 22)) * 0.85));
	for (const p of snapshot.planets) {
	 if (p.mag > nelm + 0.4) continue;
	 const enu = this._eqToEnuVec(p.ra, p.dec, eqToEnu);
	 if (st.toggles.horizon && enu[2] < -0.02) continue;
	 const pt = this._projectVecEnu(enu, camBasis, scale);
	 if (!pt) continue;
	 const trueR = ((p.angDiamArcsec || 4) / 3600) * 0.5 * DEG * scale;
	 const discR = Math.max(2.8, Math.min(22, Math.max(trueR * 12, (2.2 + (p.angDiamArcsec || 5) * 0.12) * (0.4 + resolve * 1.15))));
	 const hitR = Math.max(28, p.name === "Saturn" && resolve >= 0.35 ? discR * 2.25 + 4 : discR + 8);
	 consider({ ...p, kind: "planet" }, Math.hypot(pt.x - px, pt.y - py), hitR, 5);
	}
	}
	if (st.toggles.dsos && snapshot.dsos && dsoEnvFade > 0.01) {
	for (const d of snapshot.dsos) {
	 const dMag = d.mag ?? 9.5;
	 if (dMag > nelm + 0.3) continue;
	 const dsoAlpha = smoothstep(-0.3, 1.8, nelm - dMag) * 0.92 * dsoEnvFade * (1 - Math.pow(cloudNorm, 1.5) * 0.5);
	 if (dsoAlpha < 0.01) continue;
	 const enu = this._eqToEnuVec(d.ra, d.dec, eqToEnu);
	 if (st.toggles.horizon && enu[2] < -0.02) continue;
	 const pt = this._projectVecEnu(enu, camBasis, scale);
	 if (!pt) continue;
	 const rMaj = Math.max(4, Math.min(isLongExp ? 48 : 14, (((d.sizeArcmin || 10) * 0.5) / 60) * (scale * DEG)));
	 const hitR = Math.max(28, isLongExp ? rMaj * 1.25 : rMaj + 8);
	 consider(d, Math.hypot(pt.x - px, pt.y - py), hitR, 0);
	}
	}
	for (const s of this.starDataCpu) {
	if (s.mag > nelm + 0.5) break;
	const enu = this._eqToEnuVec(s.ra, s.dec, eqToEnu);
	if (st.toggles.horizon && enu[2] < -0.02) continue;
	const pt = this._projectVecEnu(enu, camBasis, scale);
	if (pt) consider(s, Math.hypot(pt.x - px, pt.y - py), 28, 0);
	}
 }
 if (best) return best;
 // 2. Clickable rendered sky labels (stars, planets, DSOs, Sun, Moon, events, pins)
 if (this._lastPlacedLabels?.length) {
	let bestLbl = null;
	for (const lb of this._lastPlacedLabels) {
	if (px >= lb.x && px <= lb.x + lb.w && py >= lb.y && py <= lb.y + lb.h) {
	 if (!bestLbl || lb.priority > bestLbl.priority) bestLbl = lb;
	}
	}
	if (bestLbl?.target) return bestLbl.target;
 }
 // 3. Clickable constellation uppercase name labels
 if (st.toggles.constellations && st.toggles.constellationLabels && constFade > 0.01 && this._lastConstLabels?.length) {
	for (const lb of this._lastConstLabels) {
	if (px >= lb.x && px <= lb.x + lb.w && py >= lb.y && py <= lb.y + lb.h) {
	 return lb.target;
	}
	}
 }
 // 4. Clickable constellation stick-figure lines (point-to-segment distance)
 if (st.toggles.constellations && snapshot.constellations?.length && constFade > 0.01) {
	let bestConst = null, bestSegDist = 14;
	for (const c of snapshot.constellations) {
	if (!c._segVecs) c._segVecs = c.lines.map((seg) => seg.map(([ra, dec]) => eqToVec3(ra, dec)));
	for (const seg of c._segVecs) {
	 let prev = null;
	 for (const [ex, ey, ez] of seg) {
	 const enu = this._vecToEnu(ex, ey, ez, eqToEnu, this._tmpEnu);
	 if (st.toggles.horizon && enu[2] < -0.05) { prev = null; continue; }
	 const pt = this._projectVecEnu(enu, camBasis, scale);
	 if (!pt || (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) > this.width * 0.6)) { prev = pt; continue; }
	 if (prev) {
		const d = this._pointToSegDist(px, py, prev.x, prev.y, pt.x, pt.y);
		if (d < bestSegDist) { bestSegDist = d; bestConst = c; }
	 }
	 prev = pt;
	 }
	}
	}
	if (bestConst) return { ...bestConst, kind: "constellation", type: "Constellation" };
 }
 return null;
 }
}
