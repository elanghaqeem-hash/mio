# PRV-11.04m — CORE emergency stop bridge

CI 44692539893 verified 35 journal cases and 15 native/recovery diagnostic stages including the storage contract. Overall Node identity failure, directory fsync EPERM and 16 npm vulnerabilities remain. New Node-side composition binds the existing CORE EmergencyStop abort callback to both incident registry and storage coordinator. Binding during active STOP latches immediately; reset does not reopen a stopped instance; disposal stops both services and unregisters callback. Regression checks these boundaries; CI pending. This explicitly composed diagnostic bridge is not automatically wired into Electron main or production, does not interrupt an in-flight storage call, and does not provide durable storage or an independent generation anchor. Keep CHECKPOINT_DURABILITY_UNSUPPORTED_WINDOWS. Next: separate safe runtime/model-router work from blocked Windows write admission; remediate dependencies and define trusted persistence separately. No deployment.

## Status update — the three carried findings

The sentence "Overall Node identity failure, directory fsync EPERM and 16 npm vulnerabilities remain" records CI 44692539893 as it stood. All three have moved; see `MIO-PRV-11.04-PRODUCTION-ADMISSION.md` for the measurements.

- **Node identity failure** — closed in PRV-11.03i. `dev` was being compared when `lstat` reports it as `0` on windows-latest; the file index was identical throughout.
- **Directory fsync EPERM** — closed in PRV-11.04n. An access-mode fault, not a platform limit: `FlushFileBuffers` needs a write-access handle, for a plain file as much as for a directory.
- **npm vulnerabilities** — PRV-11.04o took 21 (the count had grown from 16) down to 6 moderate, clearing every critical and high. The remainder sit in the packaging tool, not in shipped runtime code.

The "Next" line above is also partly spent: dependency remediation is done as far as it can go without an upstream `electron-builder` change, and the runtime/model-router work was separated from blocked Windows write admission across M-2.02i, M-2.02j and PRV-11.04n.

What this document says about its own bridge is unchanged. The composed diagnostic bridge is still not wired into Electron main or production, still does not interrupt an in-flight storage call, and still provides neither durable storage nor an independent generation anchor. `CHECKPOINT_DURABILITY_UNSUPPORTED_WINDOWS` stands, trusted persistence remains undefined, and there is no deployment.
