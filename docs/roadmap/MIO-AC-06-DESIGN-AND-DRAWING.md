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
| Export | **reachable, but cannot complete the scenario** |
| Reopen | **works**, validated on both save and load |
| Check appearance | **cannot be judged here** — needs rendering and a human eye |

### Poster, layers and change

`CreativeDocument` (`src/types/creativeDocument.ts`) carries nodes, assets, selection and an operation log; `graphic` is the poster kind, extension `.mioart`. A poster holding a `drawing.raster` layer with stroke data, a `vector.path` layer and a `text.block` layer is valid and coherent, and `node.update` changes one layer without touching the others, advances the revision, records an operation and can be undone. `validateCreativeDocument` is strict: referential integrity, duplicate children, detached roots, cycles, unreachable nodes, selection consistency and asset references.

### Export is wired, but cannot satisfy this scenario

An earlier revision of this document claimed `ExportManager` had no caller. **That was wrong, and it is corrected here.** The search behind it used a PowerShell glob (`src/**/*.tsx`) that matches only one directory level, so it missed every file nested deeper. `ExportManager` is imported by seven studio views: `drawing`, `graphic`, `motion2d`, `music`, `photo`, `sfx` and `studio3d`. `GraphicStudioView.tsx:4` imports it and uses it from the toolbar.

What is actually wrong with it for AC-06 is different, and narrower:

**It reports success before the work happens.** `exportCanvasAsPNG` requests permission, calls `canvas.toBlob(...)` with a callback, and then `return true` — the callback that receives the blob and triggers the download runs afterwards. The method therefore answers `true` without knowing whether a blob was produced or the download fired. A caller cannot distinguish a completed export from one that silently produced nothing.

**It is DOM-bound.** It takes an `HTMLCanvasElement` and triggers a browser download, so it cannot be exercised headlessly, which is why no test covers it.

**Its output cannot be reopened as a poster.** AC-06 asks to export, reopen, and check the appearance. A flat PNG discards the layer structure, so reopening it returns an image, not the poster. Nothing in the repository produces a re-openable export: `CreativeRenderJob` in `src/types/creativeDocument.ts` describes an export job with `format`, `status` and `outputUri`, and **nothing constructs one** — that claim was verified again with a properly recursive search and holds.

So the export step is reachable but cannot complete the scenario as written.

### Assets cannot be registered

`CreativeNode.assetReferenceIds` exists and the validator refuses any node referencing an id absent from `document.assets`. But `document.assets` is only ever initialised to `{}` by the factory and read by the validator — **no code anywhere writes to it**, and the `CreativeCommand` union has no asset operation.

A hand-drawn raster layer whose pixels live as an embedded asset therefore has no supported representation: registering the asset is impossible, so such a layer cannot be persisted. The check below asserts that refusal as the behaviour that exists today, so the gap is held in place rather than described and forgotten. In the poster built here the strokes live in the layer's `properties`, which is the representation the model does support.

This claim was re-verified with a recursive search after the `ExportManager` error above. Every occurrence of `document.assets` outside the factory is a read: the kernel validator, `PhotoDocumentValidation`, and `photo.layer.bindSource`, which rejects an unregistered id. `ProjectManager.addAsset` is a different store — project assets, not document assets — and does not feed this one.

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

1. **An export that can be reopened, and that tells the truth about whether it ran.** `ExportManager` is wired to the workspaces already; what it lacks is a result a caller can trust and an artifact that preserves the poster. Redesign chosen by the operator over patching the existing path.
2. **Asset registration**, so a hand-drawn raster layer can reference embedded pixels.
3. **The GUI path**, for real pointer input and for judging appearance — the same prerequisite that holds AC-07..AC-12 and the section 1 demonstration.

Until 1 and 3 exist, AC-06 stays BLOCKED, and the evidence above is for one property inside it rather than for the scenario.
