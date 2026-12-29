# AC-06a — Poster export, redesigned as a layered bundle

AC-06 asks to export a poster, reopen it and check the appearance. The existing export could not complete that sequence. The operator chose a redesign over patching the old path, and a single layered bundle over two separate operations.

## What the old path got wrong

`ExportManager.exportCanvasAsPNG` is wired into the graphic workspace and six other studio views — it is not dead code, and an earlier revision of `MIO-AC-06-DESIGN-AND-DRAWING.md` was wrong to say so. Its real problems were narrower:

1. **It reported success before the work happened.** It requested permission, called `canvas.toBlob(...)` with a callback, and returned `true` on the next line. The callback that received the blob and triggered the download ran afterwards, so `true` meant nothing about whether anything had been produced. The call site compounded it with `void`, discarding even that.
2. **It was DOM-bound**, so no test could reach it.
3. **A flat PNG cannot be reopened as a poster.** The layer stack is gone, so reopening returns an image, and "ubah satu lapisan … buka kembali" cannot be satisfied.

The other four exporters in that class hand the blob over *before* returning, so their result is at least coherent. The defect was specific to the canvas path, and that one method now awaits its callback and returns `false` when no blob arrives.

## The bundle

`src/creative/PosterBundle.ts`. One artifact holding both halves of the scenario:

| Field | Purpose |
| :--- | :--- |
| `document` | the poster itself, losslessly — this is what makes it re-openable |
| `layers` | the layer stack, derived, for a reader that does not run the kernel |
| `render` | the flat appearance, optional |
| `digest` | SHA-256 over the document and layers |

`exportPosterBundle(document, { rasterizer })` refuses an invalid document and refuses a kind that is not `graphic` or `drawing`. `openPosterBundle(raw)` reconstructs the exact document or explains why it will not.

### Rasterizing is injected

The one genuinely DOM-bound step — turning a canvas into pixels — is behind a `PosterRasterizer` interface. The renderer supplies `createCanvasPosterRasterizer(canvas)` from `PosterBundleExportService.ts`; tests supply a plain object. That is what makes every property below verifiable without a renderer, and it is the structural answer to the old path being untestable.

### A rasterizer that produces nothing is never a render

Four ways to produce nothing are each treated as a failure to render, not as a render: returning `null`, returning zero bytes, reporting a zero-sized frame, and throwing. In every case the bundle is still produced — the poster is not lost because its picture is — with `renderIncluded: false` and a warning that says the appearance is absent. Exporting with no rasterizer at all behaves the same way.

This is the inverse of the old defect, and it is asserted in all four forms.

### The digest is not a signature

It detects corruption and casual tampering. Anyone holding the bundle can recompute it, so it proves nothing about origin, and the module says so where it is defined.

That has a direct consequence the first version of the check missed: a forger can edit the layer list **and** recompute the digest, producing a bundle whose layer stack lies about the document it carries. The layer list is therefore re-derived from the document on reopen and compared, and a mismatch is refused as `POSTER_BUNDLE_LAYERS_INCONSISTENT`. Carrying the same facts twice is only safe when the copies are checked against each other.

`exportedAt` is deliberately outside the digest, so two exports of an unchanged poster agree.

## Governance kept

The export still asks for `L4_EXECUTE` through `PermissionEngine`, as the old path did, and refuses with `EXPORT_POSTER_BUNDLE_DENIED` when that is declined. The redesign is about reporting the truth, not about loosening a control.

Handing the file to the browser cannot be confirmed from script — the browser or the user may still cancel it. The service returns and logs "handed to the browser", never "saved".

## Verification

`scripts/benchmarks/mio-poster-bundle-check.ts`, registered in `Mio CI`. 41 assertions: base64 round-trips at every padding length, the poster exports and reopens byte-identical with its strokes intact, layer order is preserved, the digest covers content rather than the clock, four kinds of failing rasterizer, nine tamper cases, a non-poster document, and an invalid document.

Mutation testing, including one gap it exposed in the check itself:

| Mutation | Result |
| :--- | :--- |
| digest check removed from reopen | fails |
| empty render bytes accepted as a render | fails 2 |
| header consistency check removed | fails 2 |
| every document kind allowed | fails |
| document validation skipped on export | fails |
| layer-consistency check removed | **passed at first** |

Every tamper case in the first version also broke the digest, so the digest check caught them and the layer-consistency check was never exercised on its own. The forged-bundle case above — layers altered, digest recomputed — was added for it, and that mutation now fails with the specific error rather than a digest mismatch.

```json
{"stage":"AC-06/export","scenario":"poster-bundle","layers":3,"renderIncluded":true,
 "digestCoversContentOnly":true,"tamperCasesRefused":8,"rasterizerBoundInjected":true,
 "appearanceVerified":false,"uiPathVerified":false}
```

## What this does not do

AC-06 stays **BLOCKED**. This closes the export step and the reopen step; `appearanceVerified` and `uiPathVerified` are both false and are meant to be. Judging the appearance needs rendering and a human eye, real hand drawing needs a pointer device, and asset registration is still missing, so a raster layer whose pixels live in an asset still cannot be persisted. None of that is claimed here.
