# AC-06f — Importing an image as a layer source

This is the step that lets an operator produce a raster layer by hand. It is the first point where bytes the operator chose enter a document.

## Two gaps, not one

`GraphicLayer` could declare `type: 'raster'` from the start, but the type carried **no field for the image**. `PhotoLayer` has `sourceDataUrl`; a graphic raster layer had nowhere to point. `assetId` is that link, resolved through the document's asset map rather than by embedding the image in the layer.

The second gap was quieter and easy to miss. `nodeFromLegacy` puts a legacy layer's whole object into `properties` and **never set `assetReferenceIds`**. A layer carrying `assetId` would have projected into a node that did not record the dependency at all, and the consequences all sit downstream:

- the asset audit would have called a vanished source *unused* while a layer was using it;
- `asset.remove` would not have been blocked while a layer still needed the pixels;
- document validation would not have noticed a reference to an asset the document does not hold.

The projection now carries it. All three are asserted on a document built through the real projection, not on a hand-made node.

## The format is read from the bytes

A picked file's declared type is metadata from the operating system, not evidence. `prepareImageAssetImport` sniffs the signature and refuses anything it does not recognise rather than importing it under its label.

This matters more than it might look, because **nothing downstream can catch a wrong media type**. The bridge compares the document's media type against the stored payload's — and both come from this single declaration. If this step trusts the label, every later check agrees with it forever.

PNG, JPEG, GIF and WebP are recognised. WebP requires both the `RIFF` and `WEBP` markers, since a WAV file opens with `RIFF` too. A label that disagrees with the bytes does not win, and the disagreement is recorded in `declaredTypeMismatch` and reported to the operator rather than quietly resolved.

### SVG is refused on purpose

Not merely unrecognised — refused with its own reason. SVG is a document format that can carry script and external references, so accepting it as a layer source would put active content into a poster that is later rendered and exported. Raster formats cannot do that. This is a deliberate exclusion, and the code says so where a later reader might otherwise treat it as an omission to fill in.

## The authority the view gets

The view needs to put pixels in the document, not to execute arbitrary commands against it. The hook exposes `registerAsset` and nothing more; the kernel is not handed out.

Order is forced by the design: the asset is registered **before** the layer that references it, because a layer carrying `assetId` projects into `assetReferenceIds` and the kernel rejects a reference to an asset the document does not yet hold. The import handler follows that order and a test asserts it.

The layer is sized to the document, not to the image. Nothing here decodes the file, so its real pixel dimensions are unknown — and so they are not claimed.

Every failure reaches the operator: an unreadable file, a refused format, a failed registration, and an orphaned project asset if one is left behind.

## Verification

`scripts/benchmarks/mio-image-asset-import-check.ts`, registered in `Mio CI`. 41 assertions: four formats by signature, a RIFF container that is not WebP, three SVG spellings, a non-image labelled as an image, empty and oversized files, the base64 round trip, registration with the document carrying no bytes, the projection seam and its three consequences, and the view's handler.

| Mutation | Result |
| :--- | :--- |
| declared type trusted over the bytes | fails 3 |
| unrecognised formats accepted | fails |
| SVG allowed | fails 3 |
| size bound removed | fails |
| label mismatch hidden | fails |
| WebP matched on `RIFF` alone | fails |
| projection ignores `assetId` | fails 3 |
| `registerAsset` call removed | fails 2 (after correction) |
| layer added before the asset is registered | fails |
| a refused file reported silently | fails (after correction) |
| a failed registration reported silently | fails (after correction) |

### A vacuous assertion of my own, the sixth this session

The ordering check was `importFn.indexOf('registerAsset') < importFn.indexOf('setDocumentData')`. When the registration call was deleted, `indexOf` returned **-1**, and -1 is less than any real index — so the assertion passed precisely when the call it was ordering had been removed. Both positions are now established before they are compared.

This is the same family as the negative-`slice` error in AC-06e: a position check that is satisfied by absence. Of the six vacuous assertions found in this work, three were of that shape and three passed because another layer already caught the case.

```json
{"stage":"AC-06/assets","scenario":"image-asset-import","formats":4,"svgRefused":true,
 "labelNeverTrusted":true,"projectionSeamCovered":true,"uiPathAssertedFromSource":true,
 "renderVerified":false,"pointerInputVerified":false}
```

## What this does not do

AC-06 stays **BLOCKED**. `renderVerified` and `pointerInputVerified` are both false:

- **The canvas does not draw a raster layer.** The import creates the layer and the asset resolves, but the graphic renderer has no branch for `type: 'raster'`, so the imported image does not yet appear on the canvas. This is the honest state: the data path is complete and the drawing path is not.
- Nothing here renders React or drives a file picker, so the button and its flow are asserted from source only.
- Hand drawing with a pointer device, and judging a poster's appearance by eye, remain outside what can be verified here.
