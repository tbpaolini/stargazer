/**
 * Dual-Layer Inside-the-Sphere Planetarium Renderer:
 *   Layer 1: WebGL2 GPU Starfield + Rayleigh/Bortle/Cloud Atmosphere Shader
 *            (with automatic 2D Canvas starfield fallback)
 *   Layer 2: 2D Canvas HUD (Milky Way, 88 Constellations, DSOs, Sun, Moon phase,
 *            Planets, Grids, Horizon Silhouette, FOV Reticle, Selection Brackets)
 */

import {
  julianDate,
  lmst,
  equatorialToHorizontal,
  horizontalToEquatorial,
  eclipticToEquatorial,
  galacticToEquatorial,
  bvToRgb,
  effectiveLimitingMag
} from "./astro.js";
import { resolveEventPosition } from "./events_engine.js";

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

function eqToVec3(raHours, decDeg) {
  const ra = raHours * 15 * DEG;
  const dec = decDeg * DEG;
  const cd = Math.cos(dec);
  return [cd * Math.cos(ra), cd * Math.sin(ra), Math.sin(dec)];
}

/** Build 3x3 column-major matrix transforming J2000 eq xyz -> ENU (East, North, Up). */
function buildEqToEnuMatrix(lmstHours, latDeg) {
  const L = lmstHours * 15 * DEG;
  const phi = latDeg * DEG;
  const cL = Math.cos(L), sL = Math.sin(L);
  const cP = Math.cos(phi), sP = Math.sin(phi);

  // Row 0 (East):  [-sL,      cL,     0 ]
  // Row 1 (North): [-sP*cL,  -sP*sL,  cP]
  // Row 2 (Up):    [ cP*cL,   cP*sL,  sP]
  return new Float32Array([
    -sL, -sP * cL, cP * cL,
     cL, -sP * sL, cP * sL,
      0,       cP,      sP
  ]);
}

function buildEnuToCamMatrix(camAzDeg, camAltDeg) {
  const az = camAzDeg * DEG;
  const alt = camAltDeg * DEG;
  const cAlt = Math.cos(alt), sAlt = Math.sin(alt);
  const cAz = Math.cos(az), sAz = Math.sin(az);

  // Forward F = [cAlt*sAz, cAlt*cAz, sAlt]
  // Right   R = [cAz,     -sAz,      0]
  // Up      U = [-sAlt*sAz,-sAlt*cAz, cAlt]
  return {
    R: [cAz, -sAz, 0],
    U: [-sAlt * sAz, -sAlt * cAz, cAlt],
    F: [cAlt * sAz, cAlt * cAz, sAlt],
    mat3: new Float32Array([
      cAz, -sAlt * sAz, cAlt * sAz,
      -sAz, -sAlt * cAz, cAlt * cAz,
      0, cAlt, sAlt
    ])
  };
}

const SKY_VERT = `#version 300 es
precision highp float;
in vec2 a_pos;
out vec2 v_ndc;
void main() {
  v_ndc = a_pos;
  gl_Position = vec4(a_pos, 0.0, 1.0);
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

void main() {
  vec2 px = v_ndc * (u_res * 0.5);
  vec2 st = px / u_scale;
  float r2 = dot(st, st);
  float inv = 1.0 / (1.0 + r2);
  vec3 dirCam = vec3(2.0 * st.x * inv, 2.0 * st.y * inv, (1.0 - r2) * inv);
  vec3 dir = normalize(u_camToEnu * dirCam);

  float alt = dir.z;
  float up = clamp(alt, 0.0, 1.0);

  // Deep night sky
  vec3 nightZenith = vec3(0.012, 0.022, 0.055);
  vec3 nightHorizon = vec3(0.035, 0.058, 0.11);
  vec3 sky = mix(nightHorizon, nightZenith, pow(up, 0.55));

  // Urban light pollution skyglow dome
  float lpGlow = u_bortleNorm * pow(1.0 - up, 2.2);
  sky += vec3(0.24, 0.15, 0.07) * lpGlow * (1.0 - 0.7 * u_daylight);

  // Twilight & daytime Rayleigh sky
  if (u_daylight > 0.005) {
    float sunDot = max(0.0, dot(dir, u_sunDir));
    vec3 twiHorizon = vec3(0.55, 0.25, 0.14);
    vec3 twiZenith = vec3(0.06, 0.13, 0.30);
    vec3 dayHorizon = vec3(0.45, 0.68, 0.90);
    vec3 dayZenith = vec3(0.08, 0.28, 0.68);
    float dayMix = smoothstep(0.15, 0.85, u_daylight);
    vec3 litSky = mix(
      mix(twiHorizon, twiZenith, pow(up, 0.5)),
      mix(dayHorizon, dayZenith, pow(up, 0.65)),
      dayMix
    );
    litSky += vec3(0.35, 0.20, 0.08) * pow(sunDot, 6.0) * (1.0 - dayMix);
    sky = mix(sky, litSky, clamp(u_daylight, 0.0, 1.0));
  }

  // Cloud veil
  if (u_cloud > 0.02) {
    vec3 cloudCol = mix(vec3(0.08, 0.09, 0.12), vec3(0.58, 0.63, 0.70), u_daylight);
    sky = mix(sky, cloudCol, u_cloud * 0.72);
  }

  // Below horizon ground tint if horizon ON
  if (u_horizonOn > 0.5 && alt < 0.0) {
    float g = smoothstep(0.0, -0.06, alt);
    vec3 ground = mix(vec3(0.015, 0.02, 0.03), vec3(0.05, 0.06, 0.08), u_daylight);
    sky = mix(sky, ground, g * 0.96);
  }

  if (u_nightVision > 0.5) {
    float lum = dot(sky, vec3(0.299, 0.587, 0.114));
    sky = vec3(lum * 1.15 + 0.015, lum * 0.08, lum * 0.05);
  }

  outColor = vec4(sky, 1.0);
}`;

const STAR_VERT = `#version 300 es
precision highp float;
in vec3 a_eq;
in float a_mag;
in vec3 a_col;

uniform mat3 u_eqToEnu;
uniform mat3 u_enuToCam;
uniform vec2 u_res;
uniform float u_scale;
uniform float u_nelm;
uniform float u_fovDeg;
uniform float u_dpr;
uniform float u_horizonOn;
uniform float u_timeSec;
uniform float u_nightVision;

out vec3 v_col;
out float v_alpha;

void main() {
  if (a_mag > u_nelm + 0.6) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    v_alpha = 0.0;
    return;
  }

  vec3 enu = u_eqToEnu * a_eq;
  if (u_horizonOn > 0.5 && enu.z < -0.015) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    v_alpha = 0.0;
    return;
  }

  vec3 cam = u_enuToCam * enu;
  if (cam.z < -0.45) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    v_alpha = 0.0;
    return;
  }

  float denom = 1.0 + cam.z;
  vec2 st = cam.xy / denom;
  vec2 px = st * u_scale;
  vec2 ndc = px / (u_res * 0.5);

  // Magnitude -> perceived size & brightness
  float magDiff = clamp(u_nelm - a_mag, -0.6, 8.5);
  float fovBoost = clamp(65.0 / u_fovDeg, 0.75, 2.2);
  float baseSize = (1.35 + pow(max(0.0, magDiff), 1.32) * 0.92) * pow(fovBoost, 0.35);

  // Atmospheric extinction & subtle scintillation near horizon
  float airmassFade = u_horizonOn > 0.5 ? smoothstep(-0.01, 0.14, enu.z) : 1.0;
  float twinkle = 1.0;
  if (enu.z > 0.0 && enu.z < 0.55) {
    float seed = fract(sin(dot(a_eq.xy, vec2(12.9898, 78.233))) * 43758.5453);
    twinkle = 0.88 + 0.12 * sin(u_timeSec * (4.0 + seed * 5.0) + seed * 60.0);
  }

  float alpha = clamp(smoothstep(-0.6, 1.1, magDiff), 0.08, 1.0) * airmassFade * twinkle;

  vec3 col = a_col;
  if (u_nightVision > 0.5) {
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    col = vec3(min(1.0, lum * 1.2), lum * 0.14, lum * 0.08);
  }

  v_col = col;
  v_alpha = alpha;
  gl_Position = vec4(ndc, 0.0, 1.0);
  gl_PointSize = clamp(baseSize * u_dpr * 1.65, 1.5, 26.0);
}`;

const STAR_FRAG = `#version 300 es
precision highp float;
in vec3 v_col;
in float v_alpha;
out vec4 outColor;

void main() {
  if (v_alpha <= 0.01) discard;
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r = length(d);
  if (r > 1.0) discard;

  // Sharp Airy-like core + soft chromatic halo
  float core = exp(-r * r * 14.0);
  float halo = exp(-r * r * 3.2) * 0.48;
  float intensity = (core + halo) * v_alpha;
  vec3 finalCol = mix(v_col, vec3(1.0), core * 0.55);
  outColor = vec4(finalCol * intensity, intensity);
}`;

export class SkyRenderer {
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
    this.starDataCpu = []; // For 2D fallback & hit-testing
    this._slewAnim = null;

    this._initWebGL();
    this.resize();
  }

  _initWebGL() {
    try {
      const gl = this.glCanvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
      if (!gl) return;

      const compile = (type, src) => {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
          throw new Error(gl.getShaderInfoLog(sh));
        }
        return sh;
      };
      const link = (vsSrc, fsSrc) => {
        const prog = gl.createProgram();
        gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
        gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          throw new Error(gl.getProgramInfoLog(prog));
        }
        return prog;
      };

      this.skyProg = link(SKY_VERT, SKY_FRAG);
      this.starProg = link(STAR_VERT, STAR_FRAG);

      // Fullscreen quad
      this.quadVao = gl.createVertexArray();
      gl.bindVertexArray(this.quadVao);
      const qBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, qBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const posLoc = gl.getAttribLocation(this.skyProg, "a_pos");
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

      this.starVao = gl.createVertexArray();
      this.starVbo = gl.createBuffer();
      gl.bindVertexArray(null);
      this.gl = gl;
    } catch {
      this.gl = null;
    }
  }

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

  slewTo(targetAz, targetAlt, durationMs = 650) {
    const startAz = this.state.camera.az;
    const startAlt = this.state.camera.alt;
    let dAz = ((targetAz - startAz + 540) % 360) - 180;
    const dAlt = Math.max(-88, Math.min(88, targetAlt)) - startAlt;
    this._slewAnim = {
      startMs: performance.now(),
      durationMs,
      startAz,
      startAlt,
      dAz,
      dAlt
    };
  }

  _stereographicScale() {
    const minDim = Math.min(this.width, this.height);
    const fovRad = Math.max(5, Math.min(115, this.state.camera.fov)) * DEG;
    return (minDim * 0.5) / Math.tan(fovRad * 0.25);
  }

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

  _projectAltAz(altDeg, azDeg, camBasis, scale) {
    const alt = altDeg * DEG;
    const az = azDeg * DEG;
    const ca = Math.cos(alt);
    return this._projectVecEnu([ca * Math.sin(az), ca * Math.cos(az), Math.sin(alt)], camBasis, scale);
  }

  _eqToEnuVec(raHours, decDeg, eqToEnu) {
    const [x, y, z] = eqToVec3(raHours, decDeg);
    return [
      eqToEnu[0] * x + eqToEnu[3] * y + eqToEnu[6] * z,
      eqToEnu[1] * x + eqToEnu[4] * y + eqToEnu[7] * z,
      eqToEnu[2] * x + eqToEnu[5] * y + eqToEnu[8] * z
    ];
  }

  _resolveObjEq(obj, snapshot) {
    if (!obj) return null;
    if (obj.kind === "sun" && snapshot?.sun) return snapshot.sun;
    if (obj.kind === "moon" && snapshot?.moon) return snapshot.moon;
    if (obj.kind === "planet" && snapshot?.planets) {
      return snapshot.planets.find((p) => p.name === obj.name || p.id === obj.id) || obj;
    }
    if (obj.kind === "event") {
      return resolveEventPosition(obj, snapshot?.date || new Date()) || obj;
    }
    return obj;
  }

  projectObjectToScreen(obj, snapshot) {
    const resolved = this._resolveObjEq(obj, snapshot);
    if (!resolved || !Number.isFinite(resolved.ra) || !Number.isFinite(resolved.dec)) return null;
    const st = this.state;
    const jd = julianDate(snapshot.date);
    const lstHours = lmst(jd, st.location.lon);
    const eqToEnu = buildEqToEnuMatrix(lstHours, st.location.lat);
    const camBasis = buildEnuToCamMatrix(st.camera.az, st.camera.alt);
    const scale = this._stereographicScale();
    const enu = this._eqToEnuVec(resolved.ra, resolved.dec, eqToEnu);
    const pt = this._projectVecEnu(enu, camBasis, scale);
    if (!pt) return null;
    const h = equatorialToHorizontal(resolved.ra, resolved.dec, st.location.lat, st.location.lon, snapshot.date);
    return {
      x: pt.x,
      y: pt.y,
      cz: pt.cz,
      alt: h.alt,
      az: h.az,
      onScreen: pt.x >= 0 && pt.x <= this.width && pt.y >= 0 && pt.y <= this.height
    };
  }

  renderFrame(nowMs, snapshot) {
    const st = this.state;

    // Advance camera slew or object following
    if (st.followObject) {
      const targetPos = this._resolveObjEq(st.followObject, snapshot);
      if (targetPos && Number.isFinite(targetPos.ra) && Number.isFinite(targetPos.dec)) {
        const h = equatorialToHorizontal(
          targetPos.ra,
          targetPos.dec,
          st.location.lat,
          st.location.lon,
          snapshot.date
        );
        st.camera.az = h.az;
        st.camera.alt = Math.max(-88, Math.min(88, h.alt));
      }
    } else if (this._slewAnim) {
      const t = Math.min(1, (nowMs - this._slewAnim.startMs) / this._slewAnim.durationMs);
      const ease = 1 - Math.pow(1 - t, 3);
      st.camera.az = (this._slewAnim.startAz + this._slewAnim.dAz * ease + 360) % 360;
      st.camera.alt = this._slewAnim.startAlt + this._slewAnim.dAlt * ease;
      if (t >= 1) this._slewAnim = null;
    }

    const jd = julianDate(snapshot.date);
    const lstHours = lmst(jd, st.location.lon);
    const eqToEnu = buildEqToEnuMatrix(lstHours, st.location.lat);
    const camBasis = buildEnuToCamMatrix(st.camera.az, st.camera.alt);
    const scale = this._stereographicScale();

    const sunHoriz = snapshot.sunHoriz;
    const moonHoriz = snapshot.moonHoriz;
    const cloudPct = st.weather?.cloudCoverPct ?? 0;

    const lim = effectiveLimitingMag({
      bortle: st.bortle,
      sunAlt: sunHoriz.alt,
      moonAlt: moonHoriz.alt,
      moonIllum: snapshot.moon.illumination,
      cloudCoverPct: cloudPct,
      equipmentMode: st.equipmentMode,
      useLightPollution: st.toggles.lightPollution,
      useDaylight: st.toggles.daylight,
      useWeather: st.toggles.weather,
      manualMagLimit: st.manualMagLimit
    });
    snapshot.limiting = lim;

    const sunEnu = this._eqToEnuVec(snapshot.sun.ra, snapshot.sun.dec, eqToEnu);
    const bortleNorm = st.toggles.lightPollution ? (st.bortle - 1) / 8 : 0;
    const cloudNorm = st.toggles.weather ? Math.min(1, cloudPct / 100) : 0;
    const daylightNorm = st.toggles.daylight ? lim.daylightFactor : 0;

    // 1. WebGL2 Sky & Starfield
    if (this.gl) {
      const gl = this.gl;
      gl.useProgram(this.skyProg);
      gl.bindVertexArray(this.quadVao);

      // Transpose of enuToCam = camToEnu
      const m = camBasis.mat3;
      const camToEnu = new Float32Array([
        m[0], m[3], m[6],
        m[1], m[4], m[7],
        m[2], m[5], m[8]
      ]);

      gl.uniform2f(gl.getUniformLocation(this.skyProg, "u_res"), this.width, this.height);
      gl.uniform1f(gl.getUniformLocation(this.skyProg, "u_scale"), scale);
      gl.uniformMatrix3fv(gl.getUniformLocation(this.skyProg, "u_camToEnu"), false, camToEnu);
      gl.uniform1f(gl.getUniformLocation(this.skyProg, "u_daylight"), daylightNorm);
      gl.uniform1f(gl.getUniformLocation(this.skyProg, "u_bortleNorm"), bortleNorm);
      gl.uniform1f(gl.getUniformLocation(this.skyProg, "u_cloud"), cloudNorm);
      gl.uniform1f(gl.getUniformLocation(this.skyProg, "u_horizonOn"), st.toggles.horizon ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(this.skyProg, "u_nightVision"), st.toggles.nightVision ? 1 : 0);
      gl.uniform3f(gl.getUniformLocation(this.skyProg, "u_sunDir"), sunEnu[0], sunEnu[1], sunEnu[2]);

      gl.disable(gl.BLEND);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      if (this.starCount > 0) {
        gl.useProgram(this.starProg);
        gl.bindVertexArray(this.starVao);
        gl.uniformMatrix3fv(gl.getUniformLocation(this.starProg, "u_eqToEnu"), false, eqToEnu);
        gl.uniformMatrix3fv(gl.getUniformLocation(this.starProg, "u_enuToCam"), false, camBasis.mat3);
        gl.uniform2f(gl.getUniformLocation(this.starProg, "u_res"), this.width, this.height);
        gl.uniform1f(gl.getUniformLocation(this.starProg, "u_scale"), scale);
        gl.uniform1f(gl.getUniformLocation(this.starProg, "u_nelm"), lim.nelm);
        gl.uniform1f(gl.getUniformLocation(this.starProg, "u_fovDeg"), st.camera.fov);
        gl.uniform1f(gl.getUniformLocation(this.starProg, "u_dpr"), this.dpr);
        gl.uniform1f(gl.getUniformLocation(this.starProg, "u_horizonOn"), st.toggles.horizon ? 1 : 0);
        gl.uniform1f(gl.getUniformLocation(this.starProg, "u_timeSec"), nowMs * 0.001);
        gl.uniform1f(gl.getUniformLocation(this.starProg, "u_nightVision"), st.toggles.nightVision ? 1 : 0);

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
      this._render2DFallback(ctx, eqToEnu, camBasis, scale, lim, daylightNorm, bortleNorm, cloudNorm, nv);
    }

    // Milky Way (obeys Light Pollution, Daylight, and Cloud filters)
    const mwVis =
      (st.toggles.lightPollution ? Math.max(0, 1 - bortleNorm * 1.15) : 1) *
      Math.max(0, 1 - daylightNorm * 2.5) *
      Math.max(0, 1 - cloudNorm * 1.15);
    if (st.toggles.milkyWay && snapshot.milkyWay?.length && mwVis > 0.04 && cloudNorm <= 0.85) {
      for (const tier of snapshot.milkyWay) {
        const alpha = (tier.level === 1 ? 0.14 : 0.22) * mwVis;
        ctx.fillStyle = redTint(175, 205, 255, alpha);
        for (const poly of tier.polygons) {
          ctx.beginPath();
          let started = false;
          let prevPt = null;
          for (const [ra, dec] of poly) {
            const enu = this._eqToEnuVec(ra, dec, eqToEnu);
            const pt = this._projectVecEnu(enu, camBasis, scale);
            if (!pt || pt.cz < -0.35) {
              started = false;
              prevPt = null;
              continue;
            }
            if (!started || (prevPt && Math.hypot(pt.x - prevPt.x, pt.y - prevPt.y) > this.width * 0.45)) {
              ctx.moveTo(pt.x, pt.y);
              started = true;
            } else {
              ctx.lineTo(pt.x, pt.y);
            }
            prevPt = pt;
          }
          if (started) ctx.fill();
        }
      }
    }

    // Grids (Alt/Az, Equatorial, Ecliptic, Galactic)
    if (st.toggles.altAzGrid) {
      this._drawAltAzGrid(ctx, camBasis, scale, redTint);
    }
    if (st.toggles.eqGrid) {
      this._drawEqGrid(ctx, eqToEnu, camBasis, scale, redTint);
    }
    if (st.toggles.ecliptic) {
      this._drawGreatCircle(ctx, eqToEnu, camBasis, scale, (t) => eclipticToEquatorial(t * 360, 0, 0), redTint(235, 195, 90, 0.35), [5, 5]);
      this._drawGreatCircle(ctx, eqToEnu, camBasis, scale, (t) => galacticToEquatorial(t * 360, 0), redTint(140, 195, 255, 0.28), [2, 5]);
    }

    // Constellation Lines & Labels
    if (st.toggles.constellations && snapshot.constellations?.length && daylightNorm < 0.75 && cloudNorm <= 0.85) {
      ctx.strokeStyle = redTint(130, 185, 255, 0.42 * (1 - daylightNorm * 0.75));
      ctx.lineWidth = 1.15;
      for (const c of snapshot.constellations) {
        for (const seg of c.lines) {
          ctx.beginPath();
          let prev = null;
          for (const [ra, dec] of seg) {
            const enu = this._eqToEnuVec(ra, dec, eqToEnu);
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
          ctx.stroke();
        }
      }

      if (st.toggles.constellationLabels) {
        ctx.font = "600 11px system-ui, -apple-system, sans-serif";
        ctx.textAlign = "center";
        ctx.fillStyle = redTint(165, 205, 255, 0.65 * (1 - daylightNorm * 0.8));
        for (const c of snapshot.constellations) {
          const enu = this._eqToEnuVec(c.ra, c.dec, eqToEnu);
          if (st.toggles.horizon && enu[2] < 0.03) continue;
          const pt = this._projectVecEnu(enu, camBasis, scale);
          if (!pt || pt.x < -30 || pt.x > this.width + 30 || pt.y < -20 || pt.y > this.height + 20) continue;
          ctx.fillText(c.name.toUpperCase(), pt.x, pt.y);
        }
      }
    }

    // Deep-Sky Objects (obey Bortle LP, Daylight, and Cloud visibility filters)
    if (st.toggles.dsos && snapshot.dsos?.length && daylightNorm < 0.35 && cloudNorm <= 0.85) {
      ctx.font = "500 10px system-ui, sans-serif";
      ctx.textAlign = "left";
      for (const d of snapshot.dsos) {
        const dMag = d.mag ?? 9.5;
        if (dMag > lim.nelm + 0.3) continue;
        const enu = this._eqToEnuVec(d.ra, d.dec, eqToEnu);
        if (st.toggles.horizon && enu[2] < 0) continue;
        const pt = this._projectVecEnu(enu, camBasis, scale);
        if (!pt || pt.x < -20 || pt.x > this.width + 20 || pt.y < -20 || pt.y > this.height + 20) continue;

        const r = Math.max(4, Math.min(14, ((d.sizeArcmin || 10) / 60) * (scale * DEG)));
        const dsoAlpha = Math.max(0.28, Math.min(0.88, (lim.nelm + 0.3 - dMag) / 2.0 + 0.28));
        const col = redTint(120, 225, 195, dsoAlpha);
        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        ctx.lineWidth = 1.1;

        ctx.beginPath();
        if (d.type.includes("Galaxy")) {
          ctx.ellipse(pt.x, pt.y, r * 1.3, r * 0.7, -0.4, 0, Math.PI * 2);
          ctx.stroke();
        } else if (d.type.includes("Globular")) {
          ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
          ctx.moveTo(pt.x - r, pt.y);
          ctx.lineTo(pt.x + r, pt.y);
          ctx.moveTo(pt.x, pt.y - r);
          ctx.lineTo(pt.x, pt.y + r);
          ctx.stroke();
        } else if (d.type.includes("Cluster")) {
          ctx.setLineDash([2, 2]);
          ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          ctx.strokeRect(pt.x - r, pt.y - r, r * 2, r * 2);
        }

        if (st.camera.fov < 55 || d.messier || d.mag < 5.0) {
          ctx.fillText(d.messier || d.name || d.id, pt.x + r + 4, pt.y + 3);
        }
      }
    }

    // Bright Star Labels
    if (st.toggles.starLabels && daylightNorm < 0.45) {
      ctx.font = "500 11px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.fillStyle = redTint(235, 242, 255, 0.78);
      const maxLabelMag = st.camera.fov < 25 ? 4.2 : st.camera.fov < 55 ? 2.6 : 1.45;
      for (const s of this.starDataCpu) {
        if (s.mag > Math.min(lim.nelm, maxLabelMag) || !s.name) break;
        const enu = this._eqToEnuVec(s.ra, s.dec, eqToEnu);
        if (st.toggles.horizon && enu[2] < 0) continue;
        const pt = this._projectVecEnu(enu, camBasis, scale);
        if (!pt || pt.x < 10 || pt.x > this.width - 30 || pt.y < 10 || pt.y > this.height - 10) continue;
        ctx.fillText(s.name, pt.x + 7, pt.y + 3);
      }
    }

    // Planets (obey Bortle LP, Daylight, and Cloud visibility filters)
    if (st.toggles.planets && snapshot.planets?.length && cloudNorm <= 0.85) {
      ctx.font = "600 11px system-ui, sans-serif";
      ctx.textAlign = "left";
      for (const p of snapshot.planets) {
        if (p.mag > lim.nelm + 0.4) continue;
        const enu = this._eqToEnuVec(p.ra, p.dec, eqToEnu);
        if (st.toggles.horizon && enu[2] < 0) continue;
        const pt = this._projectVecEnu(enu, camBasis, scale);
        if (!pt || pt.x < -20 || pt.x > this.width + 20 || pt.y < -20 || pt.y > this.height + 20) continue;

        const rad = Math.max(3.2, 6.2 - p.mag * 0.45);
        ctx.fillStyle = nv ? "#ff6655" : p.color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, rad, 0, Math.PI * 2);
        ctx.fill();

        if (p.name === "Saturn") {
          ctx.strokeStyle = nv ? "rgba(255,95,80,0.75)" : "rgba(238,215,156,0.85)";
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.ellipse(pt.x, pt.y, rad * 2.2, rad * 0.65, -0.35, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = redTint(255, 232, 175, 0.92);
        ctx.fillText(p.name, pt.x + rad + 5, pt.y + 4);
      }
    }

    // Moon (with illuminated phase disc)
    if (st.toggles.moon && snapshot.moon) {
      const enu = this._eqToEnuVec(snapshot.moon.ra, snapshot.moon.dec, eqToEnu);
      if (!st.toggles.horizon || enu[2] >= -0.02) {
        const pt = this._projectVecEnu(enu, camBasis, scale);
        if (pt) {
          this._drawMoonDisc(ctx, pt.x, pt.y, snapshot.moon, scale, nv);
        }
      }
    }

    // Sun
    if (st.toggles.sun && snapshot.sun) {
      if (!st.toggles.horizon || sunEnu[2] >= -0.02) {
        const pt = this._projectVecEnu(sunEnu, camBasis, scale);
        if (pt) {
          this._drawSunDisc(ctx, pt.x, pt.y, scale, nv);
        }
      }
    }

    // Horizon Line & Cardinal Markers
    this._drawHorizon(ctx, camBasis, scale, st.toggles.horizon, redTint);

    // Map Celestial Events & Optional Animations
    if (st.toggles.events && snapshot.mapEvents?.length) {
      this._drawMapEvents(ctx, snapshot, eqToEnu, camBasis, scale, daylightNorm, bortleNorm, cloudNorm, nowMs, redTint);
    }

    // Persistent Pinned Object Markers (always shown when toggle is ON, ignoring visibility/horizon)
    if (st.toggles.pinnedMarkers && st.pinnedObjects?.length) {
      this._drawPinnedMarkers(ctx, snapshot, eqToEnu, camBasis, scale, redTint);
    }

    // Binocular / Telescope Eyepiece Reticle
    if (st.fovReticleDeg > 0) {
      const rPx = Math.tan((st.fovReticleDeg * DEG) * 0.25) * scale;
      ctx.strokeStyle = redTint(255, 110, 90, 0.65);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(this.width * 0.5, this.height * 0.5, rPx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = "600 10px system-ui, sans-serif";
      ctx.fillStyle = redTint(255, 120, 100, 0.8);
      ctx.textAlign = "center";
      ctx.fillText(`${st.fovReticleDeg}° FOV`, this.width * 0.5, this.height * 0.5 - rPx - 6);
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

  _render2DFallback(ctx, eqToEnu, camBasis, scale, lim, daylightNorm, bortleNorm, cloudNorm, nv) {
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

    for (const s of this.starDataCpu) {
      if (s.mag > lim.nelm) break;
      const enu = this._eqToEnuVec(s.ra, s.dec, eqToEnu);
      if (this.state.toggles.horizon && enu[2] < 0) continue;
      const pt = this._projectVecEnu(enu, camBasis, scale);
      if (!pt || pt.x < -5 || pt.x > this.width + 5 || pt.y < -5 || pt.y > this.height + 5) continue;
      const r = Math.max(0.7, 3.2 - s.mag * 0.42);
      const rgb = bvToRgb(s.bv);
      ctx.fillStyle = nv ? `rgba(255,80,60,0.85)` : rgb.hex;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    if (cloudNorm > 0.05) {
      ctx.fillStyle = `rgba(120,130,145,${cloudNorm * 0.55})`;
      ctx.fillRect(0, 0, this.width, this.height);
    }
  }

  _drawMoonDisc(ctx, x, y, moon, scale, nv) {
    const r = Math.max(9, Math.min(26, ((moon.angDiamArcsec / 3600) * 0.5 * DEG) * scale * 1.4));
    ctx.save();
    // Soft glow
    const glow = ctx.createRadialGradient(x, y, r * 0.5, x, y, r * 3.2);
    glow.addColorStop(0, nv ? "rgba(255,100,80,0.35)" : "rgba(235,240,255,0.35)");
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, r * 3.2, 0, Math.PI * 2);
    ctx.fill();

    // Dark side base
    ctx.fillStyle = nv ? "#331010" : "#222836";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();

    // Lit portion using elongation phase
    const illum = moon.illumination;
    const waxing = moon.elongLon <= 180;
    ctx.fillStyle = nv ? "#ff8877" : "#f4f6fa";
    ctx.beginPath();
    ctx.arc(x, y, r, -Math.PI / 2, Math.PI / 2, !waxing);
    const termX = Math.abs(2 * illum - 1) * r;
    const crescent = illum < 0.5;
    ctx.ellipse(x, y, termX, r, 0, Math.PI / 2, -Math.PI / 2, crescent ? !waxing : waxing);
    ctx.closePath();
    ctx.fill();

    ctx.font = "600 11px system-ui, sans-serif";
    ctx.fillStyle = nv ? "#ff9988" : "#f1f5f9";
    ctx.textAlign = "left";
    ctx.fillText(`Moon (${Math.round(illum * 100)}%)`, x + r + 6, y + 4);
    ctx.restore();
  }

  _drawSunDisc(ctx, x, y, scale, nv) {
    const r = Math.max(12, Math.min(30, (0.27 * DEG) * scale * 1.4));
    const glow = ctx.createRadialGradient(x, y, r * 0.6, x, y, r * 4.5);
    glow.addColorStop(0, nv ? "rgba(255,100,70,0.95)" : "rgba(255,245,190,0.95)");
    glow.addColorStop(0.35, nv ? "rgba(255,70,50,0.45)" : "rgba(255,210,110,0.42)");
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, r * 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = nv ? "#ff7755" : "#fff7d6";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = "600 11px system-ui, sans-serif";
    ctx.fillStyle = nv ? "#ff8866" : "#fde68a";
    ctx.textAlign = "left";
    ctx.fillText("Sun", x + r + 6, y + 4);
  }

  _drawHorizon(ctx, camBasis, scale, horizonOn, redTint) {
    ctx.save();
    ctx.strokeStyle = horizonOn ? redTint(90, 165, 255, 0.55) : redTint(120, 160, 210, 0.25);
    ctx.lineWidth = horizonOn ? 1.5 : 1.0;
    if (!horizonOn) ctx.setLineDash([5, 6]);

    ctx.beginPath();
    let started = false;
    let prev = null;
    for (let az = 0; az <= 360; az += 3) {
      const pt = this._projectAltAz(0, az, camBasis, scale);
      if (!pt || (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) > this.width * 0.5)) {
        started = false;
        prev = pt;
        continue;
      }
      if (!started) {
        ctx.moveTo(pt.x, pt.y);
        started = true;
      } else {
        ctx.lineTo(pt.x, pt.y);
      }
      prev = pt;
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Cardinal & Intercardinal compass labels
    const cardinals = [
      [0, "N"], [45, "NE"], [90, "E"], [135, "SE"],
      [180, "S"], [225, "SW"], [270, "W"], [315, "NW"]
    ];
    ctx.font = "700 11px system-ui, sans-serif";
    ctx.textAlign = "center";
    for (const [az, label] of cardinals) {
      const pt = this._projectAltAz(1.8, az, camBasis, scale);
      if (!pt || pt.x < 12 || pt.x > this.width - 12 || pt.y < 12 || pt.y > this.height - 12) continue;
      ctx.fillStyle = label.length === 1 ? redTint(125, 211, 252, 0.9) : redTint(148, 163, 184, 0.72);
      ctx.fillText(label, pt.x, pt.y);
    }
    ctx.restore();
  }

  _drawAltAzGrid(ctx, camBasis, scale, redTint) {
    ctx.save();
    ctx.strokeStyle = redTint(100, 190, 255, 0.16);
    ctx.lineWidth = 0.8;
    for (let alt = -60; alt <= 75; alt += 15) {
      ctx.beginPath();
      let prev = null;
      for (let az = 0; az <= 360; az += 5) {
        const pt = this._projectAltAz(alt, az, camBasis, scale);
        if (!pt || (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) > this.width * 0.4)) {
          prev = pt;
          if (pt) ctx.moveTo(pt.x, pt.y);
          continue;
        }
        if (!prev) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
        prev = pt;
      }
      ctx.stroke();
    }
    for (let az = 0; az < 360; az += 30) {
      ctx.beginPath();
      let prev = null;
      for (let alt = -75; alt <= 90; alt += 5) {
        const pt = this._projectAltAz(alt, az, camBasis, scale);
        if (!pt || (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) > this.width * 0.4)) {
          prev = pt;
          if (pt) ctx.moveTo(pt.x, pt.y);
          continue;
        }
        if (!prev) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
        prev = pt;
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawEqGrid(ctx, eqToEnu, camBasis, scale, redTint) {
    ctx.save();
    ctx.strokeStyle = redTint(180, 140, 255, 0.14);
    ctx.lineWidth = 0.8;
    for (let dec = -60; dec <= 60; dec += 30) {
      ctx.beginPath();
      let prev = null;
      for (let ra = 0; ra <= 24; ra += 0.4) {
        const pt = this._projectVecEnu(this._eqToEnuVec(ra, dec, eqToEnu), camBasis, scale);
        if (!pt || (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) > this.width * 0.4)) {
          prev = pt;
          if (pt) ctx.moveTo(pt.x, pt.y);
          continue;
        }
        if (!prev) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
        prev = pt;
      }
      ctx.stroke();
    }
    for (let ra = 0; ra < 24; ra += 2) {
      ctx.beginPath();
      let prev = null;
      for (let dec = -80; dec <= 80; dec += 5) {
        const pt = this._projectVecEnu(this._eqToEnuVec(ra, dec, eqToEnu), camBasis, scale);
        if (!pt || (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) > this.width * 0.4)) {
          prev = pt;
          if (pt) ctx.moveTo(pt.x, pt.y);
          continue;
        }
        if (!prev) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
        prev = pt;
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawGreatCircle(ctx, eqToEnu, camBasis, scale, fn, strokeStyle, dash) {
    ctx.save();
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = 1.1;
    ctx.setLineDash(dash);
    ctx.beginPath();
    let prev = null;
    for (let i = 0; i <= 90; i++) {
      const { ra, dec } = fn(i / 90);
      const pt = this._projectVecEnu(this._eqToEnuVec(ra, dec, eqToEnu), camBasis, scale);
      if (!pt || (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) > this.width * 0.4)) {
        prev = pt;
        if (pt) ctx.moveTo(pt.x, pt.y);
        continue;
      }
      if (!prev) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
      prev = pt;
    }
    ctx.stroke();
    ctx.restore();
  }

  _drawPinnedMarkers(ctx, snapshot, eqToEnu, camBasis, scale, redTint) {
    const pins = this.state.pinnedObjects || [];
    ctx.save();
    ctx.font = "600 10px system-ui, sans-serif";
    ctx.textAlign = "left";
    for (const pin of pins) {
      const pos = this._resolveObjEq(pin, snapshot) || pin;
      if (!Number.isFinite(pos.ra) || !Number.isFinite(pos.dec)) continue;
      const enu = this._eqToEnuVec(pos.ra, pos.dec, eqToEnu);
      const pt = this._projectVecEnu(enu, camBasis, scale);
      if (!pt || pt.x < -30 || pt.x > this.width + 30 || pt.y < -30 || pt.y > this.height + 30) continue;

      const below = this.state.toggles.horizon && enu[2] < 0;
      const col = redTint(34, 211, 238, below ? 0.65 : 0.95);
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = 1.6;
      ctx.setLineDash(below ? [3, 3] : []);

      // Diamond pin reticle
      const r = 8;
      ctx.beginPath();
      ctx.moveTo(pt.x, pt.y - r);
      ctx.lineTo(pt.x + r, pt.y);
      ctx.lineTo(pt.x, pt.y + r);
      ctx.lineTo(pt.x - r, pt.y);
      ctx.closePath();
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 2, 0, Math.PI * 2);
      ctx.fill();

      const label = below ? `${pin.name} (below)` : pin.name;
      ctx.fillText(label, pt.x + r + 5, pt.y + 3);
    }
    ctx.restore();
  }

  _drawMapEvents(ctx, snapshot, eqToEnu, camBasis, scale, daylightNorm, bortleNorm, cloudNorm, nowMs, redTint) {
    const events = snapshot.mapEvents || [];
    const animate = Boolean(this.state.toggles.eventAnimations);
    const selectedId = this.state.selectedObject?.kind === "event" ? this.state.selectedObject.id : null;

    ctx.save();
    for (const ev of events) {
      const isSelected = selectedId && selectedId === ev.id;
      if (!ev.visible && !isSelected) continue;
      if (!ev.activeNow && !isSelected) continue;
      const pos = this._resolveObjEq(ev, snapshot);
      if (!pos || !Number.isFinite(pos.ra) || !Number.isFinite(pos.dec)) continue;

      const enu = this._eqToEnuVec(pos.ra, pos.dec, eqToEnu);
      if (this.state.toggles.horizon && enu[2] < -0.04 && !isSelected) continue;
      const pt = this._projectVecEnu(enu, camBasis, scale);
      if (!pt || pt.x < -80 || pt.x > this.width + 80 || pt.y < -80 || pt.y > this.height + 80) continue;

      if (ev.eventType === "meteor_shower") {
        const fade = Math.max(0.25, (1 - daylightNorm * 0.8) * (1 - cloudNorm * 0.8) * (1 - bortleNorm * 0.35));
        const pulse = animate ? 0.85 + 0.15 * Math.sin(nowMs * 0.004) : 1;
        ctx.strokeStyle = redTint(250, 204, 21, 0.85 * fade * pulse);
        ctx.lineWidth = 1.4;
        // Radiant starburst
        for (let a = 0; a < 8; a++) {
          const ang = (a * Math.PI) / 4;
          const r1 = 4;
          const r2 = a % 2 === 0 ? 11 : 7;
          ctx.beginPath();
          ctx.moveTo(pt.x + Math.cos(ang) * r1, pt.y + Math.sin(ang) * r1);
          ctx.lineTo(pt.x + Math.cos(ang) * r2, pt.y + Math.sin(ang) * r2);
          ctx.stroke();
        }
        ctx.font = "600 10px system-ui, sans-serif";
        ctx.fillStyle = redTint(253, 224, 71, 0.92 * fade);
        ctx.textAlign = "left";
        ctx.fillText(`☄ ${ev.shortName || ev.name} (ZHR ${ev.zhr || "?"})`, pt.x + 14, pt.y + 3);

        // Animated shooting streaks radiating outward from radiant
        if (animate && daylightNorm < 0.45 && cloudNorm <= 0.85) {
          const streakCount = Math.max(4, Math.min(12, Math.round((ev.zhr || 30) / 10)));
          const tSec = nowMs * 0.001;
          for (let i = 0; i < streakCount; i++) {
            const period = 2.6 + (i % 4) * 0.65;
            const phase = ((tSec + i * 1.37) % period) / period;
            if (phase > 0.72) continue;
            const normP = phase / 0.72;
            const ang = ((i * 137.5 + Math.floor((tSec + i * 1.37) / period) * 53) * DEG);
            const startR = 16 + normP * 110;
            const tailR = Math.max(12, startR - (24 + normP * 26));
            const alpha = Math.sin(normP * Math.PI) * 0.85 * fade;
            ctx.strokeStyle = redTint(255, 245, 200, alpha);
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(pt.x + Math.cos(ang) * tailR, pt.y + Math.sin(ang) * tailR);
            ctx.lineTo(pt.x + Math.cos(ang) * startR, pt.y + Math.sin(ang) * startR);
            ctx.stroke();
          }
        }
      } else if (ev.eventType === "solar_eclipse") {
        const sunR = Math.max(12, Math.min(30, 0.27 * DEG * scale * 1.4));
        const hoursOff = ev.date ? (snapshot.date.getTime() - ev.date.getTime()) / 3600000 : 0;
        const frac = Math.max(-1.5, Math.min(1.5, hoursOff / 2));
        const dx = animate ? frac * sunR * 1.6 + Math.sin(nowMs * 0.0015) * sunR * 0.15 : frac * sunR * 1.6;
        if (animate) {
          ctx.strokeStyle = redTint(251, 146, 60, 0.45 + 0.25 * Math.sin(nowMs * 0.004));
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, sunR * 1.45, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = redTint(10, 12, 22, 0.92);
        ctx.beginPath();
        ctx.arc(pt.x + dx, pt.y, sunR * 0.96, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = "600 10px system-ui, sans-serif";
        ctx.fillStyle = redTint(253, 186, 116, 0.95);
        ctx.textAlign = "left";
        ctx.fillText(`🌑 ${ev.name}`, pt.x + sunR + 10, pt.y - 10);
      } else if (ev.eventType === "moon_phase") {
        const pulseR = animate ? 19 + Math.sin(nowMs * 0.004) * 3 : 19;
        ctx.strokeStyle = redTint(147, 197, 253, 0.72);
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pulseR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.font = "600 10px system-ui, sans-serif";
        ctx.fillStyle = redTint(191, 219, 254, 0.92);
        ctx.textAlign = "left";
        ctx.fillText(ev.name, pt.x + pulseR + 4, pt.y - 8);
      } else {
        const pulseR = animate ? 15 + Math.sin(nowMs * 0.0035) * 2.5 : 15;
        ctx.strokeStyle = redTint(250, 204, 21, 0.72);
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pulseR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.font = "600 10px system-ui, sans-serif";
        ctx.fillStyle = redTint(253, 224, 71, 0.92);
        ctx.textAlign = "left";
        ctx.fillText(ev.name, pt.x + pulseR + 4, pt.y - 6);
      }
    }
    ctx.restore();
  }

  _drawBracket(ctx, obj, eqToEnu, camBasis, scale, color, pulse, nowMs = 0) {
    const pt = this._projectVecEnu(this._eqToEnuVec(obj.ra, obj.dec, eqToEnu), camBasis, scale);
    if (!pt) return;
    const r = pulse ? 16 + Math.sin(nowMs * 0.005) * 3 : 14;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8;
    const s = 5;
    for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.beginPath();
      ctx.moveTo(pt.x + dx * r, pt.y + dy * (r - s));
      ctx.lineTo(pt.x + dx * r, pt.y + dy * r);
      ctx.lineTo(pt.x + dx * (r - s), pt.y + dy * r);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Pick nearest visible celestial object to screen point (px, py). */
  hitTest(px, py, snapshot) {
    const st = this.state;
    const jd = julianDate(snapshot.date);
    const lstHours = lmst(jd, st.location.lon);
    const eqToEnu = buildEqToEnuMatrix(lstHours, st.location.lat);
    const camBasis = buildEnuToCamMatrix(st.camera.az, st.camera.alt);
    const scale = this._stereographicScale();
    const nelm = snapshot.limiting?.nelm ?? 6.2;
    const cloudNorm = st.toggles.weather ? Math.min(1, (st.weather?.cloudCoverPct ?? 0) / 100) : 0;

    let best = null;
    let bestDist = 28; // tap tolerance in CSS px

    // Always allow hitting pinned markers (even through filters/horizon when toggle is ON)
    if (st.toggles.pinnedMarkers && st.pinnedObjects?.length) {
      for (const pin of st.pinnedObjects) {
        const pos = this._resolveObjEq(pin, snapshot) || pin;
        if (!Number.isFinite(pos.ra) || !Number.isFinite(pos.dec)) continue;
        const pt = this._projectVecEnu(this._eqToEnuVec(pos.ra, pos.dec, eqToEnu), camBasis, scale);
        if (!pt) continue;
        const dist = Math.hypot(pt.x - px, pt.y - py);
        if (dist <= 28 && dist - 10 < bestDist) {
          bestDist = dist - 10;
          best = pin;
        }
      }
    }

    // Check active/visible map events
    if (st.toggles.events && snapshot.mapEvents?.length) {
      for (const ev of snapshot.mapEvents) {
        if (!ev.visible || !ev.activeNow) continue;
        const pos = this._resolveObjEq(ev, snapshot);
        if (!pos || !Number.isFinite(pos.ra) || !Number.isFinite(pos.dec)) continue;
        const enu = this._eqToEnuVec(pos.ra, pos.dec, eqToEnu);
        if (st.toggles.horizon && enu[2] < -0.02) continue;
        const pt = this._projectVecEnu(enu, camBasis, scale);
        if (!pt) continue;
        const dist = Math.hypot(pt.x - px, pt.y - py);
        if (dist <= 28 && dist - 6 < bestDist) {
          bestDist = dist - 6;
          best = ev;
        }
      }
    }

    const checkList = [];
    if (st.toggles.sun && snapshot.sun) checkList.push({ ...snapshot.sun, kind: "sun" });
    if (cloudNorm <= 0.85) {
      if (st.toggles.moon && snapshot.moon) checkList.push({ ...snapshot.moon, kind: "moon" });
      if (st.toggles.planets && snapshot.planets) {
        for (const p of snapshot.planets) {
          if (p.mag <= nelm + 0.4) checkList.push({ ...p, kind: "planet" });
        }
      }
      if (st.toggles.dsos && snapshot.dsos) {
        for (const d of snapshot.dsos) {
          if ((d.mag ?? 9.5) <= nelm + 0.3) checkList.push(d);
        }
      }
      for (const s of this.starDataCpu) {
        if (s.mag > nelm + 0.5) break;
        checkList.push(s);
      }
    }

    for (const obj of checkList) {
      const enu = this._eqToEnuVec(obj.ra, obj.dec, eqToEnu);
      if (st.toggles.horizon && enu[2] < -0.02) continue;
      const pt = this._projectVecEnu(enu, camBasis, scale);
      if (!pt) continue;
      const dist = Math.hypot(pt.x - px, pt.y - py);
      // Slight priority bias for planets/Sun/Moon over dim background stars
      const weighted = dist - (obj.kind === "sun" || obj.kind === "moon" ? 8 : obj.kind === "planet" ? 5 : 0);
      if (dist <= 28 && weighted < bestDist) {
        bestDist = weighted;
        best = obj;
      }
    }
    return best;
  }

  /** Convert screen tap/drag delta into Alt/Az center. */
  screenCenterEq(date) {
    return horizontalToEquatorial(
      this.state.camera.alt,
      this.state.camera.az,
      this.state.location.lat,
      this.state.location.lon,
      date
    );
  }
}
