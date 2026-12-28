# M-2.02i — Calibration Evidence Boundary

This stage introduces `NativeCalibrationEvidenceLedger` for **trusted Electron main process only**. The ledger records a bounded SHA-256-linked sequence of accepted human-reviewed calibrations and revocations. It can verify whether an exported sequence is internally consistent. It **does not** authenticate an operator, provide a digital signature, persist to disk, anchor an independently trusted head hash, or survive an unexpected power failure. Neither a model answer nor an arbitrary renderer IPC payload can be accepted as authorization. The prior `reviewLocalCalibration` approval check remains mandatory for each acceptance.

No prompts, answers, passwords, file paths or personal identifiers are recorded in the ledger. The approval receipt stores model, RAM bound, timestamp, hashed canonical evidence fields, previous digest and current digest. Revocation blocks `active(model)` but does not stop any already-running service automatically. No UI binding, automatic startup activation, cloud fallback or production profile promotion is introduced.

## Where revocation actually takes effect

`PROFILE_REVOKED` is **not** a single global kill switch. Three distinct layers must be read separately, and only the first two are enforced by code in this stage.

| Layer | What a revocation does | Enforced |
| :--- | :--- | :--- |
| Ledger status | `active(model)` turns false; `lastRevocationMs(model)` returns the revocation timestamp. Per model only — revoking one model leaves every other profile active. | Yes |
| Router profile selection | `activeProfiles(profiles)` withholds revoked models from the list handed to the adaptive router. A caller that skips this helper and passes raw profiles is **not** protected. | Yes, when the helper is used |
| Already-running service | `NativeDesktopChatService` captures `calibratedModels` in its constructor as a readonly field. At this stage a revocation recorded afterwards cannot reach that instance; the operator must call `service.stop()`. **Closed in M-2.02j**, which re-checks the ledger before every turn — see `MIO-M-2.02j-RUNTIME-REVOCATION.md`. | No at this stage |

`createReviewedNativeChatService` accepts an optional in-memory `evidence` ledger. When supplied, the acceptance is recorded as a receipt and a dossier whose `verifiedAtMs` is at or before the latest revocation is refused with `MIO_CALIBRATION_PROFILE_REVOKED`, so a stale dossier cannot resurrect a revoked profile. A dossier reviewed *after* the revocation is a new operator authorization and is accepted. Without `evidence` the seam behaves exactly as in M-2.02h, so the standard desktop chat path is unchanged.

Raw receipt insertion is private to the ledger: `REVIEW_ACCEPTED` can only be produced through `recordAcceptedReview`, which calls `reviewLocalCalibration` and therefore keeps the M-2.02h approval gate mandatory. Receipt timestamps must be non-decreasing, at append time and in `verifyCalibrationReceipts`, so a back-dated or reordered sequence fails verification.

## Detection limits

Verification proves only that an exported sequence is **internally** consistent. Without an independently trusted external anchor for the head hash, a caller holding the ledger can discard it and rebuild a shorter but internally valid chain, and nothing distinguishes the rebuilt chain from the original. The 128-receipt bound is a memory bound, not a retention guarantee. The ledger is in-memory: process exit erases it.

Run `node --import tsx scripts/benchmarks/mio-calibration-evidence-check.ts` from a dependency-installed repository. The test uses synthetic evidence only; it checks hash linkage, content tampering, reordering, back-dating, snapshot isolation, the 128-receipt bound, per-model separation, revocation, refusal of a stale dossier after revocation, and non-mutation after a rejected approval. It does **not** test durability, operator authentication, or any real model. Production readiness additionally needs authenticated operator authorization, protected durable evidence with independent hash anchoring, recovery/rollback tests, real Windows/Ollama acceptance and a fix for `CHECKPOINT_DURABILITY_UNSUPPORTED_WINDOWS`. Do not merge while this gate fails.
