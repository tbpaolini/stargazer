/** @file Core astronomical ephemeris, coordinate transform, eclipse geometry, comet orbital mechanics and realistic sky-visibility engine for Stargazer; Pure, dependency-free ES module shared by both the Screen UI and backend */
const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
/** Normalize an angle deg into [0, 360) @param {num} d Angle deg @returns {num} norm. angle in [0, 360) */
export function normDeg(d) {
 return ((d % 360) + 360) % 360;
}
/** Normalize a time/RA angle hr into [0, 24) @param {num} h Value hr @returns {num} norm. value in [0, 24) */
export function normHours(h) {
 return ((h % 24) + 24) % 24;
}
/** Convert a JavaScript Date to Julian Date (JD) @param {Date} [date=new Date()] UTC Date instance @returns {num} Julian Date */
export function julianDate(date = new Date()) {
 return date.getTime() / 86400000 + 2440587.5;
}
/** Compute Greenwich Mean Sidereal Time (GMST) hr using the IAU 1982 polynomial @param {num} jd Julian Date @returns {num} GMST hr [0, 24) */
export function gmst(jd) {
 const T = (jd - 2451545.0) / 36525.0;
 const deg =
	280.46061837 +
	360.98564736629 * (jd - 2451545.0) +
	0.000387933 * T * T -
	(T * T * T) / 38710000.0;
 return normDeg(deg) / 15.0;
}
/** Approximate ΔT = TT − UT1 s (Espenak & Meeus polynomials, ~1s accuracy 1950–2050) @param {num} year Decimal Gregorian year @returns {num} ΔT s */
export function deltaTSeconds(year) {
 if (year >= 2005 && year < 2050) { const t = year - 2000; return 62.92 + 0.32217 * t + 0.005589 * t * t; }
 if (year >= 1986 && year < 2005) { const t = year - 2000; return 63.86 + 0.3345 * t - 0.060374 * t * t + 0.0017275 * t ** 3 + 0.000651814 * t ** 4 + 0.00002373599 * t ** 5; }
 if (year >= 2050 && year <= 2150) return -20 + 32 * ((year - 1820) / 100) ** 2 - 0.5628 * (2150 - year);
 if (year >= 1961 && year < 1986) { const t = year - 1975; return 45.45 + 1.067 * t - t * t / 260 - t ** 3 / 718; }
 if (year >= 1941 && year < 1961) { const t = year - 1950; return 29.07 + 0.407 * t - t * t / 233 + t ** 3 / 2547; }
 if (year >= 1920 && year < 1941) { const t = year - 1920; return 21.20 + 0.84493 * t - 0.076100 * t * t + 0.0020936 * t ** 3; }
 if (year >= 1900 && year < 1920) { const t = year - 1900; return -2.79 + 1.494119 * t - 0.0598939 * t * t + 0.0061966 * t ** 3 - 0.000197 * t ** 4; }
 const u = (year - 1820) / 100;
 return -20 + 32 * u * u;
}
/** Convert a JavaScript Date to Terrestrial Time Julian Date (JDE / TT) @param {Date} [date=new Date()] UTC Date instance @returns {num} Julian Ephemeris Date (TT) */
export function julianDateTT(date = new Date()) {
 const y = date.getUTCFullYear() + (date.getUTCMonth() + 0.5) / 12;
 return julianDate(date) + deltaTSeconds(y) / 86400;
}
/** Compute mean/true obliquity and low-precision IAU nutation in longitude & obliquity (Meeus Ch. 22) @param {num} T Julian centuries since J2000.0 (TT) @returns {{dPsiDeg:num,dEpsDeg:num,meanObliqDeg:num,trueObliqRad:num}} Nutation state */
export function nutation(T) {
 const om = (125.04452 - 1934.136261 * T) * DEG;
 const L0 = (280.4665 + 36000.7698 * T) * DEG;
 const Lp = (218.3165 + 481267.8813 * T) * DEG;
 const dPsiDeg = (-17.20 * Math.sin(om) - 1.32 * Math.sin(2 * L0) - 0.23 * Math.sin(2 * Lp) + 0.21 * Math.sin(2 * om)) / 3600;
 const dEpsDeg = (9.20 * Math.cos(om) + 0.57 * Math.cos(2 * L0) + 0.10 * Math.cos(2 * Lp) - 0.09 * Math.cos(2 * om)) / 3600;
 const meanObliqDeg = 23.43929111 - 0.013004167 * T - 1.6389e-7 * T * T + 5.036e-7 * T * T * T;
 return { dPsiDeg, dEpsDeg, meanObliqDeg, trueObliqRad: (meanObliqDeg + dEpsDeg) * DEG };
}
/** Compute 3×3 IAU 1976 Lieske precession matrix from J2000.0 mean equatorial frame to mean equinox of date @param {num} T Julian centuries since J2000.0 @returns {num[]} Row-major 9-element rotation matrix `P` (`v_date = P * v_J2000`) */
export function precessMatrix(T) {
 const zeta = (2306.2181 * T + 0.30188 * T * T + 0.017998 * T * T * T) * DEG / 3600;
 const z = (2306.2181 * T + 1.09468 * T * T + 0.018203 * T * T * T) * DEG / 3600;
 const th = (2004.3109 * T - 0.42665 * T * T - 0.041833 * T * T * T) * DEG / 3600;
 const cZ = Math.cos(zeta), sZ = Math.sin(zeta), cz = Math.cos(z), sz = Math.sin(z), cT = Math.cos(th), sT = Math.sin(th);
 return [
	cZ * cT * cz - sZ * sz, -sZ * cT * cz - cZ * sz, -sT * cz,
	cZ * cT * sz + sZ * cz, -sZ * cT * sz + cZ * cz, -sT * sz,
	cZ * sT, -sZ * sT, cT
 ];
}
/** Precess equatorial coords between J2000.0 and mean equinox of date (IAU 1976 Lieske) @param {num} raHours Right ascension hr @param {num} decDeg Declination deg @param {Date} [date=new Date()] Target epoch Date @param {bool} [toJ2000=false] If true, convert Of-Date → J2000; else J2000 → Of-Date @returns {{ra:num,dec:num}} Precessed RA (hours) and Dec (deg) */
export function precessRaDec(raHours, decDeg, date = new Date(), toJ2000 = false) {
 const T = (julianDateTT(date) - 2451545.0) / 36525.0;
 if (Math.abs(T) < 1e-6) return { ra: normHours(raHours), dec: decDeg };
 const P = precessMatrix(T);
 const ra = raHours * 15 * DEG, dec = decDeg * DEG, cd = Math.cos(dec);
 const x = cd * Math.cos(ra), y = cd * Math.sin(ra), z = Math.sin(dec);
 const ox = toJ2000 ? P[0] * x + P[3] * y + P[6] * z : P[0] * x + P[1] * y + P[2] * z;
 const oy = toJ2000 ? P[1] * x + P[4] * y + P[7] * z : P[3] * x + P[4] * y + P[5] * z;
 const oz = toJ2000 ? P[2] * x + P[5] * y + P[8] * z : P[6] * x + P[7] * y + P[8] * z;
 return { ra: normDeg(Math.atan2(oy, ox) * RAD) / 15, dec: Math.asin(Math.max(-1, Math.min(1, oz))) * RAD };
}
/** Compute Local Mean Sidereal Time (LMST) hr @param {num} jd Julian Date (UT1) @param {num} lonDeg Observer east longitude deg @returns {num} LMST hr [0, 24) */
export function lmst(jd, lonDeg) {
 return normHours(gmst(jd) + lonDeg / 15.0);
}
/** Compute Local Apparent Sidereal Time (LAST) hr including equation of equinoxes @param {num} jd Julian Date (UT1) @param {num} lonDeg Observer east longitude deg @returns {num} LAST hr [0, 24) */
export function lastHours(jd, lonDeg) {
 const n = nutation((jd - 2451545.0) / 36525.0);
 return normHours(gmst(jd) + (n.dPsiDeg * Math.cos(n.trueObliqRad)) / 15.0 + lonDeg / 15.0);
}
const COMPASS_POINTS = [
 "N", "NNE", "NE", "ENE",
 "E", "ESE", "SE", "SSE",
 "S", "SSW", "SW", "WSW",
 "W", "WNW", "NW", "NNW"
];
/** Map an az deg to a 16-point cardinal compass label @param {num} azDeg az deg (0=N, 90=E) @returns {str} Compass label (e.g., "N", "SSW") */
export function compassLabel(azDeg) {
 const idx = Math.round(normDeg(azDeg) / 22.5) % 16;
 return COMPASS_POINTS[idx];
}
/** Sæmundsson's atmospheric refraction formula (Meeus Eq. 16.4, true → apparent alt), smoothly tapered to zero between −1.0° and −2.5° so no discontinuity occurs near the horizon @param {num} trueAltDeg Geometric (unrefracted) alt deg @returns {num} Refraction lift deg (>= 0) */
export function refractionDeg(trueAltDeg) {
 if (trueAltDeg <= -2.5) return 0;
 const h = Math.max(-1.0, trueAltDeg);
 const arcmin = 1.02 / Math.tan((h + 10.3 / (h + 5.11)) * DEG);
 const base = Math.max(0, arcmin / 60.0);
 if (trueAltDeg < -1.0) {
	const t = (trueAltDeg + 2.5) / 1.5;
	return base * (0.5 - 0.5 * Math.cos(Math.PI * t));
 }
 return base;
}
/** Bennett's inverse atmospheric refraction formula (Meeus Eq. 16.3, apparent → true alt) @param {num} appAltDeg Apparent (refracted) alt deg @returns {num} Refraction subtraction deg (>= 0) */
export function inverseRefractionDeg(appAltDeg) {
 if (appAltDeg <= -2.5) return 0;
 const h = Math.max(-0.5, appAltDeg);
 const arcmin = 1.0 / Math.tan((h + 7.31 / (h + 4.4)) * DEG);
 const base = Math.max(0, arcmin / 60.0);
 if (appAltDeg < -0.5) {
	const t = (appAltDeg + 2.5) / 2.0;
	return base * (0.5 - 0.5 * Math.cos(Math.PI * t));
 }
 return base;
}
/** Atmospheric extinction in magnitudes using Pickering (2002) airmass relative to zenith @param {num} altDeg alt deg @param {num} [k=0.25] Extinction coefficient (mag/airmass) @returns {num} Extinction loss in magnitudes (>= 0) */
export function extinctionMag(altDeg, k = 0.25) {
 if (!Number.isFinite(altDeg)) return 0;
 const h = Math.max(0.2, Math.min(90, altDeg));
 const X = 1 / Math.sin((h + 244 / (165 + 47 * Math.pow(h, 1.1))) * DEG);
 return Math.max(0, k * (X - 1));
}
/** Convert Equatorial coords (RA/Dec) to local Horizontal coords (Alt/Az); Precesses J2000 inputs to Of-Date automatically unless `opts.ofDate` is true @param {num} raHours Right ascension hr @param {num} decDeg Declination deg @param {num} latDeg Lat deg @param {num} lonDeg Lon deg @param {Date} [date=new Date()] Time @param {bool} [applyRefraction=true] Whether to add atmospheric refraction @param {{ofDate?:bool}} [opts] Frame opts (`ofDate: true` skips precession) @returns {{alt:num,trueAlt:num,az:num,compass:str,haHours:num}} Horizontal pos */
export function equatorialToHorizontal(raHours, decDeg, latDeg, lonDeg, date = new Date(), applyRefraction = true, opts = {}) {
 const eq = opts && opts.ofDate ? { ra: raHours, dec: decDeg } : precessRaDec(raHours, decDeg, date, false);
 const jd = julianDate(date);
 const lst = lastHours(jd, lonDeg);
 const haDeg = normDeg((lst - eq.ra) * 15.0);
 const ha = haDeg * DEG, dec = eq.dec * DEG, lat = latDeg * DEG;
 const sinAlt = Math.sin(dec) * Math.sin(lat) + Math.cos(dec) * Math.cos(lat) * Math.cos(ha);
 const trueAlt = Math.asin(Math.max(-1, Math.min(1, sinAlt))) * RAD;
 const y = -Math.sin(ha) * Math.cos(dec);
 const x = Math.sin(dec) * Math.cos(lat) - Math.cos(dec) * Math.sin(lat) * Math.cos(ha);
 const az = normDeg(Math.atan2(y, x) * RAD);
 const alt = applyRefraction ? trueAlt + refractionDeg(trueAlt) : trueAlt;
 return { alt, trueAlt, az, compass: compassLabel(az), haHours: haDeg / 15.0 };
}
/** Convert local Horizontal coords (Alt/Az) back to Equatorial (RA/Dec, J2000 by def) @param {num} altDeg alt deg @param {num} azDeg az deg @param {num} latDeg Lat deg @param {num} lonDeg Lon deg @param {Date} [date=new Date()] Time @param {{applyRefraction?:bool,ofDate?:bool}} [opts] Refraction/frame opts @returns {{ra:num,dec:num}} Equatorial RA (hours) and Dec (deg) */
export function horizontalToEquatorial(altDeg, azDeg, latDeg, lonDeg, date = new Date(), opts = {}) {
 const useRefr = opts?.applyRefraction !== false;
 const trueAlt = useRefr ? altDeg - inverseRefractionDeg(altDeg) : altDeg;
 const jd = julianDate(date);
 const lst = lastHours(jd, lonDeg);
 const alt = trueAlt * DEG, az = azDeg * DEG, lat = latDeg * DEG;
 const sinDec = Math.sin(alt) * Math.sin(lat) + Math.cos(alt) * Math.cos(lat) * Math.cos(az);
 const dec = Math.asin(Math.max(-1, Math.min(1, sinDec))) * RAD;
 const y = -Math.sin(az) * Math.cos(alt);
 const x = Math.sin(alt) * Math.cos(lat) - Math.cos(alt) * Math.sin(lat) * Math.cos(az);
 const haDeg = normDeg(Math.atan2(y, x) * RAD);
 const ra = normHours(lst - haDeg / 15.0);
 return opts?.ofDate ? { ra, dec } : precessRaDec(ra, dec, date, true);
}
/** Mean obliquity of the ecliptic rad at Julian centuries T from J2000.0 @param {num} T Julian centuries since J2000.0 @returns {num} Obliquity angle rad */
export function obliquityRad(T) {
 const epsDeg = 23.439291 - 0.0130042 * T - 1.64e-7 * T * T;
 return epsDeg * DEG;
}
/** Convert ecliptic (lon, lat) to equatorial (RA, Dec) using pole-safe cosine form @param {num} lonDeg Ecliptic longitude deg @param {num} latDeg Ecliptic latitude deg @param {num} T Julian centuries since J2000.0 @param {num} [epsOverrideRad] explicit obliquity rad (e.g., true obliquity) @returns {{ra:num,dec:num}} Equatorial RA (hours) and Dec (deg) */
export function eclipticToEquatorial(lonDeg, latDeg, T, epsOverrideRad = null) {
 const lon = lonDeg * DEG, lat = latDeg * DEG;
 const eps = epsOverrideRad !== null ? epsOverrideRad : obliquityRad(T);
 const cl = Math.cos(lat);
 const sinDec = Math.sin(lat) * Math.cos(eps) + cl * Math.sin(eps) * Math.sin(lon);
 const dec = Math.asin(Math.max(-1, Math.min(1, sinDec))) * RAD;
 const y = cl * Math.sin(lon) * Math.cos(eps) - Math.sin(lat) * Math.sin(eps);
 const x = cl * Math.cos(lon);
 const ra = normDeg(Math.atan2(y, x) * RAD) / 15.0;
 return { ra, dec };
}
/** Convert IAU 1958 Galactic coords (l, b) to Equatorial J2000 (RA, Dec) @param {num} lDeg Galactic longitude deg @param {num} bDeg Galactic latitude deg @returns {{ra:num,dec:num}} Equatorial RA (hours) and Dec (deg) */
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
/** Row-major 3x3 rotation matrix from Equatorial J2000 unit vectors to Galactic unit vectors */
export const EQ_TO_GAL = [
 [-0.0548755604, -0.8734370902, -0.4838350155],
 [ 0.4941094279, -0.4448296300,  0.7469822445],
 [-0.8676661490, -0.1980763734,  0.4559837762]
];
/** Convert Equatorial J2000 (RA, Dec) to Galactic coords (l, b) @param {num} raHours Right ascension hr @param {num} decDeg Declination deg @returns {{l:num,b:num}} Galactic longitude [0, 360) and latitude [-90, 90] deg */
export function equatorialToGalactic(raHours, decDeg) {
 const ra = raHours * 15 * DEG, dec = decDeg * DEG, cd = Math.cos(dec);
 const x = cd * Math.cos(ra), y = cd * Math.sin(ra), z = Math.sin(dec);
 const gx = EQ_TO_GAL[0][0] * x + EQ_TO_GAL[0][1] * y + EQ_TO_GAL[0][2] * z;
 const gy = EQ_TO_GAL[1][0] * x + EQ_TO_GAL[1][1] * y + EQ_TO_GAL[1][2] * z;
 const gz = EQ_TO_GAL[2][0] * x + EQ_TO_GAL[2][1] * y + EQ_TO_GAL[2][2] * z;
 return { l: normDeg(Math.atan2(gy, gx) * RAD), b: Math.asin(Math.max(-1, Math.min(1, gz))) * RAD };
}
/** Compute apparent geocentric Sun pos (Meeus Ch. 25, evaluated in TT with shared nutation) @param {Date} [date=new Date()] Time @returns {{id:str,name:str,type:str,ra:num,dec:num,raJ2000:num,decJ2000:num,eclLon:num,distAU:num,mag:num,angDiamArcsec:num,color:str,tempK:num,credit:str}} Solar ephemeris */
export function sunPosition(date = new Date()) {
 const T = (julianDateTT(date) - 2451545.0) / 36525.0;
 const L0 = normDeg(280.46646 + 36000.76983 * T + 0.0003032 * T * T);
 const M = normDeg(357.52911 + 35999.05029 * T - 0.0001537 * T * T);
 const e = 0.016708634 - 0.000042037 * T - 0.0000001267 * T * T;
 const Mrad = M * DEG;
 const C = (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(Mrad) + (0.019993 - 0.000101 * T) * Math.sin(2 * Mrad) + 0.000289 * Math.sin(3 * Mrad);
 const distAU = (1.000001018 * (1 - e * e)) / (1 + e * Math.cos((M + C) * DEG));
 const nut = nutation(T);
 const appLon = L0 + C - 0.00569 + nut.dPsiDeg;
 const { ra, dec } = eclipticToEquatorial(appLon, 0, T, nut.trueObliqRad);
 const j2 = precessRaDec(ra, dec, date, true);
 return {
	id: "Sun", name: "Sun", type: "Star (G2V)", ra, dec, raJ2000: j2.ra, decJ2000: j2.dec,
	eclLon: normDeg(appLon), distAU, mag: -26.74, angDiamArcsec: 1919.26 / distAU,
	color: "#fff3c4", tempK: 5778, credit: "Meeus Solar Ephemeris (TT)"
 };
}
// Meeus Table 47.A: [D, M, M', F, Σl (1e-6°), Σr (1e-3 km)]
const ELP_LR=[[0,0,1,0,6288774,-20905355],[2,0,-1,0,1274027,-3699111],[2,0,0,0,658314,-2955968],[0,0,2,0,213618,-569925],[0,1,0,0,-185116,48888],[0,0,0,2,-114332,-3149],[2,0,-2,0,58793,246158],[2,-1,-1,0,57066,-152138],[2,0,1,0,53322,-170733],[2,-1,0,0,45758,-204586],[0,1,-1,0,-40923,-129620],[1,0,0,0,-34720,108743],[0,1,1,0,-30383,104755],[2,0,0,-2,15327,10321],[0,0,1,2,-12528,0],[0,0,1,-2,10980,79661],[4,0,-1,0,10675,-34782],[0,0,3,0,10034,-23210],[4,0,-2,0,8548,-21636],[2,1,-1,0,-7888,24208],[2,1,0,0,-6766,30824],[1,0,-1,0,-5163,-8379],[1,1,0,0,4987,-16675],[2,-1,1,0,4036,-12831],[2,0,2,0,3994,-10445],[4,0,0,0,3861,-11650],[2,0,-3,0,3665,14403],[0,1,-2,0,-2689,-7003],[2,0,-1,2,-2602,0],[2,-1,-2,0,2390,10056],[1,0,1,0,-2348,6322],[2,-2,0,0,2236,-9884],[0,1,2,0,-2120,5751],[0,2,0,0,-2069,0],[2,-2,-1,0,2048,-4950],[2,0,1,-2,-1773,4130],[2,0,0,2,-1595,0],[4,-1,-1,0,1215,-3958],[0,0,2,2,-1110,0],[3,0,-1,0,-892,3258],[2,1,1,0,-810,2616],[4,-1,-2,0,759,-1897],[0,2,-1,0,-713,-2117],[2,2,-1,0,-700,2354],[2,1,-2,0,691,0],[2,-1,0,-2,596,0],[4,0,1,0,549,-1423],[0,0,4,0,537,-1117],[4,-1,0,0,520,-1571],[1,0,-2,0,-487,-1739],[2,1,0,-2,-399,0],[0,0,2,-2,-381,-4421],[1,1,1,0,351,0],[3,0,-2,0,-340,0],[4,0,-3,0,330,0],[2,-1,2,0,327,0],[0,2,1,0,-323,1165],[1,1,-1,0,299,0],[2,0,3,0,294,0],[2,0,-1,-2,0,8752]];
// Meeus Table 47.B: [D, M, M', F, Σb (1e-6°)]
const ELP_B=[[0,0,0,1,5128122],[0,0,1,1,280602],[0,0,1,-1,277693],[2,0,0,-1,173237],[2,0,-1,1,55413],[2,0,-1,-1,46271],[2,0,0,1,32573],[0,0,2,1,17198],[2,0,1,-1,9266],[0,0,2,-1,8822],[2,-1,0,-1,8216],[2,0,-2,-1,4324],[2,0,1,1,4200],[2,1,0,-1,-3359],[2,-1,-1,1,2463],[2,-1,0,1,2211],[2,-1,-1,-1,2065],[0,1,-1,-1,-1870],[4,0,-1,-1,1828],[0,1,0,1,-1794],[0,0,0,3,-1749],[0,1,-1,1,-1565],[1,0,0,1,-1491],[0,1,1,1,-1475],[0,1,1,-1,-1410],[0,1,0,-1,-1344],[1,0,0,-1,-1335],[0,0,3,1,1107],[4,0,0,-1,1021],[4,0,-1,1,833],[0,0,1,-3,777],[4,0,-2,1,671],[2,0,0,-3,607],[2,0,2,-1,596],[2,-1,1,-1,491],[2,0,-2,1,-451],[0,0,3,-1,439],[2,0,2,1,422],[2,0,-3,-1,421],[2,1,-1,1,-366],[2,1,0,1,-351],[4,0,0,1,331],[2,-1,1,1,315],[2,-2,0,-1,302],[0,0,1,3,-283],[2,1,1,-1,-229],[1,1,0,-1,223],[1,1,0,1,223],[0,1,-2,-1,-220],[2,1,-1,-1,-220],[1,0,1,1,-185],[2,-1,-2,-1,181],[0,1,2,1,-177],[4,0,-2,-1,176],[4,-1,-1,-1,166],[1,0,1,-1,-164],[4,0,1,-1,132],[1,0,-1,-1,-119],[4,-1,0,-1,115],[2,-2,0,1,107]];
/** Compute geocentric lunar pos, distance, illumination and phase using full 60-term Meeus ELP-2000/82 series (Tables 47.A/47.B + A1–A3), evaluated in TT with shared nutation @param {Date} [date=new Date()] Time @returns {obj} Lunar ephemeris with Of-Date (`ra,dec`) and J2000 (`raJ2000,decJ2000`) coords */
export function moonPosition(date = new Date()) {
 const T = (julianDateTT(date) - 2451545.0) / 36525.0;
 const T2 = T * T, T3 = T2 * T, T4 = T3 * T;
 const Lp = normDeg(218.3164477 + 481267.88123421 * T - 0.0015786 * T2 + T3 / 538841 - T4 / 65194000);
 const D = normDeg(297.8501921 + 445267.1114034 * T - 0.0018819 * T2 + T3 / 545868 - T4 / 113065000);
 const M = normDeg(357.5291092 + 35999.0502909 * T - 0.0001536 * T2 + T3 / 24490000);
 const Mp = normDeg(134.9633964 + 477198.8675055 * T + 0.0087414 * T2 + T3 / 69699 - T4 / 14712000);
 const F = normDeg(93.2720950 + 483202.0175233 * T - 0.0036539 * T2 - T3 / 3526000 + T4 / 863310000);
 const Lpr = Lp * DEG, Dr = D * DEG, Mr = M * DEG, Mpr = Mp * DEG, Fr = F * DEG;
 const A1 = (119.75 + 131.849 * T) * DEG, A2 = (53.09 + 479264.29 * T) * DEG, A3 = (313.45 + 481266.484 * T) * DEG;
 const E = 1 - 0.002516 * T - 0.0000074 * T2, E2 = E * E;
 let sumL = 3958 * Math.sin(A1) + 1962 * Math.sin(Lpr - Fr) + 318 * Math.sin(A2);
 let sumR = 0;
 let sumB = -2235 * Math.sin(Lpr) + 382 * Math.sin(A3) + 175 * Math.sin(A1 - Fr) + 175 * Math.sin(A1 + Fr) + 127 * Math.sin(Lpr - Mpr) - 115 * Math.sin(Lpr + Mpr);
 for (let i = 0; i < ELP_LR.length; i++) {
	const [cd, cm, cmp, cf, cl, cr] = ELP_LR[i];
	const arg = cd * Dr + cm * Mr + cmp * Mpr + cf * Fr;
	const ef = cm === 0 ? 1 : (Math.abs(cm) === 1 ? E : E2);
	if (cl) sumL += cl * ef * Math.sin(arg);
	if (cr) sumR += cr * ef * Math.cos(arg);
 }
 for (let i = 0; i < ELP_B.length; i++) {
	const [cd, cm, cmp, cf, cb] = ELP_B[i];
	const ef = cm === 0 ? 1 : (Math.abs(cm) === 1 ? E : E2);
	sumB += cb * ef * Math.sin(cd * Dr + cm * Mr + cmp * Mpr + cf * Fr);
 }
 const nut = nutation(T);
 const eclLon = normDeg(Lp + sumL / 1e6 + nut.dPsiDeg);
 const eclLat = sumB / 1e6;
 const distKm = 385000.56 + sumR / 1000;
 const { ra, dec } = eclipticToEquatorial(eclLon, eclLat, T, nut.trueObliqRad);
 const j2 = precessRaDec(ra, dec, date, true);
 const sun = sunPosition(date);
 const cosPsi = Math.sin(sun.dec * DEG) * Math.sin(dec * DEG) + Math.cos(sun.dec * DEG) * Math.cos(dec * DEG) * Math.cos((sun.ra - ra) * 15 * DEG);
 const psi = Math.acos(Math.max(-1, Math.min(1, cosPsi)));
 const phaseAngleDeg = Math.atan2(sun.distAU * 149597870.7 * Math.sin(psi), distKm - sun.distAU * 149597870.7 * Math.cos(psi)) * RAD;
 const illumination = (1 + Math.cos(phaseAngleDeg * DEG)) / 2;
 const elongLon = normDeg(eclLon - sun.eclLon);
 const ageDays = (elongLon / 360) * 29.530588853;
 const dRa = (sun.ra - ra) * 15 * DEG;
 const brightLimbAngle = normDeg(Math.atan2(Math.cos(sun.dec * DEG) * Math.sin(dRa), Math.sin(sun.dec * DEG) * Math.cos(dec * DEG) - Math.cos(sun.dec * DEG) * Math.sin(dec * DEG) * Math.cos(dRa)) * RAD);
 let phaseName = "Waning Crescent";
 if (ageDays < 1.845) phaseName = "New Moon";
 else if (ageDays < 5.537) phaseName = "Waxing Crescent";
 else if (ageDays < 9.228) phaseName = "First Quarter";
 else if (ageDays < 12.92) phaseName = "Waxing Gibbous";
 else if (ageDays < 16.61) phaseName = "Full Moon";
 else if (ageDays < 20.30) phaseName = "Waning Gibbous";
 else if (ageDays < 23.99) phaseName = "Last Quarter";
 const pAbs = Math.abs(phaseAngleDeg);
 const mag = -12.73 + 0.026 * pAbs + 4e-9 * Math.pow(pAbs, 4);
 const angDiamArcsec = 2 * Math.asin(1737.4 / distKm) * RAD * 3600;
 return {
	id: "Moon", name: "Moon", type: "Natural Satellite", ra, dec, raJ2000: j2.ra, decJ2000: j2.dec,
	eclLon, eclLat, distKm, distAU: distKm / 149597870.7, phaseAngle: phaseAngleDeg, elongLon,
	illumination, ageDays, phaseName, brightLimbAngle, mag, angDiamArcsec, color: "#e6e8ec",
	credit: "Meeus ELP-2000/82 (60-term, TT)"
 };
}
function observerVecKm(date, latDeg, lonDeg) {
 const a = 6378.137, e2 = 0.00669437999014;
 const phi = latDeg * DEG, lst = lastHours(julianDate(date), lonDeg) * 15 * DEG;
 const sP = Math.sin(phi), cP = Math.cos(phi);
 const N = a / Math.sqrt(1 - e2 * sP * sP);
 const rc = N * cP;
 return [rc * Math.cos(lst), rc * Math.sin(lst), N * (1 - e2) * sP];
}
/** Apply WGS-84 diurnal parallax to geocentric lunar coords for an observer on Earth; Returns the full `moonPosition` obj overlaid with topocentric coords and angular size @param {Date} [date=new Date()] Time @param {num} [latDeg=0] Lat deg @param {num} [lonDeg=0] Observer east longitude deg @param {obj|null} [precompMoon=null] precomputed `moonPosition(date)` result @returns {obj} Topocentric lunar ephemeris (`ra,dec,raJ2000,decJ2000,distKm,angRadiusDeg,angDiamArcsec,...`) */
export function topocentricMoonPosition(date = new Date(), latDeg = 0, lonDeg = 0, precompMoon = null) {
 const m = precompMoon || moonPosition(date);
 const [ox, oy, oz] = observerVecKm(date, latDeg, lonDeg);
 const mr = m.ra * 15 * DEG, md = m.dec * DEG;
 const mx = m.distKm * Math.cos(md) * Math.cos(mr) - ox;
 const my = m.distKm * Math.cos(md) * Math.sin(mr) - oy;
 const mz = m.distKm * Math.sin(md) - oz;
 const distKm = Math.hypot(mx, my, mz);
 const ra = normDeg(Math.atan2(my, mx) * RAD) / 15;
 const dec = Math.asin(Math.max(-1, Math.min(1, mz / distKm))) * RAD;
 const j2 = precessRaDec(ra, dec, date, true);
 const angRadiusDeg = Math.asin(1737.4 / distKm) * RAD;
 return { ...m, ra, dec, raJ2000: j2.ra, decJ2000: j2.dec, distKm, distAU: distKm / 149597870.7, angRadiusDeg, angDiamArcsec: angRadiusDeg * 7200 };
}
/** Compute exact fractional area of a target disk (radius rT) overlapped by an occulting disk (radius rO) separated by center distance `sep` @param {num} sep Angular separation between disk centers @param {num} rT Target disk angular radius @param {num} rO Occulting disk angular radius @returns {num} Overlap fraction in [0, 1] */
function circleOverlapFraction(sep, rT, rO) {
 if (rT <= 0 || rO <= 0 || sep >= rT + rO) return 0;
 if (sep <= Math.abs(rO - rT)) return rO >= rT ? 1 : (rO * rO) / (rT * rT);
 const s2 = sep * sep, rT2 = rT * rT, rO2 = rO * rO;
 const a1 = Math.acos(Math.max(-1, Math.min(1, (s2 + rT2 - rO2) / (2 * sep * rT))));
 const a2 = Math.acos(Math.max(-1, Math.min(1, (s2 + rO2 - rT2) / (2 * sep * rO))));
 const tri = 0.5 * Math.sqrt(Math.max(0, (-sep + rT + rO) * (sep + rT - rO) * (sep - rT + rO) * (sep + rT + rO)));
 return Math.max(0, Math.min(1, (rT2 * a1 + rO2 * a2 - tri) / (Math.PI * rT2)));
}
/** Evaluate instantaneous topocentric solar eclipse state at a given time and location @param {Date} [date=new Date()] Time @param {num} [latDeg=0] Lat deg @param {num} [lonDeg=0] Lon deg @returns {{isEclipsed:bool,obscuration:num,isTotal:bool,isAnnular:bool,sunAlt:num|null,sepDeg?:num}} Eclipse state */
export function solarEclipseState(date = new Date(), latDeg = 0, lonDeg = 0) {
 const gm = moonPosition(date);
 if (Math.min(gm.elongLon, 360 - gm.elongLon) > 4.5) {
	return { isEclipsed: false, obscuration: 0, isTotal: false, isAnnular: false, sunAlt: null };
 }
 const s = sunPosition(date);
 const tm = topocentricMoonPosition(date, latDeg, lonDeg, gm);
 // Apply solar diurnal parallax (~8.8" max at horizon) using same WGS-84 observer vector
 const [ox, oy, oz] = observerVecKm(date, latDeg, lonDeg);
 const sKm = s.distAU * 149597870.7, sr = s.ra * 15 * DEG, sd = s.dec * DEG;
 const sx = sKm * Math.cos(sd) * Math.cos(sr) - ox, sy = sKm * Math.cos(sd) * Math.sin(sr) - oy, sz = sKm * Math.sin(sd) - oz;
 const sDist = Math.hypot(sx, sy, sz), sRa = normDeg(Math.atan2(sy, sx) * RAD) / 15, sDec = Math.asin(Math.max(-1, Math.min(1, sz / sDist))) * RAD;
 const sh = equatorialToHorizontal(sRa, sDec, latDeg, lonDeg, date, true, { ofDate: true });
 const cosSep = Math.sin(sDec * DEG) * Math.sin(tm.dec * DEG) + Math.cos(sDec * DEG) * Math.cos(tm.dec * DEG) * Math.cos((sRa - tm.ra) * 15 * DEG);
 const sep = Math.acos(Math.max(-1, Math.min(1, cosSep))) * RAD;
 const rS = Math.asin(696340 / sDist) * RAD;
 const rM = tm.angRadiusDeg;
 const obs = circleOverlapFraction(sep, rS, rM);
 const isTotal = obs >= 0.999 && rM >= rS && sep <= rM - rS + 0.005;
 const isAnnular = !isTotal && rM < rS && sep <= rS - rM + 0.005;
 const sJ2 = precessRaDec(sRa, sDec, date, true);
 return { isEclipsed: obs > 0.001 && sh.alt > -1.0, obscuration: Number(obs.toFixed(4)), isTotal, isAnnular, sepDeg: sep, rSun: rS, rMoon: rM, sunAlt: sh.alt, sunRaJ2000: sJ2.ra, sunDecJ2000: sJ2.dec, moonRa: tm.ra, moonDec: tm.dec, moonRaJ2000: tm.raJ2000, moonDecJ2000: tm.decJ2000 };
}
/** Refine maximum local solar eclipse obscuration and mid-eclipse instant (minimum separation) @param {Date} approxDate Approximate global eclipse peak @param {num} latDeg Lat deg @param {num} lonDeg Lon deg @returns {obj} Local eclipse summary */
export function findLocalSolarEclipse(approxDate, latDeg, lonDeg) {
 const t0 = findMoonPhaseDate(new Date(approxDate.getTime() - 18 * 3600000), 0, 2) || approxDate;
 const baseMs = t0.getTime();
 let bestObs = 0, bestSep = 999, bestMs = baseMs, bestTotal = false, bestAnn = false, bestAlt = -90;
 const testAt = (ms) => {
	const st = solarEclipseState(new Date(ms), latDeg, lonDeg);
	if (st.sunAlt > -0.5 && (st.obscuration > bestObs || (st.obscuration === bestObs && st.obscuration > 0 && st.sepDeg < bestSep))) {
	 bestObs = st.obscuration; bestSep = st.sepDeg; bestMs = ms; bestTotal = st.isTotal; bestAnn = st.isAnnular; bestAlt = st.sunAlt;
	}
 };
 for (let dm = -220; dm <= 220; dm += 5) testAt(baseMs + dm * 60000);
 if (bestObs > 0.001) {
	const c = bestMs;
	for (let ds = -360; ds <= 360; ds += 15) testAt(c + ds * 1000);
 }
 return { visibleLocally: bestObs > 0.005, maxObscuration: Number(bestObs.toFixed(3)), localPeakDate: new Date(bestMs), geocentricPeakDate: t0, isTotal: bestTotal, isAnnular: bestAnn, maxSunAlt: bestAlt };
}
/** Find the Earth WGS-84 surface point (geodetic lat, lon) and instant of greatest solar eclipse by minimizing shadow-axis distance to Earth's center (`|M × S|`) @param {Date} approxDate Approximate global eclipse peak @returns {{lat:num,lon:num,date:Date,central:bool}} Greatest-eclipse coords & time */
export function findGreatestSolarEclipsePoint(approxDate) {
 const t0 = findMoonPhaseDate(new Date(approxDate.getTime() - 18 * 3600000), 0, 2) || approxDate;
 const axisAt = (ms) => {
	const d = new Date(ms), s = sunPosition(d), m = moonPosition(d);
	const sr = s.ra * 15 * DEG, sd = s.dec * DEG, mr = m.ra * 15 * DEG, md = m.dec * DEG;
	const sKm = s.distAU * 149597870.7;
	const sx = sKm * Math.cos(sd) * Math.cos(sr), sy = sKm * Math.cos(sd) * Math.sin(sr), sz = sKm * Math.sin(sd);
	const mx = m.distKm * Math.cos(md) * Math.cos(mr), my = m.distKm * Math.cos(md) * Math.sin(mr), mz = m.distKm * Math.sin(md);
	let ax = sx - mx, ay = sy - my, az = sz - mz;
	const al = Math.hypot(ax, ay, az) || 1;
	ax /= al; ay /= al; az /= al;
	const dot = mx * ax + my * ay + mz * az;
	const gx = mx - dot * ax, gy = my - dot * ay, gz = mz - dot * az;
	return { ms, d, ax, ay, az, mx, my, mz, gDist: Math.hypot(gx, gy, gz), gx, gy, gz };
 };
 let lo = t0.getTime() - 25 * 60000, hi = t0.getTime() + 25 * 60000;
 const invPhi = 0.61803398875;
 let c = hi - invPhi * (hi - lo), d = lo + invPhi * (hi - lo), fc = axisAt(c).gDist, fd = axisAt(d).gDist;
 for (let i = 0; i < 16; i++) {
	if (fc < fd) { hi = d; d = c; fd = fc; c = hi - invPhi * (hi - lo); fc = axisAt(c).gDist; }
	else { lo = c; c = d; fc = fd; d = lo + invPhi * (hi - lo); fd = axisAt(d).gDist; }
 }
 const best = axisAt((lo + hi) * 0.5);
 const a = 6378.137, b = 6356.752314245, e2 = 0.00669437999014, ab2 = (a / b) ** 2;
 // Intersect shadow axis `M - t*u` with WGS-84 ellipsoid `(x^2 + y^2)/a^2 + z^2/b^2 = 1`
 const { mx, my, mz, ax, ay, az } = best;
 const A = ax * ax + ay * ay + az * az * ab2;
 const B = -2 * (mx * ax + my * ay + mz * az * ab2);
 const C = mx * mx + my * my + mz * mz * ab2 - a * a;
 const disc = B * B - 4 * A * C;
 let px, py, pz;
 if (disc >= 0) {
	const t = (-B - Math.sqrt(disc)) / (2 * A);
	px = mx - t * ax; py = my - t * ay; pz = mz - t * az;
 } else {
	const gn = best.gDist || 1;
	px = (best.gx / gn) * a; py = (best.gy / gn) * a; pz = (best.gz / gn) * b;
 }
 const lat = Math.atan2(pz, (1 - e2) * Math.hypot(px, py)) * RAD;
 const raP = normDeg(Math.atan2(py, px) * RAD);
 const lon = ((raP - lastHours(julianDate(best.d), 0) * 15) % 360 + 540) % 360 - 180;
 return { lat: Number(lat.toFixed(2)), lon: Number(lon.toFixed(2)), date: best.d, central: disc >= 0 };
}
/** Evaluate instantaneous lunar eclipse umbral and penumbral obscuration at a location @param {Date} [date=new Date()] Time @param {num} [latDeg=0] Lat deg @param {num} [lonDeg=0] Lon deg @returns {obj} Lunar eclipse state */
export function lunarEclipseState(date = new Date(), latDeg = 0, lonDeg = 0) {
 const gm = moonPosition(date);
 if (Math.abs(((gm.elongLon - 180 + 540) % 360) - 180) > 5.5) {
	return { isEclipsed: false, phase: "none", umbralObs: 0, penumbralObs: 0, umbralMag: -1, penumbralMag: -1, centrality: 0, moonAlt: null };
 }
 const s = sunPosition(date);
 const tm = topocentricMoonPosition(date, latDeg, lonDeg, gm);
 const antiRa = (s.ra + 12) % 24, antiDec = -s.dec;
 const mh = equatorialToHorizontal(tm.ra, tm.dec, latDeg, lonDeg, date, true, { ofDate: true });
 const cosSep = Math.sin(gm.dec * DEG) * Math.sin(antiDec * DEG) + Math.cos(gm.dec * DEG) * Math.cos(antiDec * DEG) * Math.cos((gm.ra - antiRa) * 15 * DEG);
 const sep = Math.acos(Math.max(-1, Math.min(1, cosSep))) * RAD;
 const ds = s.distAU * 149597870.7;
 const piM = Math.asin(6378.137 / gm.distKm) * RAD, piS = Math.asin(6378.137 / ds) * RAD;
 const s0 = Math.asin(696340 / ds) * RAD, rM = Math.asin(1737.4 / gm.distKm) * RAD;
 const rUmbra = 1.02 * (piM + piS - s0), rPenumbra = 1.02 * (piM + piS + s0);
 const umbralObs = circleOverlapFraction(sep, rM, rUmbra), penumbralObs = circleOverlapFraction(sep, rM, rPenumbra);
 const umbralMag = (rUmbra + rM - sep) / (2 * rM), penumbralMag = (rPenumbra + rM - sep) / (2 * rM);
 const phase = umbralMag >= 1.0 ? "total" : umbralObs > 0.001 ? "partial" : penumbralObs > 0.001 ? "penumbral" : "none";
 const centrality = phase === "total" ? Math.max(0, Math.min(1, 1 - sep / Math.max(1e-4, rUmbra))) : 0;
 const [ox, oy, oz] = observerVecKm(date, latDeg, lonDeg);
 const ar = antiRa * 15 * DEG, ad = antiDec * DEG;
 const ux = gm.distKm * Math.cos(ad) * Math.cos(ar) - ox, uy = gm.distKm * Math.cos(ad) * Math.sin(ar) - oy, uz = gm.distKm * Math.sin(ad) - oz;
 const uLen = Math.hypot(ux, uy, uz) || 1;
 const uJ2 = precessRaDec(normDeg(Math.atan2(uy, ux) * RAD) / 15, Math.asin(Math.max(-1, Math.min(1, uz / uLen))) * RAD, date, true);
 return {
	isEclipsed: phase !== "none", phase,
	umbralObs: Number(umbralObs.toFixed(4)), penumbralObs: Number(penumbralObs.toFixed(4)),
	umbralMag: Number(umbralMag.toFixed(3)), penumbralMag: Number(penumbralMag.toFixed(3)),
	centrality: Number(centrality.toFixed(3)), sepDeg: sep, rMoon: rM, rUmbra, rPenumbra, antiRa, antiDec, antiRaJ2000: uJ2.ra, antiDecJ2000: uJ2.dec, moonAlt: mh.alt
 };
}
/** Scan around an approximate lunar eclipse date to find maximum local visibility and phase @param {Date} approxDate Approximate global eclipse peak @param {num} latDeg Lat deg @param {num} lonDeg Lon deg @returns {{visible:bool,maxUmbralObs:num,maxPenumbralObs:num,peakDate:Date|null,isTotal:bool,isPartial:bool,isPenumbral:bool,moonAlt:num|null}} Local lunar eclipse summary */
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
// Official JPL/Standish (1992) Table 2a (3000 BC–3000 AD) paired with Table 2b `extra`
// plus Mallama & Hilton (2018) apparent-magnitude phase curves (incl. Saturn ring tilt).
const PLANET_ELEMENTS={
 Mercury:{
 el:[0.38709843,0,0.20563661,0.00002123,7.00559432,-0.00590158,252.25166724,149472.67486623,77.45771895,0.15940013,48.33961819,-0.12214182],
 angDiam1AU:6.72,color:"#c9c4bb",tempK:440,
 magFn:(r,d,p) => {
 const x = Math.min(170,Math.max(0,p));
 return -0.613 + 5 * Math.log10(r * d) + 0.06328 * x - 0.0016336 * x * x + 3.3644e-5 * x ** 3 - 3.4265e-7 * x ** 4 + 1.6893e-9 * x ** 5 - 3.0334e-12 * x ** 6;
 }
 },
 Venus:{
 el:[0.72332102,-0.00000026,0.00676399,-0.00005107,3.39777545,0.00043494,181.97970850,58517.81560260,131.76755713,0.05679648,76.67261496,-0.27274174],
 angDiam1AU:16.68,color:"#fff2cc",tempK:737,
 magFn:(r,d,p) => p < 163.7
 ? -4.384 + 5 * Math.log10(r * d) - 0.001044 * p + 3.687e-4 * p * p - 2.814e-6 * p ** 3 + 8.938e-9 * p ** 4
 :236.05828 + 5 * Math.log10(r * d) - 2.81914 * p + 8.39034e-3 * p * p
 },
 Mars:{
 el:[1.52371243,0.00000097,0.09336511,0.00009149,1.85181869,-0.00724757,-4.56813164,19140.29934243,-23.91744784,0.45223625,49.71320984,-0.26852431],
 angDiam1AU:9.36,color:"#ff8c61",tempK:210,
 magFn:(r,d,p) => -1.601 + 5 * Math.log10(r * d) + 0.02267 * p
 },
 Jupiter:{
 el:[5.20248019,-0.00002864,0.04853590,0.00018026,1.29861416,-0.00322699,34.33479152,3034.90371757,14.27495244,0.18199196,100.29282654,0.13024619],
 extra:[-0.00012452,0.06064060,-0.35635438,38.35125000],
 angDiam1AU:196.74,color:"#f6dbb3",tempK:165,
 magFn:(r,d,p) => -9.395 + 5 * Math.log10(r * d) + 0.005 * p
 },
 Saturn:{
 el:[9.54149883,-0.00003065,0.05550825,-0.00032044,2.49424102,0.00451969,50.07571329,1222.11494724,92.86136063,0.54179478,113.63998702,-0.25015002],
 extra:[0.00025899,-0.13434469,0.87320147,38.35125000],
 angDiam1AU:165.6,color:"#edd79c",tempK:134,
 magFn:(r,d,p,raDeg = 0,decDeg = 0) => {
 const pRa = 40.589 * DEG,pDec = 83.537 * DEG,raR = raDeg * DEG,decR = decDeg * DEG;
 const sinB = Math.abs(Math.sin(pDec) * Math.sin(decR) + Math.cos(pDec) * Math.cos(decR) * Math.cos(raR - pRa));
 return -8.914 + 5 * Math.log10(r * d) + 0.044 * p - 2.60 * sinB + 1.25 * sinB * sinB;
 }
 },
 Uranus:{
 el:[19.18797948,-0.00020455,0.04685740,-0.00001550,0.77298127,-0.00180155,314.20276625,428.49512595,172.43404441,0.09266985,73.96250215,0.05739699],
 extra:[0.00058331,-0.97731848,0.17689245,7.67025000],
 angDiam1AU:70.04,color:"#9ee8f0",tempK:76,
 magFn:(r,d,p) => -7.110 + 5 * Math.log10(r * d) + 0.001 * p
 },
 Neptune:{
 el:[30.06952752,0.00006447,0.00895439,0.00000818,1.77005520,0.00022400,304.22289287,218.46515314,46.68158724,0.01009938,131.78635853,-0.00606302],
 extra:[-0.00041348,0.68346318,-0.10162547,7.67025000],
 angDiam1AU:67.8,color:"#699dff",tempK:72,
 magFn:(r,d) => -7.00 + 5 * Math.log10(r * d)
 },
 Pluto:{
 el:[39.48211675,-0.00031596,0.24882730,0.00005170,17.14001206,0.00004818,238.92903833,145.20780515,224.06891629,-0.04062942,110.30393684,-0.01183482],
 angDiam1AU:3.2,color:"#d6c5b3",tempK:44,
 magFn:(r,d,p) => -1.0 + 5 * Math.log10(r * d) + 0.041 * p
 }
};
const EARTH_EL = [1.00000018, -0.00000003, 0.01673163, -0.00003661, -0.00054346, -0.01337178, 100.46691572, 35999.37306329, 102.93005885, 0.31795260, -5.11260389, -0.24123856];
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
/** Solve two-body comet heliocentric/geocentric pos and apparent mag from MPC orbital elements; Dispatches between Barker's parabolic equation (|e-1| <= 1e-4), Newton-Raphson elliptical Kepler solver (e < 1) and hyperbolic Kepler solver (e > 1) @param {{q:num,e:num,periJd:num,omegaDeg?:num,nodeDeg?:num,inclDeg?:num,H?:num,G?:num,name?:str}} orbit Orbital elements @param {Date} [date=new Date()] Time @returns {{ra:num,dec:num,distAU:num,helioAU:num,mag:num,elongation:num}|null} Geocentric comet ephemeris or null on invalid elements */
export function cometPosition(orbit, date = new Date()) {
 if (!orbit || !Number.isFinite(orbit.tpJd) || !Number.isFinite(orbit.q) || !Number.isFinite(orbit.e)) {
	return null;
 }
 const jd = julianDateTT(date);
 const K_GAUSS = 0.01720209895;
 const dt = jd - orbit.tpJd;
 const q = Math.max(1e-5, orbit.q);
 const e = Math.max(0, orbit.e);
 let xp = 0, yp = 0;
 const solveElliptic = (M, ecc) => {
	const sgn = M < 0 ? -1 : 1, am = Math.abs(M);
	let E = (ecc > 0.9 && am < 0.5) ? sgn * Math.cbrt(6 * am / ecc) : M + ecc * Math.sin(M);
	let lo = sgn > 0 ? 0 : -Math.PI, hi = sgn > 0 ? Math.PI : 0;
	for (let i = 0; i < 30; i++) {
	 const f = E - ecc * Math.sin(E) - M;
	 if (Math.abs(f) < 1e-11) return E;
	 if (f < 0) lo = E; else hi = E;
	 const fp = 1 - ecc * Math.cos(E), fpp = ecc * Math.sin(E);
	 const denom = fp - (f * fpp) / (2 * Math.max(1e-12, Math.abs(fp)) * (fp < 0 ? -1 : 1));
	 const next = Math.abs(denom) > 1e-12 ? E - f / denom : 0.5 * (lo + hi);
	 E = (next > lo && next < hi) ? next : 0.5 * (lo + hi);
	}
	return E;
 };
 const solveHyperbolic = (M, ecc) => {
	const sgn = M < 0 ? -1 : 1, am = Math.abs(M);
	let H = am === 0 ? 0 : (ecc < 1.05 && am < 0.5 ? sgn * Math.cbrt(6 * am / ecc) : sgn * Math.asinh(am / ecc));
	let lo = 0, hi = Math.max(1, Math.abs(H) * 2 + 1);
	while (ecc * Math.sinh(hi) - hi < am && hi < 50) hi *= 2;
	let u = Math.abs(H);
	for (let i = 0; i < 30; i++) {
	 const f = ecc * Math.sinh(u) - u - am;
	 if (Math.abs(f) < 1e-11) return sgn * u;
	 if (f < 0) lo = u; else hi = u;
	 const fp = ecc * Math.cosh(u) - 1, fpp = ecc * Math.sinh(u);
	 const denom = fp - (f * fpp) / (2 * Math.max(1e-12, fp));
	 const next = Math.abs(denom) > 1e-12 ? u - f / denom : 0.5 * (lo + hi);
	 u = (next > lo && next < hi) ? next : 0.5 * (lo + hi);
	}
	return sgn * u;
 };
 if (Math.abs(e - 1) <= 1e-6) {
	const G = (1.5 * K_GAUSS * dt) / (Math.SQRT2 * Math.pow(q, 1.5));
	const Y = Math.cbrt(Math.abs(G) + Math.sqrt(G * G + 1));
	const s = Math.sign(G) * (Y - 1 / Y);
	xp = q * (1 - s * s); yp = 2 * q * s;
 } else if (e < 1) {
	const a = q / (1 - e);
	let M = (K_GAUSS * dt) / Math.pow(a, 1.5);
	M = ((M + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
	const E = solveElliptic(M, e);
	xp = a * (Math.cos(E) - e); yp = a * Math.sqrt(1 - e * e) * Math.sin(E);
 } else {
	const a = q / (e - 1);
	const M = (K_GAUSS * dt) / Math.pow(a, 1.5);
	const H = solveHyperbolic(M, e);
	xp = a * (e - Math.cosh(H)); yp = a * Math.sqrt(e * e - 1) * Math.sinh(H);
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
 // Compute elongation in consistent J2000 frame against geocentric Sun (-earth)
 const cosElong = Math.max(-1, Math.min(1, -(dx * earth.x + dy * earth.y + dz * earth.z) / Math.max(1e-9, distAU * earth.r)));
 const elongationDeg = Number((Math.acos(cosElong) * RAD).toFixed(1));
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
/** Compute geocentric positions, distances, apparent magnitudes, phases and elongations for all 7 major planets (Mercury through Neptune) @param {Date} [date=new Date()] Time @returns {Array<{id:str,name:str,kind:str,ra:num,dec:num,distAU:num,helioAU:num,mag:num,phase:num,elongation:num,color:str,angularDiamArcsec:num}>} Planet ephemerides */
const PLANET_POLES_J2000 = {
 Saturn: [40.589, 83.537],
 Jupiter: [268.057, 64.495],
 Mars: [317.681, 52.887]
};
function northPolePaDeg(raDeg, decDeg, pRaDeg, pDecDeg) {
 const dRa = (pRaDeg - raDeg) * DEG, dec = decDeg * DEG, pDec = pDecDeg * DEG;
 return normDeg(Math.atan2(Math.cos(pDec) * Math.sin(dRa), Math.sin(pDec) * Math.cos(dec) - Math.cos(pDec) * Math.sin(dec) * Math.cos(dRa)) * RAD);
}
export function planetPositions(date = new Date()) {
 const T = (julianDateTT(date) - 2451545.0) / 36525.0;
 const earth = helioEclipticXYZ(EARTH_EL, T);
 const eps2000 = 23.4392911 * DEG, cE = Math.cos(eps2000), sE = Math.sin(eps2000);
 const results = [];
 for (const [name, def] of Object.entries(PLANET_ELEMENTS)) {
	const p = helioEclipticXYZ(def.el, T, def.extra || null);
	const dx = p.x - earth.x, dy = p.y - earth.y, dz = p.z - earth.z;
	const d = Math.hypot(dx, dy, dz);
	// Rotate J2000 ecliptic to J2000 equatorial using fixed eps2000
	const ye = dy * cE - dz * sE, ze = dy * sE + dz * cE;
	const raDeg = normDeg(Math.atan2(ye, dx) * RAD);
	const ra = raDeg / 15.0;
	const dec = Math.asin(Math.max(-1, Math.min(1, ze / d))) * RAD;
	const cosPhase = Math.max(-1, Math.min(1, (p.r * p.r + d * d - earth.r * earth.r) / (2 * p.r * d)));
	const phaseDeg = Math.acos(cosPhase) * RAD;
	const mag = Number(def.magFn(p.r, d, phaseDeg, raDeg, dec).toFixed(2));
	const angDiamArcsec = Number((def.angDiam1AU / d).toFixed(2));
	const eclLon = normDeg(Math.atan2(dy, dx) * RAD);
	// Consistent J2000 elongation against geocentric Sun vector (-earth)
	const cosElong = Math.max(-1, Math.min(1, -(dx * earth.x + dy * earth.y + dz * earth.z) / Math.max(1e-9, d * earth.r)));
	const elongationDeg = Number((Math.acos(cosElong) * RAD).toFixed(1));
	const pole = PLANET_POLES_J2000[name];
	const entry = {
	 id: name, name, type: name === "Pluto" ? "Dwarf Planet" : "Planet",
	 ra, dec, eclLon, helioAU: Number(p.r.toFixed(4)), distAU: Number(d.toFixed(4)),
	 mag, angDiamArcsec, elongationDeg, phaseDeg: Number(phaseDeg.toFixed(1)),
	 color: def.color, tempK: def.tempK, credit: "JPL/Standish Table 2a/2b & Mallama-Hilton"
	};
	if (pole) {
	 entry.polePaDeg = Number(northPolePaDeg(raDeg, dec, pole[0], pole[1]).toFixed(1));
	 if (name === "Saturn") {
	  const sinB = -(Math.sin(pole[1] * DEG) * Math.sin(dec * DEG) + Math.cos(pole[1] * DEG) * Math.cos(dec * DEG) * Math.cos((raDeg - pole[0]) * DEG));
	  entry.ringTiltDeg = Number((Math.asin(Math.max(-1, Math.min(1, sinB))) * RAD).toFixed(2));
	 }
	}
	results.push(entry);
 }
 return results;
}
/** Compute rise, upper transit and set times for a fixed J2000 celestial coordinate on the local solar day containing `date`; Wraps hour angles mod 360° before sidereal-rate division @param {num} raHours Right ascension hr @param {num} decDeg Declination deg @param {num} latDeg Lat deg @param {num} lonDeg Lon deg @param {Date} [date=new Date()] Ref date @param {num} [altThresholdDeg=-0.5667] Horizon alt threshold deg @param {{ofDate?:bool}} [opts] Frame opts @returns {{rise:Date|null,transit:Date|null,set:Date|null,circumpolar:bool,neverRises:bool}} Rise/transit/set times */
export function riseTransitSet(raHours, decDeg, latDeg, lonDeg, date = new Date(), altThresholdDeg = -0.5667, opts = {}) {
 const eq = opts?.ofDate ? { ra: raHours, dec: decDeg } : precessRaDec(raHours, decDeg, date, false);
 const latRad = latDeg * DEG, decRad = eq.dec * DEG, h0Rad = altThresholdDeg * DEG;
 const approxTzHours = Math.round(lonDeg / 15);
 const localRef = new Date(date.getTime() + approxTzHours * 3600000);
 const dayStartUtcMs = Date.UTC(localRef.getUTCFullYear(), localRef.getUTCMonth(), localRef.getUTCDate(), 0, 0, 0) - approxTzHours * 3600000;
 const gmst0 = lastHours(julianDate(new Date(dayStartUtcMs)), 0) * 15.0;
 const m0 = normDeg(eq.ra * 15.0 - lonDeg - gmst0) / 360.98564736629;
 const transit = new Date(dayStartUtcMs + m0 * 86400000);
 const denom = Math.cos(latRad) * Math.cos(decRad);
 if (Math.abs(denom) < 1e-12) {
	const up = Math.sin(latRad) * Math.sin(decRad) >= Math.sin(h0Rad);
	return { rise: null, transit: up ? transit : null, set: null, circumpolar: up, neverRises: !up };
 }
 const cosH0 = (Math.sin(h0Rad) - Math.sin(latRad) * Math.sin(decRad)) / denom;
 if (cosH0 < -1) return { rise: null, transit, set: null, circumpolar: true, neverRises: false };
 if (cosH0 > 1) return { rise: null, transit: null, set: null, circumpolar: false, neverRises: true };
 const H0deg = Math.acos(cosH0) * RAD;
 const mRise = normDeg(eq.ra * 15.0 - lonDeg - gmst0 - H0deg) / 360.98564736629;
 const mSet = normDeg(eq.ra * 15.0 - lonDeg - gmst0 + H0deg) / 360.98564736629;
 return {
	rise: new Date(dayStartUtcMs + mRise * 86400000),
	transit,
	set: new Date(dayStartUtcMs + mSet * 86400000),
	circumpolar: false, neverRises: false
 };
}
/** Iteratively compute rise, transit and set times for a moving body (Sun, Moon, planet) by evaluating its ephemeris at each candidate event instant (Meeus Ch. 15 style) @param {(d: Date) => {ra:num,dec:num,distKm?:num}} posFn Ephemeris callback (returns Of-Date or J2000) @param {num} latDeg Lat deg @param {num} lonDeg Lon deg @param {Date} date Ref date @param {num|((p:obj)=>num)} [h0=-0.5667] Horizon alt threshold deg or function of body @param {{ofDate?:bool}} [opts] Frame opts matching `posFn` @returns {{rise:Date|null,transit:Date|null,set:Date|null,circumpolar:bool,neverRises:bool}} Refined RTS times */
export function bodyRiseTransitSet(posFn, latDeg, lonDeg, date, h0 = -0.5667, opts = {}) {
 const approxTzHours = Math.round(lonDeg / 15);
 const localRef = new Date(date.getTime() + approxTzHours * 3600000);
 const dayStartMs = Date.UTC(localRef.getUTCFullYear(), localRef.getUTCMonth(), localRef.getUTCDate(), 0, 0, 0) - approxTzHours * 3600000;
 const dayEndMs = dayStartMs + 86400000;
 const midDate = new Date(dayStartMs + 12 * 3600000);
 const p0 = posFn(midDate);
 const thr0 = typeof h0 === "function" ? h0(p0) : h0;
 const seed = riseTransitSet(p0.ra, p0.dec, latDeg, lonDeg, midDate, thr0, opts);
 if (seed.circumpolar || seed.neverRises) return seed;
 const refine = (initDate, kind) => {
	if (!initDate) return null;
	let tMs = initDate.getTime();
	for (let i = 0; i < 4; i++) {
	 const d = new Date(tMs), p = posFn(d);
	 const thr = typeof h0 === "function" ? h0(p) : h0;
	 const lst = lastHours(julianDate(d), lonDeg);
	 const eq = opts?.ofDate ? p : precessRaDec(p.ra, p.dec, d, false);
	 if (kind === "transit") {
		let ha = normDeg((lst - eq.ra) * 15); if (ha > 180) ha -= 360;
		tMs -= (ha / 360.98564736629) * 86400000;
	 } else {
		const alt = equatorialToHorizontal(eq.ra, eq.dec, latDeg, lonDeg, d, false, { ofDate: true }).trueAlt;
		const dAlt = Math.cos(latDeg * DEG) * Math.cos(eq.dec * DEG) * Math.sin(normDeg((lst - eq.ra) * 15) * DEG);
		const slope = -dAlt * (360.98564736629 * DEG / 86400000);
		if (Math.abs(slope) < 1e-10) break;
		const step = Math.max(-4 * 3600000, Math.min(4 * 3600000, (thr - alt) * DEG / slope));
		tMs += step;
		if (Math.abs(step) < 1000) break;
	 }
	}
	return tMs >= dayStartMs - 1800000 && tMs <= dayEndMs + 1800000 ? new Date(tMs) : null;
 };
 // Scan hourly crossings to handle Moon days with missing rise or set
 const sampleCross = (kind) => {
	const f = (ms) => {
	 const d = new Date(ms), p = posFn(d), thr = typeof h0 === "function" ? h0(p) : h0;
	 return equatorialToHorizontal(p.ra, p.dec, latDeg, lonDeg, d, false, opts).trueAlt - thr;
	};
	let prev = f(dayStartMs);
	for (let h = 1; h <= 24; h++) {
	 const t = dayStartMs + h * 3600000, cur = f(t);
	 const hit = kind === "rise" ? (prev <= 0 && cur > 0) : (prev >= 0 && cur < 0);
	 if (hit) {
		let lo = t - 3600000, hi = t;
		for (let i = 0; i < 14; i++) {
		 const mid = (lo + hi) * 0.5, fm = f(mid);
		 if ((kind === "rise" ? fm < 0 : fm > 0)) lo = mid; else hi = mid;
		}
		return new Date((lo + hi) * 0.5);
	 }
	 prev = cur;
	}
	return null;
 };
 const rise = sampleCross("rise");
 const set = sampleCross("set");
 const transit = refine(seed.transit, "transit");
 return { rise, transit, set, circumpolar: false, neverRises: false };
}
/** Compute sunrise, sunset, civil/nautical/astronomical twilight times and polar day/night flags using iterative solar positioning across the local day @param {Date} date Ref date @param {num} latDeg Lat deg @param {num} lonDeg Lon deg @returns {obj} Solar & twilight schedule */
export function sunTimes(date, latDeg, lonDeg) {
 const fn = (d) => sunPosition(d);
 const std = bodyRiseTransitSet(fn, latDeg, lonDeg, date, -0.833, { ofDate: true });
 const civil = bodyRiseTransitSet(fn, latDeg, lonDeg, date, -6, { ofDate: true });
 const nautical = bodyRiseTransitSet(fn, latDeg, lonDeg, date, -12, { ofDate: true });
 const astro = bodyRiseTransitSet(fn, latDeg, lonDeg, date, -18, { ofDate: true });
 return {
	sunrise: std.rise, solarNoon: std.transit, sunset: std.set,
	civilDawn: civil.rise, civilDusk: civil.set,
	nauticalDawn: nautical.rise, nauticalDusk: nautical.set,
	astroDawn: astro.rise, astroDusk: astro.set,
	polarDay: std.circumpolar, polarNight: std.neverRises
 };
}
/** Compute accurate moonrise, lunar transit and moonset times using topocentric lunar parallax and dynamic horizon threshold (`0.7275 * pi - 0.5667° ≈ +0.125°`) @param {Date} date Ref date @param {num} latDeg Lat deg @param {num} lonDeg Lon deg @returns {{rise:Date|null,transit:Date|null,set:Date|null,circumpolar:bool,neverRises:bool}} Lunar RTS times */
export function moonRiseTransitSet(date, latDeg, lonDeg) {
 return bodyRiseTransitSet(
	(d) => moonPosition(d),
	latDeg, lonDeg, date,
	(m) => 0.7275 * (Math.asin(6378.137 / (m.distKm || 384400)) * RAD) - 0.5667,
	{ ofDate: true }
 );
}
/** Estimate stellar effective temperature (Kelvin) from B-V color index (Ballesteros formula) @param {num} bv Johnson B-V color index @returns {num} Effective temperature in Kelvin */
export function bvToKelvin(bv) {
 const x = Number.isFinite(bv) ? Math.max(-0.4, Math.min(2.2, bv)) : 0.65;
 return Math.round(4600 * (1 / (0.92 * x + 1.7) + 1 / (0.92 * x + 0.62)));
}
/** Convert a star's B-V color index into an sRGB color triplet for rendering @param {num} bv Johnson B-V color index @returns {{r:num,g:num,b:num}} RGB color channels in [0, 255] */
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
/** Compute effective Naked-Eye / Equipment Limiting mag (NELM) combining Bortle dark-sky baseline, optical aid bonus, solar twilight/daylight attenuation (reduced during solar eclipses), lunar glare (reduced during lunar eclipses), Open-Meteo cloud attenuation and optional manual override @param {obj} params Atmospheric, optical and toggle inputs @returns {{nelm:num,bortleNelm:num,daylightFactor:num,daylightLoss:num,moonlightLoss:num,cloudLoss:num,skyState:str}} Limiting mag breakdown */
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
 const equipBonus = equipmentMode === "long_exposure" ? 5.2 : equipmentMode === "amateur" ? 3.2 : 0.0;
 // Physically additive sky-flux model: Bortle NELM -> relative sky flux (Schaefer/Crumey slope ~0.4/mag)
 const lpFlux = Math.pow(10, 0.4 * (7.6 - bortleNelm));
 let daylightFactor = 0, daylightLoss = 0, dayFlux = 0;
 if (useDaylight && sunAlt > -18) {
	if (sunAlt >= 5) { daylightFactor = 1.0; daylightLoss = 11.5; }
	else if (sunAlt >= -6) { const t = (sunAlt + 6) / 11; daylightFactor = 0.45 + 0.55 * t; daylightLoss = 4.5 + 7.0 * t; }
	else if (sunAlt >= -12) { const t = (sunAlt + 12) / 6; daylightFactor = 0.12 + 0.33 * t; daylightLoss = 1.6 + 2.9 * t; }
	else { const t = (sunAlt + 18) / 6; daylightFactor = 0.12 * t; daylightLoss = 1.6 * t; }
	if (eclipseObscuration > 0) {
	 const o = Math.max(0, Math.min(1, eclipseObscuration));
	 const ecDim = o <= 0.8 ? 0.15 * (o / 0.8) ** 2 : o <= 0.98 ? 0.15 + 0.40 * ((o - 0.8) / 0.18) : 0.55 + 0.33 * ((o - 0.98) / 0.02);
	 daylightFactor *= (1 - ecDim);
	 daylightLoss *= (1 - ecDim * 0.88);
	}
	dayFlux = Math.pow(10, 0.4 * daylightLoss) - 1;
 }
 // Lunar glare using opposition-surge magnitude flux (reduced sharply during lunar eclipse totality)
 let moonlightLoss = 0, moonFlux = 0;
 if (moonAlt > 0 && moonIllum > 0.1) {
	const altFactor = Math.sin(Math.min(90, moonAlt) * DEG);
	const ecDim = Math.max(Math.pow(Math.max(0, Math.min(1, lunarEclipseUmbralObs)), 1.35) * 0.96, Math.max(0, Math.min(1, lunarEclipsePenumbralObs)) * 0.18);
	const pDeg = Math.acos(Math.max(-1, Math.min(1, 2 * moonIllum - 1))) * RAD;
	const relBright = Math.pow(10, -0.4 * (0.026 * pDeg + 4e-9 * Math.pow(pDeg, 4)));
	moonFlux = (Math.pow(10, 0.4 * 2.25) - 1) * relBright * altFactor * (1 - ecDim);
	moonlightLoss = 2.5 * Math.log10((lpFlux + dayFlux + moonFlux) / Math.max(1e-6, lpFlux + dayFlux));
 }
 // Sum fluxes linearly so streetlights don't dim midday and Full Moon doesn't double-count city glow
 let nelm = 7.6 - 2.5 * Math.log10(Math.max(1, lpFlux + dayFlux + moonFlux));
 // Taper optical gain under bright daytime saturation so noon long_exposure stays negative
 const satTaper = Math.max(0, 1 - Math.pow(Math.max(0, daylightFactor - 0.35) / 0.65, 1.4));
 nelm += equipBonus * satTaper;
 if (useDaylight && daylightLoss > 0) {
	daylightLoss = Math.max(0, bortleNelm - (7.6 - 2.5 * Math.log10(Math.max(1, lpFlux + dayFlux))));
 }
 let cloudLoss = 0, cloudFactor = 0;
 if (useWeather && Number.isFinite(cloudCoverPct) && cloudCoverPct > 0) {
	cloudFactor = Math.max(0, Math.min(1, cloudCoverPct / 100));
	cloudLoss = Math.pow(cloudFactor, 1.6) * 6.5;
	nelm -= cloudLoss;
 }
 if (Number.isFinite(manualMagLimit)) nelm = Math.min(nelm, manualMagLimit);
 return {
	nelm: Number(nelm.toFixed(2)), bortleNelm,
	daylightFactor: Number(daylightFactor.toFixed(3)), daylightLoss: Number(daylightLoss.toFixed(2)),
	moonlightLoss: Number(moonlightLoss.toFixed(2)), cloudFactor: Number(cloudFactor.toFixed(3)), cloudLoss: Number(cloudLoss.toFixed(2))
 };
}
const METEOR_SHOWERS = [
 {name:"Quadrantids",month:1,day:3,solLon:283.16,before:6,after:9,zhr:110,ra:15.33,dec:49,speed:41,parent:"2003 EH1"},{name:"Lyrids",month:4,day:22,solLon:32.3,before:8,after:8,zhr:18,ra:18.07,dec:34,speed:49,parent:"Comet Thatcher"},{name:"Eta Aquariids",month:5,day:6,solLon:45.5,before:17,after:22,zhr:50,ra:22.53,dec:-1,speed:66,parent:"1P/Halley"},{name:"Southern Delta Aquariids",month:7,day:30,solLon:127,before:18,after:24,zhr:25,ra:22.67,dec:-16,speed:41,parent:"96P/Machholz"},{name:"Perseids",month:8,day:12,solLon:140.0,before:26,after:12,zhr:100,ra:3.20,dec:58,speed:59,parent:"109P/Swift-Tuttle"},{name:"Orionids",month:10,day:21,solLon:208,before:19,after:17,zhr:20,ra:6.33,dec:16,speed:66,parent:"1P/Halley"},{name:"Leonids",month:11,day:17,solLon:235.27,before:11,after:13,zhr:15,ra:10.13,dec:22,speed:71,parent:"55P/Tempel-Tuttle"},{name:"Geminids",month:12,day:14,solLon:262.2,before:10,after:3,zhr:120,ra:7.47,dec:33,speed:35,parent:"3200 Phaethon"},{name:"Ursids",month:12,day:22,solLon:270.7,before:5,after:4,zhr:10,ra:14.47,dec:76,speed:33,parent:"8P/Tuttle"}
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
/** Generate offline astronomical events (major meteor showers, lunar phases, planetary oppositions/elongations, seasons and eclipses) across a date window @param {Date} [startDate=new Date()] Window start date @param {num} [days=30] Number of days to scan @param {num} [latDeg=0] Lat deg @param {num} [lonDeg=0] Lon deg @returns {{moonPhases:Array<obj>,showers:Array<obj>,planets:Array<obj>,seasons:Array<obj>,eclipses:Array<obj>}} Categorized event lists */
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
		} else if (q.deg === 180 && absLat < 1.65) {
		 const le = findLocalLunarEclipse(dt, latDeg, lonDeg);
		 if (le.maxPhase !== "none") {
			eclipses.push({
			 kind: "lunar_eclipse",
			 name: le.maxPhase === "total" ? "Total Lunar Eclipse" : le.maxPhase === "partial" ? "Partial Lunar Eclipse" : "Penumbral Lunar Eclipse",
			 date: le.geocentricPeakDate || dt,
			 eclLat: Number(m.eclLat.toFixed(2))
			});
		 }
		}
	 }
	 cursor = new Date(dt.getTime() + 25 * 86400000);
	}
 }
 moonPhases.sort((a, b) => a.date.getTime() - b.date.getTime());
 eclipses.sort((a, b) => a.date.getTime() - b.date.getTime());
 // 2. Meteor showers intersecting window (solar-longitude peak & local pre-dawn radiant altitude)
 const showers = [];
 const startYear = startDate.getUTCFullYear();
 const endYear = new Date(endMs).getUTCFullYear() + 1;
 for (let yr = startYear; yr <= endYear; yr++) {
	for (const sh of METEOR_SHOWERS) {
	 const approxMs = Date.UTC(yr, sh.month - 1, sh.day, 12, 0, 0);
	 let peakMs = approxMs;
	 if (Number.isFinite(sh.solLon)) {
		const curLon = sunPosition(new Date(approxMs)).eclLon;
		let diff = sh.solLon - curLon;
		if (diff > 180) diff -= 360; else if (diff < -180) diff += 360;
		peakMs += (diff / 0.9856) * 86400000;
		const d2 = sh.solLon - sunPosition(new Date(peakMs)).eclLon;
		const d2n = d2 > 180 ? d2 - 360 : d2 < -180 ? d2 + 360 : d2;
		peakMs += (d2n / 0.9856) * 86400000;
	 }
	 const peakDate = new Date(peakMs);
	 const bDays = sh.before || 4, aDays = sh.after || 4;
	 if (peakMs + aDays * 86400000 >= startMs && peakMs - bDays * 86400000 <= endMs) {
		const predawnUtc = new Date(peakMs);
		predawnUtc.setUTCHours(Math.round(((3 - lonDeg / 15) % 24 + 24) % 24), 0, 0, 0);
		const radHoriz = equatorialToHorizontal(sh.ra, sh.dec, latDeg, lonDeg, predawnUtc);
		const moonAtPeak = moonPosition(peakDate);
		showers.push({
		 kind: "meteor_shower", name: sh.name, date: peakDate,
		 activeBeforeDays: bDays, activeAfterDays: aDays, zhr: sh.zhr, speedKms: sh.speed,
		 parent: sh.parent, radiantRa: sh.ra, radiantDec: sh.dec,
		 radiantAltAtPeak: Number(radHoriz.alt.toFixed(1)), moonIllumPct: Math.round(moonAtPeak.illumination * 100)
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
/** Format Right Ascension hr as `HHh MMm SSs` @param {num} raHours Right ascension hr @returns {str} Formatted RA str */
export function formatRa(raHours) {
 const totalSec = Math.round(normHours(raHours) * 3600) % 86400;
 const h = Math.floor(totalSec / 3600);
 const m = Math.floor((totalSec % 3600) / 60);
 const s = totalSec % 60;
 return `${String(h).padStart(2, "0")}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
}
/** Format Declination deg as `±DD° MM' SS"` @param {num} decDeg Declination deg @returns {str} Formatted Dec str */
export function formatDec(decDeg) {
 const sign = decDeg < 0 ? "-" : "+";
 const totalSec = Math.round(Math.abs(decDeg) * 3600);
 const d = Math.floor(totalSec / 3600);
 const m = Math.floor((totalSec % 3600) / 60);
 const s = totalSec % 60;
 return `${sign}${String(d).padStart(2, "0")}° ${String(m).padStart(2, "0")}' ${String(s).padStart(2, "0")}"`;
}
