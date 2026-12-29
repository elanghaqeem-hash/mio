/** AC-13 / M-1.02: STOP MIO must cancel active tasks and their queue, refuse to start new work,
 * reject a late step result, and permit nothing again until the operator resets.
 *
 * In-process only: this exercises TaskRuntime and TaskScheduler directly, not the UI, not real
 * capabilities, and not a restart.
 */
import assert from 'node:assert/strict';
import { taskRuntime } from '../../src/orchestrator/TaskRuntime';
import { taskScheduler } from '../../src/orchestrator/TaskScheduler';
import { emergencyStop } from '../../src/core/EmergencyStop';
import type { TaskPlan } from '../../src/orchestrator/TaskPlanner';

const plan = (id: string): TaskPlan => ({
  id, primaryMode: 'CHAT', status: 'PLANNED',
  steps: [
    { id: 'understand', label: 'Understand', mode: 'CHAT', requiresPermission: false },
    { id: 'execute', label: 'Execute', mode: 'CHAT', requiresPermission: false },
    { id: 'validate', label: 'Validate', mode: 'CHAT', requiresPermission: false },
  ],
} as TaskPlan);

async function main(): Promise<void> {
  emergencyStop.reset();

  // --- a task running when STOP arrives is cancelled, and its running step is bound CANCELLED ---
  const active = taskRuntime.create(plan('stop-active'), 'tugas aktif').id;
  taskRuntime.start(active);
  taskRuntime.startStep(active, 'understand');
  let handlerCalls = 0;
  taskRuntime.registerCancellationHandler(active, () => { handlerCalls += 1; });
  assert.equal(taskRuntime.get(active)?.status, 'RUNNING');

  // --- a queued runner is rejected rather than left pending ---
  taskScheduler.setConcurrencyLimit(1);
  const queuedBlocker = taskRuntime.create(plan('stop-blocker'), 'penahan antrean').id;
  let releaseBlocker = (): void => {};
  const blockerDone = taskScheduler.execute(queuedBlocker, async () => {
    await new Promise<void>(resolve => { releaseBlocker = resolve; });
    return 'blocker';
  });
  const queued = taskRuntime.create(plan('stop-queued'), 'tugas antre').id;
  let queuedRunnerStarted = false;
  const queuedResult = taskScheduler.execute(queued, async () => { queuedRunnerStarted = true; return 'queued'; });
  const rejection = queuedResult.then(() => 'resolved', (error: unknown) => (error as Error).message);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(taskScheduler.getQueuedTaskIds().includes(queued), 'the second runner must be queued');

  emergencyStop.triggerEmergencyStop('STOP task orchestration check', { fromMainProcess: true });

  assert.equal(taskRuntime.get(active)?.status, 'CANCELLED', 'STOP must cancel the active task');
  assert.ok(handlerCalls >= 1, 'STOP must invoke registered cancellation handlers');
  const cancelledStep = taskRuntime.get(active)?.steps.find(s => s.id === 'understand');
  assert.equal(cancelledStep?.status, 'CANCELLED');
  assert.equal(cancelledStep?.resultBinding?.outcome, 'CANCELLED',
    'a step running at STOP must be recorded as cancelled, not left unbound');

  // Two STOP handlers race here: TaskRuntime's cancelAllActive rejects the queued entry through
  // the task cancellation path, and the scheduler's own rejectAllQueued would otherwise do it.
  // Either is correct, so assert the meaning rather than one handler's wording.
  const rejectionMessage = await rejection;
  assert.notEqual(rejectionMessage, 'resolved', 'a queued runner must not resolve after STOP');
  assert.match(rejectionMessage, /STOP MIO|cancelled/i,
    `a queued runner must be rejected for STOP or cancellation, got: ${rejectionMessage}`);
  assert.equal(queuedRunnerStarted, false, 'a queued runner must never begin after STOP');
  assert.equal(taskScheduler.getQueuedTaskIds().length, 0, 'the queue must be drained by STOP');

  // --- no new work may start while STOP is engaged ---
  const blocked = taskRuntime.create(plan('stop-blocked'), 'tugas baru').id;
  assert.equal(taskRuntime.start(blocked)?.status, 'PENDING', 'STOP must refuse to start a new task');
  assert.equal(taskRuntime.startStep(blocked, 'understand')?.steps[0].status, 'PENDING',
    'STOP must refuse to start a step');
  assert.equal(taskRuntime.get(blocked)?.status, 'PENDING');

  // With no step running, a late result and a completion have nothing to attach to.
  taskRuntime.bindStepResult(blocked, 'execute', { kind: 'MODEL', operationId: 'late:1', outcome: 'SUCCESS' });
  assert.equal(taskRuntime.get(blocked)?.steps.find(s => s.id === 'execute')?.resultBinding, undefined,
    'a late result must not bind while STOP is engaged');
  taskRuntime.completeStep(blocked, 'execute');
  taskRuntime.complete(blocked);
  assert.equal(taskRuntime.get(blocked)?.status, 'PENDING', 'STOP must not let a task complete');

  await assert.rejects(taskScheduler.execute(blocked, async () => 'nope'), /STOP MIO is active/,
    'the scheduler must refuse new execution under STOP');

  // --- a cancelled task cannot be resumed or retried back into life ---
  assert.equal(taskRuntime.resume(active)?.status, 'CANCELLED');
  assert.equal(taskRuntime.scheduleRetry(active)?.status, 'CANCELLED');

  // --- reset is the only way back, and it is the operator's action ---
  releaseBlocker();
  await blockerDone.catch(() => undefined);
  emergencyStop.reset();
  assert.equal(emergencyStop.isEmergencyStopped(), false);
  const afterReset = taskRuntime.create(plan('stop-after-reset'), 'tugas sesudah reset').id;
  assert.equal(taskRuntime.start(afterReset)?.status, 'RUNNING', 'work must be possible again after reset');
  assert.equal(taskRuntime.startStep(afterReset, 'understand')?.steps[0].status, 'RUNNING');
  taskRuntime.cancel(afterReset, 'test cleanup');

  // A task cancelled by STOP stays cancelled after reset; reset is not undo.
  assert.equal(taskRuntime.get(active)?.status, 'CANCELLED',
    'reset must not resurrect work that STOP cancelled');

  console.log(JSON.stringify({
    stage: 'AC-13/M-1.02',
    activeTaskCancelled: true,
    cancellationHandlersInvoked: true,
    runningStepRecordedCancelled: true,
    queuedRunnerRejected: true,
    queuedRunnerNeverStarted: true,
    queueDrained: true,
    newTaskCannotStart: true,
    newStepCannotStart: true,
    lateResultNotBound: true,
    completionBlocked: true,
    schedulerRefusesNewExecution: true,
    resumeAndRetryRefused: true,
    resetRestoresService: true,
    resetIsNotUndo: true,
    // Deliberately false: scope of this suite.
    uiPathVerified: false,
    realCapabilityVerified: false,
    survivesRestart: false,
  }));
}

main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
