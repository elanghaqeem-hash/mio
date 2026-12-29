# PRV-11.04 — Production durability admission: NO-GO

Evidence: Windows CI 44658455474 passed 33 journal prototype cases and native k/l/m/n diagnostics. Overall workflow remains failed on Node path/handle comparison; directory fsync remains EPERM. Existing actual production runtime factory denies Windows before disk initialization. New regression calls that factory for existing and absent absolute roots, checks exact denial and no disk changes; CI result pending. No runtime gate relaxation or environment override.

Required before separate reviewed activation: trusted parent handle and ACL threat model; no post-open alias races; native real hash-chain journal integration; authenticated approval and side-effect verification; full crash matrix across all logical states; physical power-loss durability on target storage; dependency remediation and clean release validation. Diagnostic fixture success is not admission. No deployment. Read-only work and other existing supported routes are not changed by this PR.

## Status update — three of the recorded blockers are closed

The evidence paragraph above records CI 44658455474 as it stood. Three items named there have since been resolved, and both were coding faults rather than platform limits. The verdict is unchanged: **NO-GO**.

| Blocker as recorded | Now | Stage |
| :--- | :--- | :--- |
| "failed on Node path/handle comparison" | closed | PRV-11.03i |
| "directory fsync remains EPERM" | closed | PRV-11.04n |
| dependency remediation | partly done | PRV-11.04o |

**Node path/handle comparison.** The comparison required `dev` to match, but on windows-latest with Node 22.16.0 `lstat` reported `dev` as `0` while `fstat` on the held handle reported `1888613853`, with the file index identical in both (CI 52324274835). The predicate could therefore never hold, which also made the replacement-detection assertion vacuous. A shared `sameFile` now compares the file index and treats `dev` as advisory when either side reports `0`, failing closed when the index itself is absent.

**Directory fsync EPERM.** Not a Windows limit. `FlushFileBuffers` requires a handle with write access, and an `O_RDONLY` handle is refused for a plain file exactly as it is for a directory. Six call sites opened directories read-only before flushing; one of them, in `electron/ipc/durableMutationCheckpoints.ts`, was not behind the Windows gate and had made desktop durable checkpoints unwritable on Windows outright. The publication barrier is now a required probe step (CI 52331390810, 52332179647).

**Dependencies.** 21 advisories (8 moderate, 9 high, 4 critical) reduced to 6 moderate, with every critical and high closed (CI 52334897847). The remaining six all trace to one package, `minimatch`, inside the `electron-builder` tree; npm's only automated remedy is a downgrade of the packager, which was rejected. Clean release validation passes, so this item is reduced but not finished.

### Why the verdict does not move

A reached flush barrier is not durability. `FlushFileBuffers` returning success reports that the request reached the device; it does not establish power-loss behaviour, and a device write cache may still reorder or discard. Every remaining item in the list above stands: the ACL threat model, alias races, native hash-chain integration, authenticated approval, the full crash matrix, physical power-loss durability on target storage, and the `minimatch` advisories. `CHECKPOINT_DURABILITY_UNSUPPORTED_WINDOWS` is unchanged and Windows production mutations stay denied. No deployment.
