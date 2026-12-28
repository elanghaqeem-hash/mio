# PRV-11.04n — Directory publication barrier

## Measured cause of the long-standing directory fsync EPERM

PRV-11.04 and PRV-11.04m both carried "directory fsync remains EPERM" as an open platform finding, and `windows-durability-probe.ts` excluded `directory-open-and-fsync-publication` from its required set with a note that it fails on Windows Node CI.

Measurement on Windows 11 with Node 26.13.0 shows the cause is the **handle access mode**, not a platform limitation. `FlushFileBuffers` requires a handle carrying write access:

| Target | Access | `fsync` |
| :--- | :--- | :--- |
| directory | `O_RDONLY` | `EPERM` |
| directory | `O_RDWR` | ok |
| plain file | `O_RDONLY` | `EPERM` |
| plain file | `O_RDWR` | ok |

The rule is not specific to directories: flushing a *file* through a read-only handle fails the same way. Every call site in this repository opened the directory read-only, so the publication barrier was unreachable on Windows while appearing to be a platform defect.

The access mode must stay platform-dependent: on POSIX a directory opened `O_RDWR` fails `EISDIR`, so `O_RDONLY` is both correct and the only option there.

## What changed

`src/observability/DurableDirectoryPublication.ts` exposes `directoryPublicationFlags()` and `publishDirectory()`, selecting write access on Windows and read-only elsewhere, preserving `O_NOFOLLOW`. Errors propagate: a barrier that cannot be executed is never reported as completed.

Six call sites now use it:

- `electron/ipc/durableMutationCheckpoints.ts` — the one that genuinely failed closed on Windows
- `src/observability/NodeFileCheckpointStorage.ts`
- `src/observability/TrustedCubeSceneAdapter.ts`
- `src/observability/ExclusiveNodeCheckpointRuntime.ts` (lock publication and `syncDirectory`)
- `scripts/benchmarks/windows-durability-probe.ts`

`runDesktopDurableCheckpointTests` previously aborted on Windows with `EPERM: operation not permitted, fsync` and now passes 5/5 there. The other call sites sit behind `CHECKPOINT_DURABILITY_UNSUPPORTED_WINDOWS`, so the fix is preparation for a future reviewed admission rather than a behaviour change today.

## No gate was opened

`CHECKPOINT_DURABILITY_UNSUPPORTED_WINDOWS` is unchanged and `ExclusiveNodeCheckpointRuntime` still refuses win32 before touching disk. The production admission verdict of PRV-11.04 stays **NO-GO**.

### Publication step promoted to required

`directory-open-and-fsync-publication` is now a **required** step of `windows-durability-probe.ts`, on this evidence:

- windows-latest, Node 22.16.0 — CI run 52331390810: all six steps pass, barrier reached
- Windows 11, Node 26.13.0 — same access matrix, barrier reached

The probe also pins the expected step list by name and order, so a renamed, reordered or missing step fails with `MIO_WINDOWS_PROBE_STEPS_UNEXPECTED` instead of silently shrinking the required set.

This strengthens a file-primitive check only. It does **not** admit Windows production mutations, does not claim durability, and does not alter any gate. If a future runner image cannot reach the barrier, the workflow is meant to go red.

## Not proven

A successful flush is not durability. `FlushFileBuffers` and `fsync` report that the request reached the device; neither proves behaviour across power loss, and on-device write caches may still reorder or discard it. Physical power-loss durability on target storage, the native Win32 handle path, the full crash matrix and dependency remediation all remain open. No deployment.

## Tests

`scripts/benchmarks/mio-directory-publication-check.ts` runs in Mio CI on every platform. It asserts that write access is requested on Windows only, executes a real stage/fsync/rename/publish sequence over a temporary directory, checks that repeated publication is harmless, records the read-only refusal (asserting `EPERM` on Windows), and requires a missing directory to propagate `ENOENT`.
