# AC-06b — Asset registration

A hand-drawn raster layer keeps its pixels in an asset. This closes the gap that made such a layer impossible to persist.

## The gap

`CreativeDocument.assets` was declared, the factory initialised it to `{}`, and the validator rejected a node whose `assetReferenceIds` pointed at an asset the map did not hold. Three readers consumed it. **Nothing in the codebase ever wrote it** — verified recursively, not by a single-level glob.

So the map could only ever be empty, and the validation that read it could only ever fail. Adding a reference to a layer made the document invalid at once, and `CreativeDocumentRepository.save` refuses an invalid document, so the layer could not be saved at all. A raster layer could name its pixels but never own them.

`ProjectManager.addAsset` is a different store and does not fill this map.

## The commands

| Command | Effect |
| :--- | :--- |
| `asset.register` | adds a record, refusing a duplicate id |
| `asset.update` | changes fields, refusing a change that would make the record invalid |
| `asset.remove` | deletes a record, refusing one a layer still references |

They go through the kernel like every other command, so each is recorded in the operation log, advances the revision, and is undoable. `execute` already validates after applying and restores the previous document when validation fails, so these inherit that rollback.

### Undo of an update that added a field

The inverse of an update records the *absence* of a key as `undefined`, and applying an update deletes a key whose value is `undefined`. Without both halves, undoing an update that added `metadata` left the field behind — the asset would not return to the state it had. Both are asserted, and removing either fails the check.

## Validation

Assets were only ever validated as the *target* of a node reference, so a malformed record passed as long as nothing pointed at it. Each record is now checked in its own right: the map key must equal `asset.id`, and the fields a source implies must be present — `project` needs a `projectAssetId`, `embedded` needs a `data:` URI, `external` needs a `uri`.

An embedded asset is bounded at `MAX_EMBEDDED_ASSET_CHARS` (8 MiB). The document is serialized whole on every autosave, so one unbounded paste would make every later save carry it. Larger sources belong in the project store as `source: 'project'`, which keeps a reference.

An asset no layer references is a **warning, not an error**. A workspace may hold a source before a layer uses it, and removing the last layer that used one must not invalidate the document. It is still worth saying, because an embedded orphan is weight every save carries for nothing. No existing test asserted on `warnings`, so adding these breaks nothing.

## What the explicit guards are actually for

Mutation testing corrected a claim this document would otherwise have made.

Removing the dangling-reference guard, and skipping validation inside `asset.register`, **both left every assertion passing**. The reason is that the kernel's post-apply validation already rejects a dangling reference and a malformed record and rolls the command back. These guards are therefore **not** what keeps the document safe — the validator is. What they add is a specific message naming the layer that still holds the asset, or the field that is wrong, instead of a generic rejection.

One assertion passed by coincidence: it required the refusal to mention `layer_raster`, and the validator's own error mentions it too. The checks now require each guard's own wording, which is the only thing the guard contributes.

## Verification

`scripts/benchmarks/mio-creative-asset-registration-check.ts`, registered in `Mio CI`. 55 assertions: the original gap reproduced, registration and its operation record, a save and load through text, undo and redo of all three commands including a field an update added, refusal to remove a referenced asset and removal once the layer is gone, eight malformed records each refused with its reason, a mismatched key, a duplicate id, and an atomic batch.

| Mutation | Result |
| :--- | :--- |
| duplicate registration allowed | fails 2 |
| asset validation dropped from the validator | fails |
| key/id agreement check removed | fails |
| update inverse ignores an added field | fails |
| update keeps a field set to `undefined` | fails |
| dangling-reference guard removed | fails (after the assertion was corrected) |
| validation skipped in `asset.register` | fails 8 (after correction) |
| caller's record stored without cloning | fails (after correction) |

The aliasing assertion was vacuous: it compared against a `snapshot()`, which clones the whole document and so always returns a different object. It now mutates the caller's record after registration and checks the document did not change.

```json
{"stage":"AC-06/assets","scenario":"asset-registration",
 "commands":["asset.register","asset.update","asset.remove"],
 "undoVerified":true,"persistenceVerified":true,"danglingRefusalVerified":true,
 "malformedCases":8,"projectStoreBridged":false,"uiPathVerified":false}
```

## What this does not do

AC-06 stays **BLOCKED**. A raster layer can now own its pixels and keep them across a save, which is what was impossible before. Not done:

- **No UI writes an asset yet.** `uiPathVerified` is false. The commands exist and are tested; no view imports an image or captures a stroke buffer into one, so the operator cannot produce a raster layer by hand.
- **The project store is not bridged.** `projectStoreBridged` is false. `source: 'project'` records a `projectAssetId`, and nothing checks that `ProjectManager` still holds it; a stale reference is not detected here, and this validator deliberately does not pretend to resolve it.
- Appearance still cannot be judged without rendering and a human eye.
