---
"@thomasfosterau/effect-connect": minor
---

Add Effect-managed recording test accessors. Each `*Service` module now exports a `Recording` service; calling `layerRecording()` without an argument provides that accessor alongside the channel service. Its `sent` effect reads a read-only snapshot from a fresh `Ref` for each layer build, so tests no longer need a caller-owned mutable array.

To migrate, replace `layerRecording(sent)` with `layerRecording()`, provide the resulting layer, then yield `Recording` and run `recording.sent` inside the same provided effect. The array overload is deprecated for one release and will be removed in the next release.
