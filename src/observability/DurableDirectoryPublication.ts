/** PRV-11.04n — platform-correct directory publication barrier.
 *
 * After a rename publishes a file, the containing directory must be flushed before
 * the entry can be considered recorded. The access mode required differs:
 *
 * - POSIX: a directory is opened `O_RDONLY`. `O_RDWR` on a directory fails `EISDIR`.
 * - Windows: `FlushFileBuffers` requires a handle carrying write access, so an
 *   `O_RDONLY` handle is refused with `EPERM` — for a directory and for a plain file
 *   alike. The long-standing `directory-open-and-fsync-publication` EPERM in the
 *   durability probe was this access-mode fault, not a platform limitation.
 *
 * LIMIT: a successful flush is not durability. `FlushFileBuffers` and `fsync` report
 * that the request reached the device; neither proves behaviour across power loss,
 * and on-device write caches may still reorder or lose it. This helper does not
 * change any admission gate: `CHECKPOINT_DURABILITY_UNSUPPORTED_WINDOWS` stands.
 */
import * as fs from 'node:fs';

const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

/** Flags that let this platform flush a directory handle. */
export function directoryPublicationFlags(noFollow = true): number {
  const access = process.platform === 'win32' ? fs.constants.O_RDWR : fs.constants.O_RDONLY;
  return noFollow ? access | O_NOFOLLOW : access;
}

/** Open the directory, flush it, and close it. Errors propagate: a publication
 * barrier that cannot be executed must never be reported as completed.
 */
export function publishDirectory(directory: string, noFollow = true): void {
  const descriptor = fs.openSync(directory, directoryPublicationFlags(noFollow));
  try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}
