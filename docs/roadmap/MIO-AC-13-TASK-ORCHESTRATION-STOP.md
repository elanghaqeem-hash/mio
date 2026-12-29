# AC-13 / M-1.02 — STOP across the task orchestrator and queue

`MIO-AC-13-STOP-PRECEDENCE.md` covers STOP at the inference seam: one turn, one service. AC-13 and M-1.02 require more — STOP must cancel agent work and the queue, reject a late result, and start nothing again until the operator resets. This stage covers the orchestrator layer.

## What was already correct

Most of it, and that is worth stating plainly rather than inflating a finding.

- `TaskScheduler` rejects new execution under STOP (`execute`), drains the queue on STOP (`rejectAllQueued`), and its pump returns early while stopped.
- `TaskRuntime` registers an abort handler that cancels every non-terminal task, binds a step that was running as `CANCELLED`, and invokes registered cancellation handlers.
- Because `CANCELLED` is terminal, `bindStepResult`, `completeStep` and `complete` all refuse a task cancelled by STOP, so a late result cannot attach to it.
- The entry points check STOP independently: `AgentOrchestrator`, `CapabilityProtocol`, `ModelRouter`, `MioChatVoiceController`, `CreativeOrchestrator`.

## The gap, described accurately

`TaskRuntime.start` and `TaskRuntime.startStep` did **not** consult `emergencyStop`, although `resume` and `scheduleRetry` both did. A task created after STOP is `PENDING`, which is not terminal, so nothing in the runtime itself prevented it from being started and run.

This was **not** exploitable through the UI. Every production path that reaches `start` is already guarded upstream: `ToolRouter` and `SecureServiceGateway` are reached through `CapabilityProtocol`, which checks STOP; `AgentOrchestrator` and `ModelRouter` check `isCancelled` first; the scheduler's pump checks STOP. So this is defence-in-depth, not a live hole, and it is reported as such.

It still deserved closing. The invariant "STOP blocks new work" rested on each of six scattered callers remembering to check, and a future caller that forgets reopens it. `resume` and `scheduleRetry` already enforced it in the runtime; `start` and `startStep` not doing so was an inconsistency, not a design decision.

```ts
public start(taskId: string): RuntimeTask | undefined {
  const task = this.getMutable(taskId);
  if (!task || TERMINAL_STATES.has(task.status) || emergencyStop.isEmergencyStopped()) ...
```

`create` is deliberately left alone: recording a plan is not starting work, and blocking it would interfere with recovery and journaling.

## Coverage

`scripts/benchmarks/mio-stop-task-orchestration-check.ts`, registered in `ci.yml`:

| Assertion | Result |
| :--- | :--- |
| the active task is cancelled by STOP | pass |
| registered cancellation handlers are invoked | pass |
| a step running at STOP is recorded `CANCELLED`, not left unbound | pass |
| a queued runner is rejected and never begins | pass |
| the queue is drained | pass |
| a new task cannot be started under STOP | pass |
| a new step cannot be started under STOP | pass |
| a late result does not bind | pass |
| completion is blocked | pass |
| the scheduler refuses new execution | pass |
| `resume` and `scheduleRetry` are refused | pass |
| `reset` restores the ability to work | pass |
| `reset` does **not** resurrect what STOP cancelled | pass |

Both new guards were mutation-tested. Removing the `start` guard fails on `STOP must refuse to start a new task`; removing the `startStep` guard fails on `STOP must refuse to start a step`. Neither assertion is vacuous.

One assertion was corrected during the work. It originally required the queued runner's rejection to mention `STOP MIO`, and it failed with `Task cancelled before scheduled execution`. Two STOP handlers race there: `TaskRuntime.cancelAllActive` rejects the queued entry through the cancellation path before the scheduler's own `rejectAllQueued` can. Either is correct, so the assertion now pins the meaning — rejected, never started, queue drained — rather than one handler's wording.

Existing suites were re-run against the production change: `runTaskRuntimeTests` 16/16 and `runTaskSchedulerTests` 13/13, no failures.

## What this does not establish

```json
{"stage":"AC-13/M-1.02", ... ,"uiPathVerified":false,
 "realCapabilityVerified":false,"survivesRestart":false}
```

This exercises `TaskRuntime` and `TaskScheduler` directly. It is not evidence about the STOP button in the UI, about real capability execution, renders or audio, or about behaviour across a restart. AC-13 as a user scenario still needs the UI path on a real device, and the full `npm test` suite remains blocked locally at `adapterIntegrityTests` by a Windows symlink restriction, so 236 of 280 suites are NOT EXECUTED here and are covered only by CI.
