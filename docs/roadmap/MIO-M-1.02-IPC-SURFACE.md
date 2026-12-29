# M-1.02 — Sender, parameter and permission validation on the main-process IPC surface

## What was already correct

Most of this stage was already done, and the audit says so rather than redoing it.

The main process registers `ipcMain.handle` exactly once, inside a `secureHandle` wrapper in `electron/main.ts`. Every channel goes through it, and the wrapper calls `assertTrustedSender` before the handler runs:

```ts
if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame)
  throw new Error('Rejected IPC invocation from untrusted renderer frame');
```

Both the sending `webContents` and the sending frame are compared, so a subframe cannot invoke a channel. Cross-checking `IPC_CHANNELS` against the registrations: **32 channels declared, 32 registered, none missing, none duplicated, and no `ipcMain.handle`, `handleOnce` or `on` anywhere else in `electron/`.**

Parameter validation is dense and per-handler: `validateWorkspaceId` (`/^ws_[a-zA-Z0-9-]+$/`, bounded), `validateWorkspacePathRequest`, `validateBrowserReadRequest`, `validateTrainingStartRequest` (including the `DRY_RUN`/`TRAIN` output-path pairing), `validateTrainingJobId`, and the trusted-cube validators, which pin the exact key set and reject a non-plain prototype. Permission gates (`isAuthorizedWorkspace`, `desktopMutationStopped`) are applied per handler, and path containment is enforced in `WorkspaceSandbox` by `validateRelativePath` and `assertContained`.

## What was wrong

### A consent dialog raised from unvalidated input

`handleRequestWorkspaceMutationApproval` validated only that `transaction` existed and that `workspaceId` matched the pattern, then raised the approval dialog:

```ts
message: `Approve ${value.transaction.operations.length} file operation(s)?`
```

`operations` was never checked to be an array, and `transaction.id` was never checked at all. A payload with `operations` absent threw a `TypeError` inside the handler instead of returning the `{success:false,error}` every other handler returns, and the user was shown a consent prompt for a transaction the process had not finished understanding.

The envelope is now validated in full before anything is shown: `id` a bounded string, `operations` a real array, non-empty, and at most `MAX_MUTATION_OPERATIONS` (512) — a count the user is asked to approve has to stay reviewable at that scale. Authority and STOP are still checked before the dialog, as before.

### A consent prompt a renderer could stack

The trusted cube path holds a single approval slot, with the reason written down at the call site:

> A single global approval slot avoids competing modeless desktop dialogs.

The workspace mutation approval path had no equivalent. `handleRequestWorkspaceMutationApproval` is `async` and awaits `dialog.showMessageBox` with no pending flag, so a renderer calling the channel repeatedly stacks consent dialogs on the user. Consent fatigue is the risk a security prompt can least afford.

It now takes a `mutationApprovalPending` slot before the dialog, refuses a concurrent request with `MUTATION_APPROVAL_ALREADY_PENDING`, and releases the slot in `finally` so a throwing dialog path cannot wedge approvals shut.

## Needs your decision, not mine

`assertApprovedDesktopMutation` in `electron/ipc/mutationApproval.ts` **is never called.** The only occurrence in the repository is its own definition.

It validates a great deal: `collisionPolicy !== 'BLOCK'`, operation ids, `safe()` on every source and target, duplicate target collision, an FNV-1a preview digest, and an `approval-v1:` token binding. None of it runs.

This is not currently a hole. Path safety is enforced independently in `WorkspaceSandbox`, and approval binding is enforced by `MutationApprovalStore.consume`, which compares a SHA-256 fingerprint of the whole transaction and deletes the record so a token cannot be replayed. The function also expects a `DesktopMutationApproval` carrying `previewDigest` and `approvedBy`, while `issue()` returns only a token — the two belong to different designs, and the token-based one is what ships.

So the risk is to the reader, not the user: a security function that looks load-bearing and is not. Wiring it in would mean redesigning the approval envelope, and deleting it would discard a stricter model than the one in use. Both are design decisions, so this change makes neither — it records the finding.

## Verification

`scripts/benchmarks/mio-ipc-surface-validation-check.ts`, registered in `Mio CI`. These are assertions over main-process source text, not a running Electron app, and the script says so: they cannot observe behaviour, so they are written to fail if the structure that produces it is removed. A renderer-driven end-to-end test of these paths still needs the UI, which is why AC-06..AC-12 stay open and the evidence line carries `uiPathVerified:false`.

Mutation testing, after a first attempt that proved one assertion vacuous:

| Mutation | Result |
| :--- | :--- |
| remove the `Array.isArray(operations)` check | fails 2 assertions |
| remove `if (mutationApprovalPending) return …` | **passed at first** — assertion was vacuous, see below |
| remove `mutationApprovalPending = true` | fails the slot claim |
| remove the `finally` release | fails the release assertion |
| remove the `senderFrame` comparison | fails the frame assertion |
| register one channel outside `secureHandle` | fails 3 assertions, including the 31-of-32 count |

### An existing safety assertion this change had to touch

Renaming a local in the approval handler broke `runDesktopStopDrainTests` on `late dialog approval bypasses STOP or revoked authority`. The re-check after the await was still there; the assertion matched the literal text `isAuthorizedWorkspace(value.transaction.workspaceId)` and the local is now `transaction`.

Changing a safety assertion so one's own code passes deserves scrutiny, so this one was made **stricter**, not looser. It no longer depends on how a local is spelled, and it now requires the guard to appear *after* `showMessageBox` — ordering the literal form never checked, meaning a re-check moved to *before* the dialog would have satisfied the old assertion while losing the whole point of it.

Demonstrated, with `build:electron` exiting 0 on the mutation so it is a behavioural change and not a syntax error:

| Mutation | Old assertion | New assertion |
| :--- | :--- | :--- |
| remove the post-await re-check | caught | caught |
| move the re-check to before the dialog | **passed** | caught |

### The vacuous assertion found on the way

The slot assertion originally read `approvalBlock.indexOf('mutationApprovalPending') < dialogAt`, which only proved the *name* appeared before the dialog. Deleting the guard left the assignment behind, so it still passed. It now matches the refusal itself with `/if\s*\(\s*mutationApprovalPending\s*\)\s*return\s*\{\s*success:\s*false/`, and the deletion fails as it must.

```json
{"diagnosis":"ipc-surface-validation","channels":32,"registered":32,
 "rawRegistrations":1,"dialogSites":2,"senderFrameChecked":true,"uiPathVerified":false}
```
