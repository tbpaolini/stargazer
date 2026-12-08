/**
 * Configuration & bundled 4-point integrity manifest for Stargazer downloadable packs.
 * Both the combined .tar.gz bundle and individual .tsv.gz files are verified against
 * these bundled byte sizes and SHA-256 hashes (preventing remote manifest tampering).
 */
export const PACK_CONFIG = {
  version: "1.1.0",
  baseUrl: "https://raw.githubusercontent.com/tbpaolini/stargazer_dist_pack/f6d78d4936d4e11da78a33da31e915bca2683890",
  credits: {
    stars: "HYG Database v4 (Astronexus — Hipparcos, Yale Bright Star Catalog, Gliese)",
    dso: "OpenNGC (Mattia Verga — Messier, NGC, IC)",
    constellations: "IAU / d3-celestial",
    cities: "GeoNames (CC-BY-4.0) + curated dark-sky reserves"
  },
  bundle: {
    "gzName": "stargazer_pack.tar.gz",
    "gzBytes": 1616532,
    "gzSha256": "f9d59a6838b3dcf71e647b16aa1eb5ae79a12bb41ce7ac23185069e67a690648",
    "rawBytes": 4314112,
    "rawSha256": "e47fa840c2d36c2dca06c7e7978c90301418cf8891bcf294f340db568a2b0542",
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
      "gzBytes": 1291455,
      "gzSha256": "4ce4d49eff99bbfac7396d2f0b6da5c9887f83d318d0e259b20a6656a0c84a25",
      "rawBytes": 3438535,
      "rawSha256": "e9d6049437086519f2b8c76d749b09b9c9966f916df7a42c67a58f465ff56e1b",
      "description": "Amateur telescopic stars (mag 6.0–9.0)"
    },
    "amateur_dso": {
      "name": "amateur_dso.tsv",
      "gzName": "amateur_dso.tsv.gz",
      "targetPath": "packs/amateur_dso.tsv",
      "gzBytes": 30063,
      "gzSha256": "f0ce33275f76bff9d3095dbac31b5ff46ff0c450ccaf93111221cea562f885d6",
      "rawBytes": 87000,
      "rawSha256": "9150a3198cfcd22c44d66276937323c4a4ffaca1fd1a9261a41df9c23d501faa",
      "description": "Extended NGC/IC/Caldwell deep-sky objects"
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
