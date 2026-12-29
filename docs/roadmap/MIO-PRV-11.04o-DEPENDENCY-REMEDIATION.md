# PRV-11.04o — Dependency remediation

PRV-11.04m listed dependency remediation as the next step and recorded 16 npm vulnerabilities. The count had grown to 21 (8 moderate, 9 high, 4 critical).

## Result

**21 → 6**, all remaining at moderate. Every critical and every high is closed.

| | before | after |
| :--- | ---: | ---: |
| critical | 4 | 0 |
| high | 9 | 0 |
| moderate | 8 | 6 |

## Scope of exposure

Every advisory sits in the `devDependencies` tree: `electron`, `electron-builder`, `vite`, `concurrently` and their transitives. The runtime dependencies — `react`, `react-dom`, `three`, `lucide-react`, `@types/three` — carry none, so no shipped web bundle code was affected.

Two qualifications. The Electron advisories matter for the packaged desktop application, because `electron-builder` bundles the Electron binary into the build. The build-tool advisories matter for build-machine integrity, not for an installed app.

## What closed the criticals and highs

`npm audit fix` without `--force`, which stays inside the declared semver ranges. It changed 57 packages, added 11 and removed 3, and upgraded `electron-builder` from 26.15.3 to 26.18.1. That cleared all four criticals (`shell-quote` command injection, `cross-spawn` injection on Windows, `launch-editor` via `vite`, `concurrently`) and eight of nine highs (`axios`, `brace-expansion`, `electron`, `follow-redirects`, `http-cache-semantics`, `joi`, `source-map-js`, `undici`).

The ninth high, `tar`, needed an override: `app-builder-lib` declares `tar@^7.5.7` while the fix is `>=8.0.2`, so no in-range upgrade existed. `overrides` pins `tar@^8.2.3`.

One moderate, `semver`, was a single `app-builder-lib` instance at 7.7.4 against a fix at `>=7.8.6`. A nested override raises only that instance; a top-level `semver` override would have forced the 5.x and 6.x instances held by other packages.

```json
"overrides": {
  "tar": "^8.2.3",
  "app-builder-lib": { "semver": "^7.8.6" }
}
```

### Both overrides are verified against the real packager

`tar` 7 → 8 crosses a major boundary inside the code that extracts the Electron release archive, so it was validated by running `npm run pack:win` rather than by reasoning. The log shows `downloaded electron zip extracted successfully`, and the run produced `release/win-unpacked/Mio V2.exe` at 236.4 MB, exit code 0.

## What remains open, and why

All six remaining advisories trace to **one root package**: `minimatch`, with two moderate denial-of-service reports (globparts amplification, and `minimatch.escape()` output mismatch). The other five entries — `@electron/universal`, `app-builder-lib`, `dmg-builder`, `electron-builder`, `electron-builder-squirrel-windows` — are its parent chain, not separate defects.

Two remedies were considered and rejected on evidence:

1. **npm's own suggestion** is `electron-builder@25.1.0`, flagged `isSemVerMajor`. That is a *downgrade* from 26.18.1, trading two build-time DoS reports for a year of unreceived packaging fixes in the tool that builds the Windows installer. Rejected.
2. **Overriding `minimatch` to `>=11.0.8`** was attempted. The vulnerable instances are `@electron/universal`'s 9.0.9 and `app-builder-lib`'s 10.2.6, while 3.1.5 (under `@electron/asar`, `dir-compare` and `glob@7`) and 5.1.9 (under `filelist`) are outside the advisory range and must stay. A nested override on `@electron/universal` cascaded into its `dir-compare` child, which needs the 3.x API, leaving `npm ls` reporting `invalid` entries for both `dir-compare` and `@electron/universal` **and** the six advisories still open. Reverted; the tree was rebuilt from a clean `node_modules` and reports no invalid entries.

Closing these two requires `electron-builder` to update its own `minimatch` dependency upstream, or a verified replacement for `@electron/universal`'s `dir-compare` usage. Neither is attempted here.

## Residual risk statement

The two open advisories are denial of service reachable by feeding hostile glob patterns to the packaging tool on a build machine. They are not remote code execution, they are not reachable from the shipped application at runtime, and they do not affect the web bundle. They are recorded as accepted-for-now rather than fixed, and must be re-checked whenever `electron-builder` is upgraded.

No gate changed. `CHECKPOINT_DURABILITY_UNSUPPORTED_WINDOWS` stands and the PRV-11.04 production admission verdict stays **NO-GO**. Dependency remediation was one of several blockers; power-loss durability, the native Win32 handle path, the full crash matrix, authenticated operator identity and durable evidence storage all remain open. No deployment.
