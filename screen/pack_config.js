/**
 * Configuration & bundled 4-point integrity manifest for Stargazer downloadable packs.
 * Both the combined .tar.gz bundle and individual .tsv.gz files are verified against
 * these bundled byte sizes and SHA-256 hashes (preventing remote manifest tampering).
 */
export const PACK_CONFIG = {
  version: "1.2.1",
  baseUrl: "https://raw.githubusercontent.com/tbpaolini/stargazer_dist_pack/7a39d8fa1f8b2b07a56d922517ddbbf7fbf28b02",
  credits: {
    stars: "HYG Database v4 (Astronexus — Hipparcos, Yale Bright Star Catalog, Gliese)",
    dso: "OpenNGC (Mattia Verga — Messier, NGC, IC)",
    constellations: "IAU / d3-celestial",
    cities: "GeoNames (CC-BY-4.0) + curated dark-sky reserves"
  },
  bundle: {
    "gzName": "stargazer_pack.tar.gz",
    "gzBytes": 1663010,
    "gzSha256": "6e03e4f23bd0739fa7e9291a137f92bf865383c6bb86841709f70010b80ffb69",
    "rawBytes": 4427776,
    "rawSha256": "0c725e4dd3636e227aee331430b6d26da7303378f9fa7752ffd6da4dec46ecca",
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
      "gzBytes": 1338091,
      "gzSha256": "4ae123a2e2afa44677510f09b902ad08a76ed5a9010c5bf96b6af6b877914543",
      "rawBytes": 3549809,
      "rawSha256": "9996ecde662280238fdc4f66dc5cc373ee41002e889337bf0c184cdadd8bc979",
      "description": "Amateur & deep naked-eye stars (mag 5.5–9.0)"
    },
    "amateur_dso": {
      "name": "amateur_dso.tsv",
      "gzName": "amateur_dso.tsv.gz",
      "targetPath": "packs/amateur_dso.tsv",
      "gzBytes": 30241,
      "gzSha256": "c76ce75ec224f2623701667f11b8fc00a6071c22bc44414903dd0059398f5b0f",
      "rawBytes": 89027,
      "rawSha256": "4a48245302bd7ae9293fe3db2505ff5e9b15c2e08e843cb3c3285f7432beb0d9",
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
