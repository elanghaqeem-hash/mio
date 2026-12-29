/** M-2.02k: an evidence-requiring path must not reuse a calibrated profile from an earlier
 * session. The ledger is in-memory and dies with the process, while an operator dossier stays
 * valid for up to 30 days, so a dossier outliving its ledger could otherwise resurrect a
 * profile that was revoked before the restart.
 *
 * Simulated only. A fresh ledger here stands in for a fresh process; this proves a guard, not
 * durable storage, not authenticated operator identity, and not recovery across a real restart.
 */
import assert from 'node:assert/strict';
import { summarizeLocalBenchmark } from '../../electron/ipc/nativeLocalBenchmark';
import { NativeCalibrationEvidenceLedger } from '../../electron/ipc/nativeCalibrationEvidence';
import { createReviewedNativeChatService } from '../../electron/ipc/trustedCalibratedChat';
import { reviewLocalCalibration } from '../../src/intelligence/model/MioLocalCalibrationGovernance';

const MiB = 1024 * 1024;
const sessionOneEpoch = 1780000000000;
const sample = {
  elapsedMs: 150, freeBeforeBytes: 6 * 1024 * MiB, freeAfterBytes: 5 * 1024 * MiB,
  processRssBeforeBytes: 100 * MiB, processRssAfterBytes: 120 * MiB, success: true,
};
const dossier = (verifiedAtMs: number) => ({
  model: 'qwen2.5:3b', workloads: ['CHAT' as const],
  benchmark: summarizeLocalBenchmark([sample, sample, sample]),
  completedIndependentMemoryTests: 3, independentlyTestedFreeMemoryBytes: 3 * 1024 * MiB,
  requiredFreeMemoryBytes: 4 * 1024 * MiB, verifiedAtMs,
  operatorApproval: 'I_INDEPENDENTLY_VERIFIED_MODEL_MEMORY_AND_ACCEPT_RISK' as const,
});
const hardware = () => ({ totalMemoryBytes: 12 * 1024 * MiB, freeMemoryBytes: 6 * 1024 * MiB, logicalCpuCount: 8 });
const ask = { messages: [{ role: 'user' as const, content: 'halo' }] };

/** Counts inference turns so a denied turn is provably silent. */
function localTransport(turns: string[]): typeof fetch {
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.ok(String(url).startsWith('http://127.0.0.1:11434/'), 'must stay on the loopback endpoint');
    if (String(url).endsWith('/api/tags')) return Response.json({ models: [{ name: 'qwen2.5:3b' }] });
    turns.push(JSON.parse(String(init?.body)).model);
    return Response.json({ done: true, model: 'qwen2.5:3b', message: { content: 'Jawaban lokal' } });
  }) as typeof fetch;
}

async function main(): Promise<void> {
  // --- session one: a normal approval, a working turn, then a revocation ---
  const sessionOneTurns: string[] = [];
  const sessionOne = new NativeCalibrationEvidenceLedger(sessionOneEpoch);
  const staleDossier = dossier(sessionOneEpoch + 1000);
  const serviceOne = createReviewedNativeChatService(staleDossier, {
    nowMs: sessionOneEpoch + 2000, timeoutMs: 1000, hardware,
    transport: localTransport(sessionOneTurns), evidence: sessionOne, requireEvidence: true,
  });
  try {
    assert.equal((await serviceOne.chat(ask)).success, true, 'an approved profile must serve a turn');
    assert.equal(sessionOneTurns.length, 1);
    sessionOne.revoke(reviewLocalCalibration(staleDossier, sessionOneEpoch + 2000), sessionOneEpoch + 3000);
    const denied = await serviceOne.chat(ask);
    assert.equal(denied.success, false);
    assert.equal(denied.error, 'MIO_CALIBRATION_PROFILE_REVOKED');
    assert.equal(sessionOneTurns.length, 1, 'a denied turn must not reach the endpoint');
  } finally { serviceOne.stop(); }

  // --- session two: a fresh process. The ledger, and with it the revocation, is gone. ---
  const sessionTwoEpoch = sessionOneEpoch + 10000;
  const sessionTwo = new NativeCalibrationEvidenceLedger(sessionTwoEpoch);
  assert.equal(sessionTwo.lastRevocationMs('qwen2.5:3b'), null,
    'a fresh ledger genuinely does not know about the earlier revocation');
  assert.equal(sessionTwo.active('qwen2.5:3b'), false);

  // The same dossier is still inside its 30-day validity window, so the governance layer alone
  // would accept it. The session boundary is what refuses it.
  assert.doesNotThrow(() => reviewLocalCalibration(staleDossier, sessionTwoEpoch + 1000),
    'the dossier is deliberately still valid on its own terms');
  const replayTurns: string[] = [];
  assert.throws(() => createReviewedNativeChatService(staleDossier, {
    nowMs: sessionTwoEpoch + 1000, timeoutMs: 1000, hardware,
    transport: localTransport(replayTurns), evidence: sessionTwo, requireEvidence: true,
  }), /MIO_CALIBRATION_EVIDENCE_PREDATES_LEDGER/, 'a dossier older than the ledger must be refused');
  assert.equal(replayTurns.length, 0, 'the refused construction must not have run a turn');
  assert.equal(sessionTwo.snapshot().length, 0, 'a refused dossier must leave no receipt');

  // --- a fresh operator review in this session is accepted; that is re-authorization ---
  const freshTurns: string[] = [];
  const freshService = createReviewedNativeChatService(dossier(sessionTwoEpoch + 500), {
    nowMs: sessionTwoEpoch + 1000, timeoutMs: 1000, hardware,
    transport: localTransport(freshTurns), evidence: sessionTwo, requireEvidence: true,
  });
  try {
    assert.equal((await freshService.chat(ask)).success, true);
    assert.equal(freshTurns.length, 1);
    assert.equal(sessionTwo.snapshot().length, 1);
  } finally { freshService.stop(); }

  // --- evidence missing: a requiring caller must not fall through to the ungated path ---
  assert.throws(() => createReviewedNativeChatService(dossier(sessionTwoEpoch + 500), {
    nowMs: sessionTwoEpoch + 1000, hardware, requireEvidence: true,
  }), /MIO_CALIBRATION_EVIDENCE_REQUIRED/, 'requireEvidence without a ledger must fail closed');

  // --- evidence expired: beyond the 30-day review window ---
  const expiredEpoch = sessionTwoEpoch + 40 * 24 * 60 * 60 * 1000;
  assert.throws(() => createReviewedNativeChatService(dossier(sessionTwoEpoch + 500), {
    nowMs: expiredEpoch, hardware,
    evidence: new NativeCalibrationEvidenceLedger(sessionTwoEpoch), requireEvidence: true,
  }), /MIO_CALIBRATION_REVIEW_INVALID/, 'an expired dossier must be refused');

  // --- evidence corrupt: a ledger whose chain no longer verifies cannot answer at all ---
  const corrupt = new NativeCalibrationEvidenceLedger(sessionTwoEpoch);
  const corrupted = Object.assign(Object.create(Object.getPrototypeOf(corrupt) as object), corrupt, {
    verify: () => false,
  }) as NativeCalibrationEvidenceLedger;
  assert.throws(() => createReviewedNativeChatService(dossier(sessionTwoEpoch + 500), {
    nowMs: sessionTwoEpoch + 1000, hardware, evidence: corrupted, requireEvidence: true,
  }), /MIO_CALIBRATION_EVIDENCE_INVALID/, 'a ledger that fails verification must be refused');

  // --- an invalid epoch is itself refused ---
  for (const bad of [0, -1, 1.5, Number.NaN]) {
    assert.throws(() => new NativeCalibrationEvidenceLedger(bad), /MIO_CALIBRATION_EVIDENCE_INVALID/);
  }

  // --- the standard desktop path is untouched: no ledger, no requirement, no gate ---
  const standardTurns: string[] = [];
  const standard = createReviewedNativeChatService(dossier(sessionTwoEpoch + 500), {
    nowMs: sessionTwoEpoch + 1000, timeoutMs: 1000, hardware, transport: localTransport(standardTurns),
  });
  try {
    assert.equal((await standard.chat(ask)).success, true, 'the ungated path must keep working');
    assert.equal(standardTurns.length, 1);
  } finally { standard.stop(); }

  console.log(JSON.stringify({
    stage: 'M-2.02k',
    revokedProfileNotReusedInNewSession: true,
    refusedDossierLeavesNoReceipt: true,
    reReviewInSessionAccepted: true,
    missingEvidenceDenied: true,
    expiredEvidenceDenied: true,
    corruptEvidenceDenied: true,
    standardPathUngated: true,
    // Deliberately false: this is a guard, not persistence.
    durableEvidence: false,
    revocationSurvivesRestart: false,
    authenticatedOperator: false,
    crossProcessEvidenceVerified: false,
  }));
}

main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
