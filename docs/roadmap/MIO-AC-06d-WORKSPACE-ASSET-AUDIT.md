# AC-06d — Telling the operator a layer source is gone

AC-06c could detect a project-backed reference the project no longer holds. Nothing called it. A poster opened with its raster layers silently unbacked.

## The hazard that shaped this

Wiring the audit in is two lines. Doing it truthfully is the work.

`ProjectManager` starts with an empty runtime project and only fills it when `initialize()` resolves. Auditing before that reports **every** project-backed reference as missing — telling the operator their pixels are gone when the project has merely not loaded yet. A false alarm of that kind is worse than the gap it replaces: it would send someone looking for lost work that is sitting safely on disk.

There is a second trap behind the first. `initialize()` sets `initialized = true` on its **failure** path too, keeping the empty project. There the payload may well exist and simply be unreachable, so "the project no longer holds it" is wrong where "this cannot be verified" is right. `isInitialized()` alone cannot tell those apart.

## The shape

`ProjectStoreReadiness` is `READY`, `NOT_INITIALIZED` or `UNAVAILABLE`, and `auditWorkspaceAssets` declines to conclude anything unless it is `READY`:

```ts
| { checked: true;  reason: null; stale: StaleAssetReference[] }
| { checked: false; reason: 'NOT_INITIALIZED' | 'UNAVAILABLE'; stale: [] }
```

An unchecked audit and a clean one **both** carry an empty list, so `stale.length === 0` cannot distinguish "nothing wrong" from "never looked". `checked` is the only thing that can, which is why it exists and why a test asserts exactly that property.

The readiness value is the caller's to supply: a store that is ready and genuinely empty *is* a real loss, and only the caller knows which situation it is in.

## The wiring

In `useCreativeStudioDocument`:

- readiness comes from `ProjectManager.isInitialized()`, never assumed;
- a `STORAGE_ERROR` with `scope: 'PROJECT'` marks the store `UNAVAILABLE`, so a storage failure is not reported as missing pixels;
- the audit re-runs on `PROJECT_UPDATED`, which `initialize()` emits — so a workspace opened before the project finishes loading stops reporting `NOT_INITIALIZED` once the project is actually there, rather than staying silent for the session;
- a loss is announced only when `audit.checked`, so an unchecked audit cannot raise one;
- the result is exposed as `workspace.assetAudit` for a view to render.

**Opening is never blocked.** The document is still valid, and the operator should see their work with the loss reported rather than be shut out of it. The audit sets no status and throws nothing, both asserted.

## Verification

`scripts/benchmarks/mio-workspace-asset-audit-check.ts`, registered in `Mio CI`. 24 assertions: the three readiness states, a clean audit, a detected loss naming the layer, a ready-but-empty store still counting as a loss, the unchecked-versus-clean distinction, and the hook's wiring.

The hook needs a renderer to run, so its wiring is asserted against source text — the pattern `desktopStopDrainTests` already uses here, with CRLF normalized so a Windows checkout and CI agree.

| Mutation | Result |
| :--- | :--- |
| readiness ignored in the pure function | fails 7 |
| hook assumes `READY` | fails 2 |
| loss announced without checking `checked` | fails |
| `PROJECT_UPDATED` re-audit removed | fails |
| any storage error marks the store unavailable | fails |
| audit sets status to `ERROR` | fails 2 (after correction) |
| audit throws | fails (after correction) |
| the anchor it locates is renamed | fails 2 |

### A vacuous assertion of my own, the fourth this session

The two assertions that opening is not blocked originally examined a region computed as `hook.indexOf('auditWorkspaceAssets') - 1200`. That index lands on the **import** near the top of the file, so the subtraction goes negative — and a negative start makes `slice` count from the *end*. The region examined was an unrelated tail, and both assertions passed regardless of what the hook did.

The anchors are now exact, their presence is asserted, and the region is required to contain the audit effect, so renaming the anchor fails loudly instead of passing quietly.

```json
{"stage":"AC-06/assets","scenario":"workspace-asset-audit","readinessStates":3,
 "falseAlarmGuarded":true,"openingNeverBlocked":true,
 "hookWiringAssertedFromSource":true,"uiRenderVerified":false}
```

## What this does not do

AC-06 stays **BLOCKED**. `uiRenderVerified` is false: `workspace.assetAudit` is exposed but no view draws it yet, so the report currently reaches the operator through the activity log rather than as something visible on the canvas. Judging the appearance still needs rendering and a human eye, and no UI writes an asset, so a raster layer still cannot be produced by hand.
