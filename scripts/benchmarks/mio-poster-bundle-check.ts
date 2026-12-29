/**
 * AC-06 export: a poster bundle must reopen as the same poster, and must never claim a render it
 * does not have.
 *
 * The previous export could not be tested at all, because it took an HTMLCanvasElement and
 * returned before its own callback ran. Rasterizing is injected here, so every property below is
 * checked without a renderer. What still needs the UI is unchanged and not claimed: real pointer
 * input, and judging the appearance by eye.
 */
import {
  exportPosterBundle, openPosterBundle, serializePosterBundle, posterLayersFromDocument,
  encodeBase64, decodeBase64, POSTER_BUNDLE_KIND, posterContentDigest,
  type PosterBundle, type PosterRasterizer,
} from '../../src/creative/PosterBundle';
import { createCreativeDocument } from '../../src/creative/CreativeDocumentFactory';
import { CreativeDocumentKernel } from '../../src/creative/CreativeDocumentKernel';
import type { CreativeDocument, CreativeNode } from '../../src/types/creativeDocument';

let failures = 0;
const check = (ok: boolean, name: string): void => {
  if (ok) { console.log(`\u2713 [PASS] ${name}`); return; }
  console.error(`\u2717 [FAIL] ${name}`);
  failures += 1;
};

const layer = (id: string, type: string, name: string, properties: Record<string, unknown>): CreativeNode =>
  ({ id, type, name, parentId: null, childIds: [], visible: true, locked: false, properties });

const buildPoster = (): CreativeDocument => {
  const kernel = new CreativeDocumentKernel(createCreativeDocument('graphic', 'Poster AC-06', 1_700_000_000_000, 'creative_poster'));
  kernel.execute({ actor: 'user', command: { type: 'node.create', node: layer('layer_draw', 'drawing.raster', 'Hand drawing', { opacity: 1, strokes: [{ x: [4, 90], y: [8, 70], pressure: [0.3, 0.9] }] }) } });
  kernel.execute({ actor: 'user', command: { type: 'node.create', node: layer('layer_vector', 'vector.path', 'Vector shapes', { opacity: 0.75, paths: [{ d: 'M0 0 L10 10 Z', fill: '#00e5ff' }] }) } });
  kernel.execute({ actor: 'user', command: { type: 'node.create', node: layer('layer_text', 'text.block', 'Headline', { opacity: 1, text: 'MIO', fontSize: 96 }) } });
  return kernel.snapshot();
};

const pixels = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 250, 251, 252, 253, 254, 255]);
const workingRasterizer: PosterRasterizer = {
  async rasterize() { return { format: 'image/png', width: 1080, height: 1920, bytes: pixels }; },
};

async function main(): Promise<void> {
  // Base64 is written out rather than taken from the environment, so it is checked directly.
  check(decodeBase64(encodeBase64(pixels)).join(',') === pixels.join(','), 'base64 round-trips the render bytes exactly');
  for (const length of [1, 2, 3, 4, 5]) {
    const sample = new Uint8Array(Array.from({ length }, (_, i) => (i * 37 + 11) & 0xff));
    check(decodeBase64(encodeBase64(sample)).join(',') === sample.join(','), `base64 round-trips a ${length}-byte payload`);
  }

  const poster = buildPoster();
  const exported = await exportPosterBundle(poster, { rasterizer: workingRasterizer, now: 1_700_000_001_000 });
  check(exported.ok, 'a valid poster exports');
  if (!exported.ok) { console.error('MIO_POSTER_BUNDLE_BROKEN'); process.exitCode = 1; return; }

  check(exported.renderIncluded, 'the bundle carries the appearance when the rasterizer works');
  check(exported.warnings.length === 0, 'a working export reports no warnings');
  check(exported.bundle.kind === POSTER_BUNDLE_KIND, 'the bundle names its kind');
  check(exported.bundle.layers.length === 3, 'all three layers are listed');
  check(exported.bundle.layers.map(l => l.id).join(',') === 'layer_draw,layer_vector,layer_text',
    'the layer stack is listed in document order');

  // Reopen: this is what a flat PNG could never do.
  const reopened = await openPosterBundle(serializePosterBundle(exported.bundle));
  check(reopened.ok, 'the bundle reopens');
  check(reopened.ok && JSON.stringify(reopened.document) === JSON.stringify(poster),
    'the reopened poster is identical to the exported one');
  check(reopened.ok && reopened.renderIncluded, 'the reopened bundle still carries its appearance');
  check(reopened.ok && (reopened.document.nodes.layer_draw.properties.strokes as unknown[]).length === 1,
    'hand-drawn strokes survive the export and reopen');

  // Two exports of the same poster must agree, so the digest covers content and not the clock.
  const again = await exportPosterBundle(poster, { rasterizer: workingRasterizer, now: 1_900_000_000_000 });
  check(again.ok && again.bundle.digest === exported.bundle.digest,
    'the digest covers the poster, not the moment it was exported');

  // A rasterizer that yields nothing must never be reported as a render. This is the precise
  // failure the previous export turned into a success by returning before its callback.
  for (const [label, broken] of Object.entries<PosterRasterizer>({
    'returns null': { async rasterize() { return null; } },
    'returns no bytes': { async rasterize() { return { format: 'image/png', width: 8, height: 8, bytes: new Uint8Array(0) }; } },
    'reports an empty frame': { async rasterize() { return { format: 'image/png', width: 0, height: 0, bytes: pixels }; } },
    'throws': { async rasterize() { throw new Error('canvas is gone'); } },
  })) {
    const result = await exportPosterBundle(poster, { rasterizer: broken, now: 1 });
    check(result.ok && !result.renderIncluded && result.warnings.length > 0,
      `a rasterizer that ${label} yields a bundle with no appearance and a warning`);
    check(result.ok && result.bundle.render === undefined, `a rasterizer that ${label} leaves no render on the bundle`);
  }

  const noRasterizer = await exportPosterBundle(poster, { now: 1 });
  check(noRasterizer.ok && !noRasterizer.renderIncluded && noRasterizer.warnings.length > 0,
    'exporting with no rasterizer still produces the lossless poster, and says the appearance is absent');

  // Tampering must be refused on reopen, in each place the bundle can be altered.
  const tampered = (mutate: (bundle: PosterBundle) => void): PosterBundle => {
    const copy = JSON.parse(serializePosterBundle(exported.bundle)) as PosterBundle;
    mutate(copy);
    return copy;
  };
  const cases: Array<[string, PosterBundle]> = [
    ['a changed layer property', tampered(b => { b.document.nodes.layer_text.properties.text = 'TAMPERED'; })],
    ['a changed layer name in the list', tampered(b => { b.layers[0].name = 'Renamed'; })],
    ['a reordered layer list', tampered(b => { b.layers = [b.layers[1], b.layers[0], b.layers[2]]; })],
    ['a changed revision header', tampered(b => { b.revision = b.revision + 1; })],
    ['a changed document id header', tampered(b => { b.documentId = 'creative_other'; })],
    ['a corrupted render payload', tampered(b => { if (b.render) b.render.bytesBase64 = encodeBase64(new Uint8Array([1, 2, 3])); })],
    ['an unknown schema version', tampered(b => { b.schemaVersion = 99; })],
    ['a foreign kind', tampered(b => { (b as { kind: string }).kind = 'SOMETHING_ELSE'; })],
  ];
  for (const [label, bundle] of cases) {
    const opened = await openPosterBundle(bundle);
    check(!opened.ok, `reopening refuses ${label}`);
  }

  // The digest is not a signature: a forger can edit the bundle and recompute it. So a layer list
  // that lies about the document must still be refused when its digest is perfectly valid. Without
  // this case the layer-consistency check could be deleted and every assertion above still passed.
  const forged = JSON.parse(serializePosterBundle(exported.bundle)) as PosterBundle;
  forged.layers = [...forged.layers].reverse().map((entry, index) => ({ ...entry, order: index }));
  forged.digest = await posterContentDigest(forged.document, forged.layers);
  const forgedOpen = await openPosterBundle(forged);
  check(!forgedOpen.ok, 'reopening refuses a forged layer list even with a recomputed digest');
  check(!forgedOpen.ok && forgedOpen.error === 'POSTER_BUNDLE_LAYERS_INCONSISTENT',
    'the forged layer list is refused for disagreeing with the document, not for its digest');

  check(!(await openPosterBundle('not json')).ok, 'reopening refuses text that is not a bundle');
  check(!(await openPosterBundle(null)).ok, 'reopening refuses an empty payload');

  // Only poster-shaped documents export; an audio document must not pass as a poster.
  const music = createCreativeDocument('music', 'Track', 1, 'creative_music');
  const refusedKind = await exportPosterBundle(music, { rasterizer: workingRasterizer, now: 1 });
  check(!refusedKind.ok, 'a non-poster document is refused');

  // An invalid document must not be exportable at all.
  const invalid: CreativeDocument = { ...poster, rootNodeIds: [...poster.rootNodeIds, 'layer_missing'] };
  const refusedInvalid = await exportPosterBundle(invalid, { rasterizer: workingRasterizer, now: 1 });
  check(!refusedInvalid.ok, 'an invalid poster is refused before anything is produced');

  check(posterLayersFromDocument(poster).every((entry, index) => entry.order === index),
    'the derived layer order is contiguous from zero');

  console.log(JSON.stringify({ stage: 'AC-06/export', scenario: 'poster-bundle',
    layers: exported.bundle.layers.length, renderIncluded: exported.renderIncluded,
    digestCoversContentOnly: again.ok && again.bundle.digest === exported.bundle.digest,
    tamperCasesRefused: cases.length, rasterizerBoundInjected: true,
    appearanceVerified: false, uiPathVerified: false }));

  if (failures > 0) {
    console.error('MIO_POSTER_BUNDLE_BROKEN');
    process.exitCode = 1;
  } else {
    console.log('MIO POSTER BUNDLE: exports losslessly, reopens identically, and never reports a render it does not have');
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
