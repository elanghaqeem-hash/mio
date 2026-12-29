import assert from 'node:assert/strict';
import { summarizeLocalBenchmark } from '../../electron/ipc/nativeLocalBenchmark';
import { NativeCalibrationEvidenceLedger, verifyCalibrationReceipts,
  type CalibrationReceipt } from '../../electron/ipc/nativeCalibrationEvidence';
import { createReviewedNativeChatService } from '../../electron/ipc/trustedCalibratedChat';
// `epoch` is the synthetic session start these ledgers witness from (M-2.02k); every review
// below is signed off after it, so the session-boundary guard is satisfied rather than bypassed.
const MiB = 1024 * 1024, now = 1780000000000, epoch = now - 2000;
const sample = { elapsedMs: 150, freeBeforeBytes: 6*1024*MiB, freeAfterBytes: 5*1024*MiB,
  processRssBeforeBytes: 100*MiB, processRssAfterBytes: 120*MiB, success: true };
const review = { model: 'qwen2.5:3b', workloads: ['CHAT' as const],
  benchmark: summarizeLocalBenchmark([sample, sample, sample]),
  completedIndependentMemoryTests: 3, independentlyTestedFreeMemoryBytes: 3*1024*MiB,
  requiredFreeMemoryBytes: 4*1024*MiB, verifiedAtMs: now - 1000,
  operatorApproval: 'I_INDEPENDENTLY_VERIFIED_MODEL_MEMORY_AND_ACCEPT_RISK' as const };
const audit = new NativeCalibrationEvidenceLedger(epoch);
assert.equal(audit.verify(), true);
assert.equal(audit.active('qwen2.5:3b'), false);
const {profile, receipt} = audit.recordAcceptedReview(review, now);
assert.equal(receipt.event, 'REVIEW_ACCEPTED');
assert.equal(receipt.reviewDigest.length, 64);
assert.equal(audit.active(profile.model), true);
assert.equal(audit.verify(), true);
const original = audit.snapshot();
assert.equal(verifyCalibrationReceipts(original), true);
const altered = original.map(r => ({...r}));
altered[0].requiredFreeMemoryBytes++;
assert.equal(verifyCalibrationReceipts(altered), false);
altered[0].requiredFreeMemoryBytes--;
altered[0].previousHash = 'f'.repeat(64);
assert.equal(verifyCalibrationReceipts(altered), false);
const revocation = audit.revoke(profile, now+1);
assert.equal(revocation.sequence, 2);
assert.equal(revocation.previousHash, receipt.hash);
assert.equal(audit.active(profile.model), false);
assert.equal(audit.verify(), true);
const acceptedHead = audit.headHash();
assert.throws(() => audit.recordAcceptedReview({...review, operatorApproval:'AUTOMATED' as typeof review.operatorApproval},now+2), /REVIEW_INVALID/);
assert.equal(audit.headHash(), acceptedHead, 'rejected reviews cannot mutate audit');
assert.equal(audit.snapshot().length, 2);
assert.ok(!JSON.stringify(audit.snapshot()).includes('operatorApproval'));
// --- ordering: a reordered export is rejected even though every hash is individually intact ---
const reordered = [original[0], audit.snapshot()[1]].reverse().map(r => ({...r}));
assert.equal(verifyCalibrationReceipts(reordered), false, 'reordered receipts must not verify');

// --- snapshot is a copy: mutating it cannot damage the ledger ---
const copy = audit.snapshot() as CalibrationReceipt[];
copy[0].model = 'tampered:model';
copy.push(copy[0]);
assert.equal(audit.verify(), true, 'snapshot mutation must not reach ledger state');
assert.equal(audit.snapshot().length, 2);
assert.equal(audit.snapshot()[0].model, 'qwen2.5:3b');

// --- back-dated receipts are refused at append time ---
const backdate = new NativeCalibrationEvidenceLedger(epoch);
const backdated = backdate.recordAcceptedReview(review, now).profile;
assert.throws(() => backdate.revoke(backdated, now - 1), /EVIDENCE_INVALID/);
assert.equal(backdate.snapshot().length, 1);

// --- separation between profiles: revoking one model leaves the other active ---
const multi = new NativeCalibrationEvidenceLedger(epoch);
const first = multi.recordAcceptedReview(review, now).profile;
const secondReview = {...review, model: 'llama3.2:1b'};
const second = multi.recordAcceptedReview(secondReview, now + 1).profile;
multi.revoke(first, now + 2);
assert.equal(multi.active('qwen2.5:3b'), false);
assert.equal(multi.active('llama3.2:1b'), true);
assert.deepEqual(multi.activeProfiles([first, second]).map(p => p.model), ['llama3.2:1b']);
assert.equal(multi.lastRevocationMs('qwen2.5:3b'), now + 2);
assert.equal(multi.lastRevocationMs('llama3.2:1b'), null);
assert.equal(multi.verify(), true);

// --- bounded at 128 receipts ---
const bounded = new NativeCalibrationEvidenceLedger(epoch);
for (let i = 0; i < 64; i += 1) {
  const at = now + i;
  const accepted = bounded.recordAcceptedReview({...review, verifiedAtMs: at - 1000}, at).profile;
  bounded.revoke(accepted, at);
}
assert.equal(bounded.snapshot().length, 128);
assert.equal(bounded.verify(), true);
assert.throws(() => bounded.recordAcceptedReview({...review, verifiedAtMs: now + 64000}, now + 64000), /EVIDENCE_INVALID/);
assert.equal(bounded.snapshot().length, 128, '129th receipt must not be stored');

// --- trusted seam: acceptance is recorded, and a stale dossier cannot resurrect a revoked model ---
const seamLedger = new NativeCalibrationEvidenceLedger(epoch);
const seamOpts = {
  nowMs: now, timeoutMs: 1000,
  hardware: () => ({totalMemoryBytes: 12*1024*MiB, freeMemoryBytes: 6*1024*MiB, logicalCpuCount: 8}),
  transport: (async (url: RequestInfo | URL) => String(url).endsWith('/api/tags')
    ? Response.json({models: [{name: 'qwen2.5:3b'}]})
    : Response.json({done: true})) as typeof fetch,
};
const seamService = createReviewedNativeChatService(review, {...seamOpts, evidence: seamLedger});
seamService.stop();
assert.equal(seamLedger.snapshot().length, 1);
assert.equal(seamLedger.snapshot()[0].event, 'REVIEW_ACCEPTED');
assert.equal(seamLedger.active('qwen2.5:3b'), true);
seamLedger.revoke(seamLedger.activeProfiles([profile])[0], now + 1);
assert.equal(seamLedger.active('qwen2.5:3b'), false);
assert.throws(() => createReviewedNativeChatService(review, {...seamOpts, nowMs: now + 2, evidence: seamLedger}),
  /PROFILE_REVOKED/, 'a dossier older than the revocation must be refused');
assert.equal(seamLedger.snapshot().length, 2, 'refused construction must not append a receipt');

console.log(JSON.stringify({stage:'M-2.02i',auditChain:'pass',revocation:'pass',
  ordering:'pass',profileSeparation:'pass',receiptLimit:128,snapshotIsolation:'pass',
  staleDossierAfterRevocationDenied:true,
  unauthorizedApprovalDenied:true,durableStorage:false,authenticatedOperator:false,
  // Scope note, not a capability claim: the runtime gate is exercised by
  // mio-runtime-revocation-check.ts (M-2.02j), not by this stage.
  runningServiceGateCoveredHere:false}));
