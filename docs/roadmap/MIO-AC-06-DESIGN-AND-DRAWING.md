# AC-06 — Design and drawing

> AC-06 — Desain dan gambar. Buat poster dengan gambar tangan, vektor dan teks. Ubah satu lapisan, ekspor, buka kembali dan periksa tampilan.

**Acceptance: BLOCKED.** One step of the scenario has no reachable implementation. What follows separates what works, what is missing, and what cannot be judged without the UI — per step, as section 6 of the directive requires.

## Where the acceptance list lives

Worth recording, because it cost time to establish: **AC-01..AC-20 are not in this repository.** Before this document, every `AC-xx` string in the repo appeared only in documents and benchmark scripts written during this work. The canonical list is section 6 of the operator's own directive file, outside the repo. Any future session should take the wording from there and not from a stage document, which is a paraphrase at best.

## Per step

| Step | State |
| :--- | :--- |
| Poster with hand drawing, vector and text | **works** at the document level |
| Change one layer | **works**, with undo |
| Export | **no reachable implementation** |
| Reopen | **works**, validated on both save and load |
| Check appearance | **cannot be judged here** — needs rendering and a human eye |

### Poster, layers and change

`CreativeDocument` (`src/types/creativeDocument.ts`) carries nodes, assets, selection and an operation log; `graphic` is the poster kind, extension `.mioart`. A poster holding a `drawing.raster` layer with stroke data, a `vector.path` layer and a `text.block` layer is valid and coherent, and `node.update` changes one layer without touching the others, advances the revision, records an operation and can be undone. `validateCreativeDocument` is strict: referential integrity, duplicate children, detached roots, cycles, unreachable nodes, selection consistency and asset references.

### Export has no caller

`ExportManager` (`src/project/ExportManager.ts`) implements `export3DAsObj`, `export3DAsGltf`, `export3DAsGlb`, `exportCanvasAsPNG` and `exportAudioAsWAV`. **Nothing imports it.** The only occurrence of the name in the repository is its own class declaration.

`CreativeRenderJob` in `src/types/creativeDocument.ts` describes an export job with `format`, `status` and `outputUri`. **Nothing constructs one.** The only occurrence is the interface declaration.

So the export step of AC-06 cannot be executed at all, by a user or by a test. `exportCanvasAsPNG` additionally takes an `HTMLCanvasElement`, so even once wired it needs the renderer and cannot be exercised headlessly.

This is the second dead security- or capability-bearing component found in two stages, after `assertApprovedDesktopMutation` in M-1.02. Both read as finished work and are connected to nothing. Worth watching for as a pattern rather than treating each as a one-off.

### Assets cannot be registered

`CreativeNode.assetReferenceIds` exists and the validator refuses any node referencing an id absent from `document.assets`. But `document.assets` is only ever initialised to `{}` by the factory and read by the validator — **no code anywhere writes to it**, and the `CreativeCommand` union has no asset operation.

A hand-drawn raster layer whose pixels live as an embedded asset therefore has no supported representation: registering the asset is impossible, so such a layer cannot be persisted. The check below asserts that refusal as the behaviour that exists today, so the gap is held in place rather than described and forgotten. In the poster built here the strokes live in the layer's `properties`, which is the representation the model does support.

## What was verified

`scripts/benchmarks/mio-ac06-poster-roundtrip-check.ts`, registered in `Mio CI`. 17 assertions covering the data half of the scenario: three layer kinds coexisting, one layer changed while the others stay untouched, save and reopen byte-identical including every stroke and the layer order, the autosave recovery copy, undo restored and re-persisted, an asset-referencing layer refused on save, and a stored poster whose layer went missing refused on reopen.

Storage is backed by JSON text, not an object handed back by reference, so a round trip cannot pass by returning the same object.

Mutation testing, including one gap this found in the check itself:

| Mutation | Result |
| :--- | :--- |
| `revision += 1` removed from the kernel | fails the revision assertion |
| save-side validation removed | fails the asset-refusal assertion |
| save drops `operations` | fails 2 assertions |
| load-side validation removed | **passed at first** |

Nothing in the first version of the check ever stored an invalid document and then read it, so the load-side guard could be deleted with every assertion still passing. A corrupted stored poster is exactly what "buka kembali" has to survive, so the check now writes one straight into the store, bypassing `save`, and requires `load` to refuse it. That mutation now fails as it must.

```json
{"stage":"AC-06","scenario":"poster-layer-roundtrip","layers":3,"strokes":2,
 "roundTripIdentical":true,"assetRegistrationAvailable":false,"exportVerified":false,
 "appearanceVerified":false,"uiPathVerified":false,"acceptance":"BLOCKED"}
```

## What AC-06 still needs

1. **An export path with a caller.** Either wire `ExportManager` to the graphic workspace and give `CreativeRenderJob` a producer, or delete both and write the export the workspace actually needs. Which of those is right is a design decision, not a defect to patch.
2. **Asset registration**, so a hand-drawn raster layer can reference embedded pixels.
3. **The GUI path**, for real pointer input and for judging appearance — the same prerequisite that holds AC-07..AC-12 and the section 1 demonstration.

Until 1 and 3 exist, AC-06 stays BLOCKED, and the evidence above is for one property inside it rather than for the scenario.
