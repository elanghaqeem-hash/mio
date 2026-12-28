/** Shared file-identity comparison for the Windows diagnosis probes.
 *
 * Node 22.16.0 on Windows leaves `st_dev` at 0 for path-based stat (`lstat`/`stat`)
 * while `fstat` on an open handle populates it. Requiring `dev` equality therefore
 * rejected two stats of the *same* file, and — worse — made every
 * `!sameFile(held, lstat(path))` check pass unconditionally, so a pathname
 * replacement assertion could not fail on that runtime.
 *
 * The 64-bit NTFS file index (`ino`) is what identifies a file within a volume, so
 * it is always required and must match. A device id is compared only when both
 * sides expose one. LIMIT: while a device id is missing, two files on *different*
 * volumes that happen to share a file index are indistinguishable here. Every
 * caller in this repository compares files inside one temporary directory, so they
 * are on a single volume. Do not reuse this across volumes without restoring a
 * handle-based device id on both sides.
 *
 * Diagnosis only: this is not a native Win32 handle guarantee.
 */

/** Extract the comparable identity fields from a bigint stat result. */
export const fileIdentity = (stats) => ({ dev: stats.dev, ino: stats.ino });

/** True when both sides report a device id, so `dev` can be compared at all. */
export const devComparable = (a, b) => a.dev !== 0n && b.dev !== 0n;

/** True when both identities denote the same file. Fails closed on a missing file index. */
export const sameFile = (a, b) =>
  a.ino !== 0n && b.ino !== 0n && a.ino === b.ino &&
  (!devComparable(a, b) || a.dev === b.dev);
