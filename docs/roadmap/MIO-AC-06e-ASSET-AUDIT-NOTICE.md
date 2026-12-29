# AC-06e — Putting the audit in front of the operator

AC-06d ran the audit when a workspace opens, but the result only reached the activity log. A poster could show raster layers whose pixels were gone with nothing on screen to say so.

## Where it lives

In `CreativeWorkspaceToolbar`, not in `GraphicStudioView`. The toolbar already receives the whole workspace and is used by every creative studio, so one change reports a missing layer source in drawing, graphic, music, SFX, 3D, motion and animation rather than in the single view that happened to be wired up. `assetAudit` was added to the toolbar's `Pick`; all nine call sites pass the workspace whole — `AnimationNativeWorkspace` spreads it — so nothing else needed changing.

## Two tones, and two silences

`describeAssetAudit` returns a description, not JSX, so every rule here is checked without a renderer. `CreativeAssetAuditNotice` only renders its answer.

| Audit | On screen |
| :--- | :--- |
| checked, nothing stale | nothing |
| checked, sources missing | amber warning naming each source and the layers that used it |
| `UNAVAILABLE` | grey notice: sources **could not be verified** |
| `NOT_INITIALIZED` | nothing |

The distinction between the two warning tones is the point of the whole feature. A missing source is a loss to act on; an unverifiable one is an absence of knowledge, and dressing it up as a loss would send someone looking for work that is sitting safely on disk. The unverified notice says outright that nothing is being reported as lost, and a test requires that it never uses the words of a loss.

**The two silences differ in kind, and one of them has a cost.** A clean audit has nothing to say. `NOT_INITIALIZED` is transient — the project is still loading and the hook re-audits when it arrives — so a banner would appear and vanish within a moment of every open. The consequence is that for that moment a clean workspace and a still-loading one look alike. That is a deliberate trade against flashing a scary message at every open, and it is why `UNAVAILABLE`, which does not resolve on its own, is always shown.

A vanished source that no layer uses is reported as `unused` rather than attributed to a layer that does not exist.

## Verification

`scripts/benchmarks/mio-asset-audit-notice-check.ts`, registered in `Mio CI`. 31 assertions: the three silent cases, both tones and their separation, singular and plural phrasing, the naming of every dependent layer, the unused case, the component rendering the shared description and nothing of its own, `role="status"`, and the placement in the shared toolbar with each studio passing the workspace whole.

| Mutation | Result |
| :--- | :--- |
| `NOT_INITIALIZED` also reported | fails |
| `UNAVAILABLE` silenced | fails 4 |
| unverified given the `missing` tone | fails 2 |
| unverified headline claims a loss | fails |
| singular/plural phrasing dropped | fails |
| unused marker dropped | fails |
| always claims a dependent layer | fails |
| detail not rendered | fails |
| toolbar stops rendering the notice | fails 2 |
| both tones given one identical style | fails 2 (after correction) |

### A vacuous assertion of my own, the fifth this session

"The two tones are styled differently" was matched with `/missing \?[^:]+:[^}]+/` over the whole component. That pattern is satisfied by the **icon** ternary, which also branches on `missing`, so it stayed true when both tones were given one identical `className` — exactly the distinction the notice depends on. The check now locates the `className` attribute itself and asserts the branch inside it.

Two mutation attempts also failed to apply at first because of PowerShell escaping, and one run clobbered its own file-path variable: PowerShell names are case-insensitive, so `$b` holding command output overwrote `$B` holding a path. Nothing was written to the source in that run, and the mutations were re-run under distinct names.

```json
{"stage":"AC-06/assets","scenario":"asset-audit-notice","tones":2,"silentCases":3,
 "sharedAcrossStudios":true,"decisionTestedHeadlessly":true,"renderVerified":false}
```

## What this does not do

AC-06 stays **BLOCKED**. `renderVerified` is false: what the component decides is tested, and that it is mounted in the shared toolbar is asserted from source, but nothing here renders React and looks at the result, so the notice has not been seen on screen. Its position and colours are unverified by anything but reading.

Still open, and both needing the UI: no view writes an asset, so a raster layer cannot be produced by hand; and judging a poster's appearance needs rendering and a human eye.
