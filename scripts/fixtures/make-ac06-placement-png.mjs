/**
 * Generates the AC-06 placement fixture: a deliberately asymmetric PNG.
 *
 * A manual check of "does the imported image appear" can be satisfied by almost any picture, but
 * "do the pixels land where they should" cannot. A symmetric or square image hides a flip, a
 * transpose and a wrong aspect ratio. This fixture is wider than it is tall and gives every corner
 * its own colour, so orientation, aspect and placement are all judged by eye in one look.
 *
 * Kept as a generator rather than a committed binary so the expected content is readable and the
 * file can be rebuilt: run `node scripts/fixtures/make-ac06-placement-png.mjs`.
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const WIDTH = 240;
const HEIGHT = 120;
const OUTPUT = resolve('docs/roadmap/fixtures/mio-ac06-placement.png');

/** Each corner is its own colour, and a dark band marks the top edge specifically. */
const colourAt = (x, y) => {
  if (y < 10) return [20, 20, 20];                                  // top band: names the top edge
  const left = x < WIDTH / 2;
  const top = y < HEIGHT / 2;
  if (top && left) return [220, 40, 40];                            // top-left    red
  if (top && !left) return [40, 200, 90];                           // top-right   green
  if (!top && left) return [50, 110, 230];                          // bottom-left blue
  return [240, 240, 240];                                           // bottom-right white
};

const raw = Buffer.alloc(HEIGHT * (1 + WIDTH * 3));
let offset = 0;
for (let y = 0; y < HEIGHT; y += 1) {
  raw[offset] = 0; // filter type 0 (none), so the bytes below are the pixels as written
  offset += 1;
  for (let x = 0; x < WIDTH; x += 1) {
    const [r, g, b] = colourAt(x, y);
    raw[offset] = r; raw[offset + 1] = g; raw[offset + 2] = b;
    offset += 3;
  }
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buffer) => {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(WIDTH, 0);
ihdr.writeUInt32BE(HEIGHT, 4);
ihdr[8] = 8;  // 8 bits per channel
ihdr[9] = 2;  // truecolour RGB
// 10..12 stay 0: deflate, adaptive filtering, no interlace

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

mkdirSync(dirname(OUTPUT), { recursive: true });
writeFileSync(OUTPUT, png);
console.log(`${OUTPUT}: ${WIDTH}x${HEIGHT}, ${png.length} bytes`);
