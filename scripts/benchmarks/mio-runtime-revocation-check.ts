/** M-2.02j: an operator revocation must reach a chat service that already captured its
 * profile. Simulated local endpoint only: no real Ollama, no durability, no authenticated
 * operator identity.
 */
import assert from 'node:assert/strict';
import { summarizeLocalBenchmark } from '../../electron/ipc/nativeLocalBenchmark';
import { NativeCalibrationEvidenceLedger } from '../../electron/ipc/nativeCalibrationEvidence';
import { createReviewedNativeChatService } from '../../electron/ipc/trustedCalibratedChat';
import { NativeDesktopChatService } from '../../electron/ipc/nativeLocalChat';
import { reviewLocalCalibration } from '../../src/intelligence/model/MioLocalCalibrationGovernance';

const MiB = 1024 * 1024, now = 1780000000000, epoch = now - 2000;
const sample = { elapsedMs: 150, freeBeforeBytes: 6 * 1024 * MiB, freeAfterBytes: 5 * 1024 * MiB,
  processRssBeforeBytes: 100 * MiB, processRssAfterBytes: 120 * MiB, success: true };
const review = {
  model: 'qwen2.5:3b', workloads: ['CHAT' as const],
  benchmark: summarizeLocalBenchmark([sample, sample, sample]),
  completedIndependentMemoryTests: 3, independentlyTestedFreeMemoryBytes: 3 * 1024 * MiB,
  requiredFreeMemoryBytes: 4 * 1024 * MiB, verifiedAtMs: now - 1000,
  operatorApproval: 'I_INDEPENDENTLY_VERIFIED_MODEL_MEMORY_AND_ACCEPT_RISK' as const,
};
const hardware = () => ({ totalMemoryBytes: 12 * 1024 * MiB, freeMemoryBytes: 6 * 1024 * MiB, logicalCpuCount: 8 });
const ask = { messages: [{ role: 'user' as const, content: 'halo' }] };

/** Counts only inference turns, not inventory probes, so a denied turn is visibly silent. */
function localTransport(turns: string[]): typeof fetch {
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.ok(String(url).startsWith('http://127.0.0.1:11434/'), 'must stay on the loopback endpoint');
    if (String(url).endsWith('/api/tags')) return Response.json({ models: [{ name: 'qwen2.5:3b' }] });
    const model = JSON.parse(String(init?.body)).model;
    turns.push(model);
    return Response.json({ done: true, model, message: { content: 'Jawaban lokal' } });
  }) as typeof fetch;
}

async function main(): Promise<void> {
  // --- a revocation denies the next turn of an already-running service ---
  const turns: string[] = [];
  const ledger = new NativeCalibrationEvidenceLedger(epoch);
  const service = createReviewedNativeChatService(review, {
    nowMs: now, timeoutMs: 1000, hardware, transport: localTransport(turns), evidence: ledger,
  });
  try {
    const first = await service.chat(ask);
    assert.equal(first.success, true);
    assert.equal(first.text, 'Jawaban lokal');
    assert.deepEqual(turns, ['qwen2.5:3b']);

    ledger.revoke(ledger.activeProfiles([reviewLocalCalibration(review, now)])[0], now + 1);
    assert.equal(ledger.active('qwen2.5:3b'), false);

    const denied = await service.chat(ask);
    assert.equal(denied.success, false);
    assert.equal(denied.error, 'MIO_CALIBRATION_PROFILE_REVOKED');
    assert.deepEqual(turns, ['qwen2.5:3b'], 'a denied turn must reach no local endpoint');
    assert.equal(service.inspect().stopped, false, 'denial is not an emergency stop');

    // --- a fresh operator review after the revocation restores the same service ---
    ledger.recordAcceptedReview({ ...review, verifiedAtMs: now + 2 }, now + 3);
    assert.equal(ledger.active('qwen2.5:3b'), true);
    const restored = await service.chat(ask);
    assert.equal(restored.success, true);
    assert.deepEqual(turns, ['qwen2.5:3b', 'qwen2.5:3b']);
  } finally { service.stop(); }
  assert.equal((await service.chat(ask)).error, 'MIO_DESKTOP_NATIVE_STOPPED', 'stop still wins');

  // --- fail closed: a gate that throws denies the turn ---
  const thrownTurns: string[] = [];
  const failing = new NativeDesktopChatService(localTransport(thrownTurns), 1000, hardware,
    [reviewLocalCalibration(review, now)], () => { throw Error('ledger unavailable'); });
  try {
    const result = await failing.chat(ask);
    assert.equal(result.success, false);
    assert.equal(result.error, 'MIO_CALIBRATION_PROFILE_REVOKED');
    assert.deepEqual(thrownTurns, [], 'a failing gate must not allow a turn');
  } finally { failing.stop(); }

  // --- a non-boolean gate result is not treated as permission ---
  const sloppyTurns: string[] = [];
  const sloppy = new NativeDesktopChatService(localTransport(sloppyTurns), 1000, hardware,
    [reviewLocalCalibration(review, now)], (() => 'yes') as unknown as () => boolean);
  try {
    assert.equal((await sloppy.chat(ask)).error, 'MIO_CALIBRATION_PROFILE_REVOKED');
    assert.deepEqual(sloppyTurns, []);
  } finally { sloppy.stop(); }

  // --- the standard desktop path has no gate and is unchanged ---
  const plainTurns: string[] = [];
  const plain = new NativeDesktopChatService(localTransport(plainTurns), 1000, hardware);
  try {
    const result = await plain.chat(ask);
    assert.equal(result.success, true);
    assert.deepEqual(plainTurns, ['qwen2.5:3b']);
  } finally { plain.stop(); }

  // --- a seam built without a ledger keeps M-2.02h behaviour ---
  const ungatedTurns: string[] = [];
  const ungated = createReviewedNativeChatService(review, {
    nowMs: now, timeoutMs: 1000, hardware, transport: localTransport(ungatedTurns),
  });
  try { assert.equal((await ungated.chat(ask)).success, true); } finally { ungated.stop(); }

  console.log(JSON.stringify({ stage: 'M-2.02j', revocationDeniesNextTurn: true,
    deniedTurnReachesNoEndpoint: true, failClosedOnGateError: true,
    reAuthorizationRestoresService: true, standardPathUngated: true,
    inFlightTurnInterrupted: false, durableEvidence: false, authenticatedOperator: false }));
}
main().catch(e => { console.error(e); process.exitCode = 1; });
