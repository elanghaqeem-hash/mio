# M-2.02j — Runtime Calibration Revocation

## What changed

M-2.02i recorded revocations and withheld a revoked model from the *next construction* of a trusted chat service, but a service constructed earlier kept the profile it had captured. Revocation therefore had no effect on a session already running — the gap recorded in the M-2.02i boundary table.

`NativeDesktopChatService` now accepts an optional `authorizeCalibration` predicate as its fifth constructor argument. When present it is consulted **before every turn**, ahead of the hardware admission check and before any transport use, and a denial returns `MIO_CALIBRATION_PROFILE_REVOKED` without reaching the local endpoint. `createReviewedNativeChatService` supplies that predicate — bound to `ledger.active(model)` — whenever an `evidence` ledger is passed. Without a ledger no gate is installed and the seam behaves exactly as in M-2.02h.

The standard desktop chat path constructs the service with neither calibrated profiles nor a gate, so it is untouched. No renderer or preload surface is added and nothing activates automatically.

## Fail-closed rules

- A gate that throws denies the turn. A ledger that cannot be consulted is not permission.
- A gate returning anything other than the boolean `true` denies the turn.
- `stop()` still takes precedence: a stopped service reports `MIO_DESKTOP_NATIVE_STOPPED`.
- A denial is not an emergency stop. `inspect().stopped` stays false and the operator may still call `stop()`.

## Where revocation now takes effect

| Layer | Effect of a revocation | Enforced |
| :--- | :--- | :--- |
| Ledger status | `active(model)` false, `lastRevocationMs(model)` set, per model only | Yes |
| Router profile selection | `activeProfiles` withholds the model from the next selection | Yes, when the helper is used |
| Next service construction | a dossier reviewed at or before the revocation is refused | Yes, with `evidence` |
| **Next turn of a running service** | **denied before any local request** | **Yes, with `evidence`** |
| Turn already in flight | not interrupted | No — call `stop()` |

A fresh operator review timestamped after the revocation restores the same running service, because `active(model)` reflects the latest recorded event. That is a new authorization, not a bypass: it still passes `reviewLocalCalibration` and is itself appended as a receipt.

## Tests

`scripts/benchmarks/mio-runtime-revocation-check.ts`, in Mio CI, drives a simulated loopback endpoint and counts inference turns so a denied turn is provably silent. It covers a successful turn, denial after revocation with no endpoint contact, restoration after a fresh review, precedence of `stop()`, a throwing gate, a non-boolean gate result, the ungated standard path, and the ungated seam.

## Not proven

No real Ollama model, no authenticated operator identity, no durable evidence, no recovery after process restart. The ledger remains in memory, so every receipt and every revocation is lost on exit and a restarted service starts with no revocation history — durable evidence depends on Windows checkpoint durability, which is still blocked by `CHECKPOINT_DURABILITY_UNSUPPORTED_WINDOWS`. Keep PR #565 unmerged and Windows production mutation checks fail-closed.
