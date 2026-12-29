# Test suite visibility — 236 hidden results recovered

`npm test` registers 280 suites. For the whole of this work it reported nothing beyond the 44th, and the reason was the runner, not the suites.

## The runner stopped at the first exception

`src/tests/runAllTests.ts` ended with a bare loop:

```ts
for(const run of runners) results.push(await run());
```

No `try`/`catch` per suite. The 44th suite, `runAdapterIntegrityTests`, throws `EPERM: operation not permitted, symlink` on a Windows checkout without Developer Mode, which ended the process. The 236 suites after it reported **nothing at all** — not failures, silence. On any machine or runner where one suite throws for environmental reasons, 84% of the validation result disappeared without saying so.

The loop now records a suite that throws and carries on, printing a per-suite summary. The run still fails: a thrown suite sets a non-zero exit, so nothing is excused. Only the reporting changed.

```
TOTAL VALIDATION: 1796/1796
SUITES: 271 completed, 9 threw, 280 registered
```

## What the recovered results showed

Nine suites throw on Windows. None is a code defect.

| Count | Cause | Nature |
| ---: | :--- | :--- |
| 4 | `EPERM: symlink` | environmental; needs Windows Developer Mode |
| 5 | `CHECKPOINT_DURABILITY_UNSUPPORTED_WINDOWS` | by design; PRV-11.04 is NO-GO |

The symlink four are `runAdapterIntegrityTests`, `runDesktopWorkspaceBridgeTests`, `runSecurityRegressionTests` and `runNodeFileCheckpointStorageTests`. They need `SeCreateSymbolicLinkPrivilege`, which a non-elevated account only has with Developer Mode enabled.

### A safety assertion that depended on line endings

`runDesktopStopDrainTests` failed with `window close bypasses workspace mutation lease`, which reads like a missing guard on an emergency-stop path. It was a false alarm.

The assertion matches source text across a line break:

```ts
handlers.includes("handleClose: () => {\n      if (workspaceMutationLease.hasActive() || creativeBusy())")
```

`electron/ipc/handlers.ts` in a Windows checkout is entirely CRLF — 486 CR, 486 LF, 486 CRLF — so the `\n` pattern cannot match. The guard itself is present and correct: `handleClose` does check `workspaceMutationLease.hasActive() || creativeBusy()` and returns `WORKSPACE_MUTATION_DRAIN_REQUIRED`. On Linux CI the same assertion passes because the file has LF.

Source reads in that file are now normalized, which keeps the assertion exactly as strict while making it independent of checkout line endings. The suite passes 5/5 on Windows.

### A gate failure reported as a crash-handling defect

`runMioBenchTrustedCubeCrashTests` failed with `denied consent child did not exit normally`. Running its child directly showed the real cause: exit code 90 from `CHECKPOINT_DURABILITY_UNSUPPORTED_WINDOWS` at `ExclusiveNodeCheckpointRuntime.ts:32`. The child cannot construct its runtime at all on Windows, so no fault injection happens.

The suite now names that cause. It **still fails**, deliberately: accepting exit 90 as success would make it pass on Windows while verifying nothing, and the gate must be reviewed open before this fault injection can mean anything.

## Environment

Local runs now use Node 22.16.0, matching `.node-version` and CI, installed with `fnm` in user scope. Earlier local results in this work came from Node 26.13.0. The twelve benchmark regressions and the Windows durability probe were re-run on 22.16.0 and give identical results, including the same flush access matrix.

## What remains

Four suites stay NOT EXECUTED locally until Developer Mode is enabled, which needs an administrator and is the operator's decision, not something to work around. Five stay blocked by the durability gate and must stay blocked while PRV-11.04 is NO-GO. Neither set is a defect, and neither is counted as a pass.
