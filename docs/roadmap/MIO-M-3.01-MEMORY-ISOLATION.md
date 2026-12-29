# M-3.01 — Memory layer isolation (AC-02, AC-16)

M-3.01 requires session context, event history, long-term memory and per-project memory to stay separate, and requires that a corrected or deleted preference does not come back. AC-16 adds that after a restart, temporary context, deleted data and revoked permissions must not be active again.

## What was already correct

`MemoryContextManager` keys project memory per project, filters on load so only that project's items are admitted, requires `approvedByUser` before any project write, and clears every layer when the storage provider changes. `MioMemoryManager` routes an untrusted source through `MemoryPolicy` into a pending candidate rather than saving it.

Long-term memory being global is **by design**, not a leak. The directive asks for long-term memory as a layer *separate from* per-project memory, and promotion into it goes through `proposeProjectMemoryForLongTerm`, which refuses an item the user has not approved and can only find items within the project it was asked about.

## The fail-open shape that was closed

`MioMemoryManager.initialize()` had no `else` branch:

```ts
if (stored) { this.memories = ...; this.pendingCandidates = ...; }
this.initialized = true;
```

With no persisted record, whatever was already in the static arrays survived, was then served by `getMemories()`, and the next `flush()` wrote it into that store. `MemoryContextManager` did not have this shape; `MioMemoryManager.setStorageProvider` also only set `initialized = false` while its counterpart cleared all four fields.

Both are now symmetric: a missing record loads as empty, and switching stores clears the in-memory copy.

### Honest scope of this finding

`setStorageProvider` is called only from tests, so the cross-store variant was never a production path. The reachable production case is narrower: the persisted record disappearing or being absent while the process runs, after which a reload kept a stale copy. It is a fail-open default in a privacy-sensitive layer, closed for that reason, and reported as defence-in-depth rather than as a live leak.

The initialization **error** path is deliberately unchanged. Clearing there would be worse than the problem: a later `flush()` would overwrite the user's persisted memory with an empty list. Serving stale memory after a read error remains a known limit, recorded here rather than silently fixed in a way that risks data loss.

## Coverage

`scripts/benchmarks/mio-memory-project-isolation-check.ts`, registered in `ci.yml`, runs against an isolated `InMemoryStorageProvider`:

| Assertion | Result |
| :--- | :--- |
| project A memory is not visible in project B | pass |
| a project write without the approval flag is refused | pass |
| a deleted project memory does not reappear after reload | pass |
| the other project is untouched by that deletion | pass |
| a persisted record carrying a foreign `projectId` is rejected on load | pass |
| working memory is per task, conversation is per session | pass |
| resetting runtime layers drops them but keeps project memory | pass |
| working memory expires on its TTL | pass |
| an untrusted source does not save straight to long-term memory | pass |
| a rejected candidate never becomes a memory | pass |
| a deleted long-term memory does not reappear after reload | pass |
| a record that vanishes mid-run does not leave a stale copy | pass |
| a store with no record loads as empty | pass |
| the previous store keeps its own persisted memory | pass |

## What mutation testing changed

Three mutations were run. Removing the load-time `projectId` filter fails on `only the project own items may load`. Removing the `setStorageProvider` clearing fails on `switching stores must not carry the previous store memory across`.

Removing the new `else` branch **passed at first**. The branch was unreachable in the suite as written, because the provider switch had already emptied the arrays before `initialize()` ran — the assertion would have been decorative. The suite now deletes the persisted record mid-run and reloads without switching stores, which is the only way to reach that branch. With the `else` removed it fails on `a reload with no record must not keep the stale in-memory copy`.

Existing suites were re-run against the production change: `runMemoryGovernanceTests` 16/16, `runResearchKnowledgePromotionTests` 13/13, `runSecurityPermissionCompletionTests` 10/10, `runMioTestSuite` 27/27, `runKnowledgeReviewInboxTests` 13/13. `runSecurityRegressionTests` errors on a Windows symlink `EPERM`; that failure is identical with the change stashed, so it is pre-existing and environmental.

## What this does not establish

```json
{"stage":"M-3.01/AC-02/AC-16", ... ,"uiPathVerified":false,
 "semanticRetrievalQualityVerified":false,"realRestartVerified":false,
 "encryptionAtRestVerified":false}
```

This is in-process, against a test storage provider. It is not evidence about the memory UI, about semantic retrieval returning *relevant* sources — only that retrieval respects project boundaries — about a real application restart, or about protection of sensitive data at rest, which M-3.01 also requires. AC-02 and AC-16 as user scenarios still need the UI on a real device.
