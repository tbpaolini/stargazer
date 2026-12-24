/** @file config & bundled 4-point integrity manifest for Stargazer downloadable packs; Both the combined .tar.gz bundle and individual .tsv.gz files are verified against these bundled byte sizes and SHA-256 hashes (preventing remote manifest tampering) */
export const PACK_CONFIG = {
 version: "1.8.0",
 baseUrl: "https://raw.githubusercontent.com/tbpaolini/stargazer_dist_pack/8606f7b2e8b2c4b42df4e51d6864f636923e594b",
 credits: {
	stars: "HYG Database v4 (Astronexus — Hipparcos, Yale Bright Star Catalog, Gliese)",
	dso: "OpenNGC (Mattia Verga — Messier, NGC, IC)",
	constellations: "IAU / d3-celestial",
	cities: "GeoNames (CC-BY-4.0) + curated dark-sky reserves",
	trivia: "Wikipedia (CC-BY-SA-4.0), IAU & OpenNGC/HYG astronomical notes"
 },
 bundle: {"gzName":"stargazer_pack.tar.gz","gzBytes":2724877,"gzSha256":"848cf6a497aa3be47f68bc334bf49ee526e1efa2830e0c0889f9521f61784946","rawBytes":7750144,"rawSha256":"d0109ecfe1b14f37edd14cc3278e1a3efc313179b06ea1c7696983a7f804905c","entries":["amateur_stars.tsv","amateur_dso.tsv","cities.tsv","trivia.tsv"]},
 files: {"amateur_stars":{"name":"amateur_stars.tsv","gzName":"amateur_stars.tsv.gz","targetPath":"packs/amateur_stars.tsv","gzBytes":1939316,"gzSha256":"226a293ccfdea0edd63fbb984020efbbc945ccb469399b8b630e06a32437a50e","rawBytes":5147683,"rawSha256":"2c21643535ed568a5c74dd455a25ca135d80bf3c01f42a81e648de73c0c5603e","description":"Full HYG v4.1 extended stars (mag > 5.0, 119k+ total catalog)"},"amateur_dso":{"name":"amateur_dso.tsv","gzName":"amateur_dso.tsv.gz","targetPath":"packs/amateur_dso.tsv","gzBytes":91066,"gzSha256":"873b5c515407dffe6f7249fb99340b7853ebe88e038c3a40c2d1cfab745b344b","rawBytes":280480,"rawSha256":"2b035298a754d3ce5510dc8b59e94545e8ca12aef50460a568e7c8d7f7be47de","description":"Extended OpenNGC deep-sky objects (mag <= 13.5) with morphology, size, PA, parallax & redshift"},"cities":{"name":"cities.tsv","gzName":"cities.tsv.gz","targetPath":"packs/cities.tsv","gzBytes":333887,"gzSha256":"e83c16952cc7707efaacd0de72a36eff14d6df29b5e8ba30bd82bbcfc07b1673","rawBytes":970423,"rawSha256":"1aef10d71b3ef8cc3a89890873d85e09bb26ce3e3dd351db91944b1726a2d199","description":"Global cities (pop >= 50k), national capitals & dark-sky reserves"},"trivia":{"name":"trivia.tsv","gzName":"trivia.tsv.gz","targetPath":"packs/trivia.tsv","gzBytes":345121,"gzSha256":"3092c7f9e52dc3873e367f3d922be67d1fd5294d434f3f3b91df73307732bbc2","rawBytes":1347212,"rawSha256":"cb06eeb7e761451d8d039860b7ffe2ea26d3b61ede2a0693a020b169e862a99f","description":"Expanded pop-science astronomical trivia for named stars, Messier/NGC/IC DSOs, 88 constellations & celestial events"}}
};
