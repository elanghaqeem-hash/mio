/** Trusted-main-only opt-in factory. Never expose dossiers through renderer IPC. */
import { NativeDesktopChatService } from './nativeLocalChat';
import { readNativeHardwareSnapshot, type LocalHardwareSnapshot } from './nativeHardwareAdmission';
import { reviewLocalCalibration, type LocalCalibrationReview } from '../../src/intelligence/model/MioLocalCalibrationGovernance';
import type { NativeCalibrationEvidenceLedger } from './nativeCalibrationEvidence';
/** Explicitly supply a reviewed dossier; no default activation or persistence.
 * `evidence` is optional and in-memory only: when supplied the acceptance is recorded as an
 * M-2.02i receipt and a model revoked in that ledger is withheld from this construction.
 * A service constructed earlier keeps its profile; revocation does not stop it.
 */
export function createReviewedNativeChatService(
 review:LocalCalibrationReview,
 opts?:{transport?:typeof fetch;timeoutMs?:number;hardware?:()=>LocalHardwareSnapshot;nowMs?:number;
  evidence?:NativeCalibrationEvidenceLedger}
):NativeDesktopChatService {
 const nowMs=opts?.nowMs??Date.now();
 const validated=reviewLocalCalibration(review,nowMs);
 const ledger=opts?.evidence;
 if(ledger){
  // A dossier signed off before the latest revocation cannot resurrect that profile.
  const revokedAtMs=ledger.lastRevocationMs(validated.model);
  if(revokedAtMs!==null&&review.verifiedAtMs<=revokedAtMs)throw Error('MIO_CALIBRATION_PROFILE_REVOKED');
  ledger.recordAcceptedReview(review,nowMs);
 }
 return new NativeDesktopChatService(opts?.transport??fetch,opts?.timeoutMs??120000,
  opts?.hardware??readNativeHardwareSnapshot,[validated]);
}
