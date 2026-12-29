# AC-06c — Bridging the project store

`asset.register` could record a `projectAssetId`. Nothing resolved it. This closes that half.

## What was missing

AC-06b added the three asset commands, so a layer could finally own its pixels. A `source: 'project'` record names a `projectAssetId`, but no code looked it up, which left the reference a promise nothing kept:

- a layer could name a project asset that had **never existed**, and nothing noticed;
- a document whose payload the project no longer held stayed **perfectly valid**, because validation checks that a node's asset exists *in the document*, never that the project still holds the bytes behind it.

Both are now detectable, and neither was before.

## The bridge

`src/creative/ProjectAssetBridge.ts`.

| Function | Purpose |
| :--- | :--- |
| `registerProjectBackedAsset` | stores the payload, then registers a reference to it |
| `resolveCreativeAssetPayload` | resolves a reference, or says exactly why it cannot |
| `auditProjectAssetReferences` | lists the references a document can no longer resolve |

The store is injected as a narrow `ProjectAssetStore` rather than reached through the `ProjectManager` singleton, which is what makes these rules verifiable headlessly — the same approach that worked for the rasterizer in AC-06a. `projectManagerAssetStore` is the adapter onto the real singleton, and it is exercised too, not just the fake.

### Where the weight goes

The document carries the reference; the project store carries the bytes. That is asserted directly: the serialized document must not contain the payload, and the store must.

The project store is a separate serialization unit, so a payload no longer rides on every creative-document autosave. It does ride on every project flush, which is why `MAX_PROJECT_ASSET_PAYLOAD_CHARS` still exists. **Moving the weight is not the same as removing it**, and the bound says so.

### A payload is marked as what it is

Project assets hold all sorts of things — knowledge documents, generated JSON. A payload written here is tagged `MIO_CREATIVE_ASSET_PAYLOAD_V1`, and resolving refuses anything else rather than reading a document as pixels. Where the stored media type disagrees with the document's, resolution is refused instead of guessing which is right.

### Refusing must be a returned value

Mutation testing turned this into an explicit property. Removing the missing-payload check made the resolver throw on `record.data`, which took the audit down with it — and the run ended before a single failure was reported, so the first version of the check caught the mutation only as a crash. A resolver that throws when a payload is gone would take a render path with it, and an audit that throws is useless precisely when it is needed. Both are now asserted not to throw.

### The orphan this design cannot prevent

`registerProjectBackedAsset` validates everything it can — payload present, within bounds, and a draft reference that passes `creativeAssetErrors` — **before** the payload reaches the store, so the window where a stored payload can be orphaned by a later refusal is as small as this design allows.

It cannot be closed. The project asset id is only known after the store accepts the payload, so the reference cannot be registered first. If the document then refuses it, the payload is already stored, and `ProjectManager` has **no removal API**. The result reports `orphanedProjectAssetId` so a caller can surface it rather than leave it silently behind. This is a stated limitation, not a solved problem.

## Verification

`scripts/benchmarks/mio-project-asset-bridge-check.ts`, registered in `Mio CI`. 50 assertions covering registration and resolution, the document carrying no bytes, a vanished payload detected by both the resolver and the audit, a project asset holding something else, a media type disagreement, four refusals that must never reach the store, a store that throws, a store that returns no id, the orphan report, undo, and assets that are not project-backed being left alone.

The last ten run against the **real** `ProjectManager` with in-memory storage, including switching to a project that lacks the payload — which is how a reference goes stale in use, and which the fake cannot prove.

| Mutation | Result |
| :--- | :--- |
| missing-payload detection removed | fails 5 (after correction) |
| payload kind check removed | fails |
| media type agreement check removed | fails |
| empty-payload pre-check removed | fails 2 |
| size bound removed | fails 2 |
| draft validation removed | fails 2 |
| orphan id no longer reported | fails |
| audit no longer skips non-project assets | fails |
| empty store id check removed | fails (after correction) |

Two assertions needed correcting. The empty-id check turned out redundant with the kernel's own validation — the third time in this work that an explicit guard proved to be about the message rather than about safety — so the check now requires it to blame the store rather than the document.

```json
{"stage":"AC-06/assets","scenario":"project-store-bridge","resolveVerified":true,
 "staleDetectionVerified":true,"documentCarriesNoBytes":true,"orphanReported":true,
 "realProjectManagerExercised":true,"uiPathVerified":false}
```

## What this does not do

AC-06 stays **BLOCKED**. `uiPathVerified` is false: no view imports an image or captures a stroke buffer into an asset, so the operator still cannot produce a raster layer by hand. Nothing here calls the audit on open — the capability exists and is tested; wiring it into the workspace so a user is told their pixels are gone is a separate change. Appearance still cannot be judged without rendering and a human eye.
