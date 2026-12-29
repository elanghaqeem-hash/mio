/**
 * Importing an image as a layer source.
 *
 * This is the step that lets an operator produce a raster layer by hand. Two things matter beyond
 * it working:
 *
 * 1. The recorded media type must match the bytes. A picked file's declared type is metadata from
 *    the operating system, not evidence, and the bridge cannot catch a wrong one: it compares the
 *    document's media type against the stored payload's, and both come from this single
 *    declaration. If this step trusts the label, nothing downstream ever disagrees with it.
 * 2. A layer that uses an asset has to be visible as depending on it. A legacy layer links its
 *    pixels with assetId, and that only reaches assetReferenceIds if the projection carries it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { prepareImageAssetImport, sniffImageMediaType, MAX_IMPORT_IMAGE_BYTES } from '../../src/creative/ImageAssetImport';
import { registerProjectBackedAsset, auditProjectAssetReferences, type ProjectAssetRecord, type ProjectAssetStore } from '../../src/creative/ProjectAssetBridge';
import { CreativeDocumentKernel, validateCreativeDocument } from '../../src/creative/CreativeDocumentKernel';
import { createCreativeDocument, migrateLegacyCreativeDocument } from '../../src/creative/CreativeDocumentFactory';
import { decodeBase64 } from '../../src/creative/PosterBundle';
import type { GraphicLayer, MioGraphicDocument } from '../../src/types/creative';

let failures = 0;
const check = (ok: boolean, name: string): void => {
  if (ok) { console.log(`\u2713 [PASS] ${name}`); return; }
  console.error(`\u2717 [FAIL] ${name}`);
  failures += 1;
};
const readSource = (relativePath: string): string =>
  fs.readFileSync(path.resolve(relativePath), 'utf8').replace(/\r\n/g, '\n');

const bytesOf = (...parts: Array<number[] | string>): Uint8Array => {
  const flat: number[] = [];
  for (const part of parts) {
    if (typeof part === 'string') for (const char of part) flat.push(char.charCodeAt(0));
    else flat.push(...part);
  }
  return new Uint8Array(flat);
};

const PNG = bytesOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0, 1, 2, 3, 250, 251]);
const JPEG = bytesOf([0xff, 0xd8, 0xff, 0xe0], [0, 16, 74, 70]);
const GIF87 = bytesOf('GIF87a', [1, 2, 3]);
const GIF89 = bytesOf('GIF89a', [1, 2, 3]);
const WEBP = bytesOf('RIFF', [32, 0, 0, 0], 'WEBP', [1, 2]);

class FakeStore implements ProjectAssetStore {
  public readonly records = new Map<string, ProjectAssetRecord>();
  private counter = 0;
  public add(input: { name: string; data: unknown }): ProjectAssetRecord {
    this.counter += 1;
    const record: ProjectAssetRecord = { id: `asset_fake_${this.counter}`, name: input.name, data: structuredClone(input.data) };
    this.records.set(record.id, record);
    return record;
  }
  public get(id: string): ProjectAssetRecord | undefined {
    const record = this.records.get(id);
    return record ? structuredClone(record) : undefined;
  }
  public drop(id: string): void { this.records.delete(id); }
}

function main(): void {
  // Formats are recognised from their bytes.
  check(sniffImageMediaType(PNG) === 'image/png', 'a PNG is recognised by its signature');
  check(sniffImageMediaType(JPEG) === 'image/jpeg', 'a JPEG is recognised by its signature');
  check(sniffImageMediaType(GIF87) === 'image/gif' && sniffImageMediaType(GIF89) === 'image/gif', 'both GIF versions are recognised');
  check(sniffImageMediaType(WEBP) === 'image/webp', 'a WebP is recognised by both of its markers');
  // RIFF alone is not WebP: a WAV file starts the same way.
  check(sniffImageMediaType(bytesOf('RIFF', [32, 0, 0, 0], 'WAVE', [1, 2])) === null, 'a RIFF container that is not WebP is not recognised as one');
  check(sniffImageMediaType(bytesOf('not an image at all')) === null, 'arbitrary bytes are not recognised');
  check(sniffImageMediaType(new Uint8Array(0)) === null, 'no bytes are not recognised');

  // The label never overrides the bytes.
  const mislabelled = prepareImageAssetImport({ fileName: 'poster.png', bytes: JPEG, declaredType: 'image/png' });
  check(mislabelled.ok && mislabelled.prepared.mediaType === 'image/jpeg', 'the media type comes from the bytes, not the label');
  check(mislabelled.ok && mislabelled.prepared.declaredTypeMismatch === 'image/png', 'the disagreement is recorded rather than hidden');
  const honest = prepareImageAssetImport({ fileName: 'poster.png', bytes: PNG, declaredType: 'image/png' });
  check(honest.ok && honest.prepared.declaredTypeMismatch === undefined, 'a label that agrees records no mismatch');

  // A file that only claims to be an image is refused, not imported under its claim.
  const lying = prepareImageAssetImport({ fileName: 'evil.png', bytes: bytesOf('MZ', [0x90, 0x00]), declaredType: 'image/png' });
  check(!lying.ok && lying.error === 'IMAGE_IMPORT_UNRECOGNISED_FORMAT', 'a non-image labelled as an image is refused');

  // SVG is refused deliberately, not merely unrecognised.
  for (const svg of ['<svg xmlns="http://www.w3.org/2000/svg"></svg>', '  <SVG onload="x()">', '<?xml version="1.0"?><svg></svg>']) {
    const result = prepareImageAssetImport({ fileName: 'art.svg', bytes: bytesOf(svg), declaredType: 'image/svg+xml' });
    check(!result.ok && result.error === 'IMAGE_IMPORT_SVG_REFUSED', `SVG is refused with its own reason: ${svg.slice(0, 18)}`);
  }

  check(!prepareImageAssetImport({ fileName: 'empty.png', bytes: new Uint8Array(0) }).ok, 'an empty file is refused');
  const huge = new Uint8Array(MAX_IMPORT_IMAGE_BYTES + 1);
  huge.set(PNG.slice(0, 8));
  check(!prepareImageAssetImport({ fileName: 'huge.png', bytes: huge }).ok, 'an oversized file is refused even when it is a real PNG');

  // The payload survives encoding.
  const prepared = prepareImageAssetImport({ fileName: 'ink.png', bytes: PNG, declaredType: 'image/png' });
  check(prepared.ok && decodeBase64(prepared.prepared.bytesBase64).join(',') === PNG.join(','), 'the encoded payload decodes to the original bytes');
  check(prepared.ok && prepared.prepared.name === 'ink.png', 'the file name becomes the asset name');
  check(prepareImageAssetImport({ fileName: '   ', bytes: PNG }).ok, 'a blank file name still imports');

  // The fixture the manual protocol tells an operator to import. Checking it here means the test
  // data for that protocol cannot rot: if the committed PNG ever stopped passing the real import
  // path, the protocol would be asking someone to verify with a file the app would refuse.
  const fixturePath = 'docs/roadmap/fixtures/mio-ac06-placement.png';
  const fixture = new Uint8Array(fs.readFileSync(path.resolve(fixturePath)));
  check(sniffImageMediaType(fixture) === 'image/png', 'the committed placement fixture is a real PNG');
  const fixtureImport = prepareImageAssetImport({ fileName: 'mio-ac06-placement.png', bytes: fixture, declaredType: 'image/png' });
  check(fixtureImport.ok, 'the placement fixture passes the real import path');
  check(fixtureImport.ok && fixtureImport.prepared.mediaType === 'image/png', 'it is imported as a PNG');
  check(fixtureImport.ok && fixtureImport.prepared.declaredTypeMismatch === undefined, 'its name and its bytes agree');

  if (!prepared.ok) { console.error('MIO_IMAGE_ASSET_IMPORT_BROKEN'); process.exitCode = 1; return; }

  // End to end: import, register, and attach to a layer.
  const store = new FakeStore();
  const kernel = new CreativeDocumentKernel(createCreativeDocument('graphic', 'Imported poster', 1_700_000_000_000, 'creative_import'));
  const registered = registerProjectBackedAsset(kernel, { ...prepared.prepared, width: 1080, height: 1920 }, store);
  check(registered.ok, 'a prepared image registers as a project-backed asset');
  if (!registered.ok) { console.error('MIO_IMAGE_ASSET_IMPORT_BROKEN'); process.exitCode = 1; return; }
  check(!JSON.stringify(kernel.snapshot()).includes(prepared.prepared.bytesBase64), 'the document does not carry the imported bytes');

  // The projection seam: a legacy layer's assetId must reach assetReferenceIds, or nothing knows
  // the layer depends on the asset.
  const rasterLayer: GraphicLayer = {
    id: 'layer_raster_1', name: 'ink.png', type: 'raster', visible: true, locked: false,
    opacity: 1, x: 0, y: 0, width: 1080, height: 1920, assetId: registered.reference.id,
  };
  const legacy: MioGraphicDocument = { width: 1080, height: 1920, backgroundColor: '#000', layers: [rasterLayer] };
  const projected = migrateLegacyCreativeDocument('MIO_Graphic.mioart', legacy, 1_700_000_000_000, 'creative_import');
  const node = projected.nodes[rasterLayer.id];
  check(node !== undefined, 'the raster layer projects into a node');
  check(node?.assetReferenceIds?.includes(registered.reference.id) === true,
    'the layer assetId reaches assetReferenceIds, so the dependency is recorded');
  const plainLayer: MioGraphicDocument = { width: 10, height: 10, backgroundColor: '#000', layers: [{ ...rasterLayer, assetId: undefined, type: 'shape' }] };
  check(migrateLegacyCreativeDocument('MIO_Graphic.mioart', plainLayer, 1, 'creative_plain').nodes[rasterLayer.id]?.assetReferenceIds === undefined,
    'a layer with no asset gets no reference list');

  // With the dependency recorded, the rest of the asset machinery sees it.
  const combined = { ...kernel.snapshot(), nodes: { ...kernel.snapshot().nodes, [node!.id]: node! }, rootNodeIds: [node!.id] };
  check(validateCreativeDocument(combined).valid, 'the document with an imported raster layer is valid');
  const liveKernel = new CreativeDocumentKernel(combined);
  let removalRefused = false;
  try { liveKernel.execute({ actor: 'user', command: { type: 'asset.remove', assetId: registered.reference.id } }); }
  catch { removalRefused = true; }
  check(removalRefused, 'the imported asset cannot be removed while the raster layer uses it');

  store.drop(registered.projectAssetId);
  const stale = auditProjectAssetReferences(combined, store);
  check(stale.length === 1 && stale[0].referencedBy.includes(rasterLayer.id),
    'if the payload vanishes, the audit names the imported layer rather than calling it unused');

  // The UI path, asserted from source because it needs a renderer and a file picker.
  const view = readSource('src/modes/graphic/GraphicStudioView.tsx');
  check(view.includes('prepareImageAssetImport'), 'the graphic view validates a picked file before using it');
  check(/type="file"/.test(view) && /accept="image\//.test(view), 'the view offers a file input limited to images');
  const importFn = view.slice(view.indexOf('const importImageLayer'), view.indexOf('const addLayer'));
  check(importFn.length > 200, 'the import handler can be located');
  // Both positions have to be established before they are compared. indexOf returns -1 when the
  // text is absent, and -1 is less than any real index, so an ordering check on its own passes
  // when the call it is ordering has been removed entirely.
  const registerAt = importFn.indexOf('registerAsset');
  const layerAt = importFn.indexOf('setDocumentData');
  check(registerAt > -1, 'the import handler registers the asset');
  check(layerAt > -1, 'the import handler adds the layer');
  check(registerAt > -1 && layerAt > -1 && registerAt < layerAt,
    'the asset is registered before the layer that references it is added');
  check(/if \(!prepared\.ok\)/.test(importFn) && /return;/.test(importFn), 'a refused file never reaches the document');
  // Refusing silently would leave the operator picking a file and seeing nothing happen, with no
  // way to learn that the format was wrong. The reason has to reach them.
  check(/prepared\.error/.test(importFn), 'the reason a file was refused is reported to the operator');
  check(/registered\.error/.test(importFn), 'the reason a registration failed is reported to the operator');
  check(/if \(!registered\.ok\)/.test(importFn), 'a failed registration never reaches the document');
  check(/orphanedProjectAssetId/.test(importFn), 'an orphaned payload is surfaced to the operator');
  check(/declaredTypeMismatch/.test(importFn), 'a mislabelled file is reported to the operator');
  check(/catch \(error\)/.test(importFn), 'an unreadable file is reported rather than thrown');

  const hook = readSource('src/creative/useCreativeStudioDocument.ts');
  check(/registerAsset/.test(hook) && !/kernel: /.test(hook.slice(hook.indexOf('return {'))),
    'the hook grants asset registration without handing out the kernel');

  console.log(JSON.stringify({ stage: 'AC-06/assets', scenario: 'image-asset-import',
    formats: 4, svgRefused: true, labelNeverTrusted: true, projectionSeamCovered: true,
    uiPathAssertedFromSource: true, renderVerified: false, pointerInputVerified: false }));

  if (failures > 0) { console.error('MIO_IMAGE_ASSET_IMPORT_BROKEN'); process.exitCode = 1; }
  else console.log('MIO IMAGE ASSET IMPORT: a picked image becomes a layer source, and its format is read from its bytes');
}

main();
