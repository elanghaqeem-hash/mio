# MIO PRV-11.03i — Windows Journal File Identity Hardening

This increment hardens the non-production Windows journal prototype against opening unexpected files. Both read and append now reject symbolic links and nonregular files, apply no-follow where available, and check file identity before and after access. POSIX platforms also compare inode/device identity. Tests verify directories and symlinks are denied, while a regular preprovisioned journal remains readable and writable.

## Measured cause of the durability-probe identity failure

The "Held file identity and pathname replacement diagnosis" step of MIO Windows Durability Probe failed on Node 22.16.0 with `pathname/handle identity unavailable or inconsistent`. The diagnosis now prints the compared values before asserting, and run 52324274835 on commit `365dae6d` recorded:

```json
{"node":"v22.16.0","tmpdirRoot":"C:\\",
 "lstatDev":"0","lstatIno":"6192449489040808",
 "fstatDev":"1888613853","fstatIno":"6192449489040808",
 "otherDev":"0","otherIno":"1125899908249002"}
```

The file index is present and identical on both sides. Only `st_dev` differs: path-based stat reports 0 while `fstat` on an open handle reports a real device id. The same probe on Windows 11 with Node 26.13.0 reports `3188030720` from both, so this is a runtime difference, not a filesystem or identity fault.

Mandatory `dev` equality therefore had two effects on Node 22. It rejected two stats of the same file, and it made every `!sameFile(held, lstat(path))` comparison true regardless of the facts, so the `replacement not detected` assertion could not fail on that runtime. `scripts/benchmarks/windows-file-identity.mjs` now requires a non-zero, matching file index and compares a device id only when both sides expose one; `scripts/benchmarks/windows-file-identity-check.mjs` pins that behaviour with synthetic identities on every platform. Assertions were not relaxed: the replacement check became effective rather than vacuous.

**Remaining limit:** while a device id is unavailable, two files on different volumes sharing a file index are indistinguishable by this predicate. Every caller compares files inside one temporary directory, so a single volume is involved; `crossVolumeIdentityVerified` stays false and reusing the predicate across volumes requires a handle-based device id on both sides.

## Security limitations

Windows Node file identifiers differ across handle and path stat APIs, as measured above. On Windows, the added checks are best-effort validation; they do **not** close every possible race where a malicious local process replaces a pathname between operations. The appropriate remedy is a reviewed native Windows file-handle implementation with stable file IDs and controlled share flags, together with trusted provisioning and ACL enforcement. The code deliberately does not mark physical durability or runtime activation as verified.

Existing `CHECKPOINT_DURABILITY_UNSUPPORTED_WINDOWS` behavior remains unchanged. This is NOT a production backend, not power-loss evidence, and not a Windows 3D runtime enablement. No deployment.
