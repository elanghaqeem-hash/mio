# Symlink refusal on read paths where O_NOFOLLOW does not exist

Enabling Windows Developer Mode let four previously dead suites run. Three passed. The fourth, `runNodeFileCheckpointStorageTests`, reported `symlink followed` — not an environment error but its own assertion, and the defect it names is real.

## The defect

`NodeFileCheckpointStorage.read` refused symlinks with a single mechanism:

```ts
const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
...
handle = fs.openSync(filename, fs.constants.O_RDONLY | O_NOFOLLOW);
```

`fs.constants.O_NOFOLLOW` is `undefined` on Windows, so `?? 0` degrades the flag to a no-op and the open follows links. The read path therefore had **no symlink protection at all on Windows**.

Demonstrated on Windows 11 with Node 22.16.0: with a symlink planted in place of a checkpoint record, `read('project_A')` returned the contents of a file outside the checkpoint directory.

```
lstat says symlink : true
read() returned    : "CONTENTS OUTSIDE THE CHECKPOINT DIRECTORY"
atomicWrite threw  : CHECKPOINT_STORAGE_TARGET_UNSAFE
```

`atomicWrite` was never affected. It checks `lstat(...).isSymbolicLink()` before replacing the file, which is platform-independent, and refused correctly throughout.

## Why it was never seen

Two layers hid it, and both had to be removed first.

On Linux, where CI runs the suite, `O_NOFOLLOW` exists and works, so the assertion passed for a reason that does not hold on Windows. On Windows the suite never reached the assertion: creating the test's symlink needs `SeCreateSymbolicLinkPrivilege`, so it threw `EPERM` first — and before the runner was made resilient, that exception also ended the whole run at suite 44 of 280. The suite was the 67th.

The repo's own test was correct and specific. Nothing was wrong with it; it simply never executed anywhere that could fail.

## The fix

`read` now checks the path with `lstat` before opening, as `atomicWrite` already did, and keeps `O_NOFOLLOW` on the open:

```ts
let link: fs.Stats | undefined;
try { link = fs.lstatSync(filename); }
catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
if (link && (link.isSymbolicLink() || !link.isFile())) fail('CHECKPOINT_STORAGE_TARGET_UNSAFE');
```

This is not equivalent to `O_NOFOLLOW`. A check followed by an open leaves a window in which the path can change, which the flag closes atomically; on POSIX the flag still carries that guarantee, and on Windows the check is strictly better than the nothing that was there before. The checkpoint directory is created `0o700`, which narrows but does not eliminate the window. Claiming otherwise would overstate it.

### The same pattern elsewhere

Every `O_NOFOLLOW` use in the repository was audited. The flag degrades identically in all of them, but most opens are also `O_CREAT | O_EXCL`, which refuses any existing path including a symlink, and two prototypes already `lstat` before and after opening:

| Site | Status |
| :--- | :--- |
| `NodeFileCheckpointStorage.read` | **was vulnerable** — fixed |
| `TrustedCubeArtifactInspector` artifact open | **was vulnerable** — fixed |
| `NodeFileCheckpointStorage` temp write | safe: `O_CREAT \| O_EXCL` |
| `TrustedCubeSceneAdapter` write | safe: `O_CREAT \| O_EXCL` |
| `WindowsCheckpointJournalPrototype` | safe: `lstat` before and after the open |
| `WindowsJournalWriterPrototype` | safe: `lstat` on folder and journal, `O_EXCL` lock |

`TrustedCubeArtifactInspector` had the identical gap: `safeDirectory` validates the directories but the artifact file was opened with the degraded flag and no `lstat`. Its suite is one of the five blocked by the Windows durability gate, so the gap was unobserved there too. It now throws `TRUSTED_3D_PATH_UNSAFE`.

## Regression

`scripts/benchmarks/mio-checkpoint-symlink-refusal-check.ts` states the property directly, so neither platform can satisfy it for the wrong reason. Where symlinks cannot be created at all it reports `NOT EXECUTED` rather than passing. Registered in `Mio CI` and in `MIO Windows Durability Probe`.

Mutation test: removing the new guard in `read` fails the check on `read must refuse a symlinked record` and `read must not return content from outside the directory`, exit 1.

```json
{"diagnosis":"checkpoint-symlink-refusal","platform":"win32","node":"v22.16.0",
 "symlinkCapable":true,"noFollowAvailable":false,"readRefused":true,
 "writeRefused":true,"contentLeaked":false}
```

## Suite result after the fix

Windows 11, Node 22.16.0, Developer Mode on:

```
TOTAL VALIDATION: 1855/1855
SUITES: 275 completed, 5 threw, 280 registered
```

All five remaining are the Windows durability gate, which must stay closed while PRV-11.04 is NO-GO. No environmental failures and no defects remain.
