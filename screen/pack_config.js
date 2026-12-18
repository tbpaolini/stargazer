/**
 * @file Configuration & bundled 4-point integrity manifest for Stargazer downloadable packs.
 * Both the combined .tar.gz bundle and individual .tsv.gz files are verified against
 * these bundled byte sizes and SHA-256 hashes (preventing remote manifest tampering).
 */
export const PACK_CONFIG = {
  version: "1.7.0",
  baseUrl: "https://raw.githubusercontent.com/tbpaolini/stargazer_dist_pack/0c8a4b27f0dab8969ddaf62e8203645bf20d5aa5",
  credits: {
    stars: "HYG Database v4 (Astronexus — Hipparcos, Yale Bright Star Catalog, Gliese)",
    dso: "OpenNGC (Mattia Verga — Messier, NGC, IC)",
    constellations: "IAU / d3-celestial",
    cities: "GeoNames (CC-BY-4.0) + curated dark-sky reserves",
    trivia: "Wikipedia (CC-BY-SA-4.0), IAU & OpenNGC/HYG astronomical notes"
  },
  bundle: {
    "gzName": "stargazer_pack.tar.gz",
    "gzBytes": 2409993,
    "gzSha256": "c13dff1125a6cc91c69bed27e0293d98b692efcc2992220dfbf211b0bfee629a",
    "rawBytes": 6624256,
    "rawSha256": "d359cca1af2b7e78db81e2fb2d2a8b1413e9c2fa86e5ec850e5b6e2fa025acd3",
    "entries": [
      "amateur_stars.tsv",
      "amateur_dso.tsv",
      "cities.tsv",
      "trivia.tsv"
    ]
  },
  files: {
    "amateur_stars": {
      "name": "amateur_stars.tsv",
      "gzName": "amateur_stars.tsv.gz",
      "targetPath": "packs/amateur_stars.tsv",
      "gzBytes": 1939316,
      "gzSha256": "226a293ccfdea0edd63fbb984020efbbc945ccb469399b8b630e06a32437a50e",
      "rawBytes": 5147683,
      "rawSha256": "2c21643535ed568a5c74dd455a25ca135d80bf3c01f42a81e648de73c0c5603e",
      "description": "Full HYG v4.1 extended stars (mag > 5.0, 119k+ total catalog)"
    },
    "amateur_dso": {
      "name": "amateur_dso.tsv",
      "gzName": "amateur_dso.tsv.gz",
      "targetPath": "packs/amateur_dso.tsv",
      "gzBytes": 91066,
      "gzSha256": "873b5c515407dffe6f7249fb99340b7853ebe88e038c3a40c2d1cfab745b344b",
      "rawBytes": 280480,
      "rawSha256": "2b035298a754d3ce5510dc8b59e94545e8ca12aef50460a568e7c8d7f7be47de",
      "description": "Extended OpenNGC deep-sky objects (mag <= 13.5) with morphology, size, PA, parallax & redshift"
    },
    "cities": {
      "name": "cities.tsv",
      "gzName": "cities.tsv.gz",
      "targetPath": "packs/cities.tsv",
      "gzBytes": 333887,
      "gzSha256": "e83c16952cc7707efaacd0de72a36eff14d6df29b5e8ba30bd82bbcfc07b1673",
      "rawBytes": 970423,
      "rawSha256": "1aef10d71b3ef8cc3a89890873d85e09bb26ce3e3dd351db91944b1726a2d199",
      "description": "Global cities (pop >= 50k), national capitals & dark-sky reserves"
    },
    "trivia": {
      "name": "trivia.tsv",
      "gzName": "trivia.tsv.gz",
      "targetPath": "packs/trivia.tsv",
      "gzBytes": 45504,
      "gzSha256": "dfb97db438693c937a1759d7d5d71a447986d862989369e347960ba0bd3f6f94",
      "rawBytes": 221607,
      "rawSha256": "d5f10c27557a918d419822e015c656e4b7ab4fa1d494ade94602de796a09bb23",
      "description": "Expanded astronomical trivia for named stars, Messier/NGC/IC DSOs, 88 constellations & celestial events"
    }
  }
};
