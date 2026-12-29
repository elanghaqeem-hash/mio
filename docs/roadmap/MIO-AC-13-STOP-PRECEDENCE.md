# AC-13 — STOP precedence over the calibration authorization gate

M-2.02j added an authorization gate consulted before every turn. AC-13 requires that STOP MIO halts active work with no continued work, no late output and no automatic retry. This stage proves how the two interact at that seam.

## Finding: the implementation was already correct

`NativeDesktopChatService.chat` checks `stopped` first, before request validation, the busy check and the gate. A stopped service therefore reports `MIO_DESKTOP_NATIVE_STOPPED` rather than `MIO_CALIBRATION_PROFILE_REVOKED`, and the gate is never consulted. No production code needed changing; what was missing was proof.

That distinction is kept deliberately. STOP is the user's own signal, and masking it behind an authorization error would tell the user the wrong thing about why their work stopped.

## Coverage

`scripts/benchmarks/mio-stop-authorization-precedence-check.ts`, registered in `ci.yml`:

| Assertion | Result |
| :--- | :--- |
| stopped **and** revoked reports STOP, not the authorization error | pass |
| the gate is not consulted after STOP (call count stays 0) | pass |
| an in-flight gated turn ends as `ABORTED` with no text | pass |
| the in-flight turn is cancelled **promptly** | pass |
| the late transport answer reaches no caller | pass |
| the turn slot is released: a later attempt reports STOP, not BUSY | pass |
| repeated attempts contact the endpoint no further | pass |
| STOP is idempotent | pass |
| an authorized, unstopped service still serves | pass |

The endpoint-contact list is asserted by value throughout, so silence is positively established rather than inferred.

## What mutation testing changed about this suite

The first version of this suite asserted only that an interrupted turn returned `MIO_DESKTOP_NATIVE_ABORTED`. Mutation testing showed that assertion was close to worthless:

- Removing `stop()`'s `controller.abort()` loop — so nothing is cancelled at all — **still passed**.
- Removing the post-race `stopped` re-check — **still passed**.
- Removing the race's abort listener — **still passed**.

The reason is that `chat`'s `catch` branch relabels any failure as `ABORTED` whenever `this.stopped` is true. A turn that was never cancelled, and merely failed much later, produced an identical result object. The suite was checking a label, not a behaviour.

The fix was to assert **promptness**: the turn must end while the endpoint is still holding it. With `controller.abort()` removed, that assertion now fails with `took 119950ms` — the turn waited out the full 120-second timeout instead of being cancelled. The abort call is load-bearing and the suite now shows it.

Two honest limits remain, recorded in the evidence line rather than hidden:

- `postRaceRecheckIsolated: false`. The late answer is discarded by the abort race. The post-race `stopped` re-check in `nativeLocalChat.ts` is defence-in-depth against a provider that ignores its signal; removing it alone does not fail this suite, because the provider is constructed inside `chat` and cannot be substituted from a test without changing production code. That change was not made to suit a test.
- Removing the race's abort listener also does not fail the suite, because `MioNativeRouterProvider.generate` checks `signal.aborted` at three points and disposes the orchestrator on abort. The two mechanisms are genuinely redundant here; that is defence-in-depth, not dead code, but this suite pins only the outcome.

## What this does not establish

```json
{"stage":"AC-13/M-2.02j", ... ,"realEndpointVerified":false,
 "durableEvidence":false,"authenticatedOperator":false}
```

The endpoint is simulated. This is evidence about ordering and silence at one seam in one process, not about real Ollama, agent-wide or render-queue STOP coverage, durability, or operator identity. Full AC-13 also requires STOP across agent work, renders and queues through the UI, which is not covered here.
