/**
 * Configuration & bundled 4-point integrity manifest for Stargazer downloadable packs.
 * Both the combined .tar.gz bundle and individual .tsv.gz files are verified against
 * these bundled byte sizes and SHA-256 hashes (preventing remote manifest tampering).
 */
export const PACK_CONFIG = {
  version: "1.4.0",
  baseUrl: "https://raw.githubusercontent.com/tbpaolini/stargazer_dist_pack/cacb16016ea9718c11b9526e4278a176b2a86436",
  credits: {
    stars: "HYG Database v4 (Astronexus — Hipparcos, Yale Bright Star Catalog, Gliese)",
    dso: "OpenNGC (Mattia Verga — Messier, NGC, IC)",
    constellations: "IAU / d3-celestial",
    cities: "GeoNames (CC-BY-4.0) + curated dark-sky reserves"
  },
  bundle: {
    "gzName": "stargazer_pack.tar.gz",
    "gzBytes": 2299383,
    "gzSha256": "d063cd6601b42ef3f8a50c11b9371a3f18e62b62188b002f0bcfeb3200767db8",
    "rawBytes": 6157312,
    "rawSha256": "c4b5157f89293ba3b969b29c59c4dd011beb7ff48cb0636f82ccf7c9eb9a6eb2",
    "entries": [
      "amateur_stars.tsv",
      "amateur_dso.tsv",
      "cities.tsv"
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
      "gzBytes": 294408,
      "gzSha256": "45bb9d53a4fe32f3d3e78a4a30b46c2ba197847385d69f3d87dfe4ddd7069502",
      "rawBytes": 785676,
      "rawSha256": "eb837ed8f8f38853656b0118883308aa6260fed844e2b1df1bd29a245b4882a8",
      "description": "Global cities (pop >= 50k), national capitals & dark-sky reserves"
    }
  }
};
