/**
 * @file Core astronomical ephemeris, coordinate transform, eclipse geometry,
 * comet orbital mechanics, and realistic sky-visibility engine for Stargazer.
 * Pure, dependency-free ES module shared by both the Screen UI and backend.
 */
const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
/**
 * Normalize an angle in degrees into [0, 360).
 * @param {number} d Angle in degrees.
 * @returns {number} Normalized angle in [0, 360).
 */
export function normDeg(d) {
 return ((d % 360) + 360) % 360;
}
/**
 * Normalize a time/RA angle in hours into [0, 24).
 * @param {number} h Value in hours.
 * @returns {number} Normalized value in [0, 24).
 */
export function normHours(h) {
 return ((h % 24) + 24) % 24;
}
/**
 * Convert a JavaScript Date to Julian Date (JD).
 * @param {Date} [date=new Date()] UTC Date instance.
 * @returns {number} Julian Date.
 */
export function julianDate(date = new Date()) {
 return date.getTime() / 86400000 + 2440587.5;
}
/**
 * Convert a Julian Date (JD) back to a JavaScript Date.
 * @param {number} jd Julian Date.
 * @returns {Date} Corresponding UTC Date.
 */
export function dateFromJd(jd) {
 return new Date((jd - 2440587.5) * 86400000);
}
/**
 * Compute Greenwich Mean Sidereal Time (GMST) in hours using the IAU 1982 polynomial.
 * @param {number} jd Julian Date.
 * @returns {number} GMST in hours [0, 24).
 */
export function gmst(jd) {
 const T = (jd - 2451545.0) / 36525.0;
 const deg =
  280.46061837 +
  360.98564736629 * (jd - 2451545.0) +
  0.000387933 * T * T -
  (T * T * T) / 38710000.0;
 return normDeg(deg) / 15.0;
}
/**
 * Compute Local Mean Sidereal Time (LMST) in hours.
 * @param {number} jd Julian Date.
 * @param {number} lonDeg Observer east longitude in degrees.
 * @returns {number} LMST in hours [0, 24).
 */
export function lmst(jd, lonDeg) {
 return normHours(gmst(jd) + lonDeg / 15.0);
}
const COMPASS_POINTS = [
 "N", "NNE", "NE", "ENE",
 "E", "ESE", "SE", "SSE",
 "S", "SSW", "SW", "WSW",
 "W", "WNW", "NW", "NNW"
];
/**
 * Map an azimuth in degrees to a 16-point cardinal compass label.
 * @param {number} azDeg Azimuth in degrees (0=N, 90=E).
 * @returns {string} Compass label (e.g., "N", "SSW").
 */
export function compassLabel(azDeg) {
 const idx = Math.round(normDeg(azDeg) / 22.5) % 16;
 return COMPASS_POINTS[idx];
}
/**
 * Bennett's atmospheric refraction correction in degrees (standard pressure/temp).
 * @param {number} trueAltDeg Geometric (unrefracted) altitude in degrees.
 * @returns {number} Refraction lift in degrees (>= 0).
 */
export function refractionDeg(trueAltDeg) {
 if (trueAltDeg < -1.5) return 0;
 const h = Math.max(-1.0, trueAltDeg);
 const arcmin = 1.02 / Math.tan((h + 10.3 / (h + 5.11)) * DEG);
 return Math.max(0, arcmin / 60.0);
}
/**
 * Convert Equatorial coordinates (RA/Dec) to local Horizontal coordinates (Alt/Az).
 * @param {number} raHours Right ascension in hours.
 * @param {number} decDeg Declination in degrees.
 * @param {number} latDeg Observer latitude in degrees.
 * @param {number} lonDeg Observer longitude in degrees.
 * @param {Date} [date=new Date()] Observation timestamp.
 * @param {boolean} [applyRefraction=true] Whether to add atmospheric refraction.
 * @returns {{alt:number,trueAlt:number,az:number,compass:string,haHours:number}} Horizontal position.
 */
export function equatorialToHorizontal(raHours, decDeg, latDeg, lonDeg, date = new Date(), applyRefraction = true) {
 const jd = julianDate(date);
 const lst = lmst(jd, lonDeg);
 const haDeg = normDeg((lst - raHours) * 15.0);
 const ha = haDeg * DEG;
 const dec = decDeg * DEG;
 const lat = latDeg * DEG;
 const sinAlt = Math.sin(dec) * Math.sin(lat) + Math.cos(dec) * Math.cos(lat) * Math.cos(ha);
 const trueAlt = Math.asin(Math.max(-1, Math.min(1, sinAlt))) * RAD;
 const y = -Math.sin(ha) * Math.cos(dec);
 const x = Math.sin(dec) * Math.cos(lat) - Math.cos(dec) * Math.sin(lat) * Math.cos(ha);
 const az = normDeg(Math.atan2(y, x) * RAD);
 const alt = applyRefraction ? trueAlt + refractionDeg(trueAlt) : trueAlt;
 return { alt, trueAlt, az, compass: compassLabel(az), haHours: haDeg / 15.0 };
}
/**
 * Convert local Horizontal coordinates (Alt/Az) back to Equatorial (RA/Dec).
 * @param {number} altDeg Altitude in degrees.
 * @param {number} azDeg Azimuth in degrees.
 * @param {number} latDeg Observer latitude in degrees.
 * @param {number} lonDeg Observer longitude in degrees.
 * @param {Date} [date=new Date()] Observation timestamp.
 * @returns {{ra:number,dec:number}} Equatorial RA (hours) and Dec (degrees).
 */
export function horizontalToEquatorial(altDeg, azDeg, latDeg, lonDeg, date = new Date()) {
 const jd = julianDate(date);
 const lst = lmst(jd, lonDeg);
 const alt = altDeg * DEG;
 const az = azDeg * DEG;
 const lat = latDeg * DEG;
 const sinDec = Math.sin(alt) * Math.sin(lat) + Math.cos(alt) * Math.cos(lat) * Math.cos(az);
 const dec = Math.asin(Math.max(-1, Math.min(1, sinDec))) * RAD;
 const y = -Math.sin(az) * Math.cos(alt);
 const x = Math.sin(alt) * Math.cos(lat) - Math.cos(alt) * Math.sin(lat) * Math.cos(az);
 const haDeg = normDeg(Math.atan2(y, x) * RAD);
 const ra = normHours(lst - haDeg / 15.0);
 return { ra, dec };
}
/**
 * Mean obliquity of the ecliptic in radians at Julian centuries T from J2000.0.
 * @param {number} T Julian centuries since J2000.0.
 * @returns {number} Obliquity angle in radians.
 */
export function obliquityRad(T) {
 const epsDeg = 23.439291 - 0.0130042 * T - 1.64e-7 * T * T;
 return epsDeg * DEG;
}
/**
 * Convert ecliptic (lon, lat) to equatorial (RA, Dec) using pole-safe cosine form
 * (avoids `tan(±90°)` singularities near the ecliptic poles).
 * @param {number} lonDeg Ecliptic longitude in degrees.
 * @param {number} latDeg Ecliptic latitude in degrees.
 * @param {number} T Julian centuries since J2000.0.
 * @returns {{ra:number,dec:number}} Equatorial RA (hours) and Dec (degrees).
 */
export function eclipticToEquatorial(lonDeg, latDeg, T) {
 const lon = lonDeg * DEG;
 const lat = latDeg * DEG;
 const eps = obliquityRad(T);
 const cl = Math.cos(lat);
 const sinDec = Math.sin(lat) * Math.cos(eps) + cl * Math.sin(eps) * Math.sin(lon);
 const dec = Math.asin(Math.max(-1, Math.min(1, sinDec))) * RAD;
 const y = cl * Math.sin(lon) * Math.cos(eps) - Math.sin(lat) * Math.sin(eps);
 const x = cl * Math.cos(lon);
 const ra = normDeg(Math.atan2(y, x) * RAD) / 15.0;
 return { ra, dec };
}
/**
 * Convert IAU 1958 Galactic coordinates (l, b) to Equatorial J2000 (RA, Dec).
 * @param {number} lDeg Galactic longitude in degrees.
 * @param {number} bDeg Galactic latitude in degrees.
 * @returns {{ra:number,dec:number}} Equatorial RA (hours) and Dec (degrees).
 */
export function galacticToEquatorial(lDeg, bDeg) {
 const l = lDeg * DEG;
 const b = bDeg * DEG;
 const decNGP = 27.12825 * DEG;
 const raNGP = 192.85948 * DEG;
 const lNCP = 122.93192 * DEG;
 const sinDec = Math.sin(b) * Math.sin(decNGP) + Math.cos(b) * Math.cos(decNGP) * Math.cos(lNCP - l);
 const dec = Math.asin(Math.max(-1, Math.min(1, sinDec))) * RAD;
 const y = Math.cos(b) * Math.sin(lNCP - l);
 const x = Math.sin(b) * Math.cos(decNGP) - Math.cos(b) * Math.sin(decNGP) * Math.cos(lNCP - l);
 const ra = normDeg((Math.atan2(y, x) + raNGP) * RAD) / 15.0;
 return { ra, dec };
}
/** Row-major 3x3 rotation matrix from Equatorial J2000 unit vectors to Galactic unit vectors. */
export const EQ_TO_GAL = [
 [-0.0548755604, -0.8734370902, -0.4838350155],
 [ 0.4941094279, -0.4448296300,  0.7469822445],
 [-0.8676661490, -0.1980763734,  0.4559837762]
];
/**
 * Convert Equatorial J2000 (RA, Dec) to Galactic coordinates (l, b).
 * @param {number} raHours Right ascension in hours.
 * @param {number} decDeg Declination in degrees.
 * @returns {{l:number,b:number}} Galactic longitude [0, 360) and latitude [-90, 90] in degrees.
 */
export function equatorialToGalactic(raHours, decDeg) {
 const ra = raHours * 15 * DEG, dec = decDeg * DEG, cd = Math.cos(dec);
 const x = cd * Math.cos(ra), y = cd * Math.sin(ra), z = Math.sin(dec);
 const gx = EQ_TO_GAL[0][0] * x + EQ_TO_GAL[0][1] * y + EQ_TO_GAL[0][2] * z;
 const gy = EQ_TO_GAL[1][0] * x + EQ_TO_GAL[1][1] * y + EQ_TO_GAL[1][2] * z;
 const gz = EQ_TO_GAL[2][0] * x + EQ_TO_GAL[2][1] * y + EQ_TO_GAL[2][2] * z;
 return { l: normDeg(Math.atan2(gy, gx) * RAD), b: Math.asin(Math.max(-1, Math.min(1, gz))) * RAD };
}
/**
 * Compute apparent geocentric Sun position (low-precision Meeus Ch. 25, ~0.01° accuracy).
 * @param {Date} [date=new Date()] Observation timestamp.
 * @returns {{ra:number,dec:number,lonDeg:number,distAU:number,mag:number}} Solar ephemeris.
 */
export function sunPosition(date = new Date()) {
 const jd = julianDate(date);
 const T = (jd - 2451545.0) / 36525.0;
 const L0 = normDeg(280.46646 + 36000.76983 * T + 0.0003032 * T * T);
 const M = normDeg(357.52911 + 35999.05029 * T - 0.0001537 * T * T);
 const e = 0.016708634 - 0.000042037 * T - 0.0000001267 * T * T;
 const Mrad = M * DEG;
 const C =
  (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(Mrad) +
  (0.019993 - 0.000101 * T) * Math.sin(2 * Mrad) +
  0.000289 * Math.sin(3 * Mrad);
 const trueLon = L0 + C;
 const nu = (M + C) * DEG;
 const distAU = (1.000001018 * (1 - e * e)) / (1 + e * Math.cos(nu));
 const omega = (125.04 - 1934.136 * T) * DEG;
 const appLon = trueLon - 0.00569 - 0.00478 * Math.sin(omega);
 const eps = obliquityRad(T) + 0.00256 * DEG * Math.cos(omega);
 const appLonRad = appLon * DEG;
 const ra = normDeg(Math.atan2(Math.cos(eps) * Math.sin(appLonRad), Math.cos(appLonRad)) * RAD) / 15.0;
 const dec = Math.asin(Math.sin(eps) * Math.sin(appLonRad)) * RAD;
 const angDiamArcsec = (1919.26 / distAU);
 return {
  id: "Sun",
  name: "Sun",
  type: "Star (G2V)",
  ra,
  dec,
  eclLon: normDeg(appLon),
  distAU,
  mag: -26.74,
  angDiamArcsec,
  color: "#fff3c4",
  tempK: 5778,
  credit: "Meeus Solar Ephemeris"
 };
}
/**
 * Compute geocentric lunar position, distance, illumination, and phase name using
 * Meeus Chapront ELP-2000 truncated periodic series.
 * @param {Date} [date=new Date()] Observation timestamp.
 * @returns {{ra:number,dec:number,lonDeg:number,latDeg:number,distKm:number,illumination:number,phaseAngle:number,phaseName:string,elongLon:number,mag:number}} Lunar ephemeris.
 */
export function moonPosition(date = new Date()) {
 const jd = julianDate(date);
 const T = (jd - 2451545.0) / 36525.0;
 const T2 = T * T;
 const T3 = T2 * T;
 const T4 = T3 * T;
 const Lp = normDeg(218.3164477 + 481267.88123421 * T - 0.0015786 * T2 + T3 / 538841 - T4 / 65194000);
 const D = normDeg(297.8501921 + 445267.1114034 * T - 0.0018819 * T2 + T3 / 545868 - T4 / 113065000);
 const M = normDeg(357.5291092 + 35999.0502909 * T - 0.0001536 * T2 + T3 / 24490000);
 const Mp = normDeg(134.9633964 + 477198.8675055 * T + 0.0087414 * T2 + T3 / 69699 - T4 / 14712000);
 const F = normDeg(93.2720950 + 483202.0175233 * T - 0.0036539 * T2 - T3 / 3526000 + T4 / 863310000);
 const Dr = D * DEG, Mr = M * DEG, Mpr = Mp * DEG, Fr = F * DEG;
 const E = 1 - 0.002516 * T - 0.0000074 * T2;
 // Major periodic terms for ecliptic longitude (units 0.000001 deg)
 const sumL =
  6288774 * Math.sin(Mpr) +
  1274027 * Math.sin(2 * Dr - Mpr) +
  658314 * Math.sin(2 * Dr) +
  213618 * Math.sin(2 * Mpr) -
  185116 * E * Math.sin(Mr) -
  114332 * Math.sin(2 * Fr) +
  58793 * Math.sin(2 * Dr - 2 * Mpr) +
  57066 * E * Math.sin(2 * Dr - Mr - Mpr) +
  53322 * Math.sin(2 * Dr + Mpr) +
  45758 * E * Math.sin(2 * Dr - Mr) -
  40923 * E * Math.sin(Mr - Mpr) -
  34720 * Math.sin(Dr) -
  30383 * E * Math.sin(Mr + Mpr) +
  15327 * Math.sin(2 * Dr - 2 * Fr) -
  12528 * Math.sin(Mpr + 2 * Fr) +
  10980 * Math.sin(Mpr - 2 * Fr) +
  10675 * Math.sin(4 * Dr - Mpr) +
  10034 * Math.sin(3 * Mpr) +
  8548 * Math.sin(4 * Dr - 2 * Mpr);
 // Major periodic terms for ecliptic latitude
 const sumB =
  5128122 * Math.sin(Fr) +
  280602 * Math.sin(Mpr + Fr) +
  277693 * Math.sin(Mpr - Fr) +
  173237 * Math.sin(2 * Dr - Fr) +
  55413 * Math.sin(2 * Dr - Mpr + Fr) +
  46271 * Math.sin(2 * Dr - Mpr - Fr) +
  32573 * Math.sin(2 * Dr + Fr) +
  17198 * Math.sin(2 * Mpr + Fr) +
  9266 * Math.sin(2 * Dr + Mpr - Fr) +
  8822 * Math.sin(2 * Mpr - Fr);
 // Major periodic terms for distance (units 0.001 km)
 const sumR =
  -20905355 * Math.cos(Mpr) -
  3699111 * Math.cos(2 * Dr - Mpr) -
  2955968 * Math.cos(2 * Dr) -
  569925 * Math.cos(2 * Mpr) +
  48888 * E * Math.cos(Mr) -
  3149 * Math.cos(2 * Fr) +
  246158 * Math.cos(2 * Dr - 2 * Mpr) -
  152138 * E * Math.cos(2 * Dr - Mr - Mpr);
 const eclLon = normDeg(Lp + sumL / 1e6);
 const eclLat = sumB / 1e6;
 const distKm = 385000.56 + sumR / 1000;
 const { ra, dec } = eclipticToEquatorial(eclLon, eclLat, T);
 const sun = sunPosition(date);
 const cosPsi =
  Math.sin(sun.dec * DEG) * Math.sin(dec * DEG) +
  Math.cos(sun.dec * DEG) * Math.cos(dec * DEG) * Math.cos((sun.ra - ra) * 15 * DEG);
 const psi = Math.acos(Math.max(-1, Math.min(1, cosPsi)));
 const phaseAngleDeg = Math.atan2(
  sun.distAU * 149597870.7 * Math.sin(psi),
  distKm - sun.distAU * 149597870.7 * Math.cos(psi)
 ) * RAD;
 const illumination = (1 + Math.cos(phaseAngleDeg * DEG)) / 2;
 const elongLon = normDeg(eclLon - sun.eclLon);
 const ageDays = (elongLon / 360) * 29.530588853;
 // Position angle of the Moon's bright limb (Meeus Eq. 48.5)
 const dRa = (sun.ra - ra) * 15 * DEG;
 const chiY = Math.cos(sun.dec * DEG) * Math.sin(dRa);
 const chiX =
  Math.sin(sun.dec * DEG) * Math.cos(dec * DEG) -
  Math.cos(sun.dec * DEG) * Math.sin(dec * DEG) * Math.cos(dRa);
 const brightLimbAngle = normDeg(Math.atan2(chiY, chiX) * RAD);
 let phaseName = "New Moon";
 if (ageDays < 1.845) phaseName = "New Moon";
 else if (ageDays < 5.537) phaseName = "Waxing Crescent";
 else if (ageDays < 9.228) phaseName = "First Quarter";
 else if (ageDays < 12.92) phaseName = "Waxing Gibbous";
 else if (ageDays < 16.61) phaseName = "Full Moon";
 else if (ageDays < 20.30) phaseName = "Waning Gibbous";
 else if (ageDays < 23.99) phaseName = "Last Quarter";
 else if (ageDays < 27.68) phaseName = "Waning Crescent";
 // Approximate visual magnitude from phase angle
 const pAbs = Math.abs(phaseAngleDeg);
 const mag = -12.73 + 0.026 * pAbs + 4e-9 * Math.pow(pAbs, 4);
 const angDiamArcsec = 2 * Math.asin(1737.4 / distKm) * RAD * 3600;
 return {
  id: "Moon",
  name: "Moon",
  type: "Natural Satellite",
  ra,
  dec,
  eclLon,
  eclLat,
  distKm,
  distAU: distKm / 149597870.7,
  phaseAngle: phaseAngleDeg,
  elongLon,
  illumination,
  ageDays,
  phaseName,
  brightLimbAngle,
  mag,
  angDiamArcsec,
  color: "#e6e8ec",
  credit: "Meeus Lunar Ephemeris (ELP2000-lite)"
 };
}
/**
 * Apply diurnal parallax to geocentric lunar coordinates for an observer on the WGS-84 sphere.
 * Essential for accurate local solar eclipse contact and obscuration calculations.
 * @param {Date} [date=new Date()] Observation timestamp.
 * @param {number} [latDeg=0] Observer latitude in degrees.
 * @param {number} [lonDeg=0] Observer longitude in degrees.
 * @param {object|null} [precompMoon=null] Optional precomputed `moonPosition(date)` result.
 * @returns {{ra:number,dec:number,distKm:number,angRadiusDeg:number,elongLon:number}} Topocentric lunar state.
 */
export function topocentricMoonPosition(date = new Date(), latDeg = 0, lonDeg = 0, precompMoon = null) {
 const m = precompMoon || moonPosition(date);
 const lst = lmst(julianDate(date), lonDeg) * 15 * DEG;
 const phi = latDeg * DEG;
 const ox = 6378.14 * Math.cos(phi) * Math.cos(lst);
 const oy = 6378.14 * Math.cos(phi) * Math.sin(lst);
 const oz = 6356.75 * Math.sin(phi);
 const mr = m.ra * 15 * DEG, md = m.dec * DEG;
 const mx = m.distKm * Math.cos(md) * Math.cos(mr) - ox;
 const my = m.distKm * Math.cos(md) * Math.sin(mr) - oy;
 const mz = m.distKm * Math.sin(md) - oz;
 const distKm = Math.hypot(mx, my, mz);
 return {
  ra: normDeg(Math.atan2(my, mx) * RAD) / 15,
  dec: Math.asin(Math.max(-1, Math.min(1, mz / distKm))) * RAD,
  distKm,
  angRadiusDeg: Math.asin(1737.4 / distKm) * RAD,
  elongLon: m.elongLon
 };
}
/**
 * Compute exact fractional area of a target disk (radius rT) overlapped by an
 * occulting disk (radius rO) separated by center distance `sep`.
 * @param {number} sep Angular separation between disk centers.
 * @param {number} rT Target disk angular radius.
 * @param {number} rO Occulting disk angular radius.
 * @returns {number} Overlap fraction in [0, 1].
 */
function circleOverlapFraction(sep, rT, rO) {
 if (rT <= 0 || rO <= 0 || sep >= rT + rO) return 0;
 if (sep <= Math.abs(rO - rT)) return rO >= rT ? 1 : (rO * rO) / (rT * rT);
 const s2 = sep * sep, rT2 = rT * rT, rO2 = rO * rO;
 const a1 = Math.acos(Math.max(-1, Math.min(1, (s2 + rT2 - rO2) / (2 * sep * rT))));
 const a2 = Math.acos(Math.max(-1, Math.min(1, (s2 + rO2 - rT2) / (2 * sep * rO))));
 const tri = 0.5 * Math.sqrt(Math.max(0, (-sep + rT + rO) * (sep + rT - rO) * (sep - rT + rO) * (sep + rT + rO)));
 return Math.max(0, Math.min(1, (rT2 * a1 + rO2 * a2 - tri) / (Math.PI * rT2)));
}
/**
 * Evaluate instantaneous topocentric solar eclipse state at a given time and location.
 * @param {Date} [date=new Date()] Observation timestamp.
 * @param {number} [latDeg=0] Observer latitude in degrees.
 * @param {number} [lonDeg=0] Observer longitude in degrees.
 * @returns {{isEclipsed:boolean,obscuration:number,isTotal:boolean,isAnnular:boolean,sunAlt:number|null,sepDeg?:number}} Eclipse state.
 */
export function solarEclipseState(date = new Date(), latDeg = 0, lonDeg = 0) {
 const gm = moonPosition(date);
 if (Math.min(gm.elongLon, 360 - gm.elongLon) > 4.5) {
  return { isEclipsed: false, obscuration: 0, isTotal: false, isAnnular: false, sunAlt: null };
 }
 const s = sunPosition(date);
 const tm = topocentricMoonPosition(date, latDeg, lonDeg, gm);
 const sh = equatorialToHorizontal(s.ra, s.dec, latDeg, lonDeg, date);
 const cosSep = Math.sin(s.dec * DEG) * Math.sin(tm.dec * DEG) +
  Math.cos(s.dec * DEG) * Math.cos(tm.dec * DEG) * Math.cos((s.ra - tm.ra) * 15 * DEG);
 const sep = Math.acos(Math.max(-1, Math.min(1, cosSep))) * RAD;
 const rS = Math.asin(696340 / (s.distAU * 149597870.7)) * RAD;
 const rM = tm.angRadiusDeg;
 const obs = circleOverlapFraction(sep, rS, rM);
 const isTotal = obs >= 0.999 && rM >= rS && sep <= rM - rS + 0.005;
 const isAnnular = !isTotal && rM < rS && sep <= rS - rM + 0.005;
 return {
  isEclipsed: obs > 0.001 && sh.alt > -1.0,
  obscuration: Number(obs.toFixed(4)),
  isTotal,
  isAnnular,
  sepDeg: sep,
  rSun: rS,
  rMoon: rM,
  sunAlt: sh.alt,
  moonRa: tm.ra,
  moonDec: tm.dec
 };
}
/**
 * Refine maximum local solar eclipse obscuration around an approximate eclipse date.
 * @param {Date} approxDate Approximate global eclipse peak.
 * @param {number} latDeg Observer latitude in degrees.
 * @param {number} lonDeg Observer longitude in degrees.
 * @returns {{visible:boolean,maxObscuration:number,peakDate:Date|null,isTotal:boolean,isAnnular:boolean,sunAlt:number|null}} Local eclipse summary.
 */
export function findLocalSolarEclipse(approxDate, latDeg, lonDeg) {
 const t0 = findMoonPhaseDate(new Date(approxDate.getTime() - 18 * 3600000), 0, 2) || approxDate;
 const baseMs = t0.getTime();
 let bestObs = 0, bestMs = baseMs, bestTotal = false, bestAnn = false, bestAlt = -90;
 const testAt = (ms) => {
  const st = solarEclipseState(new Date(ms), latDeg, lonDeg);
  if (st.sunAlt > -0.5 && st.obscuration > bestObs) {
   bestObs = st.obscuration; bestMs = ms; bestTotal = st.isTotal; bestAnn = st.isAnnular; bestAlt = st.sunAlt;
  }
 };
 for (let dm = -210; dm <= 210; dm += 8) testAt(baseMs + dm * 60000);
 if (bestObs > 0.001) {
  const peakCenter = bestMs;
  for (let dm = -10; dm <= 10; dm += 1) testAt(peakCenter + dm * 60000);
 }
 return {
  visibleLocally: bestObs > 0.005,
  maxObscuration: Number(bestObs.toFixed(3)),
  localPeakDate: new Date(bestMs),
  geocentricPeakDate: t0,
  isTotal: bestTotal,
  isAnnular: bestAnn,
  maxSunAlt: bestAlt
 };
}
/**
 * Find the Earth surface point (lat, lon) and timestamp near greatest solar eclipse
 * by projecting the Moon-to-Sun axis onto the terrestrial sphere.
 * @param {Date} approxDate Approximate global eclipse peak.
 * @returns {{lat:number,lon:number,peakDate:Date,maxObscuration:number,isTotal:boolean,isAnnular:boolean}} Greatest-eclipse coordinates & time.
 */
export function findGreatestSolarEclipsePoint(approxDate) {
 const t0 = findMoonPhaseDate(new Date(approxDate.getTime() - 18 * 3600000), 0, 2) || approxDate;
 const s = sunPosition(t0), m = moonPosition(t0), RE = 6371;
 const sr = s.ra * 15 * DEG, sd = s.dec * DEG;
 const sx = Math.cos(sd) * Math.cos(sr), sy = Math.cos(sd) * Math.sin(sr), sz = Math.sin(sd);
 const mr = m.ra * 15 * DEG, md = m.dec * DEG;
 const mx = m.distKm * Math.cos(md) * Math.cos(mr), my = m.distKm * Math.cos(md) * Math.sin(mr), mz = m.distKm * Math.sin(md);
 const dot = mx * sx + my * sy + mz * sz;
 const disc = dot * dot - (m.distKm * m.distKm - RE * RE);
 let px, py, pz;
 if (disc >= 0) {
  const t = dot - Math.sqrt(disc);
  px = mx - t * sx; py = my - t * sy; pz = mz - t * sz;
 } else {
  const vx = mx - dot * sx, vy = my - dot * sy, vz = mz - dot * sz, vn = Math.hypot(vx, vy, vz) || 1;
  px = (vx / vn) * RE; py = (vy / vn) * RE; pz = (vz / vn) * RE;
 }
 const pLen = Math.hypot(px, py, pz);
 const lat = Math.asin(Math.max(-1, Math.min(1, pz / pLen))) * RAD;
 const raP = normDeg(Math.atan2(py, px) * RAD);
 const lon = ((raP - gmst(julianDate(t0)) * 15) % 360 + 540) % 360 - 180;
 return { lat: Number(lat.toFixed(2)), lon: Number(lon.toFixed(2)), date: t0, central: disc >= 0 };
}
/**
 * Evaluate instantaneous lunar eclipse umbral and penumbral obscuration at a location.
 * @param {Date} [date=new Date()] Observation timestamp.
 * @param {number} [latDeg=0] Observer latitude in degrees.
 * @param {number} [lonDeg=0] Observer longitude in degrees.
 * @returns {{isEclipsed:boolean,umbralObs:number,penumbralObs:number,isTotal:boolean,isPartial:boolean,isPenumbral:boolean,moonAlt:number|null}} Lunar eclipse state.
 */
export function lunarEclipseState(date = new Date(), latDeg = 0, lonDeg = 0) {
 const gm = moonPosition(date);
 if (Math.abs(((gm.elongLon - 180 + 540) % 360) - 180) > 5.5) {
  return { isEclipsed: false, phase: "none", umbralObs: 0, penumbralObs: 0, umbralMag: -1, penumbralMag: -1, centrality: 0, moonAlt: null };
 }
 const s = sunPosition(date);
 const antiRa = (s.ra + 12) % 24, antiDec = -s.dec;
 const mh = equatorialToHorizontal(gm.ra, gm.dec, latDeg, lonDeg, date);
 const cosSep = Math.sin(gm.dec * DEG) * Math.sin(antiDec * DEG) +
  Math.cos(gm.dec * DEG) * Math.cos(antiDec * DEG) * Math.cos((gm.ra - antiRa) * 15 * DEG);
 const sep = Math.acos(Math.max(-1, Math.min(1, cosSep))) * RAD;
 const ds = s.distAU * 149597870.7;
 const piM = Math.asin(6378.14 / gm.distKm) * RAD;
 const piS = Math.asin(6378.14 / ds) * RAD;
 const s0 = Math.asin(696340 / ds) * RAD;
 const rM = Math.asin(1737.4 / gm.distKm) * RAD;
 const rUmbra = 1.02 * (piM + piS - s0);
 const rPenumbra = 1.02 * (piM + piS + s0);
 const umbralObs = circleOverlapFraction(sep, rM, rUmbra);
 const penumbralObs = circleOverlapFraction(sep, rM, rPenumbra);
 const umbralMag = (rUmbra + rM - sep) / (2 * rM);
 const penumbralMag = (rPenumbra + rM - sep) / (2 * rM);
 const phase = umbralMag >= 1.0 ? "total" : umbralObs > 0.001 ? "partial" : penumbralObs > 0.001 ? "penumbral" : "none";
 const centrality = phase === "total" ? Math.max(0, Math.min(1, 1 - sep / Math.max(1e-4, rUmbra))) : 0;
 return {
  isEclipsed: phase !== "none", phase,
  umbralObs: Number(umbralObs.toFixed(4)), penumbralObs: Number(penumbralObs.toFixed(4)),
  umbralMag: Number(umbralMag.toFixed(3)), penumbralMag: Number(penumbralMag.toFixed(3)),
  centrality: Number(centrality.toFixed(3)), sepDeg: sep, rMoon: rM, rUmbra, rPenumbra, antiRa, antiDec, moonAlt: mh.alt
 };
}
/**
 * Scan around an approximate lunar eclipse date to find maximum local visibility and phase.
 * @param {Date} approxDate Approximate global eclipse peak.
 * @param {number} latDeg Observer latitude in degrees.
 * @param {number} lonDeg Observer longitude in degrees.
 * @returns {{visible:boolean,maxUmbralObs:number,maxPenumbralObs:number,peakDate:Date|null,isTotal:boolean,isPartial:boolean,isPenumbral:boolean,moonAlt:number|null}} Local lunar eclipse summary.
 */
export function findLocalLunarEclipse(approxDate, latDeg, lonDeg) {
 const t0 = findMoonPhaseDate(new Date(approxDate.getTime() - 18 * 3600000), 180, 2) || approxDate;
 const baseMs = t0.getTime();
 let geoScore = -1, geoPeakMs = baseMs, maxPhase = "none", maxUObs = 0, maxUMag = -1, maxPObs = 0, maxPMag = -1;
 let visibleLocally = false, locScore = -1, locPeakMs = baseMs, locPhase = "none", locUObs = 0, locPObs = 0, maxAlt = -90;
 const testAt = (ms) => {
  const st = lunarEclipseState(new Date(ms), latDeg, lonDeg);
  if (!st.isEclipsed) return;
  const score = st.umbralMag > 0 ? st.umbralMag + 2 : st.penumbralMag;
  if (score > geoScore) {
   geoScore = score; geoPeakMs = ms; maxPhase = st.phase;
   maxUObs = st.umbralObs; maxUMag = st.umbralMag; maxPObs = st.penumbralObs; maxPMag = st.penumbralMag;
  }
  if (st.moonAlt > -0.5) {
   visibleLocally = true; maxAlt = Math.max(maxAlt, st.moonAlt);
   if (score > locScore) { locScore = score; locPeakMs = ms; locPhase = st.phase; locUObs = st.umbralObs; locPObs = st.penumbralObs; }
  }
 };
 for (let dm = -300; dm <= 300; dm += 10) testAt(baseMs + dm * 60000);
 for (const center of visibleLocally ? [geoPeakMs, locPeakMs] : [geoPeakMs]) {
  for (let dm = -10; dm <= 10; dm += 2) testAt(center + dm * 60000);
 }
 return {
  visibleLocally, maxPhase, localMaxPhase: locPhase,
  maxUmbralObs: maxUObs, maxUmbralMag: maxUMag, maxPenumbralObs: maxPObs, maxPenumbralMag: maxPMag,
  localMaxUmbralObs: locUObs, localMaxPenumbralObs: locPObs,
  localPeakDate: new Date(visibleLocally ? locPeakMs : geoPeakMs), geocentricPeakDate: new Date(geoPeakMs), maxMoonAlt: maxAlt
 };
}
const PLANET_ELEMENTS = {
 Mercury: {
  el: [0.38709927, 0.00000037, 0.20563593, 0.00001906, 7.00497902, -0.00594749, 252.25032350, 149472.67411175, 77.45779628, 0.16047689, 48.33076593, -0.12534081],
  angDiam1AU: 6.72, color: "#c9c4bb", tempK: 440,
  magFn: (r, d, p) => -0.613 + 5 * Math.log10(r * d) + 0.06328 * p - 0.0016336 * p * p + 3.3644e-5 * Math.pow(p, 3)
 },
 Venus: {
  el: [0.72333566, 0.00000390, 0.00677672, -0.00004107, 3.39467605, -0.00078890, 181.97909950, 58517.81538729, 131.60246718, 0.00268329, 76.67984255, -0.27769418],
  angDiam1AU: 16.68, color: "#fff2cc", tempK: 737,
  magFn: (r, d, p) => -4.384 + 5 * Math.log10(r * d) - 0.001044 * p + 0.0003687 * p * p - 2.814e-6 * Math.pow(p, 3)
 },
 Mars: {
  el: [1.52371034, 0.00001847, 0.09339410, 0.00007882, 1.84969142, -0.00813131, -4.55343205, 19140.30268499, -23.94362959, 0.44441088, 49.55953891, -0.29257343],
  angDiam1AU: 9.36, color: "#ff8c61", tempK: 210,
  magFn: (r, d, p) => -1.601 + 5 * Math.log10(r * d) + 0.02267 * p
 },
 Jupiter: {
  el: [5.20288700, -0.00011607, 0.04838624, -0.00013253, 1.30439695, -0.00183714, 34.39644051, 3034.74612775, 14.72847983, 0.21252668, 100.47390909, 0.20469106],
  extra: [-0.00012452, 0.06064060, -0.35635438, 38.35125000],
  angDiam1AU: 196.74, color: "#f6dbb3", tempK: 165,
  magFn: (r, d, p) => -9.395 + 5 * Math.log10(r * d) + 0.005 * p
 },
 Saturn: {
  el: [9.53667594, -0.00125060, 0.05386179, -0.00050991, 2.48599187, 0.00193609, 49.95424423, 1222.49362201, 92.59887831, -0.41897216, 113.66242448, -0.28867794],
  extra: [0.00025899, -0.13434469, 0.87320147, 38.35125000],
  angDiam1AU: 165.6, color: "#edd79c", tempK: 134,
  magFn: (r, d, p) => -8.914 + 5 * Math.log10(r * d) + 0.044 * p
 },
 Uranus: {
  el: [19.18916464, -0.00196176, 0.04725744, -0.00004397, 0.77263783, -0.00242939, 313.23810451, 428.48202785, 170.95427630, 0.40805281, 74.01692503, 0.04240589],
  extra: [0.00058331, -0.97731848, 0.17689245, 7.67025000],
  angDiam1AU: 70.04, color: "#9ee8f0", tempK: 76,
  magFn: (r, d, p) => -7.110 + 5 * Math.log10(r * d) + 0.001 * p
 },
 Neptune: {
  el: [30.06992276, 0.00026291, 0.00859048, 0.00005105, 1.77004347, 0.00035372, -55.12002969, 218.45945325, 44.96476227, -0.32241464, 131.78422574, -0.00508664],
  extra: [-0.00041348, 0.68346318, -0.10162547, 7.67025000],
  angDiam1AU: 67.8, color: "#699dff", tempK: 72,
  magFn: (r, d, p) => -7.00 + 5 * Math.log10(r * d)
 },
 Pluto: {
  el: [39.48211675, -0.00031596, 0.24882730, 0.00005170, 17.14001206, 0.00004818, 238.92903833, 145.20780515, 224.06891629, -0.04062942, 110.30393684, -0.01183482],
  extra: [-0.01262724, 0, 0, 0],
  angDiam1AU: 3.2, color: "#d6c5b3", tempK: 44,
  magFn: (r, d, p) => -1.0 + 5 * Math.log10(r * d) + 0.041 * p
 }
};
const EARTH_EL = [1.00000261, 0.00000562, 0.01671123, -0.00004392, -0.00001531, -0.01294668, 100.46457166, 35999.37244981, 102.93768193, 0.32327364, 0, 0];
function solveKepler(Mdeg, e) {
 const M = normDeg(Mdeg) * DEG;
 let E = M + e * Math.sin(M);
 for (let i = 0; i < 6; i++) {
  const dE = (M - (E - e * Math.sin(E))) / (1 - e * Math.cos(E));
  E += dE;
  if (Math.abs(dE) < 1e-8) break;
 }
 return E;
}
function helioEclipticXYZ(el, T, extra = null) {
 const a = el[0] + el[1] * T;
 const e = el[2] + el[3] * T;
 const I = (el[4] + el[5] * T) * DEG;
 const L = el[6] + el[7] * T;
 const wBar = el[8] + el[9] * T;
 const O = (el[10] + el[11] * T) * DEG;
 const w = (wBar - (el[10] + el[11] * T)) * DEG;
 let M = L - wBar;
 if (extra) {
  const [b, c, s, f] = extra;
  M += b * T * T + c * Math.cos(f * T * DEG) + s * Math.sin(f * T * DEG);
 }
 const E = solveKepler(M, e);
 const xp = a * (Math.cos(E) - e);
 const yp = a * Math.sqrt(1 - e * e) * Math.sin(E);
 const cosO = Math.cos(O), sinO = Math.sin(O);
 const cosw = Math.cos(w), sinw = Math.sin(w);
 const cosI = Math.cos(I), sinI = Math.sin(I);
 const x = (cosO * cosw - sinO * sinw * cosI) * xp + (-cosO * sinw - sinO * cosw * cosI) * yp;
 const y = (sinO * cosw + cosO * sinw * cosI) * xp + (-sinO * sinw + cosO * cosw * cosI) * yp;
 const z = (sinw * sinI) * xp + (cosw * sinI) * yp;
 const r = Math.hypot(x, y, z);
 return { x, y, z, r };
}
/**
 * Compute Earth's heliocentric ecliptic Cartesian coordinates (AU) at a given Date.
 * @param {Date} [date=new Date()] Observation timestamp.
 * @returns {{x:number,y:number,z:number,r:number}} Heliocentric ecliptic vector in AU.
 */
export function earthHelioEcliptic(date = new Date()) {
 const jd = julianDate(date);
 const T = (jd - 2451545.0) / 36525.0;
 return helioEclipticXYZ(EARTH_EL, T);
}
/**
 * Solve two-body comet heliocentric/geocentric position and apparent magnitude from
 * MPC orbital elements. Dispatches between Barker's parabolic equation (|e-1| <= 1e-4),
 * Newton-Raphson elliptical Kepler solver (e < 1), and hyperbolic Kepler solver (e > 1).
 * @param {{q:number,e:number,periJd:number,omegaDeg?:number,nodeDeg?:number,inclDeg?:number,H?:number,G?:number,name?:string}} orbit Orbital elements.
 * @param {Date} [date=new Date()] Observation timestamp.
 * @returns {{ra:number,dec:number,distAU:number,helioAU:number,mag:number,elongation:number}|null} Geocentric comet ephemeris or null on invalid elements.
 */
export function cometPosition(orbit, date = new Date()) {
 if (!orbit || !Number.isFinite(orbit.tpJd) || !Number.isFinite(orbit.q) || !Number.isFinite(orbit.e)) {
  return null;
 }
 const jd = julianDate(date);
 const K_GAUSS = 0.01720209895;
 const dt = jd - orbit.tpJd;
 const q = Math.max(1e-5, orbit.q);
 const e = Math.max(0, orbit.e);
 let xp = 0;
 let yp = 0;
 if (Math.abs(e - 1) <= 1e-4) {
  // Parabolic: Barker's equation (s^3/3 + s = (K*sqrt(2)/q^1.5)*dt)
  const G = (1.5 * K_GAUSS * dt) / (Math.SQRT2 * Math.pow(q, 1.5));
  const Y = Math.cbrt(Math.abs(G) + Math.sqrt(G * G + 1));
  const s = Math.sign(G) * (Y - 1 / Y);
  xp = q * (1 - s * s);
  yp = 2 * q * s;
 } else if (e < 1) {
  const a = q / (1 - e);
  let M = (K_GAUSS * dt) / Math.pow(a, 1.5);
  M = ((M + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  let E = M + e * Math.sin(M);
  for (let i = 0; i < 10; i++) {
   const f = E - e * Math.sin(E) - M;
   const fp = 1 - e * Math.cos(E);
   const dE = f / (Math.abs(fp) < 1e-8 ? 1e-8 : fp);
   E -= dE;
   if (Math.abs(dE) < 1e-9) break;
  }
  xp = a * (Math.cos(E) - e);
  yp = a * Math.sqrt(1 - e * e) * Math.sin(E);
 } else {
  // Hyperbolic: e * sinh(H) - H = M
  const a = q / (e - 1);
  const M = (K_GAUSS * dt) / Math.pow(a, 1.5);
  let H = M === 0 ? 0 : Math.sign(M) * Math.asinh(Math.abs(M) / e);
  for (let i = 0; i < 12; i++) {
   const f = e * Math.sinh(H) - H - M;
   const fp = e * Math.cosh(H) - 1;
   const dH = f / (Math.abs(fp) < 1e-8 ? 1e-8 : fp);
   H -= dH;
   if (Math.abs(dH) < 1e-9) break;
  }
  xp = a * (e - Math.cosh(H));
  yp = a * Math.sqrt(e * e - 1) * Math.sinh(H);
 }
 const w = (orbit.omegaDeg || 0) * DEG;
 const O = (orbit.nodeDeg || 0) * DEG;
 const I = (orbit.inclDeg || 0) * DEG;
 const cosO = Math.cos(O), sinO = Math.sin(O);
 const cosw = Math.cos(w), sinw = Math.sin(w);
 const cosI = Math.cos(I), sinI = Math.sin(I);
 const xh = (cosO * cosw - sinO * sinw * cosI) * xp + (-cosO * sinw - sinO * cosw * cosI) * yp;
 const yh = (sinO * cosw + cosO * sinw * cosI) * xp + (-sinO * sinw + cosO * cosw * cosI) * yp;
 const zh = (sinw * sinI) * xp + (cosw * sinI) * yp;
 const helioAU = Math.hypot(xh, yh, zh);
 const T = (jd - 2451545.0) / 36525.0;
 const earth = helioEclipticXYZ(EARTH_EL, T);
 const dx = xh - earth.x;
 const dy = yh - earth.y;
 const dz = zh - earth.z;
 const distAU = Math.hypot(dx, dy, dz);
 const eps2000 = 23.4392911 * DEG;
 const cE = Math.cos(eps2000), sE = Math.sin(eps2000);
 const toEq = (vx, vy, vz) => {
  const xe = vx;
  const ye = vy * cE - vz * sE;
  const ze = vy * sE + vz * cE;
  const len = Math.max(1e-9, Math.hypot(xe, ye, ze));
  return {
   ra: normDeg(Math.atan2(ye, xe) * RAD) / 15.0,
   dec: Math.asin(Math.max(-1, Math.min(1, ze / len))) * RAD
  };
 };
 const pos = toEq(dx, dy, dz);
 const sun = sunPosition(date);
 const cosElong =
  Math.sin(sun.dec * DEG) * Math.sin(pos.dec * DEG) +
  Math.cos(sun.dec * DEG) * Math.cos(pos.dec * DEG) * Math.cos((sun.ra - pos.ra) * 15 * DEG);
 const elongationDeg = Number((Math.acos(Math.max(-1, Math.min(1, cosElong))) * RAD).toFixed(1));
 const cosPhase = Math.max(-1, Math.min(1, (helioAU * helioAU + distAU * distAU - earth.r * earth.r) / Math.max(1e-9, 2 * helioAU * distAU)));
 const phaseDeg = Number((Math.acos(cosPhase) * RAD).toFixed(1));
 // Real anti-solar tail position angle (East of North on celestial sphere)
 const step = 0.03 / Math.max(0.05, helioAU);
 const tailPt = toEq(dx + xh * step, dy + yh * step, dz + zh * step);
 const dRa = (tailPt.ra - pos.ra) * 15 * DEG;
 const dec1 = pos.dec * DEG;
 const dec2 = tailPt.dec * DEG;
 const tailPaDeg = normDeg(
  Math.atan2(
   Math.sin(dRa) * Math.cos(dec2),
   Math.cos(dec1) * Math.sin(dec2) - Math.sin(dec1) * Math.cos(dec2) * Math.cos(dRa)
  ) * RAD
 );
 let mag = Number.isFinite(orbit.magFallback) ? orbit.magFallback : null;
 if (Number.isFinite(orbit.H) && Number.isFinite(orbit.k)) {
  const comp = orbit.H + 5 * Math.log10(Math.max(0.01, distAU)) + 2.5 * orbit.k * Math.log10(Math.max(0.05, helioAU));
  if (Number.isFinite(comp)) mag = Number(comp.toFixed(1));
 }
 return {
  ra: pos.ra,
  dec: pos.dec,
  distAU: Number(distAU.toFixed(4)),
  helioAU: Number(helioAU.toFixed(4)),
  elongationDeg,
  phaseDeg,
  tailPaDeg: Number(tailPaDeg.toFixed(1)),
  mag
 };
}
/**
 * Compute geocentric positions, distances, apparent magnitudes, phases, and
 * elongations for all 7 major planets (Mercury through Neptune).
 * @param {Date} [date=new Date()] Observation timestamp.
 * @returns {Array<{id:string,name:string,kind:string,ra:number,dec:number,distAU:number,helioAU:number,mag:number,phase:number,elongation:number,color:string,angularDiamArcsec:number}>} Planet ephemerides.
 */
export function planetPositions(date = new Date()) {
 const jd = julianDate(date);
 const T = (jd - 2451545.0) / 36525.0;
 const earth = helioEclipticXYZ(EARTH_EL, T);
 const eps = obliquityRad(T);
 const sun = sunPosition(date);
 const results = [];
 for (const [name, def] of Object.entries(PLANET_ELEMENTS)) {
  const p = helioEclipticXYZ(def.el, T, def.extra || null);
  const dx = p.x - earth.x;
  const dy = p.y - earth.y;
  const dz = p.z - earth.z;
  const d = Math.hypot(dx, dy, dz);
  // Ecliptic to J2000 equatorial rectangular
  const xe = dx;
  const ye = dy * Math.cos(eps) - dz * Math.sin(eps);
  const ze = dy * Math.sin(eps) + dz * Math.cos(eps);
  const ra = normDeg(Math.atan2(ye, xe) * RAD) / 15.0;
  const dec = Math.asin(Math.max(-1, Math.min(1, ze / d))) * RAD;
  const cosPhase = Math.max(-1, Math.min(1, (p.r * p.r + d * d - earth.r * earth.r) / (2 * p.r * d)));
  const phaseDeg = Math.acos(cosPhase) * RAD;
  const mag = Number(def.magFn(p.r, d, phaseDeg).toFixed(2));
  const angDiamArcsec = Number((def.angDiam1AU / d).toFixed(2));
  const eclLon = normDeg(Math.atan2(dy, dx) * RAD);
  const cosElong =
   Math.sin(sun.dec * DEG) * Math.sin(dec * DEG) +
   Math.cos(sun.dec * DEG) * Math.cos(dec * DEG) * Math.cos((sun.ra - ra) * 15 * DEG);
  const elongationDeg = Number((Math.acos(Math.max(-1, Math.min(1, cosElong))) * RAD).toFixed(1));
  results.push({
   id: name,
   name,
   type: name === "Pluto" ? "Dwarf Planet" : "Planet",
   ra,
   dec,
   eclLon,
   helioAU: Number(p.r.toFixed(4)),
   distAU: Number(d.toFixed(4)),
   mag,
   angDiamArcsec,
   elongationDeg,
   phaseDeg: Number(phaseDeg.toFixed(1)),
   color: def.color,
   tempK: def.tempK,
   credit: "JPL/Standish Planetary Ephemeris"
  });
 }
 return results;
}
/**
 * Compute rise, upper transit, and set times for a celestial coordinate on the
 * given UTC date, classifying circumpolar ("always_up") and never-rising ("always_down") cases.
 * @param {number} raHours Right ascension in hours.
 * @param {number} decDeg Declination in degrees.
 * @param {number} latDeg Observer latitude in degrees.
 * @param {number} lonDeg Observer longitude in degrees.
 * @param {Date} [date=new Date()] Reference UTC date.
 * @param {number} [altThresholdDeg=-0.5667] Horizon altitude threshold in degrees.
 * @returns {{status:string,rise:Date|null,transit:Date,set:Date|null,maxAlt:number,minAlt:number}} Rise/transit/set times & status.
 */
export function riseTransitSet(raHours, decDeg, latDeg, lonDeg, date = new Date(), altThresholdDeg = -0.5667) {
 const latRad = latDeg * DEG;
 const decRad = decDeg * DEG;
 const h0Rad = altThresholdDeg * DEG;
 // Local midnight approximation based on longitude
 const approxTzHours = Math.round(lonDeg / 15);
 const localRef = new Date(date.getTime() + approxTzHours * 3600000);
 const dayStartUtcMs = Date.UTC(
  localRef.getUTCFullYear(),
  localRef.getUTCMonth(),
  localRef.getUTCDate(),
  0, 0, 0
 ) - approxTzHours * 3600000;
 const jd0 = julianDate(new Date(dayStartUtcMs));
 const gmst0 = gmst(jd0) * 15.0; // degrees
 let m0 = (raHours * 15.0 - lonDeg - gmst0) / 360.98564736629;
 m0 = ((m0 % 1) + 1) % 1;
 const transit = new Date(dayStartUtcMs + m0 * 86400000);
 const denom = Math.cos(latRad) * Math.cos(decRad);
 if (Math.abs(denom) < 1e-12) {
  const up = Math.sin(latRad) * Math.sin(decRad) >= Math.sin(h0Rad);
  return { rise: null, transit: up ? transit : null, set: null, circumpolar: up, neverRises: !up };
 }
 const cosH0 = (Math.sin(h0Rad) - Math.sin(latRad) * Math.sin(decRad)) / denom;
 if (cosH0 < -1) {
  return { rise: null, transit, set: null, circumpolar: true, neverRises: false };
 }
 if (cosH0 > 1) {
  return { rise: null, transit: null, set: null, circumpolar: false, neverRises: true };
 }
 const H0deg = Math.acos(cosH0) * RAD;
 const mRise = ((m0 - H0deg / 360.98564736629) % 1 + 1) % 1;
 const mSet = ((m0 + H0deg / 360.98564736629) % 1 + 1) % 1;
 return {
  rise: new Date(dayStartUtcMs + mRise * 86400000),
  transit,
  set: new Date(dayStartUtcMs + mSet * 86400000),
  circumpolar: false,
  neverRises: false
 };
}
/**
 * Compute sunrise, sunset, civil/nautical/astronomical twilight times, and polar day/night flags.
 * @param {Date} date Reference date.
 * @param {number} latDeg Observer latitude in degrees.
 * @param {number} lonDeg Observer longitude in degrees.
 * @returns {{sunrise:Date|null,sunset:Date|null,civilDawn:Date|null,civilDusk:Date|null,nauticalDawn:Date|null,nauticalDusk:Date|null,astroDawn:Date|null,astroDusk:Date|null,polarDay:boolean,polarNight:boolean}} Solar & twilight schedule.
 */
export function sunTimes(date, latDeg, lonDeg) {
 const sun = sunPosition(date);
 const std = riseTransitSet(sun.ra, sun.dec, latDeg, lonDeg, date, -0.833);
 const civil = riseTransitSet(sun.ra, sun.dec, latDeg, lonDeg, date, -6);
 const nautical = riseTransitSet(sun.ra, sun.dec, latDeg, lonDeg, date, -12);
 const astro = riseTransitSet(sun.ra, sun.dec, latDeg, lonDeg, date, -18);
 return {
  sunrise: std.rise,
  solarNoon: std.transit,
  sunset: std.set,
  civilDawn: civil.rise,
  civilDusk: civil.set,
  nauticalDawn: nautical.rise,
  nauticalDusk: nautical.set,
  astroDawn: astro.rise,
  astroDusk: astro.set,
  polarDay: std.circumpolar,
  polarNight: std.neverRises
 };
}
/**
 * Estimate stellar effective temperature (Kelvin) from B-V color index (Ballesteros formula).
 * @param {number} bv Johnson B-V color index.
 * @returns {number} Effective temperature in Kelvin.
 */
export function bvToKelvin(bv) {
 const x = Number.isFinite(bv) ? Math.max(-0.4, Math.min(2.2, bv)) : 0.65;
 return Math.round(4600 * (1 / (0.92 * x + 1.7) + 1 / (0.92 * x + 0.62)));
}
/**
 * Convert a star's B-V color index into an sRGB color triplet for rendering.
 * @param {number} bv Johnson B-V color index.
 * @returns {{r:number,g:number,b:number}} RGB color channels in [0, 255].
 */
export function bvToRgb(bv) {
 const x = Number.isFinite(bv) ? Math.max(-0.4, Math.min(2.0, bv)) : 0.65;
 let r, g, b;
 // Piecewise Planckian locus approximation tuned for natural stargazing display
 if (x < 0.0) {
  const t = (x + 0.4) / 0.4;
  r = 155 + t * 47;
  g = 185 + t * 35;
  b = 255;
 } else if (x < 0.4) {
  const t = x / 0.4;
  r = 202 + t * 48;
  g = 220 + t * 30;
  b = 255 - t * 10;
 } else if (x < 0.8) {
  const t = (x - 0.4) / 0.4;
  r = 250 + t * 5;
  g = 250 - t * 18;
  b = 245 - t * 55;
 } else if (x < 1.3) {
  const t = (x - 0.8) / 0.5;
  r = 255;
  g = 232 - t * 48;
  b = 190 - t * 85;
 } else {
  const t = (x - 1.3) / 0.7;
  r = 255;
  g = 184 - t * 64;
  b = 105 - t * 50;
 }
 const ri = Math.round(Math.max(0, Math.min(255, r)));
 const gi = Math.round(Math.max(0, Math.min(255, g)));
 const bi = Math.round(Math.max(0, Math.min(255, b)));
 const hex = `#${ri.toString(16).padStart(2, "0")}${gi.toString(16).padStart(2, "0")}${bi.toString(16).padStart(2, "0")}`;
 let label = "White";
 if (x < -0.15) label = "Blue";
 else if (x < 0.15) label = "Blue-White";
 else if (x < 0.45) label = "Yellow-White";
 else if (x < 0.85) label = "Yellow";
 else if (x < 1.35) label = "Orange";
 else label = "Orange-Red";
 return { r: ri, g: gi, b: bi, hex, label };
}
export const BORTLE_NELM = {
 1: 7.6,
 2: 7.1,
 3: 6.6,
 4: 6.2,
 5: 5.7,
 6: 5.2,
 7: 4.7,
 8: 4.2,
 9: 3.7
};
export const BORTLE_LABELS = {
 1: "Excellent Dark Sky",
 2: "Typical Dark Sky",
 3: "Rural Sky",
 4: "Rural / Suburban",
 5: "Suburban Sky",
 6: "Bright Suburban",
 7: "Suburban / Urban",
 8: "City Sky",
 9: "Inner-City Sky"
};
/**
 * Compute the effective Naked-Eye / Equipment Limiting Magnitude (NELM) combining
 * Bortle dark-sky baseline, optical aid bonus, solar twilight/daylight attenuation
 * (reduced during solar eclipses), lunar glare (reduced during lunar eclipses),
 * Open-Meteo cloud attenuation, and optional manual override.
 * @param {object} params Atmospheric, optical, and toggle inputs.
 * @returns {{nelm:number,bortleNelm:number,daylightFactor:number,daylightLoss:number,moonlightLoss:number,cloudLoss:number,skyState:string}} Limiting magnitude breakdown.
 */
export function effectiveLimitingMag({
 bortle = 4,
 sunAlt = -30,
 moonAlt = -30,
 moonIllum = 0,
 cloudCoverPct = 0,
 eclipseObscuration = 0,
 lunarEclipseUmbralObs = 0,
 lunarEclipsePenumbralObs = 0,
 equipmentMode = "naked_eye",
 useLightPollution = true,
 useDaylight = true,
 useWeather = false,
 manualMagLimit = null
} = {}) {
 const clampedBortle = Math.max(1, Math.min(9, Math.round(bortle || 4)));
 const bortleNelm = useLightPollution ? (BORTLE_NELM[clampedBortle] ?? 6.2) : 7.6;
 // Equipment bonus: amateur binoculars (+3.2 mag), long exposure (+5.2 mag)
 const equipBonus = equipmentMode === "long_exposure" ? 5.2 : equipmentMode === "amateur" ? 3.2 : 0.0;
 let nelm = bortleNelm + equipBonus;
 // Daylight / twilight attenuation (attenuated nonlinearly during solar eclipse)
 let daylightFactor = 0; // 0 = astro night, 1 = full sun
 let daylightLoss = 0;
 if (useDaylight && sunAlt > -18) {
  if (sunAlt >= 5) {
   daylightFactor = 1.0;
   daylightLoss = 11.5;
  } else if (sunAlt >= -6) {
   const t = (sunAlt + 6) / 11;
   daylightFactor = 0.45 + 0.55 * t;
   daylightLoss = 4.5 + 7.0 * t;
  } else if (sunAlt >= -12) {
   const t = (sunAlt + 12) / 6;
   daylightFactor = 0.12 + 0.33 * t;
   daylightLoss = 1.6 + 2.9 * t;
  } else {
   const t = (sunAlt + 18) / 6;
   daylightFactor = 0.12 * t;
   daylightLoss = 1.6 * t;
  }
  if (eclipseObscuration > 0) {
   const o = Math.max(0, Math.min(1, eclipseObscuration));
   const ecDim = o <= 0.8
    ? 0.15 * Math.pow(o / 0.8, 2)
    : o <= 0.98
    ? 0.15 + 0.40 * ((o - 0.8) / 0.18)
    : 0.55 + 0.33 * ((o - 0.98) / 0.02);
   daylightFactor *= (1 - ecDim);
   daylightLoss *= (1 - ecDim * 0.88);
  }
  nelm -= daylightLoss;
 }
 // Lunar glare (up to ~1.5 mag washout near Full Moon; sharply dims during lunar eclipse)
 let moonlightLoss = 0;
 if (moonAlt > 0 && moonIllum > 0.1) {
  const altFactor = Math.sin(Math.min(90, moonAlt) * DEG);
  const ecDim = Math.max(Math.pow(Math.max(0, Math.min(1, lunarEclipseUmbralObs)), 1.35) * 0.96, Math.max(0, Math.min(1, lunarEclipsePenumbralObs)) * 0.18);
  moonlightLoss = 1.45 * Math.pow(moonIllum, 1.4) * altFactor * (1 - ecDim);
  nelm -= moonlightLoss;
 }
 // Cloud attenuation (convex power curve: moderate partly-cloudy loss, full overcast -6.5 mag)
 let cloudLoss = 0;
 let cloudFactor = 0;
 if (useWeather && Number.isFinite(cloudCoverPct) && cloudCoverPct > 0) {
  cloudFactor = Math.max(0, Math.min(1, cloudCoverPct / 100));
  cloudLoss = Math.pow(cloudFactor, 1.6) * 6.5;
  nelm -= cloudLoss;
 }
 if (Number.isFinite(manualMagLimit)) {
  nelm = Math.min(nelm, manualMagLimit);
 }
 return {
  nelm: Number(nelm.toFixed(2)),
  bortleNelm,
  daylightFactor: Number(daylightFactor.toFixed(3)),
  daylightLoss: Number(daylightLoss.toFixed(2)),
  moonlightLoss: Number(moonlightLoss.toFixed(2)),
  cloudFactor: Number(cloudFactor.toFixed(3)),
  cloudLoss: Number(cloudLoss.toFixed(2))
 };
}
const METEOR_SHOWERS = [
 { name: "Quadrantids", month: 1, day: 3, before: 6, after: 9, zhr: 110, ra: 15.33, dec: 49, speed: 41, parent: "2003 EH1" },
 { name: "Lyrids", month: 4, day: 22, before: 8, after: 8, zhr: 18, ra: 18.07, dec: 34, speed: 49, parent: "Comet Thatcher" },
 { name: "Eta Aquariids", month: 5, day: 6, before: 17, after: 22, zhr: 50, ra: 22.53, dec: -1, speed: 66, parent: "1P/Halley" },
 { name: "Southern Delta Aquariids", month: 7, day: 30, before: 18, after: 24, zhr: 25, ra: 22.67, dec: -16, speed: 41, parent: "96P/Machholz" },
 { name: "Perseids", month: 8, day: 12, before: 26, after: 12, zhr: 100, ra: 3.20, dec: 58, speed: 59, parent: "109P/Swift-Tuttle" },
 { name: "Orionids", month: 10, day: 21, before: 19, after: 17, zhr: 20, ra: 6.33, dec: 16, speed: 66, parent: "1P/Halley" },
 { name: "Leonids", month: 11, day: 17, before: 11, after: 13, zhr: 15, ra: 10.13, dec: 22, speed: 71, parent: "55P/Tempel-Tuttle" },
 { name: "Geminids", month: 12, day: 14, before: 10, after: 3, zhr: 120, ra: 7.47, dec: 33, speed: 35, parent: "3200 Phaethon" },
 { name: "Ursids", month: 12, day: 22, before: 5, after: 4, zhr: 10, ra: 14.47, dec: 76, speed: 33, parent: "8P/Tuttle" }
];
export const PERIODIC_COMETS = [
 { name: "1P/Halley", designation: "1P/Halley", orbit: { tpJd: 2446470.95, q: 0.58598, e: 0.96714, omegaDeg: 111.332, nodeDeg: 58.42, inclDeg: 162.263, H: 5.5, k: 4.0 } },
 { name: "2P/Encke", designation: "2P/Encke", orbit: { tpJd: 2461445.0, q: 0.336, e: 0.8482, omegaDeg: 186.55, nodeDeg: 334.57, inclDeg: 11.78, H: 10.8, k: 4.0 } },
 { name: "12P/Pons-Brooks", designation: "12P/Pons-Brooks", orbit: { tpJd: 2460421.6, q: 0.781, e: 0.9545, omegaDeg: 199.0, nodeDeg: 255.9, inclDeg: 74.19, H: 5.0, k: 4.0 } },
 { name: "67P/Churyumov-Gerasimenko", designation: "67P/Churyumov-Gerasimenko", orbit: { tpJd: 2459521.0, q: 1.211, e: 0.6499, omegaDeg: 22.1, nodeDeg: 36.3, inclDeg: 3.87, H: 13.5, k: 4.0 } }
];
function findMoonPhaseDate(startDate, targetDeg, maxDays = 32) {
 const stepMs = 6 * 3600000;
 let prevTime = startDate.getTime();
 let prevDiff = normDeg(moonPosition(new Date(prevTime)).elongLon - targetDeg);
 if (prevDiff > 180) prevDiff -= 360;
 for (let h = 6; h <= maxDays * 24; h += 6) {
  const t = startDate.getTime() + h * 3600000;
  let diff = normDeg(moonPosition(new Date(t)).elongLon - targetDeg);
  if (diff > 180) diff -= 360;
  if (prevDiff <= 0 && diff >= 0 && Math.abs(diff - prevDiff) < 90) {
   // Bisection refinement to ~1 minute
   let lo = prevTime;
   let hi = t;
   for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    let md = normDeg(moonPosition(new Date(mid)).elongLon - targetDeg);
    if (md > 180) md -= 360;
    if (md < 0) lo = mid;
    else hi = mid;
   }
   return new Date((lo + hi) / 2);
  }
  prevTime = t;
  prevDiff = diff;
 }
 return null;
}
/**
 * Generate offline astronomical events (major meteor showers, lunar phases,
 * planetary oppositions/elongations, seasons, and eclipses) across a date window.
 * @param {Date} [startDate=new Date()] Window start date.
 * @param {number} [days=30] Number of days to scan.
 * @param {number} [latDeg=0] Observer latitude in degrees.
 * @param {number} [lonDeg=0] Observer longitude in degrees.
 * @returns {{moonPhases:Array<object>,showers:Array<object>,planets:Array<object>,seasons:Array<object>,eclipses:Array<object>}} Categorized event lists.
 */
export function upcomingEvents(startDate = new Date(), days = 30, latDeg = 0, lonDeg = 0) {
 const clampedDays = Math.max(1, Math.min(732, days));
 const startMs = startDate.getTime();
 const endMs = startMs + clampedDays * 86400000;
 // 1. All lunar quarters & deterministic eclipses across window
 const quarterDefs = [
  { name: "New Moon", deg: 0 },
  { name: "First Quarter", deg: 90 },
  { name: "Full Moon", deg: 180 },
  { name: "Last Quarter", deg: 270 }
 ];
 const moonPhases = [];
 const eclipses = [];
 for (const q of quarterDefs) {
  let cursor = startDate;
  while (cursor.getTime() < endMs) {
   const remDays = Math.min(35, (endMs - cursor.getTime()) / 86400000 + 2);
   const dt = findMoonPhaseDate(cursor, q.deg, remDays);
   if (!dt || dt.getTime() > endMs) break;
   moonPhases.push({ kind: "moon_phase", name: q.name, date: dt });
   if (q.deg === 0 || q.deg === 180) {
    const m = moonPosition(dt);
    const absLat = Math.abs(m.eclLat);
    if (q.deg === 0 && absLat < 1.55) {
     const g = findGreatestSolarEclipsePoint(dt);
     const check = findLocalSolarEclipse(g.date, g.lat, g.lon);
     if (check.maxObscuration > 0.005) {
      eclipses.push({
       kind: "solar_eclipse",
       name: check.isTotal ? "Total Solar Eclipse" : check.isAnnular ? "Annular Solar Eclipse" : "Partial Solar Eclipse",
       date: dt,
       eclLat: Number(m.eclLat.toFixed(2))
      });
     }
    } else if (q.deg === 180 && absLat < 1.55) {
     eclipses.push({
      kind: "lunar_eclipse",
      name: absLat < 0.45 ? "Total Lunar Eclipse" : absLat < 1.02 ? "Partial Lunar Eclipse" : "Penumbral Lunar Eclipse",
      date: dt,
      eclLat: Number(m.eclLat.toFixed(2))
     });
    }
   }
   cursor = new Date(dt.getTime() + 25 * 86400000);
  }
 }
 moonPhases.sort((a, b) => a.date.getTime() - b.date.getTime());
 eclipses.sort((a, b) => a.date.getTime() - b.date.getTime());
 // 2. Meteor showers intersecting window (using real IMO active spans)
 const showers = [];
 const startYear = startDate.getUTCFullYear();
 const endYear = new Date(endMs).getUTCFullYear() + 1;
 for (let yr = startYear; yr <= endYear; yr++) {
  for (const sh of METEOR_SHOWERS) {
   const peakDate = new Date(Date.UTC(yr, sh.month - 1, sh.day, 4, 0, 0));
   const ms = peakDate.getTime();
   const bDays = sh.before || 4;
   const aDays = sh.after || 4;
   if (ms + aDays * 86400000 >= startMs && ms - bDays * 86400000 <= endMs) {
    const radHoriz = equatorialToHorizontal(sh.ra, sh.dec, latDeg, lonDeg, peakDate);
    const moonAtPeak = moonPosition(peakDate);
    showers.push({
     kind: "meteor_shower",
     name: sh.name,
     date: peakDate,
     activeBeforeDays: bDays,
     activeAfterDays: aDays,
     zhr: sh.zhr,
     speedKms: sh.speed,
     parent: sh.parent,
     radiantRa: sh.ra,
     radiantDec: sh.dec,
     radiantAltAtPeak: Number(radHoriz.alt.toFixed(1)),
     moonIllumPct: Math.round(moonAtPeak.illumination * 100)
    });
   }
  }
 }
 showers.sort((a, b) => a.date.getTime() - b.date.getTime());
 // 3. Planetary highlights at startDate
 const planets = planetPositions(startDate).map((p) => {
  const h = equatorialToHorizontal(p.ra, p.dec, latDeg, lonDeg, startDate);
  let note = "Normal visibility";
  if ((p.name === "Mercury" || p.name === "Venus") && p.elongationDeg >= 18) {
   note = `Well placed (${p.elongationDeg}° from Sun)`;
  } else if (p.elongationDeg >= 150) {
   note = `Near opposition (${p.elongationDeg}° from Sun — up all night!)`;
  } else if (p.elongationDeg < 15) {
   note = `Too close to Sun (${p.elongationDeg}°)`;
  }
  return { ...p, alt: Number(h.alt.toFixed(1)), az: Number(h.az.toFixed(1)), compass: h.compass, note };
 });
 // 4. Seasons (equinoxes / solstices within window)
 const seasonTargets = [
  { name: "March Equinox", deg: 0 },
  { name: "June Solstice", deg: 90 },
  { name: "September Equinox", deg: 180 },
  { name: "December Solstice", deg: 270 }
 ];
 const seasons = [];
 let prevLon = sunPosition(startDate).eclLon;
 for (let d = 1; d <= clampedDays; d++) {
  const dt = new Date(startMs + d * 86400000);
  const lon = sunPosition(dt).eclLon;
  for (const s of seasonTargets) {
   const crossed =
    s.deg === 0
     ? prevLon > 350 && lon < 10
     : prevLon < s.deg && lon >= s.deg;
   if (crossed) {
    let lo = startMs + (d - 1) * 86400000;
    let hi = startMs + d * 86400000;
    for (let iter = 0; iter < 8; iter++) {
     const mid = (lo + hi) * 0.5;
     const mLon = sunPosition(new Date(mid)).eclLon;
     const past = s.deg === 0 ? mLon < 180 : mLon >= s.deg;
     if (past) hi = mid;
     else lo = mid;
    }
    seasons.push({ kind: "season", name: s.name, date: new Date((lo + hi) * 0.5) });
   }
  }
  prevLon = lon;
 }
 return { moonPhases, showers, planets, seasons, eclipses };
}
/**
 * Format Right Ascension in hours as `HHh MMm SSs`.
 * @param {number} raHours Right ascension in hours.
 * @returns {string} Formatted RA string.
 */
export function formatRa(raHours) {
 const totalSec = Math.round(normHours(raHours) * 3600) % 86400;
 const h = Math.floor(totalSec / 3600);
 const m = Math.floor((totalSec % 3600) / 60);
 const s = totalSec % 60;
 return `${String(h).padStart(2, "0")}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
}
/**
 * Format Declination in degrees as `±DD° MM' SS"`.
 * @param {number} decDeg Declination in degrees.
 * @returns {string} Formatted Dec string.
 */
export function formatDec(decDeg) {
 const sign = decDeg < 0 ? "-" : "+";
 const totalSec = Math.round(Math.abs(decDeg) * 3600);
 const d = Math.floor(totalSec / 3600);
 const m = Math.floor((totalSec % 3600) / 60);
 const s = totalSec % 60;
 return `${sign}${String(d).padStart(2, "0")}° ${String(m).padStart(2, "0")}' ${String(s).padStart(2, "0")}"`;
}
