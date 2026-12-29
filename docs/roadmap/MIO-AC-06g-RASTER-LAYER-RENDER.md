# AC-06g — Drawing a raster layer

AC-06f imported an image and gave a layer an asset. The canvas had no branch for `type: 'raster'`, so the picture never appeared: the data path was complete and the drawing path was not.

## The split

Deciding what a raster layer has to draw is data, and `planRasterLayerSources` returns it. Only `drawImage` happens in the view. That is what leaves every rule below checkable without a canvas.

Each raster layer resolves to `ready` with a source, or `unresolved` with a reason:

| Reason | Cause |
| :--- | :--- |
| `RASTER_LAYER_HAS_NO_ASSET` | the layer declares `raster` but links nothing |
| `CREATIVE_ASSET_NOT_REGISTERED` | it points at an asset the document does not hold |
| `PROJECT_ASSET_MISSING` | the project no longer holds the payload |
| `RASTER_LAYER_SOURCE_UNUSABLE` | the payload resolved but is not drawable |

Visibility and ordering stay with the renderer, which already skips a hidden layer before any of this is reached.

## A lost source is marked, not left blank

**A transparent image and vanished pixels look identical as an empty area.** An operator cannot tell a layer that is meant to be empty from one whose source is gone, so an unresolved layer is drawn as a dashed amber outline carrying its reason.

A source that is merely still decoding draws **nothing** and returns on the next frame. Marking it would flash a false loss at every open — the same distinction between transient and settled that shaped the audit notice in AC-06e. A test asserts the marker is the fallback and not the first thing drawn.

A payload that passed every check and still will not decode is reported through the activity log rather than leaving a blank area.

## The source string is built, not trusted

`dataUrlForPayload` is handed to an image loader, and a document is a file a person can edit. Two checks stand there:

- the media type must be one of the four import formats. Import only ever records a sniffed raster type, but a hand-edited document could name anything, and `data:text/html;base64,…` has no business reaching a loader whatever a browser would then do with it. Note that the bridge's own media-type comparison does **not** help here: an editor who changes the document and the stored payload together passes it, so this allowlist is the only thing standing between a crafted document and the loader — and the check covers exactly that case.
- the payload must be within the base64 alphabet. Anything else cannot have come from the encoder and would change what the URL means.

## Verification

`scripts/benchmarks/mio-raster-layer-render-check.ts`, registered in `Mio CI`. 38 assertions: four allowed formats and five refused ones, five malformed payloads, the four unresolved reasons, non-raster layers excluded, a hand-edited document that agrees with its store on a non-drawable format, and the renderer's branch.

| Mutation | Result |
| :--- | :--- |
| format allowlist removed | fails 6 |
| base64 alphabet check removed | fails 5 |
| every layer type planned | fails |
| no-asset branch removed | fails 2 |
| unusable-source branch removed | fails |
| canvas marker removed | fails 2 |
| decoded image not drawn | fails 2 |
| undecodable source not reported | fails |

The ordering assertion here establishes `drawAt > -1` before comparing it, which is the correction carried over from AC-06f: `indexOf` returns -1 when the text is absent, and -1 satisfies any `<` comparison. With the guard in place, deleting `drawImage` fails that assertion too rather than slipping past it.

```json
{"stage":"AC-06/assets","scenario":"raster-layer-render","allowedFormats":4,"refusedFormats":5,
 "unresolvedReasons":4,"lossMarkedOnCanvas":true,"rendererAssertedFromSource":true,
 "pixelOutputVerified":false,"appearanceVerified":false}
```

## What this does not do

AC-06 stays **BLOCKED**, and the remaining gaps are now only the ones that need a running application and a person:

- **`pixelOutputVerified` is false.** Nothing here runs a canvas. That the branch calls `drawImage` with the layer's box is asserted from source; that pixels land where they should is not.
- **`appearanceVerified` is false.** Judging a poster still needs rendering and a human eye.
- Hand drawing with a pointer device is unchanged and still outside what can be verified here.

With this, the chain from importing an image to drawing it is complete as data, and every remaining item on AC-06 requires the app to be run.
