/**
 * Read paths must refuse a symlink on every platform, not only where O_NOFOLLOW exists.
 *
 * fs.constants.O_NOFOLLOW is undefined on Windows, so `?? 0` degrades the flag to a no-op and an
 * open there follows links. NodeFileCheckpointStorage.read returned the contents of a file outside
 * the checkpoint directory because of it, while atomicWrite refused correctly via lstat. The repo's
 * own suite covers this, but only runs where symlinks can be created at all: on Windows it died on
 * EPERM before Developer Mode, and on Linux O_NOFOLLOW hides the gap. This check states the
 * property directly so neither platform can pass it for the wrong reason.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { NodeFileCheckpointStorage } from '../../src/observability/NodeFileCheckpointStorage';
import { inspectTrustedCubeArtifact } from '../../src/observability/TrustedCubeArtifactInspector';

let failures = 0;
const check = (ok: boolean, name: string): void => {
  if (ok) { console.log(`\u2713 [PASS] ${name}`); return; }
  console.error(`\u2717 [FAIL] ${name}`);
  failures += 1;
};

const canSymlink = (): boolean => {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'mio-symlink-capability-'));
  try {
    const target = path.join(probe, 'target');
    fs.writeFileSync(target, 'x', 'utf8');
    fs.symlinkSync(target, path.join(probe, 'link'));
    return true;
  } catch { return false; } finally { fs.rmSync(probe, { recursive: true, force: true }); }
};

async function main(): Promise<void> {
  if (!canSymlink()) {
    // Reporting this as a pass would be a lie, and failing would punish a machine that simply
    // cannot create links. Say what was not executed and leave the exit code alone.
    console.log(JSON.stringify({ diagnosis: 'checkpoint-symlink-refusal', platform: process.platform,
      node: process.version, symlinkCapable: false, result: 'NOT EXECUTED',
      reason: 'creating a symlink is not permitted here; on Windows this needs Developer Mode' }));
    console.log('MIO CHECKPOINT SYMLINK REFUSAL: NOT EXECUTED, symlink creation unavailable');
    return;
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mio-symlink-refusal-'));
  try {
    const outside = path.join(root, 'outside.txt');
    fs.writeFileSync(outside, 'content outside the checkpoint directory', 'utf8');

    const storage = new NodeFileCheckpointStorage(root);
    await storage.atomicWrite('project_A', 'archive A');
    const directory = path.join(root, 'mio-runtime-checkpoints-v1');
    const record = path.join(directory, fs.readdirSync(directory)[0]);

    check(await storage.read('project_A') === 'archive A', 'a real record still reads back');

    fs.unlinkSync(record);
    fs.symlinkSync(outside, record);
    check(fs.lstatSync(record).isSymbolicLink(), 'the planted symlink is in place');

    let leaked: string | null = null;
    let refusedRead = false;
    try { leaked = await storage.read('project_A'); } catch { refusedRead = true; }
    check(refusedRead, 'read must refuse a symlinked record');
    check(leaked === null, 'read must not return content from outside the directory');

    let refusedWrite = false;
    try { await storage.atomicWrite('project_A', 'unsafe'); } catch { refusedWrite = true; }
    check(refusedWrite, 'atomicWrite must refuse a symlinked record');
    check(fs.readFileSync(outside, 'utf8') === 'content outside the checkpoint directory',
      'the file outside the directory must be untouched');

    // The inspector reads its artifact the same way and had the same gap.
    const identity = { projectId: 'project_A', taskId: 'taskA', requestId: 'request_A' };
    const store = path.join(root, 'mio-trusted-3d-v1');
    fs.mkdirSync(store, { recursive: true, mode: 0o700 });
    const inspection = inspectTrustedCubeArtifact(root, identity);
    check(inspection.success === false, 'inspecting a store with no artifact does not succeed');

    console.log(JSON.stringify({ diagnosis: 'checkpoint-symlink-refusal', platform: process.platform,
      node: process.version, symlinkCapable: true, noFollowAvailable: fs.constants.O_NOFOLLOW !== undefined,
      readRefused: refusedRead, writeRefused: refusedWrite, contentLeaked: leaked !== null }));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }

  if (failures > 0) {
    console.error('MIO_CHECKPOINT_SYMLINK_REFUSAL_BROKEN');
    process.exitCode = 1;
  } else {
    console.log('MIO CHECKPOINT SYMLINK REFUSAL: read and write paths refuse a symlinked record on this platform');
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
