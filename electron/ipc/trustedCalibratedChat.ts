/** Trusted-main-only opt-in factory. Never expose dossiers through renderer IPC. */
import { NativeDesktopChatService } from './nativeLocalChat';
import { readNativeHardwareSnapshot, type LocalHardwareSnapshot } from './nativeHardwareAdmission';
import { reviewLocalCalibration, type LocalCalibrationReview } from '../../src/intelligence/model/MioLocalCalibrationGovernance';
import type { NativeCalibrationEvidenceLedger } from './nativeCalibrationEvidence';
/** Explicitly supply a reviewed dossier; no default activation or persistence.
 * `evidence` is optional and in-memory only: when supplied the acceptance is recorded as an
 * M-2.02i receipt, a model revoked in that ledger is withheld from this construction, and
 * (M-2.02j) the returned service re-checks that ledger before every turn, so a later
 * revocation denies the next turn instead of only the next construction. A turn already in
 * flight is not interrupted: use `service.stop()` for that.
 */
export function createReviewedNativeChatService(
 review:LocalCalibrationReview,
 opts?:{transport?:typeof fetch;timeoutMs?:number;hardware?:()=>LocalHardwareSnapshot;nowMs?:number;
  evidence?:NativeCalibrationEvidenceLedger;requireEvidence?:boolean}
):NativeDesktopChatService {
 const nowMs=opts?.nowMs??Date.now();
 const validated=reviewLocalCalibration(review,nowMs);
 const ledger=opts?.evidence;
 // M-2.02k: an evidence-requiring caller must not silently fall through to the ungated path
 // when no ledger is supplied. The standard desktop chat path passes neither option.
 if(opts?.requireEvidence===true&&!ledger)throw Error('MIO_CALIBRATION_EVIDENCE_REQUIRED');
 if(ledger){
  // A ledger whose chain no longer verifies cannot answer whether this model was revoked.
  if(!ledger.verify())throw Error('MIO_CALIBRATION_EVIDENCE_INVALID');
  // A dossier signed off before the latest revocation cannot resurrect that profile.
  const revokedAtMs=ledger.lastRevocationMs(validated.model);
  if(revokedAtMs!==null&&review.verifiedAtMs<=revokedAtMs)throw Error('MIO_CALIBRATION_PROFILE_REVOKED');
  // Also fails closed when the dossier predates the ledger's epoch (M-2.02k).
  ledger.recordAcceptedReview(review,nowMs);
 }
 return new NativeDesktopChatService(opts?.transport??fetch,opts?.timeoutMs??120000,
  opts?.hardware??readNativeHardwareSnapshot,[validated],
  ledger?()=>ledger.active(validated.model):undefined);
}
