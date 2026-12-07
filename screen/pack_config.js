/**
 * Configuration for the optional downloadable Amateur Astronomy Pack.
 * Pinned-commit GitHub raw base URL + 4-point integrity metadata
 * (compressed size & SHA-256 + uncompressed size & SHA-256).
 *
 * Update `baseUrl` after pushing `dist_pack/` to your public GitHub data repo
 * at a pinned commit SHA (e.g. https://raw.githubusercontent.com/<user>/stargazer-packs/<commit-sha>).
 */
export const PACK_CONFIG = {
  version: "1.0.0",
  baseUrl: "https://raw.githubusercontent.com/tbpaolini/stargazer_dist_pack/59e1dc2386bb1a755dac697b1826b972668e2f91",
  credits: {
    stars: "HYG Database v4 (Astronexus — Hipparcos, Yale Bright Star Catalog, Gliese)",
    dso: "OpenNGC (Mattia Verga — Messier, NGC, IC)",
    constellations: "IAU / d3-celestial"
  },
  files: {
    amateur_stars: {
      gzName: "amateur_stars.tsv.gz",
      targetPath: "packs/amateur_stars.tsv",
      gzBytes: 1291455,
      gzSha256: "4ce4d49eff99bbfac7396d2f0b6da5c9887f83d318d0e259b20a6656a0c84a25",
      rawBytes: 3438535,
      rawSha256: "e9d6049437086519f2b8c76d749b09b9c9966f916df7a42c67a58f465ff56e1b",
      description: "Amateur telescopic stars (mag 6.5–9.0)"
    },
    amateur_dso: {
      gzName: "amateur_dso.tsv.gz",
      targetPath: "packs/amateur_dso.tsv",
      gzBytes: 30063,
      gzSha256: "f0ce33275f76bff9d3095dbac31b5ff46ff0c450ccaf93111221cea562f885d6",
      rawBytes: 87000,
      rawSha256: "9150a3198cfcd22c44d66276937323c4a4ffaca1fd1a9261a41df9c23d501faa",
      description: "Extended NGC/IC/Caldwell deep-sky objects"
    }
  }
};
