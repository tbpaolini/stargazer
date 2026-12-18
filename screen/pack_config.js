/**
 * @file Configuration & bundled 4-point integrity manifest for Stargazer downloadable packs.
 * Both the combined .tar.gz bundle and individual .tsv.gz files are verified against
 * these bundled byte sizes and SHA-256 hashes (preventing remote manifest tampering).
 */
export const PACK_CONFIG = {
  version: "1.5.0",
  baseUrl: "https://raw.githubusercontent.com/tbpaolini/stargazer_dist_pack/6eebbf7df094f7bdb81261a73a2805e6cc118203",
  credits: {
    stars: "HYG Database v4 (Astronexus — Hipparcos, Yale Bright Star Catalog, Gliese)",
    dso: "OpenNGC (Mattia Verga — Messier, NGC, IC)",
    constellations: "IAU / d3-celestial",
    cities: "GeoNames (CC-BY-4.0) + curated dark-sky reserves",
    trivia: "Wikipedia (CC-BY-SA-4.0), IAU & OpenNGC/HYG astronomical notes"
  },
  bundle: {
    "gzName": "stargazer_pack.tar.gz",
    "gzBytes": 2383977,
    "gzSha256": "074c8dbc3bca709ea9a6433f55ab4660b7133a5f7c585f543cc008b01125e81a",
    "rawBytes": 6563840,
    "rawSha256": "6a84cf522a0f52c0ab91d73f72b383affb5dd1fbbf17ff3301298bb307e68fce",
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
      "gzBytes": 1913700,
      "gzSha256": "7fdd2149cb1fde0a8edbc5171e5e793ff57849b279204b95d70f2703f2ae7471",
      "rawBytes": 5087757,
      "rawSha256": "8609f77ebe6b2d3d630c561c08bce2f26e923872fd770199864f81641ff1894c",
      "description": "Full HYG v4.1 extended stars (mag > 5.5, 119k+ total catalog)"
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
      "gzBytes": 45114,
      "gzSha256": "0bafd8ad4362e796599a77153852d5e57fd2095a76662a7191f1387fff69272c",
      "rawBytes": 220908,
      "rawSha256": "278d711dab996fd8c5af24b4b645a4e7e3960a7217ef662ea1b5c43799b243aa",
      "description": "Expanded astronomical trivia for named stars, Messier/NGC/IC DSOs, 88 constellations & celestial events"
    }
  }
};
