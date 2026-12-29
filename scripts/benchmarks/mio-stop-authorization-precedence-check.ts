/** AC-13 at the M-2.02j seam: STOP is the user's own signal and must outrank the calibration
 * authorization gate, release the turn slot, discard a late result, and start nothing again.
 *
 * Simulated local endpoint only. This proves ordering and silence at this seam; it is not
 * evidence about real Ollama, durability, or an authenticated operator.
 */
import assert from 'node:assert/strict';
import { NativeDesktopChatService } from '../../electron/ipc/nativeLocalChat';
import { summarizeLocalBenchmark } from '../../electron/ipc/nativeLocalBenchmark';
import { reviewLocalCalibration } from '../../src/intelligence/model/MioLocalCalibrationGovernance';

const MiB = 1024 * 1024, now = 1780000000000;
const sample = {
  elapsedMs: 150, freeBeforeBytes: 6 * 1024 * MiB, freeAfterBytes: 5 * 1024 * MiB,
  processRssBeforeBytes: 100 * MiB, processRssAfterBytes: 120 * MiB, success: true,
};
const profile = reviewLocalCalibration({
  model: 'qwen2.5:3b', workloads: ['CHAT' as const],
  benchmark: summarizeLocalBenchmark([sample, sample, sample]),
  completedIndependentMemoryTests: 3, independentlyTestedFreeMemoryBytes: 3 * 1024 * MiB,
  requiredFreeMemoryBytes: 4 * 1024 * MiB, verifiedAtMs: now - 1000,
  operatorApproval: 'I_INDEPENDENTLY_VERIFIED_MODEL_MEMORY_AND_ACCEPT_RISK' as const,
}, now);
const hardware = () => ({ totalMemoryBytes: 12 * 1024 * MiB, freeMemoryBytes: 6 * 1024 * MiB, logicalCpuCount: 8 });
const ask = { messages: [{ role: 'user' as const, content: 'halo' }] };

/** Records every inference turn that reaches the endpoint, so silence is provable. */
function countingTransport(turns: string[]): typeof fetch {
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.ok(String(url).startsWith('http://127.0.0.1:11434/'), 'must stay on the loopback endpoint');
    if (String(url).endsWith('/api/tags')) return Response.json({ models: [{ name: 'qwen2.5:3b' }] });
    turns.push(JSON.parse(String(init?.body)).model);
    return Response.json({ done: true, model: 'qwen2.5:3b', message: { content: 'Jawaban lokal' } });
  }) as typeof fetch;
}

/** Holds the inference turn open until `release` is called, then answers normally. */
function heldTransport(turns: string[], reached: { resolve: () => void }): {
  transport: typeof fetch; release: () => void;
} {
  let release = (): void => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const transport = (async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).endsWith('/api/tags')) return Response.json({ models: [{ name: 'qwen2.5:3b' }] });
    turns.push(JSON.parse(String(init?.body)).model);
    reached.resolve();
    await gate;
    return Response.json({ done: true, model: 'qwen2.5:3b', message: { content: 'Jawaban terlambat' } });
  }) as typeof fetch;
  return { transport, release };
}

async function main(): Promise<void> {
  // --- STOP outranks a revoked gate: the user's signal must not be masked ---
  const bothTurns: string[] = [];
  let gateCalls = 0;
  const both = new NativeDesktopChatService(countingTransport(bothTurns), 1000, hardware,
    [profile], () => { gateCalls += 1; return false; });
  both.stop();
  const stoppedAndRevoked = await both.chat(ask);
  assert.equal(stoppedAndRevoked.success, false);
  assert.equal(stoppedAndRevoked.error, 'MIO_DESKTOP_NATIVE_STOPPED',
    'a stopped service must report STOP, not the authorization error');
  assert.equal(gateCalls, 0, 'STOP must short-circuit before the gate is consulted');
  assert.deepEqual(bothTurns, []);

  // --- STOP during an in-flight gated turn: aborted, and the late result is discarded ---
  const heldTurns: string[] = [];
  let reachedResolve = (): void => {};
  const reached = { resolve: () => reachedResolve() };
  const reachedPromise = new Promise<void>(resolve => { reachedResolve = resolve; });
  const held = heldTransport(heldTurns, reached);
  let inFlightGateCalls = 0;
  const service = new NativeDesktopChatService(held.transport, 120000, hardware,
    [profile], () => { inFlightGateCalls += 1; return true; });
  const pending = service.chat(ask);
  await reachedPromise;
  assert.equal(inFlightGateCalls, 1, 'the gate is consulted once, before the turn');
  assert.deepEqual(heldTurns, ['qwen2.5:3b'], 'the turn did reach the endpoint before STOP');

  // Promptness matters as much as the label. The transport is still parked, so a turn that
  // merely fails later and is relabelled 'ABORTED' would satisfy the error check while the
  // work carried on. Require the turn to end while the endpoint is still holding it.
  const stoppedAtMs = performance.now();
  service.stop();
  const aborted = await pending;
  const cancelledWithinMs = performance.now() - stoppedAtMs;
  assert.equal(aborted.success, false);
  assert.equal(aborted.error, 'MIO_DESKTOP_NATIVE_ABORTED');
  assert.equal(aborted.text, undefined, 'no text may be delivered for a stopped turn');
  assert.ok(cancelledWithinMs < 500,
    `STOP must cancel the in-flight turn promptly, took ${Math.round(cancelledWithinMs)}ms`);

  // The transport now produces its answer. It must reach no caller.
  held.release();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(aborted.text, undefined, 'a late result must stay discarded');
  assert.deepEqual(heldTurns, ['qwen2.5:3b'], 'STOP must not start the turn again');

  // --- the turn slot is released: a later attempt reports STOP, not BUSY ---
  const afterStop = await service.chat(ask);
  assert.equal(afterStop.error, 'MIO_DESKTOP_NATIVE_STOPPED',
    'a stopped service must not wedge reporting BUSY');
  assert.equal(inFlightGateCalls, 1, 'the gate is never consulted again after STOP');

  // --- no automatic retry: repeated attempts contact the endpoint no further ---
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await service.chat(ask)).error, 'MIO_DESKTOP_NATIVE_STOPPED');
  }
  assert.deepEqual(heldTurns, ['qwen2.5:3b'], 'a stopped service must retry nothing');

  const inspected = service.inspect();
  assert.equal(inspected.stopped, true);
  assert.equal(inspected.active, 0, 'no work may remain active after STOP');

  // --- STOP is idempotent and still denies afterwards ---
  service.stop();
  assert.equal((await service.chat(ask)).error, 'MIO_DESKTOP_NATIVE_STOPPED');

  // --- an authorized, unstopped service still works, so the guard is not blanket denial ---
  const healthyTurns: string[] = [];
  const healthy = new NativeDesktopChatService(countingTransport(healthyTurns), 1000, hardware,
    [profile], () => true);
  try {
    assert.equal((await healthy.chat(ask)).success, true);
    assert.deepEqual(healthyTurns, ['qwen2.5:3b']);
  } finally { healthy.stop(); }

  console.log(JSON.stringify({
    stage: 'AC-13/M-2.02j',
    stopOutranksRevokedGate: true,
    gateNotConsultedAfterStop: true,
    inFlightTurnAborted: true,
    inFlightTurnCancelledPromptly: Math.round(cancelledWithinMs) <= 500,
    lateResultDiscarded: true,
    // The abort race is what discards the late answer here. The post-race `stopped` re-check in
    // nativeLocalChat is defence-in-depth against a provider that ignores its signal, and this
    // suite does not isolate it: removing it alone does not fail this check.
    postRaceRecheckIsolated: false,
    turnSlotReleased: true,
    noAutomaticRetry: true,
    stopIdempotent: true,
    authorizedServiceStillServes: true,
    // Deliberately false: this seam is simulated.
    realEndpointVerified: false,
    durableEvidence: false,
    authenticatedOperator: false,
  }));
}

main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
