# Rename to Liquid Globe

The modern project is now Liquid Globe. This is an intentional clean break: install `liquid-globe`, import `buildLiquidGlobe` or `buildSphericalLiquidGlobe`, use `LiquidGlobeDataset`, `SphericalLiquidGlobeDataset`, `LiquidGlobeSession`, `LiquidGlobeLoader` and `LiquidGlobeManifest`, and invoke the `liquid-globe` CLI. There are no aliases.

Manifest identity is `format: "liquid-globe"` with version 1. Partition magic is ASCII `LGLB`. Old manifests and partitions are rejected. Rebuild bundles from original geometry using the new CLI; do not edit the format marker alone. Browser state keys are new, so previous preferences need not migrate.

The historical Java research prototypes retain their original names and paths. VizHub AI Studio must update its package dependency and any affected imports in a separate change after publication.
