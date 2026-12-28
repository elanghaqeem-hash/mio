/** Regression for the shared Windows file-identity predicate.
 *
 * Synthetic identities only: no filesystem, no handle, no platform dependency, so
 * the runtime behaviour this guards against can be reproduced on any OS and Node
 * version. It does not prove anything about real Windows durability.
 */
import assert from 'node:assert/strict';
import { fileIdentity, devComparable, sameFile } from './windows-file-identity.mjs';

const id = (dev, ino) => ({ dev: BigInt(dev), ino: BigInt(ino) });
const HELD = id('1888613853', '6192449489040808');          // fstat on an open handle
const PATH_NO_DEV = id('0', '6192449489040808');            // lstat on Node 22.16.0 / Windows
const PATH_WITH_DEV = id('1888613853', '6192449489040808'); // lstat on Node 26 / Windows
const OTHER_NO_DEV = id('0', '1125899908249002');           // a different file, same volume

// fileIdentity keeps exactly the two comparable fields and nothing else.
const extracted = fileIdentity({ dev: 7n, ino: 9n, size: 123n, mode: 33206n });
assert.deepEqual(extracted, { dev: 7n, ino: 9n });
assert.deepEqual(Object.keys(extracted), ['dev', 'ino']);

// The observed CI failure: the same file seen through lstat and fstat must match even
// though only one side reports a device id.
assert.equal(devComparable(PATH_NO_DEV, HELD), false);
assert.equal(sameFile(PATH_NO_DEV, HELD), true, 'same file must match when one side has no device id');
assert.equal(sameFile(HELD, PATH_NO_DEV), true, 'comparison must be symmetric');

// Where both sides expose a device id, it is still compared.
assert.equal(devComparable(PATH_WITH_DEV, HELD), true);
assert.equal(sameFile(PATH_WITH_DEV, HELD), true);
assert.equal(sameFile(id('999', '6192449489040808'), HELD), false, 'differing device id must not match');

// Distinct files never match, with or without a device id. This is the check that
// silently passed for the wrong reason while dev equality was mandatory.
assert.equal(sameFile(OTHER_NO_DEV, HELD), false, 'distinct file index must not match');
assert.equal(sameFile(id('1888613853', '1125899908249002'), HELD), false);

// Fail closed when a file index is unavailable: no identity can be asserted.
assert.equal(sameFile(id('0', '0'), id('0', '0')), false, 'absent file index must not match itself');
assert.equal(sameFile(id('1888613853', '0'), HELD), false);
assert.equal(sameFile(HELD, id('1888613853', '0')), false);

// A pathname replacement is detected: the new pathname resolves to another file index,
// so `!sameFile(held, replacement)` is true because the files differ, not because a
// device id is missing.
assert.equal(sameFile(HELD, OTHER_NO_DEV), false);
assert.equal(sameFile(HELD, id('0', HELD.ino)), true, 'an unreplaced pathname still matches');

console.log(JSON.stringify({
  check: 'windows-file-identity',
  fileIndexRequired: true,
  deviceIdComparedWhenAvailable: true,
  pathnameReplacementDetectable: true,
  crossVolumeIdentityVerified: false,
  syntheticOnly: true,
}));
