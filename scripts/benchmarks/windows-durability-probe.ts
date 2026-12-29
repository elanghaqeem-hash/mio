/**
 * PRV-11.03b — Non-destructive Windows persistence capability probe.
 * This does NOT enable Windows checkpoint/creative runtime.
 * Runs exclusively in a newly created temporary directory.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

type ProbeStep = { name: string; pass: boolean; error?: string };
const check = (yes: unknown, reason: string): void => { if (!yes) throw Error(reason); };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mio-win-fs-probe-'));
const steps: ProbeStep[] = [];
let flushAccessMatrix: Record<string, string> | null = null;
function step(name: string, run: () => void): void {
  try { run(); steps.push({ name, pass: true }); }
  catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    steps.push({ name, pass: false, error: reason.slice(0, 240) });
  }
}
function fileFlush(name: string, contents: string): void {
  const descriptor = fs.openSync(path.join(root, name), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
  try { fs.writeFileSync(descriptor, contents); fs.fsyncSync(descriptor); }
  finally { fs.closeSync(descriptor); }
}
try {
  step('exclusive-create-and-file-fsync', () => {
    fileFlush('lock', crypto.randomBytes(16).toString('hex'));
    let collision = false;
    try { fs.openSync(path.join(root, 'lock'), fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600); }
    catch (error) { collision = (error as NodeJS.ErrnoException).code === 'EEXIST'; }
    check(collision, 'exclusive-create allowed duplicate lock');
  });
  step('file-reopen-and-content-integrity', () => {
    const before = fs.readFileSync(path.join(root, 'lock'), 'utf8');
    check(/^[a-f0-9]{32}$/.test(before), 'flushed file was not readable');
  });
  step('atomic-same-volume-rename-after-file-fsync', () => {
    fileFlush('checkpoint.new', 'checkpoint-v1');
    fs.renameSync(path.join(root, 'checkpoint.new'), path.join(root, 'checkpoint.json'));
    check(fs.readFileSync(path.join(root, 'checkpoint.json'), 'utf8') === 'checkpoint-v1', 'renamed file corrupted');
  });
  step('replace-existing-checkpoint-on-same-volume', () => {
    fileFlush('checkpoint.replace', 'checkpoint-v2');
    fs.renameSync(path.join(root, 'checkpoint.replace'), path.join(root, 'checkpoint.json'));
    check(fs.readFileSync(path.join(root, 'checkpoint.json'), 'utf8') === 'checkpoint-v2', 'replacement failed');
  });
  // PRV-11.04n: the historical EPERM here was an access-mode fault, not a platform
  // limit. Windows FlushFileBuffers needs a handle with write access, so an
  // O_RDONLY handle is refused for a directory AND for a plain file alike. Record
  // the matrix as evidence rather than asserting a remembered behaviour.
  step('flush-requires-write-access-handle', () => {
    const tryFlush = (target: string, flag: number): string => {
      let fd: number;
      try { fd = fs.openSync(target, flag); }
      catch (error) { return `open:${(error as NodeJS.ErrnoException).code ?? 'ERROR'}`; }
      try { fs.fsyncSync(fd); return 'ok'; }
      catch (error) { return `fsync:${(error as NodeJS.ErrnoException).code ?? 'ERROR'}`; }
      finally { fs.closeSync(fd); }
    };
    flushAccessMatrix = {
      directoryReadOnly: tryFlush(root, fs.constants.O_RDONLY),
      directoryReadWrite: tryFlush(root, fs.constants.O_RDWR),
      fileReadOnly: tryFlush(path.join(root, 'checkpoint.json'), fs.constants.O_RDONLY),
      fileReadWrite: tryFlush(path.join(root, 'checkpoint.json'), fs.constants.O_RDWR),
    };
    check(flushAccessMatrix.directoryReadWrite === 'ok', 'directory flush refused a write-access handle');
    check(flushAccessMatrix.fileReadWrite === 'ok', 'file flush refused a write-access handle');
  });
  // A write-access handle makes the publication barrier executable, and since
  // PRV-11.04n this step is required. Reaching it is NOT proof of durability:
  // FlushFileBuffers returning success says nothing about power-loss behaviour on
  // the target storage, and the production admission gate stays closed.
  step('directory-open-and-fsync-publication', () => {
    const fd = fs.openSync(root, fs.constants.O_RDWR);
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
const STEP_NAMES = [
  'exclusive-create-and-file-fsync',
  'file-reopen-and-content-integrity',
  'atomic-same-volume-rename-after-file-fsync',
  'replace-existing-checkpoint-on-same-volume',
  'flush-requires-write-access-handle',
  // Required since PRV-11.04n: reached on windows-latest with Node 22.16.0 (CI run
  // 52331390810) and on Windows 11 with Node 26.13.0. Reaching the barrier is a
  // file-primitive result only; it is NOT power-loss durability and does not admit
  // Windows production mutations.
  'directory-open-and-fsync-publication',
] as const;
const result = { platform: process.platform, arch: process.arch, node: process.version, steps,
  flushAccessMatrix, powerLossDurability: false, productionAdmission: 'DENIED' };
console.log('MIO WINDOWS FS CONFORMANCE', JSON.stringify(result));
if (process.platform !== 'win32') {
  console.error('MIO_WINDOWS_PROBE_REQUIRES_NATIVE_WIN32');
  process.exitCode = 1;
} else if (steps.length !== STEP_NAMES.length ||
  STEP_NAMES.some((name, index) => steps[index]?.name !== name)) {
  // A renamed, reordered or missing step must not silently shrink the required set.
  console.error('MIO_WINDOWS_PROBE_STEPS_UNEXPECTED');
  process.exitCode = 1;
} else if (steps.some(s => !s.pass)) {
  console.error('MIO_WINDOWS_FILE_PRIMITIVES_UNSAFE');
  process.exitCode = 1;
} else {
  console.log('MIO WINDOWS PROBE: file-level primitives verified including the directory publication barrier; crash and power-loss durability remains UNVERIFIED');
}
