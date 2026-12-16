/**
 * @file Configuration & bundled 4-point integrity manifest for Stargazer downloadable packs.
 * Both the combined .tar.gz bundle and individual .tsv.gz files are verified against
 * these bundled byte sizes and SHA-256 hashes (preventing remote manifest tampering).
 */
export const PACK_CONFIG = {
  version: "1.4.2",
  baseUrl: "https://raw.githubusercontent.com/tbpaolini/stargazer_dist_pack/75995b95b37ab58205d84e3addfbe563d6dcec5d",
  credits: {
    stars: "HYG Database v4 (Astronexus — Hipparcos, Yale Bright Star Catalog, Gliese)",
    dso: "OpenNGC (Mattia Verga — Messier, NGC, IC)",
    constellations: "IAU / d3-celestial",
    cities: "GeoNames (CC-BY-4.0) + curated dark-sky reserves"
  },
  bundle: {
    "gzName": "stargazer_pack.tar.gz",
    "gzBytes": 2338859,
    "gzSha256": "f1f61c9fa033ae5c383bbe562a4147e203593325982bb6d2202b92f49b6787bc",
    "rawBytes": 6342144,
    "rawSha256": "4649ce84beddb92b625ce6cbf024b791807e22db79c568dee70518326542e8d4",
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
      "gzBytes": 333887,
      "gzSha256": "e83c16952cc7707efaacd0de72a36eff14d6df29b5e8ba30bd82bbcfc07b1673",
      "rawBytes": 970423,
      "rawSha256": "1aef10d71b3ef8cc3a89890873d85e09bb26ce3e3dd351db91944b1726a2d199",
      "description": "Global cities (pop >= 50k), national capitals & dark-sky reserves"
    }
  }
};
