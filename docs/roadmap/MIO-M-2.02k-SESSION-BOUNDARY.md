# M-2.02k — Calibration evidence session boundary

M-2.02i records calibration approvals and revocations as hash-linked receipts. M-2.02j makes a revocation reach a chat service that already captured its profile. Both hold **inside one process**. This stage closes what happens at the edge of a process.

## The hazard

An operator dossier stays valid for up to 30 days: `reviewLocalCalibration` enforces `MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000`. The evidence ledger is in-memory and dies with the process.

Those two lifetimes differ, and the gap was exploitable:

1. Session one — the operator approves dossier `D` and a turn serves normally.
2. The operator revokes the profile. `lastRevocationMs` now answers for it and the next turn is denied.
3. The process restarts. The ledger is gone.
4. Session two — the same dossier `D` is supplied again. The fresh ledger returns `null` from `lastRevocationMs`, because it genuinely never saw the revocation, and `D` is still inside its 30-day window. **The revoked profile is accepted again.**

Nothing in M-2.02i or M-2.02j prevented step 4. The revocation was never durable, and the dossier outlived the only record that it had been withdrawn.

## The guard

The ledger now declares when it began witnessing events:

```ts
readonly epochMs: number;
constructor(epochMs: number = Date.now()) { ... }
```

`recordAcceptedReview` refuses any dossier signed off before that epoch, with `MIO_CALIBRATION_EVIDENCE_PREDATES_LEDGER`. The reasoning is narrow and checkable: a ledger can only speak for revocations it saw itself, so a dossier predating it carries revocation history the ledger cannot evaluate. Rather than guess, it fails closed and the operator reviews again in the current session.

Re-review is the intended path out, and it is a new authorization rather than a bypass: it still passes `reviewLocalCalibration` and is itself appended as a receipt.

`createReviewedNativeChatService` gains `requireEvidence`. An evidence-requiring caller that supplies no ledger is refused with `MIO_CALIBRATION_EVIDENCE_REQUIRED` instead of silently falling through to the ungated path. The factory also rejects a ledger whose chain no longer verifies, because such a ledger cannot answer whether the model was revoked.

## Coverage

`scripts/benchmarks/mio-calibration-session-boundary-check.ts` is registered in `ci.yml` and covers the four conditions required of an evidence-bearing path — missing, expired, corrupt, revoked — plus the session boundary itself:

| Condition | Expected |
| :--- | :--- |
| revoked in session one, replayed in session two | `EVIDENCE_PREDATES_LEDGER` |
| refused dossier | leaves no receipt, runs no turn |
| fresh review inside session two | accepted, one receipt |
| `requireEvidence` with no ledger | `EVIDENCE_REQUIRED` |
| dossier beyond 30 days | `REVIEW_INVALID` |
| ledger failing verification | `EVIDENCE_INVALID` |
| invalid epoch (`0`, `-1`, `1.5`, `NaN`) | `EVIDENCE_INVALID` |
| standard path, no ledger, no requirement | ungated, still works |

The test asserts that the dossier replayed in session two is *still valid on its own terms* (`assert.doesNotThrow(() => reviewLocalCalibration(staleDossier, ...))`) before asserting that the factory refuses it. Without that, a dossier rejected merely for age would have made the boundary assertion pass for the wrong reason.

The guard was mutation-tested: with the `epochMs` comparison removed, the suite fails on `a dossier older than the ledger must be refused` and exits 1. It is not a vacuous assertion.

## What this does not establish

A fresh ledger here stands in for a fresh process. That is a simulation, and the evidence line says so:

```json
{"stage":"M-2.02k", ... ,"durableEvidence":false,"revocationSurvivesRestart":false,
 "authenticatedOperator":false,"crossProcessEvidenceVerified":false}
```

This stage makes a stale dossier **fail closed**; it does not make revocation survive a restart. That still needs trusted persistence with an independent anchor, which PRV-11.04 gates and which remains **NO-GO** on Windows. Operator identity is still an assertion, not an attestation. No real-process restart was exercised, and the standard desktop chat path still activates no calibration profile and passes neither option.
