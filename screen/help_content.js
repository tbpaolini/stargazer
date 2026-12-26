/** @file Offline help guide content, progressive astronomy lessons, A–Z glossary and Credits & Data Sources for Stargazer; Pure ES module with zero external fetches so it works seamlessly inside Kindroid's sandboxed offline screen iframe */
/** @typedef {Object} HelpBlock @property {"heading"|"p"|"list"|"tip"|"diagram"|"glossary"|"credits"} type Block kind @property {str} [text] Paragraph, heading or tip text @property {str[]} [items] Bullet items for "list" blocks (supports "Bold Lead: rest" format) @property {str} [id] Diagram ID for "diagram" blocks @property {str} [caption] Caption displayed beneath an SVG diagram */
/** @typedef {Object} HelpPage @property {str} id Stable page ID @property {num} num 1-based chapter num @property {str} title Full chapter title @property {str} shortTitle Compact title for the table of contents @property {str} icon Emoji badge for the chapter list @property {str} summary One-line summary shown in search results @property {HelpBlock[]} blocks Ordered content blocks rendered on the page */
/** @typedef {Object} GlossaryEntry @property {str} term Astronomy or Stargazer term @property {str} def Plain-English definition */
/** @typedef {Object} CreditSource @property {str} name Name of the catalog, API or scientific reference @property {str} origin Author, organization or license note @property {str} usage Exact feature(s) in Stargazer where this source is used */
/** Alphabetical A–Z glossary of astronomy and Stargazer terms written for casual users @type {GlossaryEntry[]} */
export const HELP_GLOSSARY = [
 { term: "Altitude (Alt)", def: "How high an object sits above your flat horizon, measured in degrees: 0° is right on the horizon, 45° is halfway up, and 90° is straight overhead (the zenith). Negative values mean the object is currently below the ground." },
 { term: "Annular Eclipse", def: "A solar eclipse where the Moon passes directly in front of the Sun while slightly farther from Earth, leaving a bright 'ring of fire' around the Moon's dark silhouette." },
 { term: "Apparent Magnitude (Mag)", def: "A number describing how bright a celestial object looks from Earth. The scale runs backwards: smaller and negative numbers are brighter (Sun −26.7, Sirius −1.5), while larger positive numbers are fainter (faintest naked-eye stars are around +6)." },
 { term: "Asterism", def: "A recognizable star pattern that is not one of the 88 official constellations—such as the Big Dipper (part of Ursa Major) or the Summer Triangle." },
 { term: "Azimuth (Az)", def: "The compass direction of an object around the horizon in degrees: 0° is due North, 90° East, 180° South, and 270° West." },
 { term: "B−V Color Index", def: "An astronomy number measuring a star's color and surface temperature. Negative values look hot blue-white, values near 0.6 look yellow-white like our Sun, and values above 1.2 look cooler orange-red." },
 { term: "Bortle Scale (Classes 1–9)", def: "A nine-step scale measuring night-sky darkness and light pollution. Class 1 is an untouched dark-sky reserve where the Milky Way casts faint shadows; Class 9 is a bright city center where only the Moon, planets, and brightest stars shine through." },
 { term: "Celestial Equator", def: "Earth's equator projected straight out onto the sky dome, dividing the sky into the northern and southern celestial hemispheres." },
 { term: "Celestial Sphere", def: "The imaginary giant dome surrounding Earth on which stars, planets, and constellations appear to sit and slowly wheel overhead as Earth rotates." },
 { term: "Circumpolar", def: "A star or constellation close enough to the celestial pole for your latitude that it circles around the pole without ever dipping below your horizon." },
 { term: "Comet", def: "An icy Solar System visitor that grows a glowing fuzzy halo (coma) and sometimes a tail as it warms near the Sun. Stargazer tracks periodic comets and live bright discoveries." },
 { term: "Conjunction", def: "An apparent close pairing of two celestial bodies—such as two planets or the Moon and a bright star—as seen from Earth." },
 { term: "Constellation", def: "One of 88 official regions of the sky recognized by the International Astronomical Union (IAU), traditionally drawn with stick-figure lines connecting their brightest stars." },
 { term: "Culmination (Transit)", def: "The moment an object reaches its highest point in the sky for the night as it crosses your local north–south line (meridian). Objects are clearest and least blurred by Earth's atmosphere near transit." },
 { term: "Declination (Dec)", def: "Celestial latitude—how far north (+) or south (−) an object lies from the celestial equator, from −90° (south celestial pole) to +90° (north celestial pole)." },
 { term: "Deep-Sky Object (DSO)", def: "Any astronomical target outside our Solar System that is not a single star—including galaxies, glowing gas clouds (nebulae), and star clusters." },
 { term: "Eclipse", def: "An alignment where one body casts its shadow on another: a solar eclipse happens when the Moon blocks the Sun; a lunar eclipse happens when Earth's shadow darkens the Full Moon." },
 { term: "Ecliptic", def: "The Sun's apparent yearly path across the stars. Because the Solar System is mostly flat, the Moon and all major planets always travel close to this line." },
 { term: "Ephemeris", def: "A mathematical calculation or table predicting the exact sky position of the Sun, Moon, planets, or comets at any given date and time." },
 { term: "Equinox", def: "The twice-yearly moment (March and September) when the Sun crosses the celestial equator and day and night are nearly equal in length worldwide." },
 { term: "Field of View (FoV)", def: "How wide a slice of the sky you are seeing at once, measured in degrees. Zooming out gives a wide panoramic view (up to 110°); zooming in narrows the FoV like looking through binoculars or a telescope." },
 { term: "Galactic Plane", def: "The central midline of our Milky Way galaxy across the sky, rich in star clouds, nebulae, and open star clusters." },
 { term: "Globular Cluster", def: "A dense, ancient spherical ball of hundreds of thousands of stars orbiting the outskirts of our galaxy—such as Omega Centauri or M13." },
 { term: "HIP (Hipparcos Catalog)", def: "A precision star catalog created by the European Space Agency's Hipparcos satellite. Searching 'HIP 32349', for example, finds Sirius." },
 { term: "Horizon", def: "The line where Earth meets the sky (0° altitude). Turning off the Horizon button lets you look straight 'through' the ground to see objects currently on the other side of the world." },
 { term: "Light Pollution", def: "Artificial outdoor light from cities and streetlights scattering in the atmosphere, brightening the night sky and washing out fainter stars and the Milky Way." },
 { term: "Light-Year (ly)", def: "The distance light travels in one year—about 9.46 trillion kilometers (5.88 trillion miles). If a star is 25 light-years away, you are seeing light that left it 25 years ago." },
 { term: "Limiting Magnitude", def: "The faintest apparent magnitude visible under your current sky conditions (Bortle class, twilight, moonlight, clouds, and chosen optics). Objects fainter than this limit are hidden when filters are active." },
 { term: "Messier Catalog (M)", def: "A famous list of 110 bright deep-sky showpieces (M1 through M110) compiled by 18th-century astronomer Charles Messier—including the Andromeda Galaxy (M31) and Orion Nebula (M42)." },
 { term: "Meteor Shower", def: "An annual display of 'shooting stars' caused when Earth passes through a trail of tiny dust grains left behind by a comet or asteroid." },
 { term: "Milky Way", def: "Our home galaxy, seen from the inside as a softly glowing, dusty band arching across dark skies." },
 { term: "Nebula", def: "A vast interstellar cloud of gas and dust—either a stellar nursery where new stars are born (like the Orion Nebula) or the glowing shell of a dying star (planetary nebula)." },
 { term: "NGC / IC Catalogs", def: "The New General Catalogue (NGC) and Index Catalogue (IC)—extensive 19th-century lists covering thousands of galaxies, nebulae, and star clusters." },
 { term: "Night Vision Mode", def: "A deep-red color theme (☾ button) designed to preserve your eyes' natural dark adaptation while stargazing outdoors." },
 { term: "Obscuration", def: "During a solar eclipse, the percentage of the Sun's visible disk covered by the Moon from your exact location (100% means totality)." },
 { term: "Open Cluster", def: "A loose family of dozens to thousands of young stars born from the same gas cloud—such as the Pleiades (M45)." },
 { term: "Opposition", def: "When an outer planet (Mars, Jupiter, Saturn, Uranus, or Neptune) sits directly opposite the Sun in Earth's sky. At opposition, the planet rises at sunset, stays visible all night, and is near its closest and brightest point of the year." },
 { term: "Radiant", def: "The point in the sky from which a meteor shower's streaks appear to fan outward due to perspective—usually lending the shower its name (for example, the Perseids radiate from Perseus)." },
 { term: "Reticle", def: "A circular aiming ring overlaid at the center of Stargazer's screen showing how wide a real pair of binoculars (6.5°) or a telescope eyepiece (1.5° or 0.5°) frames the sky." },
 { term: "Right Ascension (RA)", def: "Celestial longitude measured eastward around the sky in hours, minutes, and seconds (0h to 24h), staying fixed to the stars as Earth spins." },
 { term: "Solstice", def: "The twice-yearly moment (June and December) when the Sun reaches its farthest north or south point in the sky, marking the longest and shortest days of the year." },
 { term: "Totality", def: "The brief, dramatic phase of a total solar eclipse when the Moon completely covers the Sun's bright face, revealing the pearly solar corona and bright daytime stars." },
 { term: "Twilight", def: "The gradual transition between day and full night as the Sun dips below the horizon: Civil (0° to −6°), Nautical (−6° to −12°), and Astronomical (−12° to −18°, where true dark skies begin)." },
 { term: "Zenith", def: "The point in the sky directly straight above your head (Altitude 90°)." },
 { term: "ZHR (Zenithal Hourly Rate)", def: "The maximum number of meteors a single observer could spot in one hour during a shower's peak under a pristine dark sky with the radiant directly overhead. Real-world counts are usually lower." }
];
/** Credits for app design, code construction and all external catalogs, APIs and references @type {{team: Array<{role:str,name:str,detail:str}>, sources: CreditSource[]}} */
export const HELP_CREDITS = {
 team: [
 { role: "App Designer", name: "Tiago Becerra Paolini", detail: "Concept, user experience, astronomy workflow design, and creative direction." },
 { role: "Code Builder", name: "Gemini (Neon and Carbon models)", detail: "Application architecture, 3D WebGL sky dome, ephemeris engine, Visibility Planner, Kindroid integration, and testing." }
 ],
 sources: [
 {
	name: "HYG Database v4.1 (Astronexus)",
	origin: "Compiled from Hipparcos, Yale Bright Star Catalog, and Gliese (CC-BY-SA-4.0)",
	usage: "Powers Stargazer's built-in bright star map (mag ≤ 5.5) and the downloadable Amateur Pack (116,760 extended stars with brightness, color index, distance, and Bayer/Flamsteed names)."
 },
 {
	name: "OpenNGC (Mattia Verga)",
	origin: "Messier, NGC, and IC deep-sky catalogs (CC-BY-SA-4.0)",
	usage: "Powers all built-in Messier/binocular targets and the downloadable Amateur Pack (3,952 galaxies, nebulae, and star clusters with sizes, types, and distances)."
 },
 {
	name: "d3-celestial (Olaf Frohn)",
	origin: "Open-source celestial map data (BSD-3-Clause)",
	usage: "Provides the official IAU 88 constellation stick-figure line geometries and constellation metadata drawn across the sky dome."
 },
 {
	name: "GeoNames Geographic Database",
	origin: "cities15000, admin1CodesASCII, countryInfo (CC-BY-4.0) + curated dark-sky reserves",
	usage: "Powers global city search (12,496+ cities, national capitals, regions, coordinates, and IANA timezones) in Location, Visibility Planner & Reminders."
 },
 {
	name: "Open-Meteo Weather & ERA5 Historical Archive",
	origin: "Open-Meteo Forecast API & Copernicus ERA5 Archive 1940+ (CC-BY-4.0)",
	usage: "Provides real-time cloud cover, 16-day hourly forecasts, historical sky weather back to 1940, and automatic IANA timezone lookups."
 },
 {
	name: "U.S. Naval Observatory (USNO) Astronomical Applications",
	origin: "aa.usno.navy.mil public API (U.S. Government Public Domain)",
	usage: "Supplies dynamic solar and lunar eclipse circumstances, seasonal solstices/equinoxes, and Moon phase tables."
 },
 {
	name: "COBS (Comet Observation Database) & Minor Planet Center (MPC)",
	origin: "Crni Vrh Observatory (cobs.si) & IAU MPC orbital element format",
	usage: "Provides live bright comet discovery, current magnitude estimates, and orbital elements so comets appear accurately on the sky dome."
 },
 {
	name: "Jean Meeus — Astronomical Algorithms (2nd ed.)",
	origin: "Willmann-Bell, standard positional astronomy reference",
	usage: "Forms the mathematical basis for Sun, Moon, and planetary positions, Julian Dates, rise/transit/set calculations, and eclipse geometry."
 },
 {
	name: "IAU 1982 GMST & Lieske/Capitaine Precession Formulas",
	origin: "International Astronomical Union standards",
	usage: "Aligns Earth's rotation (sidereal time) and star coordinates accurately from J2000 across past and future centuries."
 },
 {
	name: "John E. Bortle — Bortle Dark-Sky Scale (2001)",
	origin: "Sky & Telescope (February 2001)",
	usage: "Defines the 1–9 light pollution classes and realistic naked-eye limiting magnitudes used by Stargazer's sky filters and visibility charts."
 },
 {
	name: "F. J. Ballesteros (2012) — B−V Color-Temperature Relation",
	origin: "Europhysics Letters 97 (2012) 34008",
	usage: "Converts each star's astronomical B−V color index into a physically motivated surface temperature (Kelvin) and realistic star color."
 },
 {
	name: "International Meteor Organization (IMO)",
	origin: "Annual Meteor Shower Calendar reference",
	usage: "Supplies peak dates, radiant positions, and Zenithal Hourly Rate (ZHR) estimates for major annual meteor showers."
 },
 {
	name: "E. M. Standish (1992) — JPL Approximate Planetary Positions",
	origin: "NASA/JPL Solar System Dynamics (Table 2a & 2b, Public Domain)",
	usage: "Supplies J2000 orbital elements and secular rates for accurate Mercury–Neptune sky positions from 1800–2050 AD."
 },
 {
	name: "A. Mallama & J. L. Hilton (2018) — Planetary Apparent Magnitudes",
	origin: "Astronomy and Computing 25 (2018) 10–24",
	usage: "Models phase-angle and Saturn ring-tilt apparent brightness for Mercury through Neptune."
 },
 {
	name: "F. Espenak & J. Meeus (ΔT) / Chapront-Touzé & Chapront (ELP-2000/82)",
	origin: "NASA Five Millennium Canon of Solar Eclipses & WGS-84 ellipsoid standards",
	usage: "Powers Terrestrial Time (ΔT), the 60-term lunar ephemeris, topocentric lunar parallax, and solar/lunar eclipse path geometry."
 },
 {
	name: "G. G. Sæmundsson (1986) & K. A. Pickering (2002)",
	origin: "Sky & Telescope atmospheric refraction & Southern Stars airmass extinction",
	usage: "Computes horizon atmospheric refraction (and its Bennett inverse) plus altitude-dependent atmospheric extinction."
 },
 {
	name: "Wikipedia & CDS / Harvard SIMBAD Mirror",
	origin: "Wikimedia Foundation (CC-BY-SA-4.0) & Centre de Données astronomiques de Strasbourg",
	usage: "Powers the downloadable expanded Trivia Pack (named stars, Messier/NGC/IC objects, 88 constellations & celestial events) plus optional external reference links on Info Sheets."
 }
 ]
};
/** Nine progressive Help chapters written for casual users; Every astronomy concept is introduced before it is used in later chapters @type {HelpPage[]} */
export const HELP_PAGES = [
 {
 id: "welcome",
 num: 1,
 title: "Welcome & Navigating the Sky",
 shortTitle: "1. Welcome & Sky",
 icon: "✨",
 summary: "Moving around the 3D sky dome, compass directions, horizon, zenith, zoom, HUD buttons, and Night Vision mode.",
 blocks: [
	{ type: "p", text: "Welcome to Stargazer! Imagine standing outdoors in an open field under a giant glass dome painted with the real sky above your exact spot on Earth. Stargazer recreates that 3D sky dome right on your screen—live right now, or on any date in the past or future." },
	{ type: "heading", text: "First Concepts: Horizon, Compass & Zenith" },
	{ type: "list", items: [
	"Horizon: The flat boundary around you where the ground meets the sky. By default Stargazer draws a subtle horizon curve so you know which stars are actually above the ground.",
	"Compass Directions (N, E, S, W): Letters along the horizon show North, East, South, and West—just like holding a compass outdoors.",
	"Zenith: The point straight above your head. Tilt the sky upward until you are looking straight up to reach it.",
	"Field of View (FoV): How wide a patch of sky fits on your screen. A wide FoV (around 70°–100°) feels like looking up with your eyes; zooming in to a narrow FoV (1°–15°) feels like peering through binoculars or a telescope."
	] },
	{ type: "diagram", id: "sky_dome", caption: "Your 3D sky dome: pan around the compass horizon, tilt up toward the zenith, and zoom in or out to change your Field of View." },
	{ type: "heading", text: "Moving Around the Sky" },
	{ type: "list", items: [
	"Pan / Look Around: Click and drag (or swipe with one finger) in any direction to turn your view around the dome.",
	"Zoom In & Out: Scroll your mouse wheel, pinch with two fingers, or use the vertical Zoom Rail on the right (+ / − / 1× reset).",
	"Inspect Any Object: Tap or click any star, planet, Moon, Sun, constellation label, deep-sky object, or event marker to open its Info Sheet.",
	"Keyboard Shortcuts: Arrow keys pan the sky, PageUp / PageDown zoom in and out, and Home resets zoom to 1×."
	] },
	{ type: "heading", text: "Quick Tour of the Screen" },
	{ type: "list", items: [
	"Top Bar: Search (⌕), Active Location & sky brightness pill, Home snap button (🏠), Time pill (LIVE or custom date), Night Vision Red Mode (☾), and Settings & Location (⚙).",
	"Bottom Bar: Quick Optics mode switcher, Constellation Lines, Horizon toggle, Sky Realism Filters (Filters On/Off), Observing Guide (📖), Visibility Planner (✦ Planner), and—when enabled—the Kin Companion button (✦ Kins)."
	] },
	{ type: "tip", text: "Stargazing outdoors at night? Tap the crescent moon (☾) in the top-right corner to switch on Night Vision Red Mode. Red light helps your eyes stay adapted to the dark." }
 ]
 },
 {
 id: "basics",
 num: 2,
 title: "Astronomy Basics",
 shortTitle: "2. Astronomy Basics",
 icon: "🔭",
 summary: "Apparent magnitude (brightness), star colors, light-years, sky coordinates (Alt/Az & RA/Dec), and Deep-Sky Objects.",
 blocks: [
	{ type: "p", text: "You don't need any astronomy background to enjoy Stargazer. Here are the five simple ideas behind the numbers and labels you will see across the app." },
	{ type: "heading", text: "1. Apparent Magnitude (How Bright Things Look)" },
	{ type: "p", text: "Astronomers measure brightness with a number called Apparent Magnitude (often shortened to 'Mag'). The one quirky rule to remember is that the scale runs backwards: smaller—and even negative—numbers mean BRIGHTER objects, while larger positive numbers mean FAINTER objects." },
	{ type: "list", items: [
	"Very Bright (Negative): The Sun is −26.7, a Full Moon is −12.6, Venus shines near −4, and Sirius (the brightest night star) is −1.5.",
	"Naked-Eye Stars (+1 to +6): Bright constellation stars are around +1 to +2. Under a dark rural sky, human eyes can spot stars down to about +6.",
	"Binoculars & Telescopes (+7 to +12+): Anything fainter than +6 usually needs binoculars, a telescope, or a long-exposure camera to see."
	] },
	{ type: "heading", text: "2. Sky Coordinates: Local vs. Star-Map" },
	{ type: "p", text: "Stargazer can show two coordinate grids (both optional in Settings) and lists both on Info Sheets:" },
	{ type: "list", items: [
	"Altitude & Azimuth (Alt / Az): Your local 'where to point' coordinates. Altitude is height above the horizon (0° = horizon, 90° = zenith). Azimuth is compass direction (0° = North, 90° = East, 180° = South, 270° = West). These change every minute as Earth rotates.",
	"Right Ascension & Declination (RA / Dec): Fixed 'longitude and latitude' painted onto the star sphere. RA runs from 0h to 24h eastward; Dec runs from −90° (south pole) to +90° (north pole). A star's RA and Dec stay virtually the same all night.",
	"Ecliptic & Galactic Plane: Two helpful guide lines you can turn on in Settings. The Ecliptic is the path the Sun, Moon, and planets follow; the Galactic Plane traces the midline of our Milky Way galaxy."
	] },
	{ type: "diagram", id: "coords_mag", caption: "Left: Altitude (height) and Azimuth (compass angle). Right: Apparent Magnitude runs backwards—negative numbers are brightest." },
	{ type: "heading", text: "3. Star Colors & Temperatures" },
	{ type: "p", text: "Look closely at Stargazer's stars and you'll notice subtle tints—not all stars are pure white! Just like a flame, blue-white stars (such as Rigel or Spica) are scorching hot, yellow-white stars (like our Sun) are medium temperature, and orange-red stars (like Betelgeuse or Antares) are cooler giants." },
	{ type: "heading", text: "4. Light-Years (Cosmic Distance)" },
	{ type: "p", text: "Space is so vast that kilometers and miles quickly run out of zeros. Instead, astronomers use Light-Years (ly)—the distance a beam of light travels in one year (about 9.46 trillion km / 5.88 trillion miles). Because light takes time to cross space, looking at a star 100 light-years away means seeing it as it looked 100 years ago." },
	{ type: "heading", text: "5. Deep-Sky Objects (DSOs) & Catalog Codes" },
	{ type: "p", text: "Beyond individual stars and our Solar System lie Deep-Sky Objects (DSOs)—galaxies made of billions of stars, glowing gas clouds called nebulae, and sparkling open or globular star clusters. Many carry short catalog codes:" },
	{ type: "list", items: [
	"M (Messier, e.g. M31, M42): 110 of the brightest, most famous showpieces in the sky—great starting targets.",
	"NGC / IC (e.g. NGC 7000): Larger catalogs containing thousands of fainter galaxies, nebulae, and clusters.",
	"HIP (Hipparcos): Precision identification numbers for individual stars."
	] }
 ]
 },
 {
 id: "realism",
 num: 3,
 title: "Location, Time & Sky Realism",
 shortTitle: "3. Location & Realism",
 icon: "🌍",
 summary: "Cities & presets, Time Machine & timezones, Bortle light pollution, weather, optics modes, reticles, and data packs.",
 blocks: [
	{ type: "p", text: "What you can actually see outdoors depends heavily on where you are standing, what time it is, how dark your sky is, whether clouds are overhead, and what equipment you are using. Stargazer models all of these realistically." },
	{ type: "heading", text: "Setting Your Location, Home & Presets" },
	{ type: "list", items: [
	"Quick Location Switcher: Tap the Location pill at the top center to search 12,400+ global cities, type coordinates ('lat, lon'), or pick a recent place or saved preset.",
	"Default Location (Home): In Settings → Location, set your favorite spot as your Default Location. Tap the Home button (🏠) anytime to jump straight back, or enable 'Always open app at Default Location'.",
	"Saved Presets: Save your backyard, a favorite dark-sky park, or a vacation spot—each preset remembers its own light-pollution and filter settings."
	] },
	{ type: "heading", text: "Time Machine & Timezones" },
	{ type: "list", items: [
	"Time Machine: Tap the LIVE / date pill at top-right to jump to any date and time, drag the ±12 hour slider to watch the night unfold, or use Reverse (◀◀), Play, and Fast Forward (▶▶) to animate the sky.",
	"Now Button: Tap 'Now' inside Time Machine anytime to return to live real-time skies.",
	"Display Timezone: Switch between your device's User Local time, UTC (universal time), the Active Location's local time, or a Custom UTC±HH:MM offset."
	] },
	{ type: "heading", text: "Bortle Scale, Daylight & Weather Filters" },
	{ type: "p", text: "In the bottom bar, the 'Filters On / Off' button toggles all three sky-realism filters together (or you can adjust each one individually in Settings):" },
	{ type: "list", items: [
	"Light Pollution (Bortle 1–9): City glow washes out faint stars. Bortle 1 is a pristine dark-sky reserve; Bortle 5 is typical suburbs; Bortle 9 is a bright downtown sky.",
	"Daylight & Twilight: Simulates blue daytime skies, golden twilight after sunset, and moonlight glare. Turn it off if you want to explore constellations even at noon.",
	"Weather (1940–+16 days): Uses Open-Meteo cloud cover to realistically dim the sky—supporting live weather, 16-day forecasts, and historical weather all the way back to 1940."
	] },
	{ type: "diagram", id: "bortle_reticles", caption: "Left: How Bortle light pollution washes out faint stars and the Milky Way. Right: Eyepiece Reticle circles show real binocular and telescope framing." },
	{ type: "heading", text: "Optics Modes, Magnitude Filter & Reticles" },
	{ type: "list", items: [
	"Optics / Exposure Mode: Cycle between Naked Eye (+0.0 mag), Binoculars / Scope (+3.2 mag), and Long Exposure (+5.2 mag for astrophotography). Tap the bottom-left button or choose in Settings.",
	"Manual Magnitude Filter: Leave on 'Auto' to let Bortle, twilight, clouds, and optics decide what is visible—or slide it manually to cap star brightness yourself.",
	"Eyepiece Reticle: In Settings, turn on a circular ring matching Binoculars (6.5°), Wide Telescope (1.5°), or High-Power Telescope (0.5°) to preview how an object fits in your eyepiece."
	] },
	{ type: "heading", text: "Offline Data Packs" },
	{ type: "p", text: "Stargazer starts ready to use offline with bright naked-eye stars and showcase DSOs. In Settings → Offline Data Packs, you can verify or download the free Amateur Pack—unlocking 116,760 stars, 3,952 deep-sky objects, and 12,496 global cities cached right inside your app." },
	{ type: "heading", text: "Backup & Restore Data" },
	{ type: "p", text: "Transfer or back up your setup anytime via Settings → Backup & Restore Data. Choose which categories to export as JSON (Settings, Observing Log, Watchlists, Kin Options, Sky Reminders, and optional Kin Chat Logs—off by default) and restore via file picker or pasted JSON; unsupported categories are skipped automatically across Stargazer editions." }
 ]
 },
 {
 id: "search_info",
 num: 4,
 title: "Finding Objects & Info Sheets",
 shortTitle: "4. Search & Info",
 icon: "⌕",
 summary: "Searching by name, nickname, or code, reading Info Sheets, Pinning & Following, and the Annual Visibility Chart.",
 blocks: [
	{ type: "heading", text: "Search & Go-To" },
	{ type: "p", text: "Tap the Search button (⌕) in the top-left corner to open the Search drawer. It has three tabs: Objects, Favorites, and Events." },
	{ type: "list", items: [
	"Search Naturally: Type common names ('Betelgeuse', 'Andromeda'), popular nicknames ('Dog Star', 'Seven Sisters', 'North Star'), constellations ('Orion', 'Scorpius'), or catalog codes ('M42', 'NGC 7000', 'HIP 32349'). Small typos are forgiven automatically!",
	"Show Hidden Objects: By default, Search prioritizes targets currently visible in your sky. Check 'Show objects not currently visible' to find objects that are below the horizon or currently too faint.",
	"Instant Slew & Tap-to-Inspect: Tap any search result to smoothly glide the sky camera straight to it and open its Info Sheet—or tap directly on any star, planet, galaxy, constellation line, or sky label on the dome."
	] },
	{ type: "heading", text: "Reading the Info Sheet" },
	{ type: "p", text: "Whenever you select an object or event, a floating Info Sheet opens. You can drag it by its top bar, resize it from the bottom-right corner, and click any floating window to bring it to the front." },
	{ type: "list", items: [
	"Badges & Live Specs: Shows whether the object is currently visible (and why, if not), its live Altitude/Azimuth, RA/Dec, Apparent Magnitude, rise/transit/set times, distance, and interesting trivia.",
	"Pin Object (📌): Leaves a persistent marker on the sky dome so you can keep track of multiple targets at once (manage your pin limit in Settings or the Observing Guide).",
	"Follow: Locks the sky camera onto the object so it stays centered as time moves forward or while playing back the Time Machine.",
	"Favorite (☆) & Observed (✓): Save objects to your personal Favorites list or mark them as Observed in your log.",
	"Wikipedia ↗ & SIMBAD ↗: Jump out to encyclopedic or professional astronomy pages when you want to read even more.",
	"Find Windows (🔭): Opens the Visibility Planner pre-filled for the current object or event so you can inspect upcoming observing windows and export .ics calendar alerts."
	] },
	{ type: "heading", text: "Annual Visibility Window Chart" },
	{ type: "p", text: "Inside an object's Info Sheet, expand 'Annual Visibility Window' to see a full-year heatmap of when that object is best seen from your active location:" },
	{ type: "list", items: [
	"Horizontal Axis (Jan–Dec): Runs across all 12 months of the year.",
	"Vertical Axis (12h–00h–12h): Centered on local midnight (00h in the middle, noon at top and bottom) so every night appears as one unbroken band.",
	"Yellow Zones: The object is above the horizon AND visible with your current light pollution and optics settings.",
	"Blue Zones: The object is up in a dark sky, but washed out by your current light pollution—you would need a darker Bortle site or stronger optics.",
	"Gray Zones: Above the horizon, but drowned out by daylight/twilight or too faint even under pristine skies. Dark empty areas mean it is below the horizon."
	] },
	{ type: "diagram", id: "vis_chart_guide", caption: "How to read the Annual Visibility Window: look for bright yellow bands near local midnight (00h) to pick the best months and hours." },
	{ type: "tip", text: "Hover or tap anywhere on the visibility chart to inspect exact dates and hours—and use Export CSV, JSON, or PNG to save your observing plan." }
 ]
 },
 {
 id: "events_guide",
 num: 5,
 title: "Celestial Events & Observing Guide",
 shortTitle: "5. Events & Guide",
 icon: "🌘",
 summary: "Eclipses, meteor showers, oppositions, conjunctions, comets, Jump to Time & Location, Tonight's Best, and My Log.",
 blocks: [
	{ type: "p", text: "The night sky is always changing. Stargazer combines built-in orbital math with live updates from the U.S. Naval Observatory (USNO) and the Comet Observation Database (COBS) so you never miss a highlight." },
	{ type: "heading", text: "Types of Celestial Events" },
	{ type: "list", items: [
	"Solar Eclipses: Happen at New Moon when the Moon passes in front of the Sun. Because the Moon's shadow is narrow, visibility depends on your location—Stargazer calculates your exact local Obscuration % (100% = Totality).",
	"Lunar Eclipses: Happen at Full Moon when Earth's shadow sweeps across the Moon, often turning it a coppery red. Visible from anywhere on Earth's night side.",
	"Planetary Oppositions: When an outer planet (Mars, Jupiter, Saturn, Uranus, or Neptune) lies directly opposite the Sun, it rises at sunset, stays up all night, and shines near its brightest for the year.",
	"Conjunctions: Eye-catching close pairings between planets, the Moon, or bright stars.",
	"Meteor Showers: Annual 'shooting star' peaks (such as the Perseids or Geminids). Stargazer marks each shower's Radiant—the spot where meteors appear to stream from—and lists its peak ZHR.",
	"Bright Comets: Live-updated icy visitors with real-time sky positions and brightness estimates."
	] },
	{ type: "diagram", id: "eclipse_opposition", caption: "Top-down alignment of Solar Eclipses, Lunar Eclipses, and Planetary Oppositions." },
	{ type: "heading", text: "Exploring Events & Jumping to the Best View" },
	{ type: "p", text: "Open Search (⌕) → Events tab to browse upcoming or past events across 1 day, ±30 days, ±90 days, 1 year, or a custom date range. On an event's Info Sheet:" },
	{ type: "list", items: [
	"Jump to Event Time (⏱): Moves the Time Machine directly to the event's peak from your current location.",
	"Jump to Time & Location (📍): Automatically finds an optimal viewing location on Earth (for example, inside the path of totality for a solar eclipse) and sets both the time and sky view for you."
	] },
	{ type: "heading", text: "The Observing Guide (📖)" },
	{ type: "p", text: "Tap 'Observing Guide' in the bottom bar for your personal stargazing planner:" },
	{ type: "list", items: [
	"Tonight's Best: A live curated shortlist of the brightest planets, showcase stars, deep-sky objects, and active events visible in your current sky.",
	"Pinned: Quick access to every object you pinned on the dome, plus your Max Pinned setting and a Clear All button.",
	"My Log: Your personal sky journal split into Favorites (☆) and Observed (✓) objects, synced automatically.",
	"Visibility Planner: Tap '✦ Planner' in the bottom bar (or '🔭 Find Windows' on any Info Sheet) to scan upcoming observing windows, check feasibility, export .ics calendar files, or save reusable Watchlists."
	] }
 ]
 },
 {
 id: "visibility_planner",
 num: 6,
 title: "Visibility Planner & Watchlists",
 shortTitle: "6. Visibility Planner",
 icon: "✦",
 summary: "Multi-object visibility window scanning, feasibility checks, .ics calendar alerts, and saved watchlists.",
 blocks: [
	{ type: "p", text: "Stargazer includes a built-in Visibility Planner to calculate exactly when single objects, combinations of targets, or celestial events will next be visible from your chosen site—completely independently of Kin Companion." },
	{ type: "diagram", id: "planner_flow", caption: "Configure targets and observing constraints, check astronomical feasibility, jump straight to predicted windows, export .ics calendar reminders, or save reusable Watchlists." },
	{ type: "heading", text: "Finding Upcoming Observing Windows" },
	{ type: "list", items: [
	"Opening the Planner: Tap '✦ Planner' in the bottom bar—or tap '🔭 Find Windows' inside any star, planet, DSO, or event Info Sheet to scan that target immediately.",
	"Four Query Modes: Search for Object(s) Best Visibility (1–10 objects using All, Any, or At least K), Visible Objects / Events Count, Event Peak Visibility, or Before Event Starts.",
	"Custom Conditions: Pick Current, Default, a saved Preset, or any custom city/coordinates, choose Optics (Naked Eye, Binoculars / Scope, or Long Exposure), optionally constrain a Sky Region (or capture your Current View), and set a local Time Window (overnight ranges like 21:00–02:00 work too).",
	"Feasibility Check: Before scanning, Stargazer flags impossible setups (for example, an object that never rises above your horizon or a window outside twilight limits) and shows clear warnings.",
	"Horizon & Results: Scan 30, 90, 180, or 365 days ahead for up to 10 upcoming windows. Each card displays local Start–Peak–End times, duration, peak altitude/compass, and weather status (forecast within 16 days or clear-sky model beyond)."
	] },
	{ type: "heading", text: "Jump to Window, .ics Alerts & Watchlists" },
	{ type: "list", items: [
	"Jump to Window (🔭): Moves the Time Machine, active location (if different), and camera view straight to that predicted observing window.",
	"Calendar Export (📅 .ics): Downloads a standard .ics calendar event with a 30-minute alert so your device calendar notifies you even when Stargazer is closed (supported on desktop web and iOS web).",
	"Saved Watchlists: Store up to 50 favorite queries in app storage. Use 'Scan All' in the Watchlists tab to refresh next-window previews for all saved targets at once."
	] },
	{ type: "tip", text: "Want proactive notifications from your Kin instead? Switch to Kin Companion → Reminders (Chapter 7) to have your Kin message you when the sky lines up." }
 ]
 },
 {
 id: "kin_companion",
 num: 7,
 title: "Kin Companion & Sky Reminders",
 shortTitle: "7. Kin Companion",
 icon: "✦",
 summary: "Optional Kin chat, detached bubbles, live map control & Undo, main-chat actions, memory summaries, and smart Sky Reminders.",
 blocks: [
	{ type: "p", text: "Stargazer works great on its own as a standalone planetarium—and inside Kindroid, you can chat with your attached Kins or with two built-in lower-credit AI assistants (Sky Assistant and Sky Expert) to explore the sky together." },
	{ type: "diagram", id: "kin_flow", caption: "Kin Companion links your 3D sky dome, in-app subchats (with live map control), and your regular Kindroid chat (via memory summaries, reminders, and actions)." },
	{ type: "heading", text: "Built-In AI Assistants: Sky Assistant & Sky Expert" },
	{ type: "list", items: [
	"Lower-Credit Alternatives: Chatting with a full Kindroid Kin can use more credits over long stargazing sessions. Pick Sky Assistant (cheapest, ideal for quick sky checks and map controls) or Sky Expert (uses more credits than Sky Assistant for deeper astronomy questions, still fewer than a Kin) from the AI Assistants section of the selector.",
	"Trade-Offs & Customization: Built-in assistants do not access your Kindroid chat memory or proactive Kin reminders, and have lighter personality customization than a Kin. Open Options (⚙) while an assistant is selected to customize its Personality and Temperature independently, or tap Reset to default.",
	"Remembers Your Choice: Clean installs default to your first attached Kin (or Sky Assistant if no Kins are attached), and Stargazer remembers your last selected Kin or assistant."
	] },
	{ type: "heading", text: "In-App Chat, Subchats & Floating Bubbles" },
	{ type: "list", items: [
	"Opening Kins: Tap the glowing '✦ Kins' button in the bottom dock (or '💬 Ask Kin' inside any object or event's Info Sheet) to open the draggable, resizable Kins window.",
	"Main Chat & Topic Subchats: Every Kin and AI assistant has a Main Chat plus dedicated subchats for specific stars, planets, DSOs, or events. Longer threads load recent messages first and automatically fetch older batches as you scroll up. Use the chat switcher button to search threads or bulk-delete old subchats.",
	"Detached Chats & Draggable Edge Bubbles: Click Detach on any chat to pop it out into a lean floating window while keeping the sky wide open. Click Minimize (or click outside the detached box) to shrink it into a circular avatar bubble—drag it anywhere and release to snap it to the left or right edge (automatically clearing the zoom slider).",
	"Live Map Control & Undo: Your Kin or AI assistant can see what you're looking at and steer Stargazer—slewing to targets, zooming, changing time/location/optics/filters, checking upcoming visibility windows (with a one-tap button to open the Visibility Planner), pinning or logging objects, or (for Kins) creating/cancelling reminders. Every reversible action displays a clear label and an '↩ Undo' chip (including after manual Apply clicks) so you can revert with one tap."
	] },
	{ type: "heading", text: "Chat Memory Summaries, Options & Export" },
	{ type: "list", items: [
	"Automatic Memory Summaries: After a chat goes idle (or grows long), Stargazer can summarize it into your Kin's memory so they remember your stargazing session in your regular Kindroid chat.",
	"Integration Options (⚙): Click the gear icon inside the Kins window header to configure summary inactivity timing, memory slot limits & duration (TTL), chat storage retention limits, and Clear Kin History / Clear All History.",
	"Exporting Chats: Use the Export menu to save a single chat, all chats for one Kin, or all chats across all Kins in clean TXT or JSON format."
	] },
	{ type: "heading", text: "Main-Chat Kin Actions" },
	{ type: "p", text: "Even when the Stargazer screen is closed, you can ask your Kin directly in your normal Kindroid chat to check tonight's sky ('sky_report'), look up and highlight an object on your map ('lookup_object'), list upcoming celestial events ('sky_events'), find upcoming observing windows for any target or event ('find_visibility_windows'), create or cancel sky reminders ('manage_reminders'), update your Favorites/Observed/Pinned list ('observing_log'), or recall past in-app Stargazer chats ('app_chat_history')." },
	{ type: "heading", text: "Smart Sky Reminders" },
	{ type: "p", text: "Switch to the Reminders tab in the Kins window—or tap '🔔 Remind' on any Info Sheet—to have your Kin notify you when the sky lines up:" },
	{ type: "list", items: [
	"Trigger Types: Remind when an Object (or group of objects: All, Any, or At least K) reaches Best Visibility; when a minimum Visible Count of planets/DSOs/events is up; or Before / at Best Visibility of a celestial Event.",
	"Custom Conditions & Time Window: Pick the reminder's Location (Current, Default, Preset, or any city), Optics mode, whether to respect Light & Weather settings, an optional Sky Region (compass & altitude window), and an optional local Time Window (e.g., 19:00–23:30 or overnight 21:00–02:00, default Any time) evaluated in the reminder's timezone.",
	"Feasibility Check: Before saving, Stargazer checks whether your target can actually rise and become visible inside your chosen location, dates, and Time Window, warning you about impossible setups.",
	"Delivery Timing: 'Within ~1 hour (Soon)' is the friendly default; 'Exact time (1-on-1 only)' reaches out on the dot (Kindroid limits daily immediate reach-outs); 'Memory only' quietly updates your Kin's memory without a ping.",
	"Kin Filtering & Badges: Each reminder card displays its Kin's avatar, name, destination chat (1-on-1 or group), and active Time Window. By default, the list filters to your currently selected Kin—toggle 'Show all reminders' to view reminders across all Kins.",
	"Active & Expired Tabs: Sort reminders by Next Run, Last Run, or Recently Added, reactivate expired reminders anytime within 30 days, and clear active or expired reminders scoped to your current Kin filter with live progress overlays."
	] },
	{ type: "tip", text: "Need troubleshooting logs or AI rate-limiter controls? Tap the '?' badge at the top-left of this Help window 7 times within 15 seconds to open the hidden Debug window." }
 ]
 },
 {
 id: "glossary",
 num: 8,
 title: "Glossary (A–Z)",
 shortTitle: "8. Glossary (A–Z)",
 icon: "📖",
 summary: "Plain-English definitions of every astronomy and Stargazer term from Altitude to ZHR.",
 blocks: [
	{ type: "p", text: "Quick plain-English definitions for every astronomy and stargazing term used in Stargazer. Use the search bar above to filter terms instantly." },
	{ type: "glossary" }
 ]
 },
 {
 id: "credits",
 num: 9,
 title: "Credits & Data Sources",
 shortTitle: "9. Credits",
 icon: "🌟",
 summary: "App Designer, Code Builder, and every astronomical database, API, and scientific reference used in Stargazer.",
 blocks: [
	{ type: "p", text: "Stargazer is built on open astronomical catalogs, public-domain ephemerides, and classic positional astronomy research. Thank you to the astronomers, observatories, and open-data communities who make the universe accessible to everyone." },
	{ type: "credits" }
 ]
 }
];
