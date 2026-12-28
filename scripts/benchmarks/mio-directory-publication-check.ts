/** PRV-11.04n: the directory publication barrier must be executable on this platform.
 *
 * Runs on every OS in CI. It proves the access mode is right for the host, not that
 * any write survives power loss. No admission gate is consulted or changed.
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { publishDirectory, directoryPublicationFlags } from '../../src/observability/DurableDirectoryPublication';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mio-dir-publication-'));
const win = process.platform === 'win32';
const observed: Record<string, string> = {};

const attempt = (label: string, run: () => void): void => {
  try { run(); observed[label] = 'ok'; }
  catch (error) { observed[label] = (error as NodeJS.ErrnoException).code ?? 'ERROR'; }
};

try {
  // The access mode is chosen per platform: O_RDWR on a directory is EISDIR on POSIX,
  // while Windows refuses to flush a handle without write access.
  const flags = directoryPublicationFlags();
  assert.equal((flags & fs.constants.O_RDWR) === fs.constants.O_RDWR, win,
    'write access must be requested on Windows only');
  assert.equal(directoryPublicationFlags(false), win ? fs.constants.O_RDWR : fs.constants.O_RDONLY);

  // The barrier itself runs here, on this platform, over a real directory.
  const staged = path.join(root, 'checkpoint.next');
  const target = path.join(root, 'checkpoint.json');
  const handle = fs.openSync(staged, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
  try { fs.writeFileSync(handle, 'v1'); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
  fs.renameSync(staged, target);
  publishDirectory(root);
  assert.equal(fs.readFileSync(target, 'utf8'), 'v1', 'published file must be readable after the barrier');

  // Repeated publication is harmless.
  publishDirectory(root);

  // The historical fault, recorded rather than remembered: a read-only handle cannot
  // be flushed on Windows, for a directory and for a plain file alike.
  attempt('directoryReadOnlyFlush', () => {
    const fd = fs.openSync(root, fs.constants.O_RDONLY);
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  });
  attempt('fileReadOnlyFlush', () => {
    const fd = fs.openSync(target, fs.constants.O_RDONLY);
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  });
  if (win) {
    assert.equal(observed.directoryReadOnlyFlush, 'EPERM', 'Windows must still refuse a read-only directory flush');
    assert.equal(observed.fileReadOnlyFlush, 'EPERM', 'the same rule must hold for a plain file');
  }

  // Failures propagate: a barrier that cannot run must not look completed.
  assert.throws(() => publishDirectory(path.join(root, 'absent-directory')), /ENOENT/);

  console.log(JSON.stringify({
    stage: 'PRV-11.04n', platform: process.platform, node: process.version,
    publicationBarrier: 'EXECUTED', writeAccessRequested: win, observed,
    powerLossDurability: false, windowsAdmissionChanged: false,
  }));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
