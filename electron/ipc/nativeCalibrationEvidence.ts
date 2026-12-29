/** M-2.02i: in-process, hash-linked receipts. NOT authenticated or durable storage.
 * No prompt/output, secrets, paths, device identifiers or reviewer PII are retained.
 */
import { createHash } from 'node:crypto';
import { reviewLocalCalibration, type LocalCalibrationReview } from '../../src/intelligence/model/MioLocalCalibrationGovernance';
import type { CalibratedLocalModel } from '../../src/intelligence/model/MioAdaptiveLocalModelSelection';

export type CalibrationAuditEvent = 'REVIEW_ACCEPTED' | 'PROFILE_REVOKED';
export interface CalibrationReceipt {
  schemaVersion: 1;
  sequence: number;
  event: CalibrationAuditEvent;
  model: string;
  requiredFreeMemoryBytes: number;
  timestampMs: number;
  reviewDigest: string;
  previousHash: string;
  hash: string;
}
const ZERO = '0'.repeat(64);
const HEX = /^[a-f0-9]{64}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,119}$/;
const MAX_RECEIPTS = 128;
function digest(text: string): string { return createHash('sha256').update(text, 'utf8').digest('hex'); }
function payload(r: Omit<CalibrationReceipt, 'hash'>): string {
  return JSON.stringify([r.schemaVersion, r.sequence, r.event, r.model,
    r.requiredFreeMemoryBytes, r.timestampMs, r.reviewDigest, r.previousHash]);
}
export function verifyCalibrationReceipts(receipts: readonly CalibrationReceipt[]): boolean {
  if (!Array.isArray(receipts) || receipts.length > MAX_RECEIPTS) return false;
  let prior = ZERO;
  let priorTimestampMs = 0;
  for (const [index, r] of receipts.entries()) {
    if (!r || Object.keys(r).length !== 9 || r.schemaVersion !== 1 ||
      r.sequence !== index + 1 || !['REVIEW_ACCEPTED', 'PROFILE_REVOKED'].includes(r.event) ||
      typeof r.model !== 'string' || !MODEL.test(r.model) ||
      !Number.isSafeInteger(r.requiredFreeMemoryBytes) || r.requiredFreeMemoryBytes < 1 ||
      !Number.isSafeInteger(r.timestampMs) || r.timestampMs < 1 ||
      r.timestampMs < priorTimestampMs ||
      typeof r.reviewDigest !== 'string' || !HEX.test(r.reviewDigest) ||
      r.previousHash !== prior || typeof r.hash !== 'string' ||
      r.hash !== digest(payload(r))) return false;
    prior = r.hash;
    priorTimestampMs = r.timestampMs;
  }
  return true;
}
/** A trusted-main-only audit log. A saved/anchored head hash is needed for tamper evidence across restarts. */
export class NativeCalibrationEvidenceLedger {
  private readonly entries: CalibrationReceipt[] = [];
  /** M-2.02k: when this ledger began witnessing events. Because the ledger is in-memory and
   * does not survive a restart, it can only speak for revocations it saw itself.
   */
  readonly epochMs: number;
  constructor(epochMs: number = Date.now()) {
    if (!Number.isSafeInteger(epochMs) || epochMs < 1) throw Error('MIO_CALIBRATION_EVIDENCE_INVALID');
    this.epochMs = epochMs;
  }
  /** Internal only: a raw entry is never a substitute for `reviewLocalCalibration`. */
  private append(event: CalibrationAuditEvent, profile: CalibratedLocalModel,
         timestampMs: number, reviewDigest: string): CalibrationReceipt {
    if (this.entries.length >= MAX_RECEIPTS || !this.verify() ||
      !['REVIEW_ACCEPTED', 'PROFILE_REVOKED'].includes(event) ||
      profile?.calibration !== 'USER_VERIFIED' || !MODEL.test(profile.model) ||
      !Number.isSafeInteger(profile.requiredFreeMemoryBytes) || profile.requiredFreeMemoryBytes < 1 ||
      !Number.isSafeInteger(timestampMs) || timestampMs < 1 ||
      timestampMs < (this.entries.at(-1)?.timestampMs ?? 0) ||
      !HEX.test(reviewDigest)) throw Error('MIO_CALIBRATION_EVIDENCE_INVALID');
    const r: Omit<CalibrationReceipt, 'hash'> = {
      schemaVersion: 1, sequence: this.entries.length + 1, event,
      model: profile.model, requiredFreeMemoryBytes: profile.requiredFreeMemoryBytes,
      timestampMs, reviewDigest, previousHash: this.headHash(),
    };
    const receipt: CalibrationReceipt = Object.freeze({ ...r, hash: digest(payload(r)) });
    this.entries.push(receipt);
    return { ...receipt };
  }
  recordAcceptedReview(review: LocalCalibrationReview, nowMs: number): {
    profile: CalibratedLocalModel; receipt: CalibrationReceipt;
  } {
    const profile = reviewLocalCalibration(review, nowMs);
    // M-2.02k: a dossier signed off before this ledger existed carries revocation history the
    // ledger never witnessed. A review stays valid for up to 30 days while the ledger dies with
    // the process, so accepting one would silently resurrect a profile revoked in an earlier
    // session. Fail closed and require the operator to review again in this session.
    if (review.verifiedAtMs < this.epochMs) throw Error('MIO_CALIBRATION_EVIDENCE_PREDATES_LEDGER');
    // Digest only canonical reviewed, bounded fields; no raw dossier persisted in the ledger.
    const reviewDigest = digest(JSON.stringify([profile.model, profile.workloads,
      profile.requiredFreeMemoryBytes, review.completedIndependentMemoryTests,
      review.independentlyTestedFreeMemoryBytes, review.verifiedAtMs]));
    return { profile, receipt: this.append('REVIEW_ACCEPTED', profile, nowMs, reviewDigest) };
  }
  revoke(profile: CalibratedLocalModel, nowMs: number): CalibrationReceipt {
    return this.append('PROFILE_REVOKED', profile, nowMs, digest('REVOKE:' + profile.model));
  }
  active(model: string): boolean {
    const recent = [...this.entries].reverse().find(r => r.model === model);
    return recent?.event === 'REVIEW_ACCEPTED';
  }
  /** Timestamp of the most recent revocation for a model, or null when never revoked. */
  lastRevocationMs(model: string): number | null {
    const recent = [...this.entries].reverse().find(r => r.model === model && r.event === 'PROFILE_REVOKED');
    return recent?.timestampMs ?? null;
  }
  /** Selection-layer guard: a revoked model is withheld from the next router selection.
   * It does NOT stop a service that already captured the profile; stop that service explicitly.
   */
  activeProfiles(profiles: readonly CalibratedLocalModel[]): CalibratedLocalModel[] {
    if (!Array.isArray(profiles)) throw Error('MIO_CALIBRATION_EVIDENCE_INVALID');
    return profiles.filter(p => p?.calibration === 'USER_VERIFIED' && this.active(p.model));
  }
  headHash(): string { return this.entries.at(-1)?.hash ?? ZERO; }
  snapshot(): readonly CalibrationReceipt[] { return this.entries.map(r => ({ ...r })); }
  verify(): boolean { return verifyCalibrationReceipts(this.entries); }
}
